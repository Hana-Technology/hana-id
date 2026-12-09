// Instant sign-in's early check (D982 piece 4a; docs/instant-signin-spec.md "The early check", "Only records a key has
// confirmed", decision 8): which wallet this sign-in is about to open, and its addresses, worked out before the key
// exists, from a salted fingerprint record the API hands over and the `hana-signer` contract holds.
//
// What makes an address pass, every part required, any failure meaning nothing for that chain (or for all of them):
//  1. The path comes from the chain only, read on BOTH of the env's providers, each alone (D263's `confirmPath`: the
//     signed-in identity's `get_identity` on each must agree; a member's root must be an account root on each). No
//     second provider, an unreachable one, a malformed answer or a disagreement: no result. Never one provider alone.
//  2. The API's lookup must name exactly that path, and the generation both providers' views give.
//  3. Each chain's entry is recomputed here with core's builder (`walletFingerprint`: salt, signer, path, generation,
//     derivation version 1, chain, address) and must equal, compared in constant time, the entry BOTH providers return
//     for that path. The lookup's path is compared with the chain's, never used in its place.
//  4. Only `on_chain` or `confirmed` records are taken (the API serves no other); the record's state rides along so the
//     caller can keep `confirmed` ones for anything shown (decision 11, D988 call 3).
// A first-ever sign-in (an own path both providers say was never opened) is "new". Everything else is "none".
//
// The one thing said aloud (D982, the alerts piece): a record the lookup served whose recomputed entry differs from the
// entry BOTH providers agree on (or that can't be recomputed at all) means the API's copy of that record is not the one
// on chain. Those chains go to `unverified` (once per check, chains only), for the vault's report to staff; the chain
// still just counts as not passed. Never when the providers disagree or one has no entry (that is not the API's fault),
// and never once the check is over (its salts are zeroed then).
//
// No display deadline (step 0 of the rethink, 2026-12-09; D982's dated line): the check's result is used whenever it
// comes before the key (early-signin.ts decides that). The lookup is never cut short here: the caller owns it and ends
// it only when it answers, the sign-in ends or EARLY_LOOKUP_TIMEOUT_MS passes; the check only waits for it. The whole
// check has EARLY_CHECK_TIMEOUT_MS (real time) as an outer bound so nothing hangs; it is not a display deadline. A
// provider read that fails (rejects: a network error, an error answer, the RPC's own time limit) is made once more
// (`retryOnce`); a malformed answer is not a failed read and is never retried. A disagreement is never retried.
//
// SECURITY: nothing here logs anything. Salts are zeroed once hashed. The result's addresses are not verified by the
// key: early-signin.ts wraps them so nothing in the vault can sign from, deposit to or record them.
import { type IdentityRef, type IdentityView, bytesEqual, identityKeyHex, parseIdentityView } from '@hana-id/core';
import { FINGERPRINT_CHAINS, type FingerprintChain, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import { type IndependentViews, type ViewRead, confirmPath } from '../path-check.ts';
import { EARLY_DERIVATION_VERSION, type EarlyLookupAnswer, type EarlyRecordState, FINGERPRINTS_VIEW, type FingerprintsViewAnswer, fingerprintsViewArgs, parseFingerprintsView } from './early-wire.ts';
import { type Timers, realTimers } from './runtime.ts';

/**
 * The whole early check's outer bound (real time). Not a display deadline (step 0, 2026-12-09: it was 2.5 s, and on
 * sandbox-dev no early address was ever shown): a result is shown whenever it comes before the key, and the key comes
 * well inside this. It only ends a check that would otherwise hang.
 */
export const EARLY_CHECK_TIMEOUT_MS = 15_000;
/**
 * The lookup's own limit, enforced by its owner (early-signin.ts aborts the request then), never by the check (step 0:
 * it was 1 s, and the lookup on sandbox-dev is likely slower). Never retried.
 */
export const EARLY_LOOKUP_TIMEOUT_MS = 15_000;

export interface VerifiedChain {
  chain: FingerprintChain;
  /** Passed the check; NOT verified by the key. */
  address: string;
  state: EarlyRecordState;
}

/** Why a check has no result: for tests only (never logged, never sent). */
export type EarlyNoneReason =
  | 'no_second_provider'
  | 'identity_unread'
  | 'pending_member'
  | 'path_unconfirmed'
  | 'lookup_failed'
  | 'lookup_unknown'
  | 'path_differs'
  | 'view_unread'
  | 'generation_differs'
  | 'no_chain_passed'
  | 'timeout';

export type EarlyCheckResult =
  | { kind: 'none'; why: EarlyNoneReason }
  | { kind: 'new'; path: string }
  | {
      kind: 'found';
      path: string;
      /** The records' generation (both providers' and the lookup's): a raised generation is a new set of records. */
      generation: number;
      /** The path is another identity's (the signed-in identity is an active member of its account). */
      member: boolean;
      /** For a member: this browser's D263 pin names that root (decision 16's condition 6). True for an own path. */
      pinNamesRoot: boolean;
      /** The env's decision-16 switch, as the lookup answered it. */
      memberPinRule: boolean;
      /** At least one, in the fixed chain order. */
      chains: VerifiedChain[];
    };

export interface EarlyCheckInput {
  scopeId: string;
  /** The pinned hana-signer account (the fingerprint's `signer`). */
  signer: string;
  /** The identity of the locally checked token (never google-match's word). */
  self: IdentityRef;
  /** The env's two providers, each read alone; null when there is no second one (the check then does nothing). */
  views: IndependentViews | null;
  /**
   * The signed lookup: its answer, null on any failure. Owned by the caller (started once, bounded by
   * EARLY_LOOKUP_TIMEOUT_MS there): the check only waits for it and never aborts it, so a check that gives up early
   * (a provider down, a first-ever sign-in) leaves the lookup to answer for the confirm (early-signin.ts).
   */
  lookup(): Promise<EarlyLookupAnswer | null>;
  /** D263's pin for `self`: the root's identity key (hex), null for none, 'unknown' when it can't be read. */
  pinnedRoot(): Promise<string | null | 'unknown'>;
  /** Real-time timers for the time box (tests inject their own). */
  timers?: Timers;
  /** Ends the check early (the sign-in ended). */
  signal?: AbortSignal;
  /** Chains whose served record both providers contradict (see the header): called at most once, never empty. */
  unverified?(chains: FingerprintChain[]): void;
}

const pathOf = (scopeId: string, who: IdentityRef): string => `${scopeId}#${who.provider}#${who.sub}#0`;

/**
 * The two providers' reads, shared: one request per provider, method and arguments, whoever asks (the early check and
 * D980's early path reads, spec "The early check reuses reads already in flight"). Sharing a read, never a judgement:
 * each caller judges the answer by its own rules. Every promise is settled (no unhandled rejection when nobody awaits
 * it). Only for one sign-in: never kept across sign-ins. A read that failed is forgotten once it has settled (askers
 * already waiting share the failure; a later ask reads again), so a retry (`retryOnce`) is a real second request.
 */
export function sharedViews(views: IndependentViews): IndependentViews {
  const share = (read: ViewRead): ViewRead => {
    const memo = new Map<string, Promise<unknown>>();
    return (method, args) => {
      const key = `${method}|${JSON.stringify(args)}`;
      let p = memo.get(key);
      if (!p) {
        const made = Promise.resolve().then(() => read(method, args));
        made.catch(() => {
          if (memo.get(key) === made) memo.delete(key);
        });
        memo.set(key, made);
        p = made;
      }
      return p;
    };
  };
  return { primary: share(views.primary), second: share(views.second) };
}

/**
 * Each provider's read made once more if it fails (step 0: one failed read on sandbox-dev's providers cost the sign-in
 * its early display, and before step 0 its confirm). On top of `sharedViews`, which forgets the failure, so the second
 * try is a new request to the same provider (never the other one: each provider is still read alone).
 */
export function retryOnce(views: IndependentViews): IndependentViews {
  const again = (read: ViewRead): ViewRead => (method, args) => Promise.resolve().then(() => read(method, args)).catch(() => read(method, args));
  return { primary: again(views.primary), second: again(views.second) };
}

async function viewOf(read: ViewRead, path: string): Promise<FingerprintsViewAnswer | null> {
  try {
    return parseFingerprintsView(await read(FINGERPRINTS_VIEW, fingerprintsViewArgs(path)));
  } catch {
    return null;
  }
}

async function identityOn(read: ViewRead, scopeId: string, who: IdentityRef): Promise<IdentityView | null> {
  try {
    return parseIdentityView(await read('get_identity', { scope_id: scopeId, provider: who.provider, sub: who.sub }));
  } catch {
    return null;
  }
}

/** Resolves with `p`'s value, or `fallback` once `ms` (real time) passed or `signal` aborted. Never rejects. */
function within<T>(p: Promise<T>, ms: number, fallback: T, timers: Timers, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const finish = (v: T) => {
      if (done) return;
      done = true;
      timers.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(v);
    };
    const onAbort = () => finish(fallback);
    const timer = timers.setTimeout(() => finish(fallback), ms);
    if (signal?.aborted) return finish(fallback);
    signal?.addEventListener('abort', onAbort, { once: true });
    p.then(finish, () => finish(fallback));
  });
}

/**
 * The early check (see the header). Never rejects; resolves within EARLY_CHECK_TIMEOUT_MS. An answer after it is
 * dropped (and its salts zeroed). The lookup is the caller's: the check never aborts it.
 */
export function runEarlyCheck(i: EarlyCheckInput): Promise<EarlyCheckResult> {
  const timers = i.timers ?? realTimers;
  if (!i.views) return Promise.resolve({ kind: 'none', why: 'no_second_provider' });
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  i.signal?.addEventListener('abort', stop, { once: true });
  // Every answer the lookup gives, whenever it comes: its salts are zeroed once the check is over, used or not.
  const answers: EarlyLookupAnswer[] = [];
  let over = false;
  const lookup = (): Promise<EarlyLookupAnswer | null> =>
    Promise.resolve()
      .then(() => i.lookup())
      .then((a) => {
        if (a) answers.push(a);
        if (over) zeroAll(answers);
        return a;
      });
  // Shared within the check too, so confirmPath's reads of the identity are the ones the check already made; a failed
  // read is made once more.
  const run = check({ ...i, lookup }, retryOnce(sharedViews(i.views)), ctl.signal, timers);
  return within<EarlyCheckResult>(run, EARLY_CHECK_TIMEOUT_MS, { kind: 'none', why: 'timeout' }, timers, i.signal).finally(() => {
    over = true;
    zeroAll(answers);
    ctl.abort();
    i.signal?.removeEventListener('abort', stop);
  });
}

function zeroAll(answers: EarlyLookupAnswer[]): void {
  for (const a of answers) if (a.known) for (const e of a.entries) e.salt.fill(0);
}

async function check(i: EarlyCheckInput, views: IndependentViews, signal: AbortSignal, timers: Timers): Promise<EarlyCheckResult> {
  const { scopeId, self } = i;
  const ownPath = pathOf(scopeId, self);
  // All at once: the lookup (the caller's, with its own limit; waited for here, never aborted), the identity on each
  // provider, and the own path's entries on each (a guess right for most users; a member's are read once the path is
  // known).
  const lookup = within<EarlyLookupAnswer | null>(Promise.resolve().then(() => i.lookup()), EARLY_LOOKUP_TIMEOUT_MS, null, timers, signal);
  const viaP = identityOn(views.primary, scopeId, self);
  const viaS = identityOn(views.second, scopeId, self);
  const ownViews = [viaOwn(views.primary, ownPath), viaOwn(views.second, ownPath)] as const;

  const [p, s] = await Promise.all([viaP, viaS]);
  if (!p || !s) return none('identity_unread');
  if (p.status === 'pending') return none('pending_member');
  const member = p.status === 'member';
  const pathIdentity = member ? p.root : self;
  if (!pathIdentity) return none('path_unconfirmed');
  try {
    // D263's own rules, unchanged: both providers agree on the identity (and a member's link start), a member's root is
    // an account root on both, an own path is "own" on both. Its reads are the shared ones above (no second request).
    await confirmPath({ scopeId, via: self, viaView: p, path: pathIdentity, views });
  } catch {
    return none('path_unconfirmed');
  }
  const path = pathOf(scopeId, pathIdentity);

  // A first-ever sign-in: an own path both providers say was never opened. No address exists; no lookup needed.
  if (!member && p.opened === false && s.opened === false) return { kind: 'new', path };

  const fingerprintReads = member ? [viewOf(views.primary, path), viewOf(views.second, path)] : ownViews;
  const [answer, vp, vs] = await Promise.all([lookup, fingerprintReads[0], fingerprintReads[1]]);
  if (answer === null) return none('lookup_failed');
  if (!answer.known) return none('lookup_unknown');
  if (answer.path !== path) return none('path_differs');
  if (!vp || !vs) return none('view_unread');
  if (vp.generation !== answer.generation || vs.generation !== answer.generation) return none('generation_differs');

  const chains: VerifiedChain[] = [];
  const unverified: FingerprintChain[] = [];
  // Over (timed out or aborted): the salts may be zeroed already, so nothing recomputed now could be told as unverified.
  const live = !signal.aborted;
  for (const e of answer.entries) {
    const onP = vp.entries.get(e.chain);
    const onS = vs.entries.get(e.chain);
    let mine: Uint8Array | null = null;
    try {
      mine = walletFingerprint({ signer: i.signer, path, generation: answer.generation, derivationVersion: EARLY_DERIVATION_VERSION, chain: e.chain, address: e.address, salt: e.salt });
    } catch {
      mine = null;
    } finally {
      e.salt.fill(0);
    }
    // Both providers' entries, each equal to the one recomputed here (constant time; the length is not secret).
    const pass = mine !== null && onP !== undefined && onS !== undefined && bytesEqual(mine, onP) && bytesEqual(mine, onS);
    if (pass) chains.push({ chain: e.chain, address: e.address, state: e.state });
    else if (onP !== undefined && onS !== undefined && bytesEqual(onP, onS) && (mine === null || !bytesEqual(mine, onP))) unverified.push(e.chain);
  }
  if (live && unverified.length > 0) {
    try {
      i.unverified?.(FINGERPRINT_CHAINS.filter((c) => unverified.includes(c)));
    } catch {
      // A report never touches the check.
    }
  }
  if (chains.length === 0) return none('no_chain_passed');

  let pinNamesRoot = true;
  if (member) {
    const pin = await i.pinnedRoot().catch(() => 'unknown' as const);
    pinNamesRoot = typeof pin === 'string' && pin !== 'unknown' && pin === identityKeyHex(scopeId, pathIdentity.provider, pathIdentity.sub);
  }
  return { kind: 'found', path, generation: answer.generation, member, pinNamesRoot, memberPinRule: answer.memberPinRule, chains };
}

/** The own path's entries on one provider, started at once (shared: the same request serves a later read). */
function viaOwn(read: ViewRead, path: string): Promise<FingerprintsViewAnswer | null> {
  return viewOf(read, path);
}

const none = (why: EarlyNoneReason): EarlyCheckResult => ({ kind: 'none', why });
