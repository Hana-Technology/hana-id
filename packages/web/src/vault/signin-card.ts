// Instant sign-in step 1 (D990): Journear's card in the partner's page while the wallet loads, after the sign-in
// window has left. The card is the vault frame's launcher (launcher.ts, the fixed 320×72 px frame every released SDK
// shows on `ui {launcher: 'show'}`): Journear's origin, so the partner's code can't read what is drawn in it.
//
//   window left    → "Loading your wallet…" ("Creating your wallet…" for a first sign-in), no click action; with the
//                     early check's shortened lines (early-addresses.ts `EarlyCardPort`) drawn under it, each marked
//                     "Still loading", in compact rows, from the moment the one rule lets them through until the key
//   20 s later     → "Still loading your wallet. This is taking longer than usual."
//   success        → "Your wallet is ready" for a few seconds (with the key's own shortened lines when lines showed),
//                     then hidden
//   failure        → "Sign-in didn’t finish. Tap to try again.": a tap (a trusted click in the frame) opens a fresh
//                     sign-in window from the vault, as "Continue signing in" does
//   safety stop    → `wallet_check_failed`: heading "Sign-in stopped", button "Sign in again" (the frame can't grow with
//                     released SDKs: the line "We stopped it to keep your wallet safe. No money was moved." is in
//                     `login()`'s error); a tap as above
//   cancelled      → nothing (the user's or the app's own act: a cancel, a newer sign-in, a sign-out); `session_consumed`
//                     keeps its own "Continue signing in"
//
// SECURITY: the label the page is told (`ui`, `launcher`) is always one of the fixed words below, the same for a first
// and a returning wallet ("Loading your wallet…"); an address or a shortened one is drawn only in the frame, never in a
// label. Nothing here opens a window except in the frame's own trusted click (launcher.ts).
import { EARLY_CHAINS, type EarlyChain, type EarlyLine, shortAddressEnds } from '@hana-id/core';
import type { EarlyCardPort } from './early-addresses.ts';
import type { Launcher, LauncherCard, LauncherCardLine, LauncherHandle } from './launcher.ts';
import type { Timers } from './runtime.ts';

/** The card's words (pending the Tech Lead's ok, D990). */
export const CARD_TEXT = Object.freeze({
  loading: 'Loading your wallet…',
  creating: 'Creating your wallet…',
  stillLoading: 'Still loading',
  slow: 'Still loading your wallet. This is taking longer than usual.',
  ready: 'Your wallet is ready',
  failed: 'Sign-in didn’t finish. Tap to try again.',
  stopped: 'Sign-in stopped',
  stoppedLine: 'We stopped it to keep your wallet safe. No money was moved.',
  stoppedButton: 'Sign in again',
});

/** The chains' plain names, as the sign-in window shows them (auth/email-page.ts). */
export const CARD_CHAIN_NAMES: Readonly<Record<EarlyChain, string>> = Object.freeze({ stellar: 'Stellar', evm: 'Ethereum-style', near: 'NEAR' });

/** After the window left, how long before the card says it is taking longer than usual. */
export const CARD_SLOW_MS = 20_000;
/** How long "Your wallet is ready" shows before the card hides. */
export const CARD_READY_MS = 3_000;
/** The mark set when the card first draws shortened lines (piece 8's marks: `hana-early:looked-up` → this). */
export const CARD_LINES_MARK = 'hana-early:card-lines';

/** What a screen reader hears for one line: "Ethereum-style address starting 0x3623, ending fE72, still loading". */
export function cardLineSpoken(line: EarlyLine, ready: boolean): string {
  const { start, end } = shortAddressEnds(line.short);
  return `${CARD_CHAIN_NAMES[line.chain]} address starting ${start}, ending ${end}, ${ready ? 'ready' : 'still loading'}`;
}

function cardLines(lines: readonly EarlyLine[], ready: boolean): LauncherCardLine[] {
  return [...lines]
    .sort((a, b) => EARLY_CHAINS.indexOf(a.chain) - EARLY_CHAINS.indexOf(b.chain))
    .map((l) => ({ chain: l.chain, name: CARD_CHAIN_NAMES[l.chain], short: l.short, mark: ready ? null : CARD_TEXT.stillLoading, spoken: cardLineSpoken(l, ready) }));
}

export interface SigninCardDeps {
  /** In the frame's trusted click: a fresh sign-in window from the vault. */
  retry(): void;
  /** The card drew the early lines it was offered (the early part hears it as `shownInWindow`). */
  drawn(): void;
  mark?(name: string): void;
}

/** One sign-in's card. The vault makes one per sign-in and disposes of the previous one when a new sign-in starts. */
export class SigninCard {
  private phase: 'waiting' | 'loading' | 'ended' = 'waiting';
  private kind: 'found' | 'new' = 'found';
  private offered: { lines: readonly EarlyLine[]; ready: boolean } | null = null;
  private slow = false;
  private slowTimer: unknown = null;
  private statusSet = false;
  private retryIntent: LauncherHandle | null = null;
  private marked = false;
  private readyCard: LauncherCard | null = null;

  constructor(
    private readonly launcher: Launcher,
    private readonly timers: Timers,
    private readonly deps: SigninCardDeps,
  ) {}

  /** The early display's side (only shortened lines; never drawn before the window has left). */
  port(): EarlyCardPort {
    return {
      lines: (u) => {
        this.offered = u && u.lines.length > 0 ? { lines: [...u.lines], ready: u.ready } : null;
        this.render();
      },
    };
  }

  /** Whether the card is showing the loading wallet (the window has left and the sign-in is still going). */
  get loading(): boolean {
    return this.phase === 'loading';
  }

  /** The window left (after the vault's `leave` notice) while the sign-in goes on. */
  left(kind: 'found' | 'new' | null): void {
    if (this.phase !== 'waiting') return;
    this.phase = 'loading';
    this.kind = kind ?? 'found';
    this.slowTimer = this.timers.setTimeout(() => {
      this.slowTimer = null;
      this.slow = true;
      this.render();
    }, CARD_SLOW_MS);
    this.render();
  }

  /** The sign-in succeeded (just after `loginProgress: done`). */
  succeeded(): void {
    // The next words go up before the loading words come down: the page is never told the card hid in between.
    if (this.phase === 'loading') {
      const lines = this.offered?.ready ? cardLines(this.offered.lines, true) : [];
      this.readyCard = { state: 'ready', heading: CARD_TEXT.ready, ...(lines.length > 0 ? { lines } : {}) };
      this.launcher.flash(CARD_TEXT.ready, CARD_READY_MS, this.readyCard);
    }
    this.end();
  }

  /** The sign-in failed with `code` (its error has been answered or is being answered). */
  failed(code: string): void {
    if (this.phase !== 'loading' || code === 'login_cancelled' || code === 'session_consumed') return void this.end();
    const tap = () => {
      this.retryIntent?.remove();
      this.retryIntent = null;
      this.deps.retry();
    };
    this.retryIntent =
      code === 'wallet_check_failed'
        ? this.launcher.push(CARD_TEXT.stopped, tap, { state: 'stopped', heading: CARD_TEXT.stopped, button: CARD_TEXT.stoppedButton })
        : this.launcher.push(CARD_TEXT.failed, tap, { state: 'failed', heading: CARD_TEXT.failed });
    this.end();
  }

  /** A newer sign-in started (or the vault is done with this one): everything this card shows goes. Idempotent. */
  dispose(): void {
    this.end();
    this.retryIntent?.remove();
    this.retryIntent = null;
    // "Your wallet is ready" belongs to this sign-in: a newer one's card shows at once, not after it.
    if (this.readyCard) this.launcher.endFlash(this.readyCard);
    this.readyCard = null;
  }

  private end(): void {
    this.phase = 'ended';
    if (this.slowTimer !== null) this.timers.clearTimeout(this.slowTimer);
    this.slowTimer = null;
    if (this.statusSet) {
      this.statusSet = false;
      this.launcher.status(null);
    }
  }

  private render(): void {
    if (this.phase !== 'loading') return;
    this.statusSet = true;
    if (this.slow) {
      this.launcher.status(CARD_TEXT.slow, { state: 'slow', heading: CARD_TEXT.slow });
      return;
    }
    const heading = this.kind === 'new' ? CARD_TEXT.creating : CARD_TEXT.loading;
    const lines = this.offered ? cardLines(this.offered.lines, this.offered.ready) : [];
    // The page is told the same fixed words for a first and a returning wallet; the frame draws the rest.
    this.launcher.status(CARD_TEXT.loading, { state: this.kind === 'new' ? 'creating' : 'loading', heading, ...(lines.length > 0 ? { lines } : {}) });
    if (lines.length > 0 && !this.offered?.ready) {
      try {
        this.deps.drawn();
      } catch {
        // Never touches the card.
      }
      if (!this.marked) {
        this.marked = true;
        try {
          this.deps.mark?.(CARD_LINES_MARK);
        } catch {
          // A page without the User Timing API: no mark.
        }
      }
    }
  }
}
