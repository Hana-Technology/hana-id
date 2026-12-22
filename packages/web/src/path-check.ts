// A path that is not the signed-in identity's own, confirmed on two independent NEAR RPC providers (D263).
//
// The CKD pairing check only proves that an answer is the MPC's key *for the path the vault asked about*. When the
// vault derives its own identity's path, a lying RPC can't steer it anywhere useful: an answer that pairs for that
// path is the user's own key. But a `get_identity` view that says "member of root R" makes the vault compute R's path,
// and whoever knows S for R (R's owner) can forge `{big_y = y·G1, big_c = S + y·A}` for the vault's public `A`; the CKD
// outcome comes from the same RPC (the API's NEAR_RPC is the same provider). The user would then deposit into a wallet
// the attacker holds. So whenever the path is another identity's, the view that named it must be read again on each of
// two providers separately (the manifest's `rpc` and a second provider, never one through the other), each must agree on
// status, root and key (and, for a member, the link's start time `effective_at_ms`, D962), and the root's own
// `get_identity` must show it is an account root (own, its computed key) on both. A provider that can't be reached, or
// no second provider at all, refuses: the vault never falls back to the own path when a member view can't be confirmed.
//
// The second provider is the first of a short pinned list (`rpcFallback`, then `rpcFallbackSpares`) that answers: the
// next one is asked only when the one before FAILED (`firstAnswerInTurn`), never because of what an answer says. So a
// disagreeing or malformed answer from the second provider is final, and `rpc` is never replaced: still `rpc` and one
// second provider, agreeing, or nothing.
//
// SECURITY: views are public; nothing secret passes here. The answer is a refusal or nothing.
import { type IdentityRef, type IdentityView, identityKeyHex, parseIdentityView } from '@hana-id/core';
import { NEAR_RPC_TIMEOUT_MS, NearMalformedAnswer } from './near-call.ts';

/** A view call's own options: `timeoutMs` shortens that one request's time limit (never lengthens it). */
export interface ViewReadOptions {
  timeoutMs?: number;
}

/** One provider's view call: a view of the signer at optimistic finality, as parsed JSON, from that provider only. */
export type ViewRead = (method: string, args: unknown, o?: ViewReadOptions) => Promise<unknown>;

/**
 * The two providers a path is confirmed on, each read alone (no fallback from one to the other). `second` may try
 * the env's second providers in turn (`firstAnswerInTurn`); `primary` is `rpc` alone.
 */
export interface IndependentViews {
  primary: ViewRead;
  second: ViewRead;
}

export type PathCheckReason =
  /** No second provider is configured, or a provider didn't answer: the path can't be confirmed (try again). */
  | 'path_unconfirmed'
  /** The providers disagree, or a view isn't the identity asked about: a lying RPC, or a link changing right now. */
  | 'path_disputed';

export class PathCheckError extends Error {
  constructor(readonly reason: PathCheckReason) {
    super(reason === 'path_unconfirmed' ? 'The wallet this sign-in opens could not be confirmed on NEAR' : 'NEAR providers disagree about the wallet this sign-in opens');
  }
}

const sameRef = (a: IdentityRef | null, b: IdentityRef | null): boolean => (a === null || b === null ? a === b : a.provider === b.provider && a.sub === b.sub);

/** Same status, root and key: what decides a path. */
export const sameIdentityView = (a: IdentityView, b: IdentityView): boolean => a.key === b.key && a.status === b.status && sameRef(a.root, b.root);

async function read(r: ViewRead, scopeId: string, who: IdentityRef): Promise<IdentityView | 'unreachable' | 'malformed'> {
  let raw: unknown;
  try {
    raw = await r('get_identity', { scope_id: scopeId, provider: who.provider, sub: who.sub });
  } catch {
    return 'unreachable';
  }
  try {
    return parseIdentityView(raw);
  } catch {
    return 'malformed';
  }
}

export interface PathConfirmInput {
  scopeId: string;
  /** The identity whose view named the path (the signed-in one, or a link judgement's target side). */
  via: IdentityRef;
  /** That view, as first read. */
  viaView: IdentityView;
  /** The identity whose own path the vault will derive. */
  path: IdentityRef;
  /** The two providers, or null when the env has no second one. */
  views: IndependentViews | null;
}

/**
 * Confirms `path` on both providers (see the header). Throws PathCheckError; returns nothing when confirmed. Both
 * providers are asked side by side, and every answer must be in before the verdict, so a fast liar can't race it.
 */
export async function confirmPath(i: PathConfirmInput): Promise<void> {
  if (!i.views) throw new PathCheckError('path_unconfirmed');
  const { primary, second } = i.views;
  const rootToo = !sameRef(i.via, i.path);
  const [p, s, pr, sr] = await Promise.all([
    read(primary, i.scopeId, i.via),
    read(second, i.scopeId, i.via),
    rootToo ? read(primary, i.scopeId, i.path) : Promise.resolve(null),
    rootToo ? read(second, i.scopeId, i.path) : Promise.resolve(null),
  ]);
  const answers = [p, s, pr, sr];
  if (answers.includes('malformed')) throw new PathCheckError('path_disputed');
  if (answers.includes('unreachable')) throw new PathCheckError('path_unconfirmed');
  const viaKey = identityKeyHex(i.scopeId, i.via.provider, i.via.sub);
  for (const v of [p, s] as IdentityView[]) {
    if (v.key !== viaKey || !sameIdentityView(v, i.viaView)) throw new PathCheckError('path_disputed');
    // D962: a member's link start time (the member's notice shows it, and the link's id hashes it) is the chain's too.
    if (i.viaView.status === 'member' && v.effectiveAtMs !== i.viaView.effectiveAtMs) throw new PathCheckError('path_disputed');
  }
  if (rootToo) {
    // The path must be what the view says: the root of the account (via's root), and an account root is "own".
    if (!sameRef(i.viaView.root, i.path)) throw new PathCheckError('path_disputed');
    const rootKey = identityKeyHex(i.scopeId, i.path.provider, i.path.sub);
    for (const v of [pr, sr] as IdentityView[]) {
      if (v.key !== rootKey || v.status !== 'own' || v.root !== null) throw new PathCheckError('path_disputed');
    }
  } else if (i.viaView.status !== 'own') {
    throw new PathCheckError('path_disputed');
  }
}

/** The least pause before a failed read is made once more (`retryAfterPause`). */
export const VIEW_RETRY_PAUSE_MS = 300;
/**
 * Up to this much more, at random, so reads that failed together (one sign-in's burst) are spread over more than a
 * second when they are made again, not all inside one rate-limit window. Pause and jitter still leave the retry at
 * least VIEW_RETRY_MIN_MS of an 8 s read.
 */
export const VIEW_RETRY_JITTER_MS = 1_200;
/** A retry is made only when at least this much of the read's time is left after the pause. */
export const VIEW_RETRY_MIN_MS = 1_000;
/** The next second provider is asked only when at least this much of the read's time is left (`firstAnswerInTurn`). */
export const NEXT_PROVIDER_MIN_MS = VIEW_RETRY_MIN_MS;

export interface InTurnOptions {
  /** The read's whole time, every provider's try together: the reader's own per-request limit. */
  boundMs: number;
  /** A monotonic clock (ms). Default performance.now. */
  now?: () => number;
  /** The caller's (a sign-in's): once aborted, no further provider is asked. */
  signal?: AbortSignal;
}

/**
 * The first answer of `tries` (one per second provider, in the manifest's order), each asked alone and only after the
 * one before FAILED: a network error, an HTTP error (429, 5xx), an error answer, the request's own time limit, as
 * `retryAfterPause` counts failures. An answer ends it, whatever it says: a disagreeing answer is returned for the
 * caller to judge, and a malformed one (`NearMalformedAnswer`) is thrown as it is, so neither can be skipped past by
 * asking another provider. An aborted sign-in asks no further provider.
 *
 * One time bound for the list (`boundMs`, the reader's own per-request limit): the first gets all of it, each next
 * one only what is left, and none is asked with less than NEXT_PROVIDER_MIN_MS left. So a read with a list takes no
 * longer than the same read with one second provider did. Each try is given its share as `timeoutMs`.
 */
export async function firstAnswerInTurn<T>(tries: readonly ((timeoutMs: number) => Promise<T>)[], o: InTurnOptions): Promise<T> {
  const now = o.now ?? (() => performance.now());
  const began = now();
  let last: unknown = new Error('NEAR RPC: no second provider');
  for (const [i, ask] of tries.entries()) {
    const left = o.boundMs - (now() - began);
    if (i > 0 && left < NEXT_PROVIDER_MIN_MS) break;
    try {
      return await ask(i === 0 ? o.boundMs : left);
    } catch (e) {
      if (e instanceof NearMalformedAnswer || o.signal?.aborted) throw e;
      last = e;
    }
  }
  throw last;
}

export interface RetryAfterPauseOptions {
  /** Timers for the pause and the retry's own limit (the vault's, or a test's). Default the global ones. */
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  /** A monotonic clock (ms). Default performance.now. */
  now?: () => number;
  /**
   * A read's whole time, first try, pause and retry together: the reader's own per-request limit (the vault passes
   * its NearView's `viewTimeoutMs`, which may be shorter). Default NEAR_RPC_TIMEOUT_MS.
   */
  boundMs?: number;
  /** [0, 1): the jitter. Default Math.random. */
  random?: () => number;
  /** The caller's (a sign-in's): once aborted, nothing is made again. */
  signal?: AbortSignal;
}

/**
 * Each provider's read made once more, after a short pause with jitter, when it FAILED (the passkey check's reads,
 * 2026-12-15: one provider's per-IP limit, HTTP 429, answered a burst of reads with failures and the check said
 * `chain_unreadable`). A failure is a read that gave no answer: a network error, an HTTP error (429, 5xx), an error
 * answer, the request's own time limit. Never made again: an answer (whatever its content: a disagreement is judged
 * by the caller, after both answers are in), a malformed answer (`NearMalformedAnswer`, or a shape the caller's parser
 * refuses: parsing happens after this), an aborted sign-in. The second try goes to the SAME provider (each is still
 * read alone, never one through the other), so the two-provider rule is exactly as strong: both providers' answers,
 * agreeing, or nothing. A `second` that tries a list (`firstAnswerInTurn`) is made again as a whole: its list once
 * more, from the first entry, in what is left of the same bound.
 *
 * All within one read's existing time bound (`boundMs`: the reader's own per-request limit): the retry is made only
 * when the pause and VIEW_RETRY_MIN_MS still fit, and the time left is measured again AFTER the pause (a hidden tab's
 * throttled timer can stretch it), so the retry gets only what is really left (passed as its own limit, and enforced
 * here too) or is not made. A read that used its whole time (a timeout) is therefore not made again: the sign-in
 * never waits longer than before.
 */
export function retryAfterPause(views: IndependentViews, o?: RetryAfterPauseOptions): IndependentViews;
export function retryAfterPause(views: IndependentViews | null, o?: RetryAfterPauseOptions): IndependentViews | null;
export function retryAfterPause(views: IndependentViews | null, o: RetryAfterPauseOptions = {}): IndependentViews | null {
  if (!views) return null;
  const bound = o.boundMs ?? NEAR_RPC_TIMEOUT_MS;
  const random = o.random ?? Math.random;
  const timers = o.timers ?? { setTimeout: (fn: () => void, ms: number): unknown => globalThis.setTimeout(fn, ms), clearTimeout: (h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>) };
  const now = o.now ?? (() => performance.now());
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const handle = timers.setTimeout(() => {
        o.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        timers.clearTimeout(handle);
        resolve();
      };
      o.signal?.addEventListener('abort', onAbort, { once: true });
    });
  const limited = <T>(p: Promise<T>, ms: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const handle = timers.setTimeout(() => reject(new Error('NEAR RPC: no answer in time')), ms);
      p.then(
        (v) => {
          timers.clearTimeout(handle);
          resolve(v);
        },
        (e: unknown) => {
          timers.clearTimeout(handle);
          reject(e);
        },
      );
    });
  const again =
    (read: ViewRead): ViewRead =>
    async (method, args) => {
      const began = now();
      try {
        return await read(method, args);
      } catch (e) {
        if (e instanceof NearMalformedAnswer || o.signal?.aborted) throw e;
        const wait = VIEW_RETRY_PAUSE_MS + Math.floor(Math.min(Math.max(random(), 0), 0.999) * VIEW_RETRY_JITTER_MS);
        if (bound - (now() - began) - wait < VIEW_RETRY_MIN_MS) throw e;
        await pause(wait);
        if (o.signal?.aborted) throw e;
        // Measured again: the pause may have lasted longer than asked (a throttled timer in a hidden tab).
        const left = bound - (now() - began);
        if (left < VIEW_RETRY_MIN_MS) throw e;
        return limited(read(method, args, { timeoutMs: left }), left);
      }
    };
  return { primary: again(views.primary), second: again(views.second) };
}
