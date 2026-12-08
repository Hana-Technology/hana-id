// Instant sign-in, the vault's part with no display (D982 piece 4a; docs/instant-signin-spec.md "Flows", "One rule for
// showing anything", "When the key arrives", "A mismatch under B", "Only records a key has confirmed"). One instance per
// full sign-in, driven by PendingLogin (login.ts) at three moments:
//
//   start     the ID token passed its local check: the early check (early-check.ts) starts beside the sign-in, with the
//             signed lookup; nothing waits for it.
//   atChain   the real sign-in reached its `chain` step: THE ONE RULE. The check's result is let through only if no link
//             is attached, the identity is still the token's, and the sign-in's path equals the check's; otherwise it is
//             dropped, silently. A result that arrives later is let through then, until the key arrives.
//   settle    the key arrived and passed its pairing check: if the final path is the one let through (no move), each
//             checked chain is compared with the key's own address: all equal → `confirmed`, and a confirm is sent for
//             the chains whose record was only `on_chain` (a different, later sign-in confirming it: decision 11; never
//             after an unlock, since only a full sign-in has this object); any different → `mismatch`: the chain's
//             record is withdrawn, naming the key's address, this page runs no early check again, and this browser
//             marks the chain.
//   fail      the sign-in ended without a key.
//
// What a caller is handed (piece 4b's display, through `EarlyObserver`) is an `EarlyResult`: frozen `EarlyAddress`
// objects, never strings, marked as not verified by the key, so nothing in the vault can pass one where an address to
// sign from, deposit to or record is expected. 4b tells this object what it showed (`EarlySentControl`): that decides
// whether a mismatch must end the sign-in (`refuse`) and whether an "early addresses discarded" report is sent.
//
// It never slows or fails a sign-in: nothing here is awaited by the sign-in except `settle`, which only reads state; every
// request runs in the background (a mismatch after addresses reached a page returns a promise, bounded, for 4b to
// await); every failure is swallowed. Off entirely (no object, no request) unless GET /v1/app said `earlyAddresses: true`
// (login.ts). Performance marks (`hana-early:*`) time each moment, with no address or identity in them.
//
// SECURITY: no key, salt, token, path or address is logged or put in a mark; requests carry only what the API's routes
// take (early-wire.ts). Address impact: none (nothing here is a derivation input).
import { type Bytes, type IdentityRef, randomBytes, sha256, toHex, utf8 } from '@hana-id/core';
import {
  EARLY_DISCARD_REASONS,
  FINGERPRINT_CHAINS,
  type FingerprintChain,
  type FingerprintMessageContext,
  earlyAddressesDiscardedMessage,
  isCanonicalFingerprintAddress,
  walletConfirmMessage,
  walletLookupMessage,
  walletWithdrawMessage,
} from '@hana-id/core/wallet-fingerprint';
import type { IndependentViews } from '../path-check.ts';
import { type EarlyCheckResult, type VerifiedChain, runEarlyCheck } from './early-check.ts';
import { type EarlyLookupAnswer, type EarlyRecordState, isReportedAnswer, parseConfirmAnswer, parseLookupAnswer } from './early-wire.ts';
import type { EarlyApi } from './api.ts';
import { type Timers, realTimers } from './runtime.ts';

/** How long a mismatch's reports may hold a sign-in when a page had the addresses (the spec's "3 seconds, to tune"). */
export const EARLY_REPORT_WAIT_MS = 3_000;
/** A background request's limit (a confirm, a withdrawal or a report nobody waits for). */
export const EARLY_BACKGROUND_TIMEOUT_MS = 15_000;
/** How long a read of this browser's marks may take before the chain counts as marked (never shown). */
export const EARLY_MARK_READ_MS = 1_000;

// ---- what piece 4b consumes ----

/**
 * One chain's early address: checked against the chain on two providers, NOT verified by the key. Frozen. Not a
 * string: it can't be passed where an address is expected; `toString()` and `toJSON()` carry no address.
 */
export interface EarlyAddress {
  readonly chain: FingerprintChain;
  readonly verifiedByKey: false;
  /** `confirmed`: a later, different sign-in's key derived it before; `on_chain`: written, never yet confirmed. */
  readonly recordState: EarlyRecordState;
  /**
   * False when this browser marked the chain after a mismatch, or the env's member pin rule (decision 16) is on and this
   * browser's pin doesn't name the member's root. A chain that isn't displayable is never shown or sent.
   */
  readonly displayable: boolean;
  /**
   * The full address the check passed. For piece 4b's partner-page event and shortened window lines ONLY; never a
   * signing, sending, deposit or record address inside the vault.
   */
  readonly unverifiedAddress: string;
  toString(): string;
  toJSON(): { chain: FingerprintChain; verifiedByKey: false; recordState: EarlyRecordState };
}

export type EarlyResult =
  /** A first-ever sign-in to this scope ("Creating your wallet"). */
  | { readonly kind: 'new'; readonly attempt: string; readonly page: boolean }
  /** A returning wallet ("Loading your wallet"), with every chain that passed, in the fixed order. */
  | { readonly kind: 'found'; readonly attempt: string; readonly page: boolean; readonly addresses: readonly EarlyAddress[] };
// `page`: the app's own setting is on too (`earlyAddresses`), so confirmed addresses may go to the partner's page.
// Without it (the env's switch only, D988 point 1) the result is for the sign-in window's lines only.

/** What 4b reports it did with a result (both only before the key arrives; later calls are ignored). */
export interface EarlySentControl {
  /** These chains' addresses were sent to the partner's page (`unconfirmedAddresses`); only `sendableAddresses` count. */
  sentToPage(chains: readonly FingerprintChain[]): void;
  /** Journear's sign-in window showed shortened lines (only `windowAddresses` count). */
  shownInWindow(): void;
}

export type EarlyOutcome =
  /** Every checked chain equals the key's own address. */
  | { readonly kind: 'confirmed'; readonly attempt: string; readonly chains: readonly FingerprintChain[] }
  /**
   * A checked chain differs from the key's own address on the same path. `refuse`: a page had the addresses, so the
   * caller (4b) must await `reported` (bounded by EARLY_REPORT_WAIT_MS), revoke the session and end the sign-in with
   * `wallet_check_failed` (decision 15); otherwise the sign-in finishes as today and the reports go in the background.
   */
  | { readonly kind: 'mismatch'; readonly attempt: string; readonly chains: readonly FingerprintChain[]; readonly refuse: boolean; readonly reported: Promise<void> }
  /** Nothing to compare: no result, not let through, a moved path, a first-ever sign-in, a check still running. */
  | { readonly kind: 'void'; readonly attempt: string };

/** Piece 4b's hooks. Each is called at most once per sign-in; a hook that throws is ignored. */
export interface EarlyObserver {
  /** The one rule let a result through (after `loginProgress: chain`). */
  onResult?(result: EarlyResult, sent: EarlySentControl): void;
  /** After `onResult` only: the key arrived, or the sign-in ended without it (`void`). */
  onOutcome?(outcome: EarlyOutcome): void;
}

/** Only these may be shown in the sign-in window's shortened lines (decision 11, D988 calls 1 and 3, decision 16). */
export const windowAddresses = (r: EarlyResult): readonly EarlyAddress[] => (r.kind === 'found' ? r.addresses.filter((a) => a.displayable && a.recordState === 'confirmed') : []);

/** Only these may reach the partner's page: the window's, and only when the app's own setting is on (D988 point 1). */
export const sendableAddresses = (r: EarlyResult): readonly EarlyAddress[] => (r.page ? windowAddresses(r) : []);

// ---- this page's state ----

/** This browser's marks (spec "A mismatch", step 3): per wallet and chain, never show anything early again. */
export interface EarlyMarkStore {
  has(key: string): Promise<boolean>;
  add(key: string): Promise<void>;
}

/**
 * One vault page's state for instant sign-in: after a mismatch no early check runs again on it until it is reloaded
 * (spec "A mismatch", step 2), and the marks this browser keeps (step 3). A mark's key is a hash of the wallet's path
 * and the chain, never the path itself.
 */
export class EarlyPage {
  stopped = false;
  private readonly memory = new Set<string>();

  constructor(
    private readonly store: EarlyMarkStore | null = null,
    private readonly timers: Timers = realTimers,
  ) {}

  static keyOf(path: string, chain: FingerprintChain): string {
    return `${toHex(sha256(utf8(path)))}|${chain}`;
  }

  /** True when marked, or when the store doesn't answer within EARLY_MARK_READ_MS (counted as marked). */
  async marked(path: string, chain: FingerprintChain): Promise<boolean> {
    const key = EarlyPage.keyOf(path, chain);
    if (this.memory.has(key)) return true;
    if (!this.store) return false;
    const store = this.store;
    return new Promise<boolean>((resolve) => {
      const timer = this.timers.setTimeout(() => resolve(true), EARLY_MARK_READ_MS);
      store.has(key).then(
        (v) => {
          this.timers.clearTimeout(timer);
          resolve(v);
        },
        () => {
          this.timers.clearTimeout(timer);
          resolve(true);
        },
      );
    });
  }

  mark(path: string, chain: FingerprintChain): void {
    const key = EarlyPage.keyOf(path, chain);
    this.memory.add(key);
    void this.store?.add(key).catch(() => undefined);
  }
}

// ---- one sign-in ----

export interface EarlyStartInput {
  /** The API's ENV_NAME (the env's manifest name), the pinned signer, the app's id and scope: every message's start. */
  envName: string;
  signer: string;
  appId: string;
  scopeId: string;
  /** The locally checked token's identity, and that token exactly as the sign-in sends it. */
  self: IdentityRef;
  token: string;
  /** This sign-in's session parameters (`salt` is copied here). */
  session: { publicKey: Uint8Array; expiresAtMs: number; salt: Uint8Array; maxUses: number };
  /** The session key's Ed25519 signature (its non-extractable private key). */
  sign(message: Bytes): Promise<Uint8Array>;
  /** The server-corrected clock (every message's `issuedAtMs`). */
  now(): number;
  /** The env's two providers, each alone, shared with D980's reads (early-check.ts `sharedViews`); null with no second. */
  views: IndependentViews | null;
  /** D263's pin for `self` (the root's identity key, hex), null, or 'unknown'. */
  pinnedRoot(): Promise<string | null | 'unknown'>;
  /** The sign-in's signal: its end stops the check. */
  signal: AbortSignal;
  /** The app's own setting is on (`earlyAddresses`): addresses may go to the partner's page. Off: window lines only. */
  page: boolean;
}

export interface EarlyDeps {
  api: EarlyApi;
  page: EarlyPage;
  observer?: EarlyObserver;
  /** Runs `fn` soon, off the sign-in's path (the vault's timers, 0 ms). */
  defer(fn: () => void): void;
  /** Real-time timers for limits (the check's time box, a request's limit). */
  timers?: Timers;
  /** A performance mark (default `performance.mark`); never given an address. */
  mark?(name: string): void;
}

/** The marks this module sets, in order: for measuring when an early result could show (piece 8). */
export const EARLY_MARKS = Object.freeze({ start: 'hana-early:start', checked: 'hana-early:checked', released: 'hana-early:released', settled: 'hana-early:settled' });

const defaultMark = (name: string): void => {
  try {
    globalThis.performance?.mark?.(name);
  } catch {
    // A page without the User Timing API: no mark.
  }
};

/**
 * Why a sign-in that had sent addresses ended without `confirmed`, in core's closed list (EARLY_DISCARD_REASONS), or
 * null for the user's own action, which raises no staff alert (the spec's "The event": "every exit other than
 * `confirmed` or the user cancelling raises a staff alert"). The user's own action: `login_cancelled` (a cancel, the
 * sign-in window closed, a newer sign-in, a logout here or in another tab, declining the email step) and
 * `popup_blocked` (a cancel of a blocked window). The page is told to discard in every case (the `void` outcome).
 */
export function discardReasonOf(e: unknown): string | null {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  const data = typeof e === 'object' && e !== null ? (e as { data?: unknown }).data : undefined;
  const reason = typeof data === 'object' && data !== null ? (data as { reason?: unknown }).reason : undefined;
  if (code === 'login_cancelled' || code === 'popup_blocked') return null;
  if (code === 'pairing_failed') return 'pairing_failed';
  if (reason === 'identity_unchecked') return 'identity_unchecked';
  if (code === 'login_timeout') return 'timeout';
  return 'other';
}

function frozenAddress(v: VerifiedChain, displayable: boolean): EarlyAddress {
  const json = Object.freeze({ chain: v.chain, verifiedByKey: false as const, recordState: v.state });
  return Object.freeze({
    chain: v.chain,
    verifiedByKey: false as const,
    recordState: v.state,
    displayable,
    unverifiedAddress: v.address,
    toString: () => '[early address, not verified]',
    toJSON: () => json,
  });
}

/** Starts the early part of one sign-in, or null when this page stopped after a mismatch. */
export function startEarlySignin(i: EarlyStartInput, deps: EarlyDeps): EarlySignin | null {
  if (deps.page.stopped) return null;
  return new EarlySignin(i, deps);
}

type Gate = { at: 'before_chain' } | { at: 'closed' } | { at: 'open'; path: string } | { at: 'released'; path: string; result: EarlyResult; check: Extract<EarlyCheckResult, { kind: 'found' | 'new' }> };

export class EarlySignin {
  /** 16 random bytes in hex, new for each sign-in (the spec's `attempt`). */
  readonly attempt = toHex(randomBytes(16));
  private checked: EarlyCheckResult | null = null;
  private gate: Gate = { at: 'before_chain' };
  private ended = false;
  private sentChains: FingerprintChain[] = [];
  private windowShown = false;
  private readonly ctx: Omit<FingerprintMessageContext, 'issuedAtMs'>;
  private readonly mark: (name: string) => void;
  private readonly timers: Timers;
  /** Settles when the check has (tests). */
  readonly check: Promise<EarlyCheckResult>;

  constructor(
    private readonly i: EarlyStartInput,
    private readonly deps: EarlyDeps,
  ) {
    this.mark = deps.mark ?? defaultMark;
    this.timers = deps.timers ?? realTimers;
    this.ctx = { env: i.envName, signer: i.signer, appId: i.appId, scopeId: i.scopeId, sessionPublicKey: Uint8Array.from(i.session.publicKey) };
    this.mark(EARLY_MARKS.start);
    const session = { publicKey: Array.from(i.session.publicKey), expiresAtMs: i.session.expiresAtMs, salt: Array.from(i.session.salt), maxUses: i.session.maxUses };
    this.check = runEarlyCheck({
      scopeId: i.scopeId,
      signer: i.signer,
      self: i.self,
      views: i.views,
      lookup: (signal) => this.lookup(session, signal),
      pinnedRoot: () => i.pinnedRoot(),
      timers: this.timers,
      signal: i.signal,
    })
      .catch((): EarlyCheckResult => ({ kind: 'none', why: 'timeout' }))
      .then((r) => {
        this.checked = r;
        this.mark(EARLY_MARKS.checked);
        return r;
      });
  }

  private async lookup(session: { publicKey: number[]; expiresAtMs: number; salt: number[]; maxUses: number }, signal: AbortSignal): Promise<EarlyLookupAnswer | null> {
    try {
      const issuedAtMs = Math.floor(this.i.now());
      const signature = await this.i.sign(walletLookupMessage({ ...this.ctx, issuedAtMs }, this.i.token));
      const body = { jwt: this.i.token, sessionPublicKey: session.publicKey, expiresAtMs: session.expiresAtMs, salt: session.salt, keyIndex: 0 as const, maxUses: session.maxUses, issuedAtMs, signature: Array.from(signature) };
      return parseLookupAnswer(await this.deps.api.earlyLookup(body, signal));
    } catch {
      return null;
    }
  }

  /** The one rule (see the header), at the sign-in's `chain` step. Never throws, never waits. */
  atChain(o: { path: string; linked: boolean; sameIdentity: boolean }): void {
    if (this.ended || this.gate.at !== 'before_chain') return;
    if (o.linked || !o.sameIdentity) {
      this.gate = { at: 'closed' };
      return;
    }
    this.gate = { at: 'open', path: o.path };
    void this.check.then((r) => this.release(r, o.path)).catch(() => undefined);
  }

  private async release(r: EarlyCheckResult, path: string): Promise<void> {
    if (this.ended || this.gate.at !== 'open') return;
    if (r.kind === 'none' || r.path !== path) {
      this.gate = { at: 'closed' };
      return;
    }
    let result: EarlyResult;
    const page = this.i.page;
    if (r.kind === 'new') {
      result = Object.freeze({ kind: 'new' as const, attempt: this.attempt, page });
    } else {
      const pinWithholds = r.memberPinRule && r.member && !r.pinNamesRoot;
      const marked = await Promise.all(r.chains.map((c) => this.deps.page.marked(r.path, c.chain)));
      if (this.ended || this.gate.at !== 'open') return;
      const addresses = Object.freeze(r.chains.map((c, k) => frozenAddress(c, !pinWithholds && !marked[k])));
      result = Object.freeze({ kind: 'found' as const, attempt: this.attempt, page, addresses });
    }
    this.gate = { at: 'released', path, result, check: r };
    this.mark(EARLY_MARKS.released);
    const control: EarlySentControl = {
      sentToPage: (chains) => {
        if (this.ended || result.kind !== 'found') return;
        const ok = new Set(sendableAddresses(result).map((a) => a.chain));
        for (const c of chains) if (ok.has(c) && !this.sentChains.includes(c)) this.sentChains.push(c);
        this.sentChains.sort((a, b) => FINGERPRINT_CHAINS.indexOf(a) - FINGERPRINT_CHAINS.indexOf(b));
      },
      shownInWindow: () => {
        if (!this.ended && windowAddresses(result).length > 0) this.windowShown = true;
      },
    };
    try {
      this.deps.observer?.onResult?.(result, control);
    } catch {
      // A display failure never touches the sign-in.
    }
  }

  /**
   * The key arrived (its pairing check passed): compare and act (see the header). Synchronous; every request it starts
   * runs in the background. Returns the outcome (also given to the observer).
   */
  settle(o: { path: string; pathMoved: boolean; addresses: Readonly<Record<FingerprintChain, string>> }): EarlyOutcome {
    if (this.ended) return { kind: 'void', attempt: this.attempt };
    this.ended = true;
    this.mark(EARLY_MARKS.settled);
    const released = this.gate.at === 'released';
    const outcome = this.decide(o);
    if (released) this.tell(outcome);
    return outcome;
  }

  private decide(o: { path: string; pathMoved: boolean; addresses: Readonly<Record<FingerprintChain, string>> }): EarlyOutcome {
    const gate = this.gate;
    const sent = this.sentChains.length > 0;
    const nothing: EarlyOutcome = { kind: 'void', attempt: this.attempt };
    if (gate.at !== 'released' || gate.check.kind !== 'found') return nothing;
    // "Compare addresses only if the path the sign-in ended on equals the path that was shown": else hide, silently,
    // unless a page had them (then it is what two lying providers would cause: report it).
    if (o.pathMoved || o.path !== gate.path) {
      if (sent) this.background(() => this.discarded('path_moved'));
      return nothing;
    }
    const checked = gate.check.chains;
    // A derived address not in its canonical form is never compared (a vault bug must not withdraw a true record).
    if (!checked.every((c) => isCanonicalFingerprintAddress(c.chain, o.addresses[c.chain]))) {
      if (sent) this.background(() => this.discarded('other'));
      return nothing;
    }
    const differs = checked.filter((c) => o.addresses[c.chain] !== c.address);
    if (differs.length === 0) {
      // A different, later full sign-in confirms the records it found only `on_chain` (decision 11).
      const toConfirm = checked.filter((c) => c.state === 'on_chain');
      if (toConfirm.length > 0) this.background(() => this.confirm(toConfirm.map((c) => ({ chain: c.chain, address: o.addresses[c.chain] }))));
      return { kind: 'confirmed', attempt: this.attempt, chains: Object.freeze(checked.map((c) => c.chain)) };
    }
    // A mismatch: no early check again on this page, this browser's mark, and the withdrawal naming the key's own address.
    this.deps.page.stopped = true;
    for (const c of differs) this.deps.page.mark(gate.path, c.chain);
    const reports = () => [...differs.map((c) => this.withdraw(c.chain, o.addresses[c.chain], sent)), ...(sent ? [this.discarded('mismatch')] : [])];
    const chains = Object.freeze(differs.map((c) => c.chain));
    if (!sent) {
      this.background(() => Promise.all(reports()).then(() => undefined));
      return { kind: 'mismatch', attempt: this.attempt, chains, refuse: false, reported: Promise.resolve() };
    }
    const reported = this.bounded(Promise.all(reports()).then(() => undefined), EARLY_REPORT_WAIT_MS);
    return { kind: 'mismatch', attempt: this.attempt, chains, refuse: true, reported };
  }

  /**
   * The sign-in ended without a key, by any path: an error, a cancel, a newer sign-in, a logout, its time limit (each
   * through PendingLogin's `abort`, even while the sign-in itself still awaits something), or the vault's page going
   * away (`unload`). Exactly once with `settle`: whichever comes first ends this object. A page that had addresses gets
   * its `void` outcome (4b: `discard`), and the API a discard report with the reason.
   */
  fail(e: unknown): void {
    this.end(discardReasonOf(e), false);
  }

  /**
   * The vault's page is going away (`pagehide`): as `fail`, reason `other`, the report started at once rather than
   * deferred to a timer that may never run (keepalive; best effort: the signature comes first). Reported, unlike a
   * cancel: the vault can't tell a user closing the tab from a page removing the frame or navigating away mid sign-in,
   * and the spec exempts only the user cancelling.
   */
  unload(): void {
    this.end('other', true);
  }

  private end(reason: string | null, now: boolean): void {
    if (this.ended) return;
    this.ended = true;
    const released = this.gate.at === 'released';
    if (reason !== null && this.sentChains.length > 0) {
      if (now) void this.bounded(this.discarded(reason), EARLY_BACKGROUND_TIMEOUT_MS);
      else this.background(() => this.discarded(reason));
    }
    if (released) this.tell({ kind: 'void', attempt: this.attempt });
  }

  private tell(outcome: EarlyOutcome): void {
    try {
      this.deps.observer?.onOutcome?.(outcome);
    } catch {
      // A display failure never touches the sign-in.
    }
  }

  // ---- the requests (each signed by the session key; failures dropped) ----

  private background(run: () => Promise<unknown>): void {
    this.deps.defer(() => void this.bounded(Promise.resolve().then(run), EARLY_BACKGROUND_TIMEOUT_MS));
  }

  /** `p`, or nothing after `ms` (real time). Never rejects. */
  private bounded(p: Promise<unknown>, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = this.timers.setTimeout(resolve, ms);
      p.then(
        () => {
          this.timers.clearTimeout(timer);
          resolve();
        },
        () => {
          this.timers.clearTimeout(timer);
          resolve();
        },
      );
    });
  }

  private async confirm(addresses: { chain: FingerprintChain; address: string }[]): Promise<FingerprintChain[] | null> {
    const issuedAtMs = Math.floor(this.i.now());
    const signature = await this.i.sign(walletConfirmMessage({ ...this.ctx, issuedAtMs }, addresses));
    const body = { sessionPublicKey: Array.from(this.ctx.sessionPublicKey), issuedAtMs, addresses: Object.fromEntries(addresses.map((a) => [a.chain, a.address])), signature: Array.from(signature) };
    return parseConfirmAnswer(await this.deps.api.earlyConfirm(body));
  }

  private async withdraw(chain: FingerprintChain, derived: string, sentToPage: boolean): Promise<boolean> {
    const w = { chain, address: derived, sentToPage, shownInWindow: this.windowShown };
    const issuedAtMs = Math.floor(this.i.now());
    const signature = await this.i.sign(walletWithdrawMessage({ ...this.ctx, issuedAtMs }, w));
    return isReportedAnswer(await this.deps.api.earlyWithdraw({ sessionPublicKey: Array.from(this.ctx.sessionPublicKey), issuedAtMs, ...w, signature: Array.from(signature) }));
  }

  private async discarded(reason: string): Promise<boolean> {
    const chains = [...this.sentChains];
    if (chains.length === 0 || !EARLY_DISCARD_REASONS.includes(reason)) return false;
    const issuedAtMs = Math.floor(this.i.now());
    const signature = await this.i.sign(earlyAddressesDiscardedMessage({ ...this.ctx, issuedAtMs }, { chains, reason }));
    return isReportedAnswer(await this.deps.api.earlyDiscarded({ sessionPublicKey: Array.from(this.ctx.sessionPublicKey), issuedAtMs, chains, reason, signature: Array.from(signature) }));
  }
}
