// Instant sign-in, the vault's part with no display (D982 piece 4a; docs/instant-signin-spec.md "Flows", "One rule for
// showing anything", "When the key arrives", "A mismatch under B", "Only records a key has confirmed"). One instance per
// full sign-in, driven by PendingLogin (login.ts) at three moments:
//
//   start     the ID token passed its local check: the signed lookup is sent and the early check (early-check.ts)
//             starts beside the sign-in; nothing waits for either. The lookup is this object's, not the check's: it runs
//             until it answers, the sign-in ends (fails, is cancelled, the page goes) or EARLY_LOOKUP_TIMEOUT_MS passes,
//             whatever the check does (step 0 of the rethink, 2026-12-09). A passkey sign-in's lookup may already have
//             left beside the vault's own check (D1152, early-held.ts): handed in as `held`, it is used, not sent again.
//   atChain   the real sign-in reached its `chain` step: THE ONE RULE. The check's result is let through only if no link
//             is attached, the identity is still the token's, and the sign-in's path equals the check's; otherwise it is
//             dropped, silently. A result that arrives later is let through then, until the key arrives.
//   settle    the key arrived and passed its pairing check: if the final path is the one let through (no move), each
//             checked chain is compared with the key's own address: all equal → `confirmed`; any different →
//             `mismatch`: the chain's record is withdrawn, naming the key's address, this page runs no early check
//             again, and this browser marks the chain. A check that ends only after the key is compared then, the same
//             way, as "nothing sent" (nothing of it was shown).
//   confirm   decoupled from the display (step 0): once the key has arrived AND the lookup has answered, in either
//             order, a confirm is sent for the lookup's `on_chain` records whose address equals the key's own (a
//             different, later sign-in confirming them: decision 11; never after an unlock, since only a full sign-in
//             has this object), provided the one rule held at `chain`, the path did not move, the lookup named that
//             path, every record it served equals the key's address, this page has not stopped after a mismatch, the
//             sign-in has not failed, and this sign-in's own record write doesn't cover the chain. Up to
//             EARLY_CONFIRM_TRIES on a network or server failure; a refusal is final; a missed one is the next full
//             sign-in's to send.
//   done      the sign-in really finished (vault.ts, just before `loginProgress: done`): the held outcome is told.
//   fail      the sign-in ended without being done: before the key, or after it (a failure in the vault's last steps).
//
// Quiet sign-in piece 3 (D1009) took two things out of this file: this browser's saved copy as a second source of
// shortened lines (D992), and the copy before the key (D997) with everything it reported (`offeredForCopy`, the stop on
// a key that came on another path, the `copy_` discard reasons). What is left is the early check alone.
//
// What a caller is handed (piece 4b's display, through `EarlyObserver`) is an `EarlyResult`: frozen `EarlyAddress`
// objects, never strings, marked as not verified by the key, so nothing in the vault can pass one where an address to
// sign from, deposit to or record is expected. 4b tells this object what it showed (`EarlySentControl`): that decides
// whether a mismatch must end the sign-in (`refuse`: only when a chain that differs was sent to the page) and whether an
// "early addresses discarded" report is sent.
//
// It never slows or fails a sign-in by itself: `settle` is synchronous (it decides, stops this page's early checks and
// marks the browser after a mismatch, and starts requests in the background); every failure is swallowed. The one
// exception is the decided one: a mismatch on a chain the page was sent refuses the sign-in (login.ts awaits the bounded
// reports, revokes the session and fails with `wallet_check_failed`, decision 15). Off entirely (no object, no request)
// unless GET /v1/app switched it on (early-wire.ts `earlySwitches`). Performance marks (`hana-early:*`) time each moment,
// with no address or identity in them.
//
// SECURITY: no key, salt, token, path or address is logged or put in a mark; requests carry only what the API's routes
// take (early-wire.ts). Address impact: none (nothing here is a derivation input).
import { ApiError, type Bytes, type IdentityRef, isServerTimings, randomBytes, sha256, toHex, utf8 } from '@hana-id/core';
import {
  EARLY_DISCARD_REASONS,
  FINGERPRINT_CHAINS,
  type FingerprintChain,
  type FingerprintMessageContext,
  earlyAddressesDiscardedMessage,
  isCanonicalFingerprintAddress,
  walletConfirmMessage,
  walletLookupMessage,
  walletUnverifiedMessage,
  walletWithdrawMessage,
} from '@hana-id/core/wallet-fingerprint';
import type { IndependentViews } from '../path-check.ts';
import { EARLY_LOOKUP_TIMEOUT_MS, type EarlyCheckResult, type VerifiedChain, runEarlyCheck } from './early-check.ts';
import { type EarlyLookupAnswer, type EarlyLookupTiming, type EarlyRecordState, isReportedAnswer, parseConfirmAnswer, parseLookupAnswer } from './early-wire.ts';
import type { EarlyApi } from './api.ts';
import { type Timers, realTimers } from './runtime.ts';

/** How long a mismatch's reports may hold a sign-in when a page had the addresses (the spec's "3 seconds, to tune"). */
export const EARLY_REPORT_WAIT_MS = 3_000;
/** A background request's limit (a confirm, a withdrawal or a report nobody waits for). */
export const EARLY_BACKGROUND_TIMEOUT_MS = 15_000;
/** How many times a confirm is sent, at most, when it meets a network or server failure (the API allows 3 a day per session key). */
export const EARLY_CONFIRM_TRIES = 3;
/** The wait between two tries of a confirm (real time). */
export const EARLY_CONFIRM_RETRY_MS = 2_000;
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
  /**
   * Journear's sign-in window showed shortened lines (only `windowAddresses` count). The window only: since quiet
   * sign-in piece 3 (D1009) the card draws no line, so it never reports one as shown.
   */
  shownInWindow(): void;
}

/**
 * How the page's addresses end, when any were sent (`unconfirmedAddressesEnd`): `confirmed` (every chain sent equals
 * the key's, and the sign-in is done), `discard` (anything else), or null (nothing was sent to the page).
 */
export type EarlyPageEnd = 'confirmed' | 'discard' | null;

export type EarlyOutcome =
  /** Every checked chain equals the key's own address. Told only once the sign-in is done. */
  | { readonly kind: 'confirmed'; readonly attempt: string; readonly chains: readonly FingerprintChain[]; readonly pageEnd: EarlyPageEnd }
  /**
   * A checked chain differs from the key's own address on the same path (`chains`: those that differ). `refuse`: one of
   * them was sent to the page (only that, since D1009's piece 3): told at once, the page's end is `discard`, and
   * login.ts awaits `reported` (bounded by EARLY_REPORT_WAIT_MS), revokes the session and fails the sign-in with
   * `wallet_check_failed` (decision 15).
   * Otherwise (nothing that differs reached the page: "nothing sent") the sign-in finishes, the reports go in the
   * background (the withdrawal fires on every mismatch, stopped or not), and this is told once it is done, the page's
   * sent chains (all equal to the key's) ending `confirmed`.
   */
  | {
      readonly kind: 'mismatch';
      readonly attempt: string;
      readonly chains: readonly FingerprintChain[];
      readonly refuse: boolean;
      readonly reported: Promise<void>;
      readonly pageEnd: EarlyPageEnd;
    }
  /**
   * Nothing confirmed: not compared (a moved path, a first-ever sign-in, a check still running) or the sign-in failed.
   * Told at once (a page that had addresses discards them now, even while the sign-in still waits on the user).
   */
  | { readonly kind: 'void'; readonly attempt: string; readonly pageEnd: EarlyPageEnd };

/**
 * What must stop the sign-in at the key (login.ts), or null: a refusing mismatch, that is, a key that contradicts an
 * address the page was sent. Nothing else stops a sign-in here.
 */
export function earlyStop(o: EarlyOutcome | null): { readonly reported: Promise<void> } | null {
  if (o === null) return null;
  if (o.kind === 'mismatch' && o.refuse) return { reported: o.reported };
  return null;
}

/** Piece 4b's hooks. Each is called at most once per sign-in; a hook that throws is ignored. */
export interface EarlyObserver {
  /** The one rule let a result through (after `loginProgress: chain`). */
  onResult?(result: EarlyResult, sent: EarlySentControl): void;
  /**
   * After `onResult` only, exactly once: `confirmed` (and a mismatch that doesn't refuse) when the sign-in is done, just
   * before `loginProgress: done`; a refusing mismatch at once, before the sign-in's rejection; `void` at once when the
   * key's comparison gives it (a moved path) or the sign-in ends otherwise (including a failure after the key arrived).
   */
  onOutcome?(outcome: EarlyOutcome): void;
}

/** Only these may be shown in the sign-in window's shortened lines (decision 11, D988 calls 1 and 3, decision 16). */
export const windowAddresses = (r: EarlyResult): readonly EarlyAddress[] => (r.kind === 'found' ? r.addresses.filter((a) => a.displayable && a.recordState === 'confirmed') : []);

/** Only these may reach the partner's page: the window's, and only when the app's own setting is on (D988 point 1). */
export const sendableAddresses = (r: EarlyResult): readonly EarlyAddress[] => (r.page ? windowAddresses(r) : []);

// ---- this page's state ----

/** This browser's marks (spec "A mismatch", step 3): per wallet, generation and chain, never show anything early again. */
export interface EarlyMarkStore {
  has(key: string): Promise<boolean>;
  add(key: string): Promise<void>;
}

/**
 * One vault page's state for instant sign-in: after a mismatch no early check runs again on it until it is reloaded
 * (spec "A mismatch", step 2), and the marks this browser keeps (step 3). A mark's key is a hash of the wallet's path,
 * the records' generation and the chain, never the path itself; a raised generation (a new set of records, after a
 * withdrawal) is not marked.
 */
export class EarlyPage {
  stopped = false;
  private readonly memory = new Set<string>();

  constructor(
    private readonly store: EarlyMarkStore | null = null,
    private readonly timers: Timers = realTimers,
  ) {}

  static keyOf(path: string, generation: number, chain: FingerprintChain): string {
    return `${toHex(sha256(utf8(path)))}|${generation}|${chain}`;
  }

  /** True when marked, or when the store doesn't answer within EARLY_MARK_READ_MS (counted as marked). */
  async marked(path: string, generation: number, chain: FingerprintChain): Promise<boolean> {
    const key = EarlyPage.keyOf(path, generation, chain);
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

  mark(path: string, generation: number, chain: FingerprintChain): void {
    const key = EarlyPage.keyOf(path, generation, chain);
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
  /**
   * D1152: a passkey sign-in's lookup, sent while the vault's own passkey check ran (early-held.ts), handed over only
   * after that check passed and only for this exact `token`: used in place of a new lookup. Absent: the lookup is sent
   * now, as before.
   */
  held?: HeldAnswer;
}

/** D1152: a lookup already sent (early-held.ts `HeldLookup.take`): its answer, and how to end its request. */
export interface HeldAnswer {
  /** The lookup's answer (null for a failure or an aborted request); never rejects. */
  readonly answer: Promise<EarlyLookupAnswer | null>;
  /** Ends the request (its answer is then null). Idempotent. */
  abort(): void;
}

/** What one signed lookup needs: the messages' context, the token exactly as the sign-in sends it, the session. */
export interface LookupRequest {
  ctx: Omit<FingerprintMessageContext, 'issuedAtMs'>;
  token: string;
  session: { publicKey: number[]; expiresAtMs: number; salt: number[]; maxUses: number };
  sign(message: Bytes): Promise<Uint8Array>;
  now(): number;
  api: Pick<EarlyApi, 'earlyLookup'>;
  /** The page's monotonic clock, for the request's round trip (`timing.rttMs`); default `performance.now`. */
  perfNow?(): number;
}

/** `perfNow()`, or `performance.now()`; null when neither gives a finite number. */
function perfOf(perfNow: (() => number) | undefined): number | null {
  try {
    const t = perfNow ? perfNow() : globalThis.performance?.now?.();
    return typeof t === 'number' && Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/**
 * The signed lookup (POST /v1/wallets/lookup): the session key's signature over core `walletLookupMessage`, then the
 * request. Null for any failure or an aborted request; never throws. Nothing is written in the vault; the API counts the
 * lookup in its budgets and may record it (`wallet_lookups`, D1152 point 5).
 */
export async function signedLookup(r: LookupRequest, signal: AbortSignal): Promise<EarlyLookupAnswer | null> {
  try {
    const issuedAtMs = Math.floor(r.now());
    const signature = await r.sign(walletLookupMessage({ ...r.ctx, issuedAtMs }, r.token));
    if (signal.aborted) return null;
    const body = { jwt: r.token, sessionPublicKey: r.session.publicKey, expiresAtMs: r.session.expiresAtMs, salt: r.session.salt, keyIndex: 0 as const, maxUses: r.session.maxUses, issuedAtMs, signature: Array.from(signature) };
    // The request alone is timed (pk_test_ timings, core LOGIN_TIMING_LOOKUP), not the signing before it.
    const sent = perfOf(r.perfNow);
    const raw = await r.api.earlyLookup(body, signal);
    const back = perfOf(r.perfNow);
    const answer = parseLookupAnswer(raw);
    // Timed only for a wallet answer: a "no" carries no timing at all, so nothing here tells how quickly it said no.
    if (!answer?.known || sent === null || back === null) return answer;
    return { ...answer, timing: { rttMs: Math.max(0, back - sent), server: isServerTimings(raw.timings) ? raw.timings : null } };
  } catch {
    return null;
  }
}

export interface EarlyDeps {
  api: EarlyApi;
  page: EarlyPage;
  observer?: EarlyObserver;
  /** Runs `fn` soon, off the sign-in's path (the vault's timers, 0 ms). */
  defer(fn: () => void): void;
  /** Real-time timers for limits (the check's time box, a request's limit). */
  timers?: Timers;
  /** A performance mark (default `performance.mark`); never given an address. A mark that throws is ignored. */
  mark?(name: string): void;
  /** Handed every piece of background work as it starts (the lookup, each report): tests wait on them (an idle barrier). */
  track?(work: Promise<unknown>): void;
  /** The page's monotonic clock (performance.now), for `releasedAt` (the `early` timing, D1088); default `performance.now`. */
  perfNow?(): number;
}

/** What a sign-in's record write may cover (EarlySignin.writePlan; early-write.ts). */
export interface EarlyWritePlan {
  /** The path the key derived for, the one the one rule let through. */
  readonly path: string;
  /** Chains already on chain with the key's address (the check's, on both providers): not written again. */
  readonly skip: readonly FingerprintChain[];
}

/**
 * The marks this module sets: for measuring when an early result could show (piece 8). `start` (the lookup is signed
 * and sent, the check starts), `lookedUp` (the lookup's answer, or its failure, arrived: `start` → `lookedUp` is its
 * round trip; not set when it was aborted), `checked` (the check ended, with or without a result), `released` (the one
 * rule let a result through: the early display), `settled` (the key arrived). Since step 0 there is no display
 * deadline, so `lookedUp` and `checked` may come after `settled`.
 */
export const EARLY_MARKS = Object.freeze({
  start: 'hana-early:start',
  lookedUp: 'hana-early:looked-up',
  checked: 'hana-early:checked',
  released: 'hana-early:released',
  settled: 'hana-early:settled',
});

/** What the confirm needs of the lookup's answer: no salt (the check zeroes those). */
interface LookedUp {
  path: string;
  entries: readonly { chain: FingerprintChain; address: string; state: EarlyRecordState }[];
}

/** A failure worth another try of the confirm: the network, the time limit, or the server (5xx). A 4xx or a 200 is final. */
function retryable(e: unknown): boolean {
  return !(e instanceof ApiError) || e.status >= 500;
}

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

/** Where this sign-in's early part is: running; the key arrived and its outcome waits for `done`; over. */
type Phase = { at: 'open' } | { at: 'held'; outcome: EarlyOutcome } | { at: 'over' };

export class EarlySignin {
  /** 16 random bytes in hex, new for each sign-in (the spec's `attempt`). */
  readonly attempt = toHex(randomBytes(16));
  private checked: EarlyCheckResult | null = null;
  private gate: Gate = { at: 'before_chain' };
  private phase: Phase = { at: 'open' };
  private sentChains: FingerprintChain[] = [];
  private windowShown = false;
  /** The path the one rule let through at `chain` (piece 4c's write), null when it didn't hold. */
  private writePath: string | null = null;
  private plan: EarlyWritePlan | null = null;
  /** The lookup's answer for the confirm (no salt): undefined until it answers, null for a failure or "unknown". */
  private looked: LookedUp | null | undefined = undefined;
  /** The key's addresses, set at `settle` only when they may still be compared and confirmed (the one rule held, no move, no mismatch). */
  private keyed: { path: string; addresses: Readonly<Record<FingerprintChain, string>> } | null = null;
  /** The key arrived before the check ended (or before its result was let through): compare when the check ends. */
  private compareLater = false;
  /** The sign-in failed or its page went away before it was done: nothing more is sent but what `end` sends. */
  private ended = false;
  /** The sign-in was done (`done`): a later `end` is no failure of it and stops neither the lookup nor the confirm. */
  private finished = false;
  private confirmStarted = false;
  /** Chains this sign-in's own record write covers (early-write.ts tells): never confirmed by it. */
  private readonly writing = new Set<FingerprintChain>();
  /** Ends the lookup's request: the sign-in ending, `end`, or EARLY_LOOKUP_TIMEOUT_MS. */
  private readonly lookupCtl = new AbortController();
  private readonly ctx: Omit<FingerprintMessageContext, 'issuedAtMs'>;
  private readonly timers: Timers;
  /** Settles when the check has (tests). */
  readonly check: Promise<EarlyCheckResult>;
  /**
   * D1088: when the one rule let a returning wallet's result (`found`) through, on the page's monotonic clock; null
   * until then, and for good when nothing was let through before the key. The sign-in's `early` timing (core
   * timings.ts) is taken from it. A number only: never an address or anything of the result.
   */
  releasedAt: number | null = null;
  /**
   * The lookup this sign-in used (its own, or a passkey's held one): its pk_test_ timings, once it answered (a request
   * that failed or was aborted has none). Numbers only: never anything of the answer.
   */
  lookupTiming: EarlyLookupTiming | null = null;

  constructor(
    private readonly i: EarlyStartInput,
    private readonly deps: EarlyDeps,
  ) {
    this.timers = deps.timers ?? realTimers;
    this.ctx = { env: i.envName, signer: i.signer, appId: i.appId, scopeId: i.scopeId, sessionPublicKey: Uint8Array.from(i.session.publicKey) };
    this.mark(EARLY_MARKS.start);
    const session = { publicKey: Array.from(i.session.publicKey), expiresAtMs: i.session.expiresAtMs, salt: Array.from(i.session.salt), maxUses: i.session.maxUses };
    // The lookup, only where the check runs (an env with its second provider: off means not one extra request).
    if (i.views === null) i.held?.abort();
    const looking = i.views === null ? Promise.resolve(null) : this.startLookup(session);
    this.check = runEarlyCheck({
      scopeId: i.scopeId,
      signer: i.signer,
      self: i.self,
      views: i.views,
      lookup: () => looking,
      pinnedRoot: () => i.pinnedRoot(),
      timers: this.timers,
      signal: i.signal,
      // D982, the alerts piece: served records both providers contradict are told to staff, in the background.
      unverified: (chains) => this.background(() => this.unverified(chains)),
    })
      .catch((): EarlyCheckResult => ({ kind: 'none', why: 'timeout' }))
      .then((r) => {
        this.checked = r;
        this.mark(EARLY_MARKS.checked);
        if (this.compareLater) this.compareUnshown(r);
        return r;
      });
    this.track(this.check);
  }

  private get over(): boolean {
    return this.phase.at !== 'open';
  }

  private mark(name: string): void {
    try {
      (this.deps.mark ?? defaultMark)(name);
    } catch {
      // A mark never touches the sign-in.
    }
  }

  private perfNow(): number | null {
    try {
      const t = this.deps.perfNow ? this.deps.perfNow() : globalThis.performance?.now?.();
      return typeof t === 'number' && Number.isFinite(t) ? t : null;
    } catch {
      return null;
    }
  }

  private track(work: Promise<unknown>): void {
    try {
      this.deps.track?.(work);
    } catch {
      // Tests only.
    }
  }

  /**
   * The signed lookup, once per sign-in, owned here (not by the check): ended only by the sign-in's end (its signal,
   * `end`) or EARLY_LOOKUP_TIMEOUT_MS, never for the display's sake. Its answer is kept without salts for the confirm.
   */
  private startLookup(session: { publicKey: number[]; expiresAtMs: number; salt: number[]; maxUses: number }): Promise<EarlyLookupAnswer | null> {
    const signal = this.lookupCtl.signal;
    const stop = () => this.lookupCtl.abort();
    if (this.i.signal.aborted) stop();
    else this.i.signal.addEventListener('abort', stop, { once: true });
    const timer = this.timers.setTimeout(stop, EARLY_LOOKUP_TIMEOUT_MS);
    // D1152: a held lookup's request is this one's: the same ends end it.
    const held = this.i.held;
    if (held) {
      if (signal.aborted) held.abort();
      else signal.addEventListener('abort', () => held.abort(), { once: true });
    }
    const run = (held ? held.answer : this.lookup(session, signal)).then((a) => {
      this.timers.clearTimeout(timer);
      this.i.signal.removeEventListener('abort', stop);
      if (!signal.aborted) this.mark(EARLY_MARKS.lookedUp);
      if (!signal.aborted && a?.timing) this.lookupTiming = a.timing;
      this.looked = a && a.known ? { path: a.path, entries: Object.freeze(a.entries.map((e) => Object.freeze({ chain: e.chain, address: e.address, state: e.state }))) } : null;
      this.maybeConfirm();
      return a;
    });
    this.track(run);
    return run;
  }

  private lookup(session: { publicKey: number[]; expiresAtMs: number; salt: number[]; maxUses: number }, signal: AbortSignal): Promise<EarlyLookupAnswer | null> {
    const perfNow = this.deps.perfNow;
    return signedLookup({ ctx: this.ctx, token: this.i.token, session, sign: (m) => this.i.sign(m), now: () => this.i.now(), api: this.deps.api, ...(perfNow ? { perfNow: () => perfNow() } : {}) }, signal);
  }

  /** The one rule (see the header), at the sign-in's `chain` step. Never throws, never waits. */
  atChain(o: { path: string; linked: boolean; sameIdentity: boolean }): void {
    if (this.over || this.gate.at !== 'before_chain') return;
    if (o.linked || !o.sameIdentity) {
      this.gate = { at: 'closed' };
      return;
    }
    // The record write (piece 4c) holds to the same rule, whatever the check finds: no link, the token's identity.
    this.writePath = o.path;
    this.gate = { at: 'open', path: o.path };
    const release = this.check.then((r) => this.release(r, o.path)).catch(() => undefined);
    this.track(release);
  }

  private async release(r: EarlyCheckResult, path: string): Promise<void> {
    if (this.over || this.gate.at !== 'open') return;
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
      const marked = await Promise.all(r.chains.map((c) => this.deps.page.marked(r.path, r.generation, c.chain)));
      if (this.over || this.gate.at !== 'open') return;
      const addresses = Object.freeze(r.chains.map((c, k) => frozenAddress(c, !pinWithholds && !marked[k])));
      result = Object.freeze({ kind: 'found' as const, attempt: this.attempt, page, addresses });
    }
    this.gate = { at: 'released', path, result, check: r };
    this.mark(EARLY_MARKS.released);
    if (result.kind === 'found') this.releasedAt = this.perfNow();
    const control: EarlySentControl = {
      sentToPage: (chains) => {
        if (this.over || result.kind !== 'found') return;
        const ok = new Set(sendableAddresses(result).map((a) => a.chain));
        for (const c of chains) if (ok.has(c) && !this.sentChains.includes(c)) this.sentChains.push(c);
        this.sentChains.sort((a, b) => FINGERPRINT_CHAINS.indexOf(a) - FINGERPRINT_CHAINS.indexOf(b));
      },
      shownInWindow: () => {
        if (!this.over && windowAddresses(result).length > 0) this.windowShown = true;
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
   * runs in the background. An outcome whose page end is `confirmed` is told at `done` (or as `void` at a later
   * `fail`); every other is told at once. Returns the outcome; `void` when this part is already over.
   */
  settle(o: { path: string; pathMoved: boolean; addresses: Readonly<Record<FingerprintChain, string>> }): EarlyOutcome {
    if (this.over) return { kind: 'void', attempt: this.attempt, pageEnd: null };
    this.mark(EARLY_MARKS.settled);
    const released = this.gate.at === 'released';
    const outcome = this.decide(o);
    this.plan = this.planWrite(o, outcome);
    // Step 0: what may still be compared or confirmed after this, whatever the display did. The one rule held at
    // `chain` (no link, the token's identity), the key's path is that path (no move), and no mismatch was found now.
    if (this.writePath !== null && !o.pathMoved && o.path === this.writePath && outcome.kind !== 'mismatch') {
      this.keyed = { path: o.path, addresses: Object.freeze({ stellar: o.addresses.stellar, evm: o.addresses.evm, near: o.addresses.near }) };
      // A check not yet over (or over but never let through) is compared with the key: now, or when it ends.
      if (!released) {
        if (this.checked === null) this.compareLater = true;
        else this.compareUnshown(this.checked);
      }
    }
    this.maybeConfirm();
    // Only a confirming outcome (`confirmed`, or a mismatch on chains the page never got: its page end `confirmed` or
    // none) waits for the sign-in to be done: its last steps can still fail, and may wait on the user (the email-sharing
    // step). A `void`, and anything the page must discard (a refusing mismatch is one), is told now, never minutes late.
    if (released && outcome.kind !== 'void' && outcome.pageEnd !== 'discard') {
      this.phase = { at: 'held', outcome };
    } else {
      this.phase = { at: 'over' };
      if (released) this.tell(outcome);
    }
    return outcome;
  }

  /**
   * The record write this sign-in may make (piece 4c, early-write.ts), or null. Set by `settle` only when the env has
   * its second provider (a record nobody can check early is never written), the one rule held at `chain` (no link, the
   * token's own identity), the key's path is that path (no move) and the comparison found no mismatch; cleared by any
   * failure. `skip`: chains the check found on chain, on both providers, equal to the key's
   * address (nothing to write). Holds no address: the writer takes the key's from the session.
   */
  writePlan(): EarlyWritePlan | null {
    return this.plan;
  }

  private planWrite(o: { path: string; pathMoved: boolean; addresses: Readonly<Record<FingerprintChain, string>> }, outcome: EarlyOutcome): EarlyWritePlan | null {
    if (this.i.views === null || this.writePath === null || o.pathMoved || o.path !== this.writePath || outcome.kind === 'mismatch') return null;
    const gate = this.gate;
    const skip = gate.at === 'released' && gate.check.kind === 'found' && gate.path === o.path ? gate.check.chains.filter((c) => o.addresses[c.chain] === c.address).map((c) => c.chain) : [];
    return Object.freeze({ path: o.path, skip: Object.freeze(skip) });
  }

  /** The sign-in is really done (vault.ts, before `loginProgress: done`): the held outcome is told. Once. */
  done(): void {
    this.finished = true;
    const phase = this.phase;
    if (phase.at === 'open') {
      // Done without a key compared (cannot happen: settle comes first): nothing to tell but the end.
      this.end(null, false);
      return;
    }
    if (phase.at !== 'held') return;
    this.phase = { at: 'over' };
    this.tell(phase.outcome);
  }

  private decide(o: { path: string; pathMoved: boolean; addresses: Readonly<Record<FingerprintChain, string>> }): EarlyOutcome {
    const gate = this.gate;
    const sent = this.sentChains.length > 0;
    const nothing: EarlyOutcome = { kind: 'void', attempt: this.attempt, pageEnd: sent ? 'discard' : null };
    if (gate.at !== 'released' || gate.check.kind !== 'found') return nothing;
    // "Compare addresses only if the path the sign-in ended on equals the path that was shown": else hide, silently,
    // unless a page had them (then it is what two lying providers would cause: report it).
    if (o.pathMoved || o.path !== gate.path) {
      if (sent) this.background(() => this.discarded('path_moved'));
      return nothing;
    }
    const check = gate.check;
    // Per chain. A derived address not in its canonical form differs (it can't be confirmed) but is never withdrawn:
    // a vault bug must not take a true record out of service.
    const canonical = (c: VerifiedChain) => isCanonicalFingerprintAddress(c.chain, o.addresses[c.chain]);
    const differs = check.chains.filter((c) => !canonical(c) || o.addresses[c.chain] !== c.address);
    if (differs.length === 0) {
      // The confirm of the records found only `on_chain` (decision 11) is `maybeConfirm`'s, from the lookup's answer.
      return { kind: 'confirmed', attempt: this.attempt, chains: Object.freeze(check.chains.map((c) => c.chain)), pageEnd: sent ? 'confirmed' : null };
    }
    // A mismatch: no early check again on this page, this browser's mark, and the withdrawal naming the key's own
    // address for each canonical chain that differs. It refuses the sign-in only if a chain that differs reached the
    // page (the Tech Lead's rule: a wrong address the page was never sent is "nothing sent"; D1009's piece 3: with no
    // copy control left, that is the `sentChains` test alone). The withdrawal fires on every mismatch, stopped or not.
    this.deps.page.stopped = true;
    for (const c of differs) this.deps.page.mark(gate.path, check.generation, c.chain);
    const refuse = differs.some((c) => this.sentChains.includes(c.chain));
    const withdrawn = differs.filter(canonical);
    const reports = () => [...withdrawn.map((c) => this.withdraw(c.chain, o.addresses[c.chain], this.sentChains.includes(c.chain))), ...(refuse ? [this.discarded('mismatch')] : [])];
    const chains = Object.freeze(differs.map((c) => c.chain));
    if (!refuse) {
      this.background(() => Promise.all(reports()).then(() => undefined));
      return { kind: 'mismatch', attempt: this.attempt, chains, refuse: false, reported: Promise.resolve(), pageEnd: sent ? 'confirmed' : null };
    }
    const reported = this.bounded(Promise.all(reports()).then(() => undefined), EARLY_REPORT_WAIT_MS);
    this.track(reported);
    return { kind: 'mismatch', attempt: this.attempt, chains, refuse: true, reported, pageEnd: 'discard' };
  }

  /**
   * The sign-in ended without being done, by any path: an error, a cancel, a newer sign-in, a logout, its time limit
   * (each through PendingLogin's `abort`, even while the sign-in itself still awaits something), or a failure after the
   * key arrived (the vault's last steps). Exactly once with `done`: a page that had addresses gets a `void` outcome
   * (4b: `discard`), and the API a discard report with the reason, except for the user's own action.
   */
  fail(e: unknown): void {
    this.end(discardReasonOf(e), false);
  }

  /**
   * The vault's page is really going away (`pagehide`, not into the back/forward cache): as `fail`, reason
   * `page_closed`, the report started at once rather than deferred to a timer that may never run (keepalive; best
   * effort: the signature comes first). Reported, unlike a cancel: the vault can't tell a user closing the tab from a
   * page removing the frame or navigating away mid sign-in, and the spec exempts only the user cancelling.
   */
  unload(): void {
    this.end('page_closed', true);
  }

  private end(reason: string | null, now: boolean): void {
    // A sign-in that failed (or whose page went away) writes nothing, confirms nothing more and compares nothing late.
    this.plan = null;
    if (!this.finished) {
      this.ended = true;
      this.keyed = null;
      this.compareLater = false;
      this.lookupCtl.abort();
    }
    if (this.phase.at === 'over') return;
    const released = this.gate.at === 'released';
    this.phase = { at: 'over' };
    const sent = this.sentChains.length > 0;
    if (reason !== null && sent) {
      if (now) this.track(this.bounded(this.discarded(reason), EARLY_BACKGROUND_TIMEOUT_MS));
      else this.background(() => this.discarded(reason));
    }
    if (released) this.tell({ kind: 'void', attempt: this.attempt, pageEnd: sent ? 'discard' : null });
  }

  /**
   * Step 0: the key's addresses against a check that ended after the key arrived (or whose result was never let
   * through): nothing of it was shown, so a difference is a mismatch with "nothing sent" (decision 15): this page runs
   * no early check again, this browser marks the chain, and the withdrawal names the key's own address, in the
   * background. The sign-in is not touched (its outcome was told already). Equal: nothing to do here (the confirm is
   * `maybeConfirm`'s). Never after a failure, a moved path or a link.
   */
  private compareUnshown(r: EarlyCheckResult): void {
    this.compareLater = false;
    const key = this.keyed;
    if (this.ended || key === null || r.kind !== 'found' || r.path !== key.path) return;
    const canonical = (c: VerifiedChain) => isCanonicalFingerprintAddress(c.chain, key.addresses[c.chain]);
    const differs = r.chains.filter((c) => !canonical(c) || key.addresses[c.chain] !== c.address);
    if (differs.length === 0) return;
    this.keyed = null;
    this.deps.page.stopped = true;
    for (const c of differs) this.deps.page.mark(key.path, r.generation, c.chain);
    const withdrawn = differs.filter(canonical);
    if (withdrawn.length > 0) this.background(() => Promise.all(withdrawn.map((c) => this.withdraw(c.chain, key.addresses[c.chain], false))));
  }

  /**
   * The early write (early-write.ts) tells which chains it is about to write, before it sends them: this sign-in never
   * confirms those (the writer's own records; the API refuses the writer's session too, its rule 2). Never throws.
   */
  writingChains(chains: readonly FingerprintChain[]): void {
    for (const c of chains) this.writing.add(c);
  }

  /**
   * Step 0's confirm, decoupled from the display (see the header): sent once the key arrived and the lookup answered,
   * in either order, at most once per sign-in, in the background with up to EARLY_CONFIRM_TRIES tries.
   */
  private maybeConfirm(): void {
    const key = this.keyed;
    const looked = this.looked;
    if (this.confirmStarted || this.ended || key === null || !looked || looked.path !== key.path || this.deps.page.stopped) return;
    // Every record the lookup served must be the key's own address (in canonical form): any other and nothing is
    // confirmed by this sign-in (a wrong record is the withdrawal's business, never the confirm's).
    if (!looked.entries.every((e) => isCanonicalFingerprintAddress(e.chain, key.addresses[e.chain]) && key.addresses[e.chain] === e.address)) return;
    const targets = looked.entries.filter((e) => e.state === 'on_chain' && !this.writing.has(e.chain)).map((e) => ({ chain: e.chain, address: key.addresses[e.chain] }));
    if (targets.length === 0) return;
    this.confirmStarted = true;
    const work = new Promise<void>((resolve) => {
      this.deps.defer(() => resolve(this.confirmTries(targets)));
    });
    this.track(work);
  }

  private async confirmTries(addresses: { chain: FingerprintChain; address: string }[]): Promise<void> {
    for (let n = 1; ; n++) {
      // A try after a failure of the sign-in or a mismatch on this page is not made.
      if (n > 1 && (this.ended || this.deps.page.stopped)) return;
      // The writer may have started meanwhile: its chains are never confirmed by this sign-in.
      const now = addresses.filter((a) => !this.writing.has(a.chain));
      if (now.length === 0) return;
      try {
        await this.limited(this.confirm(now), EARLY_BACKGROUND_TIMEOUT_MS);
        return;
      } catch (e) {
        if (!retryable(e) || n >= EARLY_CONFIRM_TRIES) return;
      }
      await new Promise<void>((resolve) => this.timers.setTimeout(resolve, EARLY_CONFIRM_RETRY_MS));
    }
  }

  /** `p`, or a rejection after `ms` (real time). */
  private limited<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = this.timers.setTimeout(() => reject(new Error('timeout')), ms);
      p.then(
        (v) => {
          this.timers.clearTimeout(timer);
          resolve(v);
        },
        (e: unknown) => {
          this.timers.clearTimeout(timer);
          reject(e instanceof Error ? e : new Error('failed'));
        },
      );
    });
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
    const work = new Promise<void>((resolve) => {
      this.deps.defer(() => resolve(this.bounded(Promise.resolve().then(run), EARLY_BACKGROUND_TIMEOUT_MS)));
    });
    this.track(work);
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

  /** The "unverified record" report (early-check.ts's header): chains only, once per sign-in. Failures dropped. */
  private async unverified(chains: FingerprintChain[]): Promise<boolean> {
    if (chains.length === 0) return false;
    const issuedAtMs = Math.floor(this.i.now());
    const signature = await this.i.sign(walletUnverifiedMessage({ ...this.ctx, issuedAtMs }, chains));
    return isReportedAnswer(await this.deps.api.earlyUnverified({ sessionPublicKey: Array.from(this.ctx.sessionPublicKey), issuedAtMs, chains, signature: Array.from(signature) }));
  }

  /** The "early addresses discarded" report: the chains the page was sent, with the reason. Nothing when it was sent none. */
  private async discarded(reason: string): Promise<boolean> {
    const chains = [...this.sentChains];
    if (chains.length === 0 || !EARLY_DISCARD_REASONS.includes(reason)) return false;
    const issuedAtMs = Math.floor(this.i.now());
    const signature = await this.i.sign(earlyAddressesDiscardedMessage({ ...this.ctx, issuedAtMs }, { chains, reason }));
    return isReportedAnswer(await this.deps.api.earlyDiscarded({ sessionPublicKey: Array.from(this.ctx.sessionPublicKey), issuedAtMs, chains, reason, signature: Array.from(signature) }));
  }
}
