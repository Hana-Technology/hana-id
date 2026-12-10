// Instant sign-in step 1 (D990): Journear's card in the partner's page while the wallet loads, after the sign-in
// window has left. The card is the vault frame's launcher (launcher.ts, the fixed 320×72 px frame every released SDK
// shows on `ui {launcher: 'show'}`): Journear's origin, so the partner's code can't read what is drawn in it.
//
//   window left    → "Loading your wallet…" ("Creating your wallet…" for a first sign-in), no click action; with the
//                     early check's shortened lines (early-addresses.ts `EarlyCardPort`) drawn under it, each marked
//                     "Still loading", in compact rows, from the moment the one rule lets them through until the key
//   (D997)         → a line whose address this browser's saved copy and the on-chain check agree on exactly says
//                     "Copy" in place of "Still loading": a tap on that line (a trusted click in the frame) copies
//                     the WHOLE address, and the line says "Copied" for a moment. The line still shows the shortened
//                     form: three whole addresses don't fit the 320×72 px frame released SDKs show
//   asked again    → quiet sign-in piece 1 (D1009): the page asked to sign in again while this card shows the loading
//                     wallet (`nudge`, the SDK's `hana_signinNudge`): the heading and the label become "Almost
//                     ready…" (any lines stay under it) until the sign-in ends or the slow words replace it
//   20 s later     → "Still loading your wallet. This is taking longer than usual." (with lines: "This is taking
//                     longer than usual." over the same lines)
//   success        → "Your wallet is ready" for a few seconds (with the key's own shortened lines when lines showed),
//                     then hidden; drawn below any intent (an approval's "Review in …" is never hidden by it)
//   failure        → "Sign-in didn’t finish. Tap to try again." (the page is told "Try signing in again"): a tap (a
//                     trusted click in the frame) opens a fresh sign-in window from the vault, as "Continue signing
//                     in" does; it goes after 30 s, at a sign-out or when a session starts (`login()`'s rejection is
//                     the page's lasting signal). Shown from the moment the vault wrote `leave`, even before the window
//                     says it left
//   safety stop    → `wallet_check_failed`: heading "Sign-in stopped", button "Sign in again" (the frame can't grow with
//                     released SDKs: the line "We stopped it to keep your wallet safe. No money was moved." is in
//                     `login()`'s error); a tap as above
//   cancelled      → nothing (the user's or the app's own act: a cancel, a newer sign-in, a sign-out); `session_consumed`
//                     keeps its own "Continue signing in"
//
// D997, "offered and not confirmed": from the moment this card draws a line's copy control, the user may have that
// whole address on the clipboard. The key confirms it when the key's own lines arrive (`ready`) and the display says
// the key's WHOLE address for that chain is exactly the one that was offered (`confirmed`: the shortened form alone
// never confirms). EVERY other end says, at once and in plain words, not to use a copied address:
//   failure        → "Sign-in didn’t finish. Don’t use an address you copied just now." with the button "Sign in
//                     again" (any error, its time limit); a tap as above
//   safety stop    → "Sign-in stopped. Don’t use an address you copied just now." (the key contradicted the address,
//                     or came for another wallet)
//   cancelled, a newer sign-in, a sign-out, or anything else that takes this card away
//                  → the notice "If you copied an address just now, don’t use it."; a tap only dismisses it. A
//                     failure card that carried the warning becomes this notice when a newer sign-in, a sign-out or
//                     a new session takes it away: the warning is never cut short by the page's own act
// A warning about a copy NEVER times out: it stays until the user taps it. Someone who taps "Copy" usually goes to
// another tab or app to paste; a warning on a clock would show and go unseen, the address still on the clipboard.
// The card decides this from what it drew itself (fail closed: it needs nobody's word that a copy was offered).
// The warning also outlives this document: before the first copy control is drawn the card opens a debt in the vault's
// store (copy-warning.ts `CopyWarningOwed`), settled only by the key confirming every offered address or by the
// user's tap on the warning. A reload, a closed tab or a destroyed frame leaves it, and the next vault that starts
// here for the app shows the notice.
//
// A failure card WITHOUT the copy warning keeps its CARD_FAILED_MS, counted only while the document is on show: in
// steps of CARD_FAILED_TICK_MS, a step counting only if the document was on show at its start and at its end, and
// never more than one step per timer (a hidden tab's timers are slowed; a frozen page's fire late, all at once).
//
// SECURITY: the label the page is told (`ui`, `launcher`) is always one of the fixed words below, the same for a first
// and a returning wallet ("Loading your wallet…"); an address or a shortened one is drawn only in the frame, never in a
// label. Nothing here opens a window except in the frame's own trusted click (launcher.ts). D997: a whole address is
// held only while its line offers the copy, goes only to the clipboard, only in a trusted click on that line, and is
// never drawn, never put in a label and never told to the page. While the sign-in goes on, and when the key confirms
// the address, the page is not told that a copy was offered or made either. Only an end that leaves a copy unconfirmed
// can show it: the notice's fixed words are its label, and a safety stop's error carries the same fixed sentence.
import { EARLY_CHAINS, type EarlyChain, type EarlyLine, shortAddressEnds } from '@hana-id/core';
import type { CopyWarningOwed } from './copy-warning.ts';
import type { EarlyCardPort } from './early-addresses.ts';
import type { Launcher, LauncherCard, LauncherCardLine, LauncherHandle } from './launcher.ts';
import type { Timers } from './runtime.ts';

/** The card's words (approved by the Tech Lead on 2026-12-09, D990). */
export const CARD_TEXT = Object.freeze({
  loading: 'Loading your wallet…',
  creating: 'Creating your wallet…',
  stillLoading: 'Still loading',
  /** Quiet sign-in (D1009; approved by the Tech Lead on 2026-12-10): the person asked again while the wallet loads. */
  almostReady: 'Almost ready…',
  slow: 'Still loading your wallet. This is taking longer than usual.',
  /** The slow heading over the shortened lines (the whole sentence and three lines don't fit in 72 px). */
  slowWithLines: 'This is taking longer than usual.',
  ready: 'Your wallet is ready',
  failed: 'Sign-in didn’t finish. Tap to try again.',
  /** The failure card's label, the words the page is told (partner pages mirror it; the frame draws `failed`). */
  failedLabel: 'Try signing in again',
  stopped: 'Sign-in stopped',
  stoppedLine: 'We stopped it to keep your wallet safe. No money was moved.',
  stoppedButton: 'Sign in again',
  /** D997 (approved as built by the Tech Lead on 2026-12-10, with the three sentences below): a line's copy control and its states. */
  copy: 'Copy',
  copied: 'Copied',
  /** D997 (approved 2026-12-10): the safety stop's heading when this card had offered an address for copying. */
  stoppedAfterCopy: 'Sign-in stopped. Don’t use an address you copied just now.',
  /** D997 (approved 2026-12-10): the failure card's heading when this card had offered an address for copying (with `stoppedButton`). */
  failedAfterCopy: 'Sign-in didn’t finish. Don’t use an address you copied just now.',
  /** D997 (approved 2026-12-10): the notice when nothing else says it (a cancel, a newer sign-in, a sign-out); also added to `login()`'s error for the stop. */
  stoppedCopyLine: 'If you copied an address just now, don’t use it.',
});

/** The chains' plain names, as the sign-in window shows them (auth/email-page.ts). */
export const CARD_CHAIN_NAMES: Readonly<Record<EarlyChain, string>> = Object.freeze({ stellar: 'Stellar', evm: 'Ethereum-style', near: 'NEAR' });

/** D997 (approved as written by the Tech Lead on 2026-12-10): what a screen reader hears for a line's copy control, and after a copy. */
export const cardCopyLabel = (chain: EarlyChain): string => `Copy your ${CARD_CHAIN_NAMES[chain]} address`;
export const cardCopiedSpoken = (chain: EarlyChain): string => `${CARD_CHAIN_NAMES[chain]} address copied`;

/** After the window left, how long before the card says it is taking longer than usual. */
export const CARD_SLOW_MS = 20_000;
/** How long "Your wallet is ready" shows before the card hides. */
export const CARD_READY_MS = 3_000;
/**
 * How long a failure card WITHOUT the copy warning stays on show when nobody taps it (`login()`'s rejection is the
 * page's lasting signal): time the document was hidden does not count. One with the copy warning, and the notice,
 * stay until tapped (D997).
 */
export const CARD_FAILED_MS = 30_000;
/** The step a failure card's time is counted in (see the top of this file). */
export const CARD_FAILED_TICK_MS = 1_000;
/** The mark set when the card first draws shortened lines (piece 8's marks: `hana-early:looked-up` → this). */
export const CARD_LINES_MARK = 'hana-early:card-lines';
/** D997: how long a line says "Copied" after its tap. */
export const CARD_COPIED_MS = 2_000;
/** D997: the mark set when the card first draws a line's copy control (`hana-early:agreed` → this). */
export const CARD_COPY_MARK = 'hana-early:card-copy';

/** What a screen reader hears for one line: "Ethereum-style address starting 0x3623, ending fE72, still loading". */
export function cardLineSpoken(line: EarlyLine, ready: boolean): string {
  const { start, end } = shortAddressEnds(line.short);
  return `${CARD_CHAIN_NAMES[line.chain]} address starting ${start}, ending ${end}, ${ready ? 'ready' : 'still loading'}`;
}

type CardCopy = Readonly<Partial<Record<EarlyChain, string>>>;

/** `copy`: the whole address a line offers for copying (D997); `copied`: the chain whose line says "Copied" now. */
function cardLines(lines: readonly EarlyLine[], ready: boolean, copy: CardCopy = {}, copied: EarlyChain | null = null, onCopied: (chain: EarlyChain) => void = () => undefined): LauncherCardLine[] {
  return [...lines]
    .sort((a, b) => EARLY_CHAINS.indexOf(a.chain) - EARLY_CHAINS.indexOf(b.chain))
    .map((l) => {
      const text = ready ? undefined : copy[l.chain];
      if (text === undefined) return { chain: l.chain, name: CARD_CHAIN_NAMES[l.chain], short: l.short, mark: ready ? null : CARD_TEXT.stillLoading, spoken: cardLineSpoken(l, ready) };
      const { start, end } = shortAddressEnds(l.short);
      return {
        chain: l.chain,
        name: CARD_CHAIN_NAMES[l.chain],
        short: l.short,
        mark: copied === l.chain ? CARD_TEXT.copied : CARD_TEXT.copy,
        spoken: `${CARD_CHAIN_NAMES[l.chain]} address starting ${start}, ending ${end}`,
        copy: { text, label: cardCopyLabel(l.chain), copiedSpoken: cardCopiedSpoken(l.chain), onCopied: () => onCopied(l.chain) },
      };
    });
}

export interface SigninCardDeps {
  /** In the frame's trusted click: a fresh sign-in window from the vault. */
  retry(): void;
  /** Quiet sign-in (D1009): the slow threshold just passed (a waiting approval window is told). */
  slowed?(): void;
  /** The card drew the early lines it was offered (the early part hears it as `shownInWindow`). */
  drawn(): void;
  /** D997: the card drew these chains' copy control (the early part hears it as `offeredForCopy`). */
  copyDrawn?(chains: readonly EarlyChain[]): void;
  /**
   * D997: the card is about to draw its first copy control: the warning is owed from now, across reloads, until the
   * card settles it (copy-warning.ts). Absent: the warning lives only in this card.
   */
  copyOwed?(): CopyWarningOwed;
  mark?(name: string): void;
  /** Whether the vault's document is on show (`document.visibilityState`; a frame's follows its tab). Absent: shown. */
  visible?(): boolean;
}

/** One sign-in's card. The vault makes one per sign-in and disposes of the previous one when a new sign-in starts. */
export class SigninCard {
  private phase: 'waiting' | 'loading' | 'ended' = 'waiting';
  private kind: 'found' | 'new' = 'found';
  /** The vault wrote `leave`: the window may be closing; a failure from here is the card's to show. */
  private windowReleased = false;
  private offered: { lines: readonly EarlyLine[]; ready: boolean; copy: CardCopy } | null = null;
  /** D997: the chain whose line says "Copied" now. */
  private copied: EarlyChain | null = null;
  private copiedTimer: unknown = null;
  /**
   * D997: the chains whose copy control this card drew and whose whole address the key has not confirmed yet. Not
   * empty when the card ends: the user is told not to use a copied address.
   */
  private readonly copyOpen = new Set<EarlyChain>();
  /** D997: the same debt in the vault's store, from the first copy control until the key confirms or the user taps. */
  private owed: CopyWarningOwed | null = null;
  /** That debt was told the sign-in ended unconfirmed (once): only a tap settles it now. */
  private owedEnded = false;
  private copyMarked = false;
  /** D997: the failure card on show carries the copy warning; the notice (shown at most once), and a card taken away. */
  private failureWarns = false;
  private notice: LauncherHandle | null = null;
  private noticed = false;
  /** D1009: the page asked to sign in again while this card was loading. */
  private nudged = false;
  private slow = false;
  private slowTimer: unknown = null;
  private statusSet = false;
  private readyTimer: unknown = null;
  private failure: LauncherHandle | null = null;
  private failureTimer: unknown = null;
  /** What is left of a failure card's CARD_FAILED_MS on show. */
  private failureLeft = 0;
  private marked = false;

  constructor(
    private readonly launcher: Launcher,
    private readonly timers: Timers,
    private readonly deps: SigninCardDeps,
  ) {}

  /** The early display's side (only shortened lines; never drawn before the window has left). */
  port(): EarlyCardPort {
    return {
      lines: (u) => {
        // D997: the whole addresses are kept only while their lines are offered (never with the key's own lines).
        this.offered = u && u.lines.length > 0 ? { lines: [...u.lines], ready: u.ready, copy: u.ready || !u.copy ? {} : { ...u.copy } } : null;
        // D997: the key confirms an address offered for copying only on the display's word that the key's WHOLE
        // address is the one that was offered, and only with the key's own line for that chain.
        if (u?.ready && this.phase === 'loading') {
          for (const c of u.confirmed ?? []) if (u.lines.some((l) => l.chain === c)) this.copyOpen.delete(c);
          // Every offered address confirmed: nothing is owed any more, here or after a reload.
          if (this.copyOpen.size === 0) this.settleOwed('confirmed');
        }
        if (!this.offered || this.copied === null || this.offered.copy[this.copied] === undefined) this.endCopied();
        this.render();
      },
    };
  }

  /** Whether the card is showing the loading wallet (the window has left and the sign-in is still going). */
  get loading(): boolean {
    return this.phase === 'loading';
  }

  /**
   * D1009: whether this card's sign-in is past its sign-in window and still going: the vault let the window go
   * (`released`) or the window has left. What `hana_signinNudge` answers as `loading`.
   */
  /** Quiet sign-in (D1009): the slow threshold has passed while this sign-in loads. */
  get isSlow(): boolean {
    return this.slow && this.phase === 'loading';
  }

  get pastWindow(): boolean {
    return this.phase === 'loading' || (this.phase === 'waiting' && this.windowReleased);
  }

  /**
   * D1009: the page asked to sign in again (the SDK joined the running sign-in). A card showing the loading wallet
   * says "Almost ready…" from now; any other card (the window still open, an ended sign-in) is unchanged.
   */
  nudge(): void {
    if (this.phase !== 'loading' || this.nudged) return;
    this.nudged = true;
    this.render();
  }

  /** The vault wrote the `leave` notice: the window may close itself at any moment from now. */
  released(): void {
    if (this.phase === 'waiting') this.windowReleased = true;
  }

  /** The window left (after the vault's `leave` notice) while the sign-in goes on. */
  left(kind: 'found' | 'new' | null): void {
    if (this.phase !== 'waiting') return;
    this.phase = 'loading';
    this.windowReleased = true;
    this.kind = kind ?? 'found';
    this.slowTimer = this.timers.setTimeout(() => {
      this.slowTimer = null;
      this.slow = true;
      this.deps.slowed?.();
      this.render();
    }, CARD_SLOW_MS);
    this.render();
  }

  /** The sign-in succeeded (just after `loginProgress: done`). */
  succeeded(): void {
    // D997: a sign-in that finished without the key's own line for an offered address (it cannot: such a key stops the
    // sign-in) still says not to use a copied one.
    this.warnCopy();
    if (this.phase === 'loading') {
      // The ready words replace the loading words in the same place (below any intent), for CARD_READY_MS.
      const lines = this.offered?.ready ? cardLines(this.offered.lines, true) : [];
      this.launcher.status(CARD_TEXT.ready, { state: 'ready', heading: CARD_TEXT.ready, ...(lines.length > 0 ? { lines } : {}) });
      this.readyTimer = this.timers.setTimeout(() => {
        this.readyTimer = null;
        this.clearStatus();
      }, CARD_READY_MS);
      this.end(false);
      return;
    }
    this.end(true);
  }

  /** The sign-in failed with `code` (its error has been answered or is being answered). */
  failed(code: string): void {
    const shown = this.phase === 'loading' || (this.phase === 'waiting' && this.windowReleased);
    // D997: a copy was offered and the key never confirmed it (only a loading card draws the control).
    const warn = this.copyOpen.size > 0;
    if (!shown || code === 'login_cancelled' || code === 'session_consumed') {
      // D997: no failure card for these: the notice says it.
      this.warnCopy();
      return void this.end(true);
    }
    this.copyOpen.clear();
    // The warning is on this card from here: owed until it is tapped (a reload meanwhile shows the notice).
    if (warn) this.settleOwed('ended');
    const tap = () => {
      this.removeFailure();
      // The tap on a card that carried the warning settles the debt (a card without it has none).
      this.settleOwed('tapped');
      this.deps.retry();
    };
    // D997: the page is told the same fixed words either way (the label never says that a copy was offered).
    this.failure =
      code === 'wallet_check_failed'
        ? this.launcher.push(CARD_TEXT.stopped, tap, { state: 'stopped', heading: warn ? CARD_TEXT.stoppedAfterCopy : CARD_TEXT.stopped, button: CARD_TEXT.stoppedButton })
        : warn
          ? this.launcher.push(CARD_TEXT.failedLabel, tap, { state: 'failed', heading: CARD_TEXT.failedAfterCopy, button: CARD_TEXT.stoppedButton })
          : this.launcher.push(CARD_TEXT.failedLabel, tap, { state: 'failed', heading: CARD_TEXT.failed });
    this.failureWarns = warn;
    // D997: a card that says not to use a copied address stays until it is tapped. Any other keeps its time on show.
    if (!warn) {
      this.failureLeft = CARD_FAILED_MS;
      this.countFailure();
    }
    this.end(true);
  }

  /** One step of a failure card's time: it counts only if the document was on show at its start and at its end. */
  private countFailure(): void {
    const shownAtStart = this.visible();
    this.failureTimer = this.timers.setTimeout(() => {
      this.failureTimer = null;
      if (shownAtStart && this.visible()) this.failureLeft -= CARD_FAILED_TICK_MS;
      if (this.failureLeft <= 0) this.removeFailure();
      else this.countFailure();
    }, CARD_FAILED_TICK_MS);
  }

  /** Fails towards "not on show" (the time then does not count, and the card stays). */
  private visible(): boolean {
    try {
      return this.deps.visible?.() ?? true;
    } catch {
      return false;
    }
  }

  /**
   * A sign-out, or a session started (another tab, a retry): the failure card has nothing left to say. D997: one that
   * carried the copy warning leaves the notice behind (the page's own act never cuts the warning short).
   */
  clearFailure(): void {
    const warned = this.failureWarns;
    this.removeFailure();
    if (warned) this.showNotice();
  }

  private removeFailure(): void {
    if (this.failureTimer !== null) this.timers.clearTimeout(this.failureTimer);
    this.failureTimer = null;
    this.failureWarns = false;
    this.failure?.remove();
    this.failure = null;
  }

  /** A newer sign-in started, or a sign-out: everything this card shows goes (D997: but the copy warning). Idempotent. */
  dispose(): void {
    this.warnCopy();
    this.end(true);
    this.clearFailure();
    if (this.readyTimer !== null) {
      this.timers.clearTimeout(this.readyTimer);
      this.readyTimer = null;
      this.clearStatus();
    }
  }

  /** D997: a copy this card offered ends without the key confirming it, and no failure card says so: the notice. */
  private warnCopy(): void {
    if (this.copyOpen.size === 0) return;
    this.copyOpen.clear();
    this.settleOwed('ended');
    this.showNotice();
  }

  /** D997: tells the vault's store what became of the warning this card owes (never touches the card). */
  private settleOwed(how: 'confirmed' | 'ended' | 'tapped'): void {
    const owed = this.owed;
    if (!owed || (how === 'ended' && this.owedEnded)) return;
    if (how === 'ended') this.owedEnded = true;
    else this.owed = null;
    try {
      owed[how]();
    } catch {
      // The warning on show does not depend on the store.
    }
  }

  /**
   * D997: "If you copied an address just now, don’t use it.", once per card; a tap only dismisses it. Nothing else
   * takes it away: no clock, a newer sign-in, a sign-out or a new session.
   */
  private showNotice(): void {
    if (this.noticed) return;
    this.noticed = true;
    const remove = () => {
      this.notice?.remove();
      this.notice = null;
      this.settleOwed('tapped');
    };
    this.notice = this.launcher.push(CARD_TEXT.stoppedCopyLine, remove, { state: 'copy-warning', heading: CARD_TEXT.stoppedCopyLine });
  }

  private clearStatus(): void {
    if (!this.statusSet) return;
    this.statusSet = false;
    this.launcher.status(null);
  }

  /** D997: the "Copied" word goes back to "Copy" (its time is up, or its line is no longer offered). */
  private endCopied(): void {
    if (this.copiedTimer !== null) this.timers.clearTimeout(this.copiedTimer);
    this.copiedTimer = null;
    this.copied = null;
  }

  /** D997: a line's whole address went to the clipboard (a trusted click on it, in the frame). */
  private onCopied(chain: EarlyChain): void {
    if (this.phase !== 'loading' || this.offered?.copy[chain] === undefined) return;
    this.endCopied();
    this.copied = chain;
    this.copiedTimer = this.timers.setTimeout(() => {
      this.copiedTimer = null;
      this.copied = null;
      this.render();
    }, CARD_COPIED_MS);
    this.render();
  }

  /** `clear`: take the loading words down (not when the ready words have just replaced them). */
  private end(clear: boolean): void {
    this.phase = 'ended';
    // D997: a debt nothing settled (no path leaves one) stops waiting for the key: it stays owed, towards the warning.
    this.settleOwed('ended');
    // D997: no whole address outlives the loading card.
    this.endCopied();
    if (this.offered) this.offered = { ...this.offered, copy: {} };
    if (this.slowTimer !== null) this.timers.clearTimeout(this.slowTimer);
    this.slowTimer = null;
    if (clear && this.readyTimer === null) this.clearStatus();
  }

  private render(): void {
    if (this.phase !== 'loading') return;
    this.statusSet = true;
    const lines = this.offered ? cardLines(this.offered.lines, this.offered.ready, this.offered.copy, this.copied, (chain) => this.onCopied(chain)) : [];
    const withLines = lines.length > 0 ? { lines } : {};
    // D997: the copy controls about to be drawn. The warning is owed from before the first can be tapped.
    const offeredForCopy = lines.filter((l) => l.copy).map((l) => l.chain as EarlyChain);
    if (offeredForCopy.length > 0 && !this.owed) {
      try {
        this.owedEnded = false;
        this.owed = this.deps.copyOwed?.() ?? null;
      } catch {
        // The card's own warning does not depend on the store.
      }
    }
    if (this.slow) {
      // The page is told the whole sentence; the frame keeps the lines under a shorter heading.
      this.launcher.status(CARD_TEXT.slow, { state: 'slow', heading: lines.length > 0 ? CARD_TEXT.slowWithLines : CARD_TEXT.slow, ...withLines });
    } else if (this.nudged) {
      // D1009: the same fixed words for the frame and the page.
      this.launcher.status(CARD_TEXT.almostReady, { state: 'almost-ready', heading: CARD_TEXT.almostReady, ...withLines });
    } else {
      const heading = this.kind === 'new' ? CARD_TEXT.creating : CARD_TEXT.loading;
      // The page is told the same fixed words for a first and a returning wallet; the frame draws the rest.
      this.launcher.status(CARD_TEXT.loading, { state: this.kind === 'new' ? 'creating' : 'loading', heading, ...withLines });
    }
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
    // D997: the copy controls on show are reported (an address offered so stops the sign-in if the key contradicts it).
    if (offeredForCopy.length > 0) {
      for (const c of offeredForCopy) this.copyOpen.add(c);
      try {
        this.deps.copyDrawn?.(offeredForCopy);
      } catch {
        // Never touches the card.
      }
      if (!this.copyMarked) {
        this.copyMarked = true;
        try {
          this.deps.mark?.(CARD_COPY_MARK);
        } catch {
          // A page without the User Timing API: no mark.
        }
      }
    }
  }
}
