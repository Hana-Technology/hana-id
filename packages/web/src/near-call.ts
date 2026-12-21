// One NEAR JSON-RPC call from a Hana page (the vault and the export window: get_session re-syncs, registry views, tx
// polling), with the manifest's optional `rpcFallback` (docs/batch-b-spec.md Q9). The call goes to the primary `rpc`;
// only when that fails (a network error, no answer within the timeout, an HTTP error, a body that isn't a JSON object,
// or a body the caller can't use) does the same request go to the fallback. Each call's answer comes whole from one
// endpoint: nothing is ever combined from both. The next call starts at the primary again.
//
// A lying endpoint can do more than fail: the pairing check proves only that a CKD answer is the key *of the path the
// vault asked about*, so a view that names another identity's path (a member's account root) must not come from one
// provider alone. Those reads use `independentEndpoints` and `nearCallAt`, which ask each provider separately
// (../path-check.ts, D263). Every CKD result still passes the pairing check against the pinned network key, and a
// re-synced session must carry the vault's own scope and path.
//
// The second provider of those reads is a short pinned list (`secondEndpoints`: `rpcFallback`, then the manifest's
// `rpcFallbackSpares`): the next one is asked only when the one before FAILED, never for an answer (../path-check.ts
// `firstAnswerInTurn`). The plain calls above keep `rpc` then `rpcFallback` alone.
//
// One request goes to `rpcFallback` while the primary works, and is not a read: the vault's warm-up (D994,
// vault/near.ts `warmSecond`), once per Google sign-in, to open the connection; its answer is never read.

import { fromUtf8 } from '@hana-id/core';
import { SAFE_NEAR_ORIGIN_RE } from './near-origin.ts';

export { SAFE_NEAR_ORIGIN_RE };

type Fetch = typeof fetch;

/** How long an endpoint gets to answer before the call moves to the fallback (or fails). */
export const NEAR_RPC_TIMEOUT_MS = 8_000;

export interface NearEndpoints {
  /** Manifest `rpc`. */
  readonly rpc: string;
  /** Manifest `rpcFallback` (https), when the env sets one. */
  readonly rpcFallback?: string | undefined;
  /** Manifest `rpcFallbackSpares`: the second providers after `rpcFallback`, for the reads made on two providers only. */
  readonly rpcFallbackSpares?: readonly string[] | undefined;
}


/** The longest list of second providers a two-provider read tries (`rpcFallback` and its spares together). */
export const MAX_SECOND_PROVIDERS = 3;

export interface NearCallOptions {
  /** JSON-RPC `id`. */
  id: string;
  /** Whether an endpoint's body is an answer the caller can use; false moves to the next endpoint. Default: any object. */
  usable?: (body: Record<string, unknown>) => boolean;
  timeoutMs?: number;
  /** The caller's own signal (a login's): its abort ends the call too, beside the timeout. */
  signal?: AbortSignal;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Whether a JSON-RPC body carries an error: an `error` member that is neither absent nor `null`. `"error": null`
 * beside a result is no error (some nodes send it), so it can't turn an answer into a failure that the second
 * providers' list would skip past.
 */
export const hasRpcError = (body: { readonly error?: unknown }): boolean => body.error !== undefined && body.error !== null;

/**
 * An endpoint answered, but not in shape: a body that isn't JSON or isn't an object, or (for a view read alone) a
 * result that isn't one. An answer, not a failed read: a read made once more after a failure
 * (../path-check.ts `retryAfterPause`) is never made again for it.
 */
export class NearMalformedAnswer extends Error {}

/** The endpoints a call tries, in order: the primary, then the fallback (unless it is the same URL). */
export function nearEndpoints(e: NearEndpoints): string[] {
  return e.rpcFallback && e.rpcFallback !== e.rpc ? [e.rpc, e.rpcFallback] : [e.rpc];
}

async function callOne(fetchFn: Fetch, url: string, body: string, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const ctl = new AbortController();
  const timer = globalThis.setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal,
    });
    if (!res.ok) throw new Error(`NEAR RPC HTTP ${res.status}`);
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch (e) {
      // A body that isn't JSON is an answer out of shape; a body cut off (a network failure, a timeout) is a failure.
      throw e instanceof SyntaxError ? new NearMalformedAnswer('NEAR RPC: malformed response') : e;
    }
    if (!isObj(parsed)) throw new NearMalformedAnswer('NEAR RPC: malformed response');
    return parsed;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * The two providers a confirmation reads separately (D263): the primary and the fallback, or null when the env has no
 * fallback (a path through another identity can then never be confirmed, and is refused).
 */
export function independentEndpoints(e: NearEndpoints): readonly [string, string] | null {
  return e.rpcFallback && sameEndpoint(e.rpcFallback, e.rpc) === false ? [e.rpc, e.rpcFallback] : null;
}

/**
 * The second providers of a read made on two providers, in the order they are tried: `rpcFallback`, then each
 * `rpcFallbackSpares` entry whose origin is plain (SAFE_NEAR_ORIGIN_RE) and neither `rpc`'s nor an earlier entry's
 * (the manifest refuses the others; this drops them again), at most MAX_SECOND_PROVIDERS. Empty when the env has no independent second provider.
 */
export function secondEndpoints(e: NearEndpoints): readonly string[] {
  const pair = independentEndpoints(e);
  if (!pair) return [];
  const originOf = (u: string): string | null => {
    try {
      return new URL(u).origin;
    } catch {
      return null;
    }
  };
  const taken = new Set([originOf(pair[0]), originOf(pair[1])]);
  const out = [pair[1]];
  for (const url of e.rpcFallbackSpares ?? []) {
    const o = originOf(url);
    if (out.length >= MAX_SECOND_PROVIDERS) break;
    if (o === null || !SAFE_NEAR_ORIGIN_RE.test(o) || taken.has(o)) continue;
    taken.add(o);
    out.push(url);
  }
  return out;
}

/**
 * Whether two endpoint URLs name the same endpoint once normalised (`https://x` and `https://X/` are one), or null
 * when either isn't a URL (then they are treated as not independent).
 */
function sameEndpoint(a: string, b: string): boolean | null {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return null;
  }
}

/**
 * One endpoint's body judged for a read of the second providers' list (../path-check.ts `firstAnswerInTurn`): the
 * body when `usable`; an error body the caller can't use is a FAILED read (plain Error: the next entry may be asked);
 * a body with no error that the caller can't use is an answer out of shape (NearMalformedAnswer: final, never
 * skipped past).
 */
export function usableOrMalformed(body: Record<string, unknown>, usable: (body: Record<string, unknown>) => boolean, method: string): Record<string, unknown> {
  if (usable(body)) return body;
  if (hasRpcError(body)) throw new Error(`NEAR RPC: ${method} failed`);
  throw new NearMalformedAnswer(`NEAR RPC: ${method} answered out of shape`);
}

/** One endpoint's usable body, with no fallback; throws when it fails or the body isn't usable. */
export async function nearCallAt(url: string, fetchFn: Fetch, method: string, params: unknown, o: NearCallOptions): Promise<Record<string, unknown>> {
  const answer = await callOne(fetchFn, url, JSON.stringify({ jsonrpc: '2.0', id: o.id, method, params }), o.timeoutMs ?? NEAR_RPC_TIMEOUT_MS, o.signal);
  if (!(o.usable ?? (() => true))(answer)) throw new Error(`NEAR RPC: ${method} failed`);
  return answer;
}

/**
 * A view's value from one endpoint's body, read alone (`independent()`'s reads): the contract's JSON. An error answer
 * is a failed read (throws Error); a body with no error and no result bytes, or bytes that aren't JSON, is an answer
 * out of shape (throws NearMalformedAnswer).
 */
export function independentViewValue(body: Record<string, unknown>, method: string): unknown {
  if (hasRpcError(body)) throw new Error(`NEAR RPC: ${method} failed`);
  const raw = isObj(body.result) ? body.result.result : undefined;
  if (!Array.isArray(raw) || !raw.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) throw new NearMalformedAnswer(`NEAR RPC: ${method} returned no result`);
  try {
    return JSON.parse(fromUtf8(Uint8Array.from(raw as number[]))) as unknown;
  } catch {
    throw new NearMalformedAnswer(`NEAR RPC: ${method} returned no JSON`);
  }
}

/** The body of the first endpoint that answers usably; throws when none does. */
export async function nearCall(endpoints: NearEndpoints, fetchFn: Fetch, method: string, params: unknown, o: NearCallOptions): Promise<Record<string, unknown>> {
  const body = JSON.stringify({ jsonrpc: '2.0', id: o.id, method, params });
  const usable = o.usable ?? (() => true);
  let last: unknown = new Error('NEAR RPC: no endpoint');
  for (const url of nearEndpoints(endpoints)) {
    try {
      const answer = await callOne(fetchFn, url, body, o.timeoutMs ?? NEAR_RPC_TIMEOUT_MS, o.signal);
      if (usable(answer)) return answer;
      last = new Error(`NEAR RPC: ${method} failed`);
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error('NEAR RPC failed');
}

/**
 * NEAR's "not known (yet)" answers to EXPERIMENTAL_tx_status: an answer about the transaction (keep polling), not an
 * endpoint failure. Any other error moves to the fallback.
 */
export function isPendingTxError(error: unknown): boolean {
  if (!isObj(error)) return false;
  const cause = isObj(error.cause) ? error.cause.name : undefined;
  return cause === 'UNKNOWN_TRANSACTION' || cause === 'TIMEOUT_ERROR' || error.name === 'TIMEOUT_ERROR';
}
