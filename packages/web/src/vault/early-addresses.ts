// Early addresses: what the sign-in window and an opted-in partner page are shown of a wallet before its key arrives.
//
// THE SEAM. The vault's early check (built on its own: the fingerprint lookup, the two-provider reads, the one rule,
// the comparison when the key arrives, the confirm, withdraw and discard calls) is an `EarlyAddressSource`, made for
// each sign-in by an `EarlySourceFactory` from the sign-in's milestones. This file is the other side: it shows what the
// source yields, and only that.
//
// - The window (Journear's own sign-in window, through the follow-up channel) is sent only the shortened forms
//   (core `earlyLines`), never a whole address: `early_found` / `early_new`, then `early_confirmed` (the key's own
//   addresses, shortened) or `early_discard`. It does not depend on the page's opt-in.
// - The page gets `unconfirmedAddresses` only when every page layer is on (`EarlyPage.allowed`: the SDK asked on this
//   port, the SDK is new enough, and GET /v1/app said `earlyAddresses: true` within the last 10 s), and then exactly
//   one `unconfirmedAddressesEnd` for it: `confirmed` only at the sign-in's success, just before `loginProgress:
//   done`, and only when every address sent is exactly the session's own; `discard` for anything else, at once.
// - Nothing new goes to the window or the page once the key has arrived or the verdict has settled.
//
// Nothing here stores an address (memory only, for one sign-in). Whether a record may be shown is the source's job;
// whether what was shown was right is the key's: the display compares the key's own addresses itself and never takes
// the source's `confirmed` on its word.
import { EARLY_CHAINS, type EarlyChain, type FollowNotice, type UnconfirmedPortAddresses, earlyLines, isCanonicalAddress, toHex } from '@hana-id/core';
import type { Timers } from './runtime.ts';

/**
 * One chain's address as the early check yields it: the full canonical form (Stellar `G…`, EVM EIP-55, NEAR 64 hex),
 * verified against the wallet's on-chain fingerprint on both NEAR providers, from a record that a different, later
 * sign-in's key already confirmed. NOT confirmed by this sign-in's key yet.
 */
export interface EarlyChainAddress {
  readonly chain: EarlyChain;
  readonly address: string;
}

/**
 * The early check's result, yielded only once the one rule lets it through (the sign-in reached its chain step with no
 * link attached, on the path the check looked at): `found` with the addresses that may be shown (0 to 3, distinct
 * chains: none when no record may be shown yet, which still says "Loading your wallet"), or `new` (a first sign-in).
 */
export type EarlyResult = { readonly kind: 'found'; readonly addresses: readonly EarlyChainAddress[] } | { readonly kind: 'new' };

/**
 * What the key said, for the chains of a `found` result:
 * - `confirmed`: the key derived exactly these addresses (`addresses`: the key's own, the same chains);
 * - `mismatch`: the key derived another address for at least one chain (`addresses`: the key's own, the same chains);
 * - `discard`: anything else that makes the result void (the path moved, a failed pairing check, a timeout, a cancel).
 */
export type EarlyVerdict =
  | { readonly outcome: 'confirmed'; readonly addresses: readonly EarlyChainAddress[] }
  | { readonly outcome: 'mismatch'; readonly addresses: readonly EarlyChainAddress[] }
  | { readonly outcome: 'discard' };

/** Where the display put a result: decides what a mismatch does, and what its staff alert says. */
export interface EarlyShown {
  /** The page received the addresses (`unconfirmedAddresses`). */
  readonly sentToPage: boolean;
  /** The sign-in window was sent their shortened lines (or "Creating your wallet"). */
  readonly shownInWindow: boolean;
}

/**
 * One sign-in's early check, as the display reads it.
 * - `result` settles once, with the result the one rule let through, or null (nothing early this sign-in: B off, no
 *   record, a check that failed or came too late, a link attached, another path). Never rejects.
 * - `verdict` settles once, after a non-null result, when the key has arrived and been compared, and before the sign-in
 *   sends its last word to the window or returns. It may never settle when the sign-in fails before the key arrives
 *   (the display then ends on its own). Never rejects.
 * - `shown` is called once by the display after a non-null result, when it knows where the result went. Until it is
 *   called, a source must treat a mismatch as sent to the page (the stricter path).
 */
export interface EarlyAddressSource {
  readonly result: Promise<EarlyResult | null>;
  readonly verdict: Promise<EarlyVerdict>;
  shown(where: EarlyShown): void;
}

/** The sign-in's milestones, for a source: each settles at most once, and not at all when the sign-in ends before. */
export interface EarlySigninMilestones {
  /** The sign-in reached its chain step: the path it chose, and whether a link is attached (then nothing is shown). */
  readonly chain: Promise<{ path: string; linked: boolean }>;
  /** The key arrived and passed its pairing check: the path it is for, and its own addresses. */
  readonly key: Promise<{ path: string; addresses: { stellar: string; evm: string; near: string } }>;
}

/** Makes one sign-in's source. The vault has none unless one is given (VaultOptions.earlySource): nothing is shown. */
export type EarlySourceFactory = (signin: EarlySigninMilestones) => EarlyAddressSource;

/** The page's side, as the vault gives it. */
export interface EarlyPage {
  /** Whether every page layer is on right now (the port asked, the SDK is new enough, the app's setting is fresh and on). False on any doubt; never rejects. */
  allowed(): Promise<boolean>;
  send(attempt: string, addresses: UnconfirmedPortAddresses): void;
  end(attempt: string, outcome: 'confirmed' | 'discard'): void;
}

/** The window's side: the login's follow-up channel. */
export interface EarlyWindow {
  /** Writes `n` in the next notice slot, if `reserve` notice slots (this one included) are still free; else nothing. */
  noticeIfRoom(n: FollowNotice, reserve: number): boolean;
}

/**
 * The notice slots kept free after `early_found`: the verdict's notice, then the vault's last word and the one notice a
 * banner's action may still need (the afterword). `early_confirmed` keeps the last two.
 */
const FOUND_RESERVE = 4;
const VERDICT_RESERVE = 3;
/** How long the sign-in's last word waits for the verdict's window notice (by contract it is already there). */
export const EARLY_VERDICT_WAIT_MS = 2_000;

const newAttempt = (): string => toHex(crypto.getRandomValues(new Uint8Array(16)));

/** A result whose addresses are canonical, of distinct chains, in the fixed order; null for anything else. */
function checkedResult(r: unknown): EarlyResult | null {
  if (typeof r !== 'object' || r === null) return null;
  const v = r as { kind?: unknown; addresses?: unknown };
  if (v.kind === 'new') return { kind: 'new' };
  if (v.kind !== 'found' || !Array.isArray(v.addresses) || v.addresses.length > EARLY_CHAINS.length) return null;
  const out: EarlyChainAddress[] = [];
  for (const a of v.addresses as unknown[]) {
    const x = a as { chain?: unknown; address?: unknown } | null;
    if (!x || typeof x.chain !== 'string' || !(EARLY_CHAINS as readonly string[]).includes(x.chain)) return null;
    const chain = x.chain as EarlyChain;
    if (!isCanonicalAddress(chain, x.address) || out.some((o) => o.chain === chain)) return null;
    out.push({ chain, address: x.address });
  }
  out.sort((a, b) => EARLY_CHAINS.indexOf(a.chain) - EARLY_CHAINS.indexOf(b.chain));
  return { kind: 'found', addresses: out };
}

/** The key's own addresses (the vault's derivation), checked: canonical for every chain; null for anything else. */
function checkedKey(k: unknown): Readonly<Record<EarlyChain, string>> | null {
  const v = (k as { addresses?: unknown } | null)?.addresses as Record<string, unknown> | null | undefined;
  if (typeof v !== 'object' || v === null) return null;
  const out = {} as Record<EarlyChain, string>;
  for (const chain of EARLY_CHAINS) {
    const a = v[chain];
    if (!isCanonicalAddress(chain, a)) return null;
    out[chain] = a;
  }
  return out;
}

/** Whether every address in `shown` is exactly the key's own address for its chain. */
const allMatch = (shown: readonly EarlyChainAddress[], key: Readonly<Partial<Record<EarlyChain, string>>>): boolean => shown.every((a) => key[a.chain] === a.address);

/**
 * One sign-in's display of its early result. The vault calls `atChain` when the sign-in reaches its chain step,
 * `beforeLastWord` before the window's last word, and `close` when the sign-in is over (success, with the session's
 * own addresses, just before `loginProgress: done`; failure before its error is answered).
 *
 * The display never takes the source's word for a match: it holds the key's own addresses (the sign-in's `key`
 * milestone) and compares them itself, both when the verdict comes and again at `close('success', addresses)`. Nothing
 * new is shown once the key has arrived or the verdict has settled.
 */
export class EarlyDisplay {
  /** The source's result, checked (undefined until it settles; null when there is nothing to show). */
  private result: EarlyResult | null | undefined;
  private window: EarlyWindow | null = null;
  private chainReached = false;
  private showing = false;
  private closed = false;
  /** The key's own addresses, from the sign-in's milestone (null until it arrives, or when malformed). */
  private key: Readonly<Record<EarlyChain, string>> | null = null;
  private keySeen = false;
  private verdictSeen = false;
  /** The page's attempt and the addresses it was sent, once `unconfirmedAddresses` went out; null if nothing was sent. */
  private sent: { attempt: string; addresses: readonly EarlyChainAddress[] } | null = null;
  private pageEnded = false;
  private windowShown = false;
  private windowEnded = false;
  /** `confirmed` that waits for the sign-in's success to tell the page (checked again there). */
  private confirmedForPage = false;
  private resolveHandled: () => void = () => undefined;
  /** Settles when the verdict has been handled (its window notice written, its page End sent if due). */
  private readonly handled = new Promise<void>((resolve) => {
    this.resolveHandled = resolve;
  });
  private resolveTooLate: (v: false) => void = () => undefined;
  /** Settles (false) once nothing more may be sent: the key arrived, the verdict settled, or the display closed. */
  private readonly tooLate = new Promise<false>((resolve) => {
    this.resolveTooLate = resolve;
  });

  constructor(
    private readonly source: EarlyAddressSource,
    milestones: EarlySigninMilestones,
    private readonly page: EarlyPage | null,
    private readonly timers: Timers,
  ) {
    // The key first: a verdict that settles in the same turn finds it already held.
    milestones.key.then(
      (k) => this.onKey(k),
      () => this.onKey(null),
    );
    source.result.then(
      (r) => this.onResult(r),
      () => this.onResult(null),
    );
    source.verdict.then(
      (v) => this.onVerdict(v),
      () => this.onVerdict({ outcome: 'discard' }),
    );
  }

  /**
   * The sign-in reached its chain step; `window` is its follow-up channel (null: the window has closed or never had
   * one). With a link attached nothing is ever shown: the display closes.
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
    if (this.result !== undefined) void this.show();
  }

  /** Before the vault's last word to the window: the verdict's notice goes first (it is due by now; capped wait). */
  async beforeLastWord(): Promise<void> {
    if (!this.windowShown || this.windowEnded) return;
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
   * The sign-in is over. The page hears `confirmed` only here, only on success after a `confirmed` verdict, and only
   * when every address it was sent is exactly the session's own (`addresses`); otherwise `discard` if it had any.
   * Exactly one End per send; idempotent.
   */
  close(how: 'success' | 'failure', addresses?: { readonly stellar: string; readonly evm: string; readonly near?: string }): void {
    if (this.closed) return;
    this.closed = true;
    this.resolveTooLate(false);
    const ok = how === 'success' && this.confirmedForPage && this.sent !== null && addresses !== undefined && allMatch(this.sent.addresses, addresses);
    this.endPage(ok ? 'confirmed' : 'discard');
  }

  private onKey(k: unknown): void {
    if (this.keySeen) return;
    this.keySeen = true;
    this.key = checkedKey(k);
    this.resolveTooLate(false);
  }

  private onResult(r: EarlyResult | null): void {
    if (this.result !== undefined) return;
    // A result after the key (or the verdict, or the end) is too late to show: it is dropped.
    this.result = this.keySeen || this.verdictSeen || this.closed ? null : checkedResult(r);
    if (this.chainReached) void this.show();
  }

  /** Whether anything new may still be shown. */
  private open(): boolean {
    return !this.closed && !this.keySeen && !this.verdictSeen;
  }

  private async show(): Promise<void> {
    const r = this.result;
    if (this.showing || !r || !this.open()) return;
    this.showing = true;
    const lines = r.kind === 'found' ? earlyLines(r.addresses) : null;
    // The window: shortened lines only.
    if (this.window) this.windowShown = this.window.noticeIfRoom(r.kind === 'found' ? { t: 'early_found', lines: lines ?? [] } : { t: 'early_new' }, FOUND_RESERVE);
    // The page: only addresses, only with every page layer on, only while nothing has made them late. A slow read of
    // the app's setting loses to the key, the verdict and the end: it never holds the page's End or the window back.
    let sentToPage = false;
    if (r.kind === 'found' && r.addresses.length > 0 && this.page) {
      const allowed = await Promise.race([this.page.allowed().catch(() => false), this.tooLate]);
      if (allowed === true && this.open()) {
        const addresses: UnconfirmedPortAddresses = {};
        for (const a of r.addresses) addresses[a.chain] = a.address;
        const attempt = newAttempt();
        this.sent = { attempt, addresses: r.addresses };
        this.page.send(attempt, addresses);
        sentToPage = true;
      }
    }
    try {
      this.source.shown({ sentToPage, shownInWindow: this.windowShown });
    } catch {
      // The source's own problem: the display goes on.
    }
  }

  private onVerdict(v: EarlyVerdict): void {
    if (this.verdictSeen) return;
    this.verdictSeen = true;
    this.resolveTooLate(false);
    const r = this.result;
    const outcome = v?.outcome;
    const key = this.key;
    if (!r) {
      // Nothing was shown: nothing to end.
    } else if (r.kind === 'new') {
      // A first sign-in whose key arrived: "Creating your wallet" stays until the last word.
      if (outcome === 'confirmed' && key) this.windowEnded = true;
      else this.endWindow({ t: 'early_discard' });
    } else if ((outcome === 'confirmed' || outcome === 'mismatch') && key) {
      // The display's own comparison, with the key's own addresses: the source's label alone never confirms.
      const pageOk = outcome === 'confirmed' && this.sent !== null && allMatch(this.sent.addresses, key);
      if (pageOk || this.sent === null) {
        // The key's own addresses, shortened: the "still loading" mark goes (a "Loading your wallet" with no lines has
        // nothing to change). When nothing reached the page the sign-in goes on whatever the record said, and the
        // window shows the key's own addresses. The page hears `confirmed` only at the sign-in's success.
        const own = r.addresses.map((a) => ({ chain: a.chain, address: key[a.chain] }));
        if (own.length > 0) this.endWindow({ t: 'early_confirmed', lines: earlyLines(own) });
        else this.windowEnded = true;
        this.confirmedForPage = pageOk;
      } else {
        // The page had addresses the key didn't give (whatever the label said): void at once.
        this.endPage('discard');
        this.endWindow({ t: 'early_discard' });
      }
    } else {
      // A discard, a verdict without the key, or one that doesn't fit the result: void at once.
      this.endPage('discard');
      this.endWindow({ t: 'early_discard' });
    }
    this.resolveHandled();
  }

  private endWindow(n: FollowNotice): void {
    if (!this.windowShown || this.windowEnded) return;
    this.windowEnded = true;
    this.window?.noticeIfRoom(n, n.t === 'early_confirmed' ? VERDICT_RESERVE : 1);
  }

  private endPage(outcome: 'confirmed' | 'discard'): void {
    if (!this.sent || this.pageEnded) return;
    this.pageEnded = true;
    this.page?.end(this.sent.attempt, outcome);
  }
}

/** The milestones and the hooks that settle them, for the sign-in flow. */
export function earlyMilestones(): EarlySigninMilestones & {
  reachChain(v: { path: string; linked: boolean }): void;
  keyArrived(v: { path: string; addresses: { stellar: string; evm: string; near: string } }): void;
} {
  let reachChain: (v: { path: string; linked: boolean }) => void = () => undefined;
  let keyArrived: (v: { path: string; addresses: { stellar: string; evm: string; near: string } }) => void = () => undefined;
  const chain = new Promise<{ path: string; linked: boolean }>((resolve) => {
    reachChain = resolve;
  });
  const key = new Promise<{ path: string; addresses: { stellar: string; evm: string; near: string } }>((resolve) => {
    keyArrived = resolve;
  });
  return { chain, key, reachChain, keyArrived };
}
