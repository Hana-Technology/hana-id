// Instant sign-in's display (D982 piece 4b): what the sign-in window and an opted-in partner page are shown of a wallet
// before its key arrives. The early check itself is early-signin.ts (piece 4a): it hands this display its result and
// its outcome through `EarlyObserver` (push), and this file shows what it is handed, and only that.
//
// - The window (Journear's sign-in window, through the follow-up channel) is sent only shortened forms (core
//   `earlyLines`) of `windowAddresses(result)`, never a whole address: `early_found` / `early_new`, then
//   `early_confirmed` (the key's own addresses, shortened) or `early_discard`. With the env's switch on it shows for
//   every app (D988 point 1).
// - The page gets `unconfirmedAddresses` only for `sendableAddresses(result)` (the app's setting, as the sign-in's own
//   GET /v1/app said it) AND when every page layer is on at the moment of sending (`EarlyPagePort.allowed`: the page
//   asked on this port, its SDK is new enough, a fresh GET /v1/app says the env's and the app's switches are on). The
//   early part is told which chains went (`sentToPage`) in the same synchronous block, before the send. Then exactly
//   one `unconfirmedAddressesEnd` (the early part's `attempt`): `confirmed` only at the sign-in's success, just before
//   `loginProgress: done`, and only when every address sent is exactly the key's own and the session's; `discard` for
//   anything else, at once.
// - Journear's card in the partner's page (D990, the vault frame's launcher; signin-card.ts) is offered the same
//   shortened lines as the window (`windowAddresses(result)`, never a whole address, never in the label the page is
//   told), from the moment the one rule lets the result through until the key arrives. The card draws them only once
//   the window has left; when it does, the early part is told as for the window (`shownInWindow`: decision 15's split
//   counts the card as Journear's own drawing). At the key, a held outcome replaces them with the key's own shortened
//   lines; anything else takes them away.
// - Nothing new goes to the window or the page once the key has arrived, the outcome has come or the sign-in ended.
// - Step 2 (D992): this browser's own saved copy is a second source of shortened lines (`onSavedLines`: short forms
//   only, there is no address behind them here). They go where the check's lines go, the card and, while it stays, the
//   window, merged with them chain by chain, from the moment the one rule lets them through. They send no stage,
//   nothing to the page, and are never reported as the check's lines (`shownInWindow` is the check's alone). When they
//   end with the key (`onSavedEnd('key')`) the key's own shortened lines replace them; `gone` takes them down at once.
//   The window has one early notice: lines that join after it was written show in the card only.
//
// Nothing here stores an address beyond the sign-in (memory only; the saved copy is saved-lines.ts's, written by the
// vault once the sign-in is done). Whether a record may be shown is the early check's job; whether what was shown was
// right is the key's: the display compares the key's own addresses itself and never takes `confirmed` on the early
// part's word alone.
import { EARLY_CHAINS, type EarlyChain, type EarlyLine, type FollowNotice, type UnconfirmedPortAddresses, earlyLines, isCanonicalAddress, isEarlyAttempt, isEarlyLines } from '@hana-id/core';
import { type EarlyAddress, type EarlyCopyControl, type EarlyObserver, type EarlyOutcome, type EarlyResult, type EarlySentControl, sendableAddresses, windowAddresses } from './early-signin.ts';
import type { Timers } from './runtime.ts';

/** One chain's address as the display holds it: canonical, mapped from the early part's `unverifiedAddress`. */
export interface EarlyChainAddress {
  readonly chain: EarlyChain;
  readonly address: string;
}

/** A result as the display shows it: a first sign-in, or the window's lines and the page's subset of them. */
export type EarlyShownResult =
  | { readonly kind: 'new'; readonly attempt: string }
  | { readonly kind: 'found'; readonly attempt: string; readonly window: readonly EarlyChainAddress[]; readonly page: readonly EarlyChainAddress[] };

/** The `loginProgress` stages a released result gives (SDK 0.6.0 and later only; the vault gates them). */
export type EarlyStage = 'wallet_found' | 'wallet_new';

/** The partner page's side, as the vault gives it. */
export interface EarlyPagePort {
  /** Whether every page layer is on right now (the port asked, the SDK is new enough, the app's setting is fresh and on). False on any doubt; never rejects. */
  allowed(): Promise<boolean>;
  send(attempt: string, addresses: UnconfirmedPortAddresses): void;
  end(attempt: string, outcome: 'confirmed' | 'discard'): void;
}

/** One early notice's write: its slot is taken (in order) even while the write is still being tried. */
export interface EarlyWrite {
  /** True once the notice (or an earlier try of it) is in its slot; false when every try failed. Never rejects. */
  readonly landed: Promise<boolean>;
  /** Writes `n` in the same slot instead (tried as the first write was): true once the slot holds a value. Never rejects. */
  refill(n: FollowNotice): Promise<boolean>;
}

/**
 * D990: Journear's card in the partner's page. `lines` gets the shortened lines it may draw (`ready`: the key's own,
 * at the key), or null: draw none (any it drew are taken away). It draws them only while the window has left.
 */
export interface EarlyCardPort {
  /**
   * D997 `copy`: for these chains the card may also offer the WHOLE address for copying (this browser's saved copy and
   * the on-chain check agree on it exactly). Never with `ready`; held by the card only while it draws that line.
   * `confirmed`, only with `ready`: the chains whose whole address offered for copying is exactly the key's own.
   */
  lines(
    u: { readonly lines: readonly EarlyLine[]; readonly ready: boolean; readonly copy?: Readonly<Partial<Record<EarlyChain, string>>>; readonly confirmed?: readonly EarlyChain[] } | null,
  ): void;
}

/** The window's side: the login's follow-up channel. */
export interface EarlyWindow {
  /** Writes `n` in the next notice slot, if `reserve` notice slots (this one included) are still free; else null. */
  noticeIfRoom(n: FollowNotice, reserve: number): EarlyWrite | null;
}

/**
 * The notice slots kept free after `early_found`: the verdict's notice, then the vault's last word and the one notice a
 * banner's action may still need (the afterword). `early_confirmed` keeps the last two.
 */
const FOUND_RESERVE = 4;
const VERDICT_RESERVE = 3;
/** How long the sign-in's last word waits for the window's verdict (it is decided when the key arrives). */
export const EARLY_VERDICT_WAIT_MS = 2_000;
/**
 * D982 piece 8: how long `fillHoles` waits for the early notices' writes to land, and then again for the rewrites of
 * those that didn't (each phase; in the background, never holding the sign-in's answer).
 */
export const EARLY_HOLE_WAIT_MS = 6_000;

/** `p`'s value, or `fallback` after EARLY_HOLE_WAIT_MS. Never rejects. */
function within<T>(timers: Timers, p: Promise<T>, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = timers.setTimeout(() => resolve(fallback), EARLY_HOLE_WAIT_MS);
    p.then(
      (v) => {
        timers.clearTimeout(timer);
        resolve(v);
      },
      () => {
        timers.clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * D982 piece 8 (and D990's `leave`): each write that didn't land within EARLY_HOLE_WAIT_MS has its slot written again
 * with `early_discard`, so the window, which reads its notices strictly in slot order, never stops at a hole before
 * the last word. Never rejects; bounded (two phases of EARLY_HOLE_WAIT_MS).
 */
export async function fillWriteHoles(writes: readonly EarlyWrite[], timers: Timers): Promise<void> {
  const all = [...writes];
  if (all.length === 0) return;
  const landed = await Promise.all(all.map((w) => within(timers, w.landed, false)));
  await Promise.all(all.map((w, k) => (landed[k] ? Promise.resolve(true) : within(timers, w.refill({ t: 'early_discard' }), false))));
}

/** `list`'s addresses mapped to the display's (`unverifiedAddress` → `address`): canonical, known, distinct chains, in order; null for anything else. */
function mapped(list: unknown): EarlyChainAddress[] | null {
  if (!Array.isArray(list) || list.length > EARLY_CHAINS.length) return null;
  const out: EarlyChainAddress[] = [];
  for (const a of list as unknown[]) {
    const x = a as { chain?: unknown; unverifiedAddress?: unknown } | null;
    if (!x || typeof x.chain !== 'string' || !(EARLY_CHAINS as readonly string[]).includes(x.chain)) return null;
    const chain = x.chain as EarlyChain;
    if (!isCanonicalAddress(chain, x.unverifiedAddress) || out.some((o) => o.chain === chain)) return null;
    out.push({ chain, address: x.unverifiedAddress });
  }
  out.sort((a, b) => EARLY_CHAINS.indexOf(a.chain) - EARLY_CHAINS.indexOf(b.chain));
  return out;
}

/**
 * The early part's result as the display shows it, or null (nothing early): the window's lines are
 * `windowAddresses(r)`, the page's `sendableAddresses(r)`, each mapped and checked; one address that doesn't map, an
 * attempt that isn't 32 hex, or a page address the window wouldn't show makes the whole result nothing (fails closed).
 */
export function shownResult(r: EarlyResult): EarlyShownResult | null {
  try {
    if (typeof r !== 'object' || r === null || !isEarlyAttempt(r.attempt)) return null;
    if (r.kind === 'new') return { kind: 'new', attempt: r.attempt };
    if (r.kind !== 'found') return null;
    const window = mapped(windowAddresses(r));
    const page = mapped(sendableAddresses(r));
    if (!window || !page || !page.every((p) => window.some((w) => w.chain === p.chain && w.address === p.address))) return null;
    return { kind: 'found', attempt: r.attempt, window, page };
  } catch {
    return null;
  }
}

/** The key's own addresses (the vault's derivation), checked: canonical for every chain; null for anything else. */
function checkedKey(v: unknown): Readonly<Record<EarlyChain, string>> | null {
  if (typeof v !== 'object' || v === null) return null;
  const out = {} as Record<EarlyChain, string>;
  for (const chain of EARLY_CHAINS) {
    const a = (v as Record<string, unknown>)[chain];
    if (!isCanonicalAddress(chain, a)) return null;
    out[chain] = a;
  }
  return out;
}

/** Whether every address in `shown` is exactly `key`'s own address for its chain. */
const allMatch = (shown: readonly EarlyChainAddress[], key: Readonly<Partial<Record<EarlyChain, string>>>): boolean => shown.every((a) => key[a.chain] === a.address);

/**
 * One sign-in's display. PendingLogin makes it, hands `observer()` to the early part, and calls `atChain` at the chain
 * step, `keyArrived` (before the early part's `settle`) and `settled` (after it) when the key arrives, and
 * `beforeLastWord` before the window's last word; the vault calls `close` when the sign-in is over (success, with the
 * session's own addresses, just before `loginProgress: done`; failure before its error is answered).
 */
export class EarlyDisplay {
  /** The early part's result, mapped (undefined until it comes; null: nothing to show). */
  private result: EarlyShownResult | null | undefined;
  private control: EarlySentControl | null = null;
  private window: EarlyWindow | null = null;
  private chainReached = false;
  private showing = false;
  private closed = false;
  /** The key's own addresses (null until they arrive, or when malformed). */
  private key: Readonly<Record<EarlyChain, string>> | null = null;
  private keySeen = false;
  private outcomeSeen = false;
  /** The page's attempt and the addresses it was sent, once `unconfirmedAddresses` went out; null if nothing was sent. */
  private sent: { attempt: string; addresses: readonly EarlyChainAddress[] } | null = null;
  private pageEnded = false;
  /** An early notice's slot was taken (its write may still be in flight, or have failed). */
  private windowTaken = false;
  /** The window really got lines: the `early_found` write landed (what `shownInWindow` reports, for the check's lines). */
  private windowLanded = false;
  /** The chains whose lines the window's early notice carried (its verdict names the key's own for these only). */
  private windowChains: readonly EarlyChain[] = [];
  /** Step 2 (D992): the window's early notice carried saved lines (it goes back to the plain wait when they come down). */
  private windowFromSaved = false;
  private windowEnded = false;
  /** Every early notice's write, in slot order (`fillHoles`). */
  private readonly writes: EarlyWrite[] = [];
  /** `confirmed` that waits for the sign-in's success to tell the page (checked again there). */
  private confirmedForPage = false;
  /** D990: lines were offered to the card and not yet taken away. */
  private cardOffered = false;
  /** D990: the card drew the lines it was offered (the window had left). */
  private cardDrew = false;
  /** The check's lines were reported as shown (`shownInWindow`), once. */
  private shownReported = false;
  /** Step 2 (D992): this browser's saved lines while they show (null: none came, or they came down). */
  private saved: readonly EarlyLine[] | null = null;
  private savedSeen = false;
  /** Step 2 (D992): the saved lines ended with the key on the same path: the key's own replace them (`settled`). */
  private savedAtKey = false;
  /** D997: the chains whose whole address the card may offer for copying (both sources agree), and how it is reported. */
  private agreed: ReadonlyMap<EarlyChain, string> | null = null;
  private agreedSeen = false;
  private copyControl: EarlyCopyControl | null = null;
  /**
   * D997: the whole address of each chain whose copy control the card drew, kept past the saved lines' end only to be
   * compared with the key's own in `settled` (the shortened form alone never confirms). Never drawn or sent from here.
   */
  private readonly copyOffered = new Map<EarlyChain, string>();
  /** D990: the window has left: nothing more is written to it, and its last word waits for no verdict. */
  private windowLeft = false;
  private resolveHandled: () => void = () => undefined;
  /** Settles when the window's verdict is decided (its notice written, if any). */
  private readonly handled = new Promise<void>((resolve) => {
    this.resolveHandled = resolve;
  });
  private resolveTooLate: (v: false) => void = () => undefined;
  /** Settles (false) once nothing more may be sent: the key arrived, the outcome came, or the display closed. */
  private readonly tooLate = new Promise<false>((resolve) => {
    this.resolveTooLate = resolve;
  });

  constructor(
    private readonly page: EarlyPagePort | null,
    private readonly timers: Timers,
    /** Sends `loginProgress: wallet_found | wallet_new` (the vault: SDK 0.6.0 and later, this sign-in still current). */
    private readonly stage: (s: EarlyStage) => void = () => undefined,
    /** D990: Journear's card in the partner's page (none: nothing is offered to it). */
    private readonly card: EarlyCardPort | null = null,
  ) {}

  /** D990: the window has left: nothing more is written to it. */
  windowGone(): void {
    this.windowLeft = true;
  }

  /**
   * D990: the card drew the lines it was offered (the window had left). Told to the early part as the window's lines
   * are (`shownInWindow`), once, and only while they may still show (before the key). Step 2 (D992): only the check's
   * own lines are told so; a card that drew saved lines first tells once the check's lines are among them.
   */
  cardDrawn(): void {
    if (!this.cardOffered || !this.open()) return;
    this.cardDrew = true;
    this.reportShown();
  }

  /**
   * D997: the card drew these chains' copy control (the window had left). Told to the early part (`offeredForCopy`)
   * while anything may still show: only chains the display itself offered count.
   */
  cardCopyDrawn(chains: readonly EarlyChain[]): void {
    const agreed = this.agreed;
    if (!agreed || !this.cardOffered || !this.open()) return;
    const offered = chains.filter((c) => agreed.has(c));
    for (const c of offered) this.copyOffered.set(c, agreed.get(c) as string);
    if (offered.length > 0) this.report(() => this.copyControl?.offeredForCopy(offered));
  }

  /**
   * The check's lines are on screen (in the card, or in the window's notice once it landed): the early part is told,
   * once (`shownInWindow`: it counts only a result with lines to show). Never for saved lines alone.
   */
  private reportShown(): void {
    const r = this.result;
    if (this.shownReported || !this.showing || !this.control || r?.kind !== 'found' || r.window.length === 0) return;
    if (!this.cardDrew && !this.windowLanded) return;
    this.shownReported = true;
    this.report(() => this.control?.shownInWindow());
  }

  /** The hooks for the early part (early-signin.ts). Each runs at most once; nothing here throws into it. */
  observer(): EarlyObserver {
    return {
      onResult: (r, control) => this.onResult(r, control),
      onOutcome: (o) => this.onOutcome(o),
      onSavedLines: (lines) => this.onSavedLines(lines),
      onSavedEnd: (how) => this.onSavedEnd(how),
      onAgreed: (addresses, control) => this.onAgreed(addresses, control),
    };
  }

  /**
   * D997: the early part says the saved copy and the on-chain check agree on these chains. Checked again here, fail
   * closed: the saved lines are up, the check's result is the one being shown, and each address is canonical, is
   * exactly the result's window address for its chain, and shortens to exactly the saved line. Anything else offers
   * no copy at all. For the card only: never the window's notice, never the page.
   */
  private onAgreed(addresses: readonly EarlyAddress[], control: EarlyCopyControl): void {
    if (this.agreedSeen) return;
    this.agreedSeen = true;
    const r = this.result;
    const saved = this.saved;
    if (!this.open() || !saved || r?.kind !== 'found') return;
    try {
      const list = mapped(addresses);
      if (!list || list.length === 0) return;
      const shorts = earlyLines(list);
      const ok = list.every(
        (a, k) => r.window.some((w) => w.chain === a.chain && w.address === a.address) && saved.some((l) => l.chain === a.chain && l.short === shorts[k]?.short),
      );
      if (!ok) return;
      this.agreed = new Map(list.map((a) => [a.chain, a.address]));
      this.copyControl = control;
    } catch {
      this.agreed = null;
      return;
    }
    if (this.chainReached) this.draw();
  }

  /**
   * Step 2 (D992): the one rule let this browser's saved lines through. Kept only as shortened forms (checked again
   * here: 1 to 3 known chains in order, each exactly a short form), and only while something may still be shown.
   */
  private onSavedLines(lines: readonly EarlyLine[]): void {
    if (this.savedSeen) return;
    this.savedSeen = true;
    if (!this.open() || !isEarlyLines(lines, 1)) return;
    this.saved = Object.freeze(lines.map((l) => Object.freeze({ chain: l.chain, short: l.short })));
    if (this.chainReached) this.draw();
  }

  /** Step 2 (D992): the saved lines end: with the key (`settled` replaces them with the key's own), or now. */
  private onSavedEnd(how: 'key' | 'gone'): void {
    if (!this.saved) return;
    // D997: no copy is offered once the saved lines end, however they end.
    this.agreed = null;
    if (how === 'key' && this.keySeen && this.key) {
      this.savedAtKey = true;
      return;
    }
    this.saved = null;
    // A window whose early notice had them goes back to the plain wait: one notice cannot be taken back line by line.
    if (this.windowFromSaved) {
      this.windowLanded = false;
      this.endWindow({ t: 'early_discard' });
    }
    // Before the key the card keeps what the check still shows; at the key `settled` decides the card.
    if (this.open()) this.draw();
    else if (!this.keySeen) this.takeFromCard();
  }

  /** The shortened lines both sources give now: the saved copy's and, once shown, the check's (the same text where both have a chain). */
  private lines(): EarlyLine[] {
    const short = new Map<EarlyChain, string>();
    for (const l of this.saved ?? []) short.set(l.chain, l.short);
    const r = this.result;
    if (this.showing && r?.kind === 'found') {
      try {
        for (const l of earlyLines(r.window)) short.set(l.chain, l.short);
      } catch {
        // An address that doesn't shorten shows nothing (shownResult refuses those: never reached).
      }
    }
    return EARLY_CHAINS.filter((c) => short.has(c)).map((c) => ({ chain: c, short: short.get(c) as string }));
  }

  /**
   * Draws what may show now: the card is offered the lines (it draws them once the window has left), and the window,
   * while it stays, gets its one early notice. Never a whole address; nothing once the key arrived or the sign-in ended.
   */
  private draw(): void {
    if (!this.chainReached || !this.open()) return;
    const lines = this.lines();
    if (this.card) {
      if (lines.length > 0) {
        this.cardOffered = true;
        // D997: the whole address for copying, only for a chain both sources give and agree on, while both show.
        const copy: Partial<Record<EarlyChain, string>> = {};
        if (this.agreed && this.saved && this.showing) for (const l of lines) if (this.agreed.has(l.chain)) copy[l.chain] = this.agreed.get(l.chain) as string;
        this.toCard(Object.keys(copy).length > 0 ? { lines, ready: false, copy } : { lines, ready: false });
      } else {
        this.takeFromCard();
      }
    }
    const r = this.showing ? this.result : null;
    if (this.window && !this.windowLeft && !this.windowTaken && (lines.length > 0 || r)) {
      const w = this.window.noticeIfRoom(lines.length > 0 || r?.kind === 'found' ? { t: 'early_found', lines } : { t: 'early_new' }, FOUND_RESERVE);
      if (w) {
        this.windowTaken = true;
        this.windowChains = lines.map((l) => l.chain);
        this.windowFromSaved = this.saved !== null;
        this.writes.push(w);
        // Reported only once the lines are really in the window's slot: a write whose every try failed showed nothing.
        void w.landed.then((ok) => {
          if (!ok || lines.length === 0 || this.windowEnded) return;
          this.windowLanded = true;
          this.reportShown();
        });
      }
    }
    this.reportShown();
  }

  /**
   * The sign-in reached its chain step; `window` is its follow-up channel (null: the window has closed or never had
   * one). With a link attached nothing is ever shown: the display closes (the early part never releases one either).
   */
  atChain(window: EarlyWindow | null, at: { linked: boolean }): void {
    if (this.chainReached || this.closed) return;
    this.chainReached = true;
    if (at.linked) {
      this.closed = true;
      this.resolveTooLate(false);
      return;
    }
    this.window = window;
    // Step 2 (D992): saved lines that came before this step show now; the check's result after them.
    this.draw();
    if (this.result !== undefined) void this.show();
  }

  /** The key arrived (passed its pairing check): its own addresses. From here on nothing new is shown or sent. */
  keyArrived(addresses: { readonly stellar: string; readonly evm: string; readonly near: string }): void {
    if (this.keySeen) return;
    this.keySeen = true;
    this.key = checkedKey(addresses);
    this.resolveTooLate(false);
  }

  /**
   * The early part's `settle` returned `outcome` (null: none, or it threw). A `void` or a refusing mismatch was told
   * already (`onOutcome`); a held one (`confirmed`, a mismatch that doesn't refuse) decides the window now: the key's
   * own lines replace the "still loading" ones. Its page end waits for `onOutcome` at done.
   */
  settled(outcome: EarlyOutcome | null): void {
    const r = this.result;
    const key = this.key;
    const held = outcome !== null && (outcome.kind === 'confirmed' || (outcome.kind === 'mismatch' && !outcome.refuse));
    // The chains whose lines stand at the key: the check's (a held outcome: the line a mismatch showed is replaced) and,
    // step 2 (D992), the saved copy's (the same path, no refusal). Each becomes the key's own shortened line.
    const standing = new Set<EarlyChain>();
    if (held && r?.kind === 'found') for (const a of r.window) standing.add(a.chain);
    if (this.savedAtKey) for (const l of this.saved ?? []) standing.add(l.chain);
    let own: EarlyLine[] = [];
    try {
      if (key) own = earlyLines(EARLY_CHAINS.filter((c) => standing.has(c)).map((chain) => ({ chain, address: key[chain] })));
    } catch {
      own = [];
    }
    // D997: an address the card offered for copying is confirmed only if the key's own WHOLE address is exactly it.
    const confirmed = key ? own.map((l) => l.chain).filter((c) => this.copyOffered.get(c) === key[c]) : [];
    this.copyOffered.clear();
    // D990: the card's lines become the key's own, or go.
    if (this.cardOffered) {
      if (own.length > 0) this.toCard(confirmed.length > 0 ? { lines: own, ready: true, confirmed } : { lines: own, ready: true });
      else this.takeFromCard();
    }
    if (this.windowEnded || !this.windowTaken) {
      this.resolveHandled();
      return;
    }
    // The window: the key's own lines for the chains its notice had; a notice with no line has nothing to confirm.
    const ownInWindow = own.filter((l) => this.windowChains.includes(l.chain));
    if (ownInWindow.length > 0) {
      this.endWindow({ t: 'early_confirmed', lines: ownInWindow });
    } else if (held && r?.kind === 'found' && key && this.windowChains.length === 0) {
      this.windowEnded = true;
    } else if (r?.kind === 'new' && key && outcome?.kind === 'void') {
      // A first sign-in whose key arrived: "Creating your wallet" stays until the last word.
      this.windowEnded = true;
    } else {
      this.endWindow({ t: 'early_discard' });
    }
    this.resolveHandled();
  }

  /** Before the vault's last word to the window: the verdict's notice goes first (decided at the key; capped wait). */
  async beforeLastWord(): Promise<void> {
    if (!this.windowTaken || this.windowEnded) return;
    let timer: unknown = null;
    const late = new Promise<void>((resolve) => {
      timer = this.timers.setTimeout(resolve, EARLY_VERDICT_WAIT_MS);
    });
    await Promise.race([this.handled, late]);
    this.timers.clearTimeout(timer);
    // No verdict in time: the window goes back to the plain wait rather than keep "still loading" lines.
    this.endWindow({ t: 'early_discard' });
  }

  /**
   * The sign-in is over. The page hears `confirmed` only here, only on success after the early part's `confirmed` page
   * end, and only when every address it was sent is exactly the key's and the session's own (`addresses`); otherwise
   * `discard` if it had any. Exactly one End per send; idempotent.
   */
  close(how: 'success' | 'failure', addresses?: { readonly stellar: string; readonly evm: string; readonly near?: string }): void {
    if (this.closed) {
      this.endPage('discard');
      return;
    }
    this.closed = true;
    this.copyOffered.clear();
    this.resolveTooLate(false);
    const ok = how === 'success' && this.confirmedForPage && this.sent !== null && addresses !== undefined && allMatch(this.sent.addresses, addresses);
    this.endPage(ok ? 'confirmed' : 'discard');
  }

  /** Whether anything new may still be shown. */
  private open(): boolean {
    return !this.closed && !this.keySeen && !this.outcomeSeen;
  }

  private onResult(r: EarlyResult, control: EarlySentControl): void {
    if (this.result !== undefined) return;
    // A result after the key (or the outcome, or the end) is too late to show: it is dropped.
    this.result = this.open() ? shownResult(r) : null;
    this.control = control;
    if (this.chainReached) void this.show();
  }

  private async show(): Promise<void> {
    const r = this.result;
    if (this.showing || !r || !this.open()) return;
    this.showing = true;
    this.report(() => this.stage(r.kind === 'found' ? 'wallet_found' : 'wallet_new'));
    // D990: the card gets the shortened lines (never a whole address) and draws them once the window has left; the
    // window, while it stays, its one early notice (shortened lines only). Step 2 (D992): merged with the saved lines.
    this.draw();
    // The page: only `sendableAddresses`, only with every page layer on, only while nothing has made them late. A slow
    // read of the app's setting loses to the key, the outcome and the end: it never holds anything back.
    if (r.kind !== 'found' || r.page.length === 0 || !this.page) return;
    const allowed = await Promise.race([this.page.allowed().catch(() => false), this.tooLate]);
    if (allowed !== true || !this.open() || !this.control) return;
    const addresses: UnconfirmedPortAddresses = {};
    for (const a of r.page) addresses[a.chain] = a.address;
    // Reported first, in the same synchronous block: an unreported send is impossible (a report that throws sends
    // nothing). The early part ignores a report after its settle; nothing is sent after the key here (keyArrived comes
    // before settle), so the two agree.
    try {
      this.control.sentToPage(r.page.map((a) => a.chain));
    } catch {
      return;
    }
    this.sent = { attempt: r.attempt, addresses: r.page };
    this.page.send(r.attempt, addresses);
  }

  private onOutcome(o: EarlyOutcome): void {
    if (this.outcomeSeen) return;
    this.outcomeSeen = true;
    this.resolveTooLate(false);
    const r = this.result;
    if (o?.kind === 'confirmed' || (o?.kind === 'mismatch' && !o.refuse)) {
      // Told at done. The page's `confirmed` is the display's own check too: what it sent equals the key's own.
      if (o.pageEnd === 'confirmed' && this.sent !== null && this.key !== null && allMatch(this.sent.addresses, this.key)) this.confirmedForPage = true;
      else this.endPage('discard');
      return;
    }
    // A refusing mismatch, a `void` (a moved path, a check still running, a first sign-in, any exit), or anything else:
    // the page discards now. The window goes back to the plain wait at once, except a first sign-in whose key arrived
    // ("Creating your wallet" stays until the last word). A refusal too: its `stop` can be seconds away (the reports,
    // the revocation), and lines from a record known to be wrong must not stay on screen until then.
    this.endPage('discard');
    // Step 2 (D992): saved lines never outlive such an end either (the early part ends them first; held here too).
    this.saved = null;
    this.savedAtKey = false;
    this.agreed = null;
    this.copyOffered.clear();
    this.takeFromCard();
    if (r?.kind === 'new' && this.key && o?.kind === 'void') this.windowEnded = true;
    else this.endWindow({ t: 'early_discard' });
    this.resolveHandled();
  }

  private toCard(u: { lines: readonly EarlyLine[]; ready: boolean; copy?: Readonly<Partial<Record<EarlyChain, string>>>; confirmed?: readonly EarlyChain[] }): void {
    this.report(() => this.card?.lines(u));
  }

  /** D990: the card's lines go (back to words only). */
  private takeFromCard(): void {
    if (!this.cardOffered) return;
    this.cardOffered = false;
    this.cardDrew = false;
    this.report(() => this.card?.lines(null));
  }

  private report(fn: () => void): void {
    try {
      fn();
    } catch {
      // Not the display's problem: it goes on.
    }
  }

  private endWindow(n: FollowNotice): void {
    if (!this.windowTaken || this.windowEnded) return;
    this.windowEnded = true;
    if (this.windowLeft) return;
    const w = this.window?.noticeIfRoom(n, n.t === 'early_confirmed' ? VERDICT_RESERVE : 1);
    if (w) this.writes.push(w);
  }

  /**
   * D982 piece 8: the window reads its notices strictly in slot order, and outside the early wait it never reads past
   * an empty slot (instant sign-in off reads exactly as before). So an early notice whose every try failed would hide
   * everything after it: the `done` banners (the user's security notices) or the `stop`. Before the follow-up channel
   * closes, each early write that didn't land within EARLY_HOLE_WAIT_MS has its slot written again with
   * `early_discard` (back to the plain wait; a slot an earlier try did fill answers 409, which counts as filled). The
   * last word is written meanwhile, in its own later slot: the window reaches it once the hole is filled. Never
   * rejects; bounded (two phases of EARLY_HOLE_WAIT_MS).
   */
  async fillHoles(): Promise<void> {
    await fillWriteHoles(this.writes, this.timers);
  }

  private endPage(outcome: 'confirmed' | 'discard'): void {
    if (!this.sent || this.pageEnded) return;
    this.pageEnded = true;
    this.page?.end(this.sent.attempt, outcome);
  }
}
