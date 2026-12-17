// D1077: the owner's "end every session" time (`sessions_valid_from_ms`, the contract's floor: a session opened before
// it reads as absent on chain) applied to the vault's shares, so a still-unlocked browser profile can no longer get its
// K_s back from POST /v1/vault/unlock once the owner has acted (docs/security.md "Ending every session").
//
// - The chain's value is kept in one D1 row per signer (`sessions_floor`, migration 0050), refreshed off the request
//   path: every minute by the API's cron (cron-run.ts `runScheduled`), by staff's "refresh now" (AdminRpc
//   `refreshSessionsFloor`), and by a request that finds the row stale (FLOOR_FRESH_MS). Each refresh reads `get_config`
//   from every configured provider on its own (NEAR_RPC and each fallback), with the time of the block it answered
//   from. A read is good when the answer has the documented shape, its block is under FLOOR_BLOCK_MAX_AGE_MS old and
//   the value is not past now + FLOOR_FUTURE_MARGIN_MS. The stored floor becomes the highest of the stored value and
//   every good read (a MAX in the statement): the value only rises on chain, so the highest honest answer is the right
//   one, one lagging provider can't hide a raise, and nothing can lower it. No request value, header or staff input
//   ever reaches the row: "refresh now" carries nothing, it only makes the API read the chain.
// - Unlock, wake and touch read the row inside the share's own statement (shares.ts `getShare`: two sub-selects by
//   primary key, no added round trip), and the statement that moves the share carries the same condition
//   (`advanceShare`), so a raise that lands in between still refuses. A cut-off share is revoked with its wrapped key
//   blanked and answered `410 share_revoked`, as any revoked share.
// - When the row is stale (FLOOR_FRESH_MS) but inside FLOOR_GRACE_MS, the request is judged by the stored floor at once
//   and a refresh starts behind it (`waitUntil`, one at a time per isolate), so the unlock waits for no chain call (PR
//   422's review: unlock must feel instant). Only past the grace, or with no row, does the request wait for its own
//   read, all providers side by side and REQUEST_READ_TIMEOUT_MS in all, no 429 retried, done REQUEST_SETTLE_MS after
//   all providers but one have answered and at least two of the answers are good reads (failures never count toward
//   it: while fewer than two reads are good every provider still in flight gets the whole bound; never one provider
//   alone while others may still answer; a read with one good read, or with a provider not waited for, keeps the row
//   fresh ONE_READ_FRESH_MS, not FLOOR_FRESH_MS, so the next read comes soon), and its
//   result reused by the isolate's requests for REQUEST_SHARE_MS (`requestRead`: a value, never another request's
//   promise; D1082); no good
//   read then: `503 sessions_floor_unavailable` (nothing revoked, nobody signed out: the vault treats it as no answer).
// - A raise ends what already exists (`sweepFloor`): every live share cut off by the new floor is revoked and blanked,
//   in pages, then `swept_ms` moves up; a run that stops half way is continued by the next.
import { CallBudget, OutOfBudget, isSubrequestLimit } from '../call-limit.ts';
import { eventId } from '../changes/guard.ts';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { type Rpc, RpcError, RpcHealth, nearRpcEndpoint, rpcEndpoints } from '../near/rpc.ts';
import { NULL_OPENED_MARGIN_MS, cutOff, cutOffSql, floorSql, notCutOffSql } from './floor-sql.ts';
import { BLANK_SHARE } from './shares.ts';

export { NULL_OPENED_MARGIN_MS, cutOff, cutOffSql, floorSql, notCutOffSql };

/** Under this age the stored floor is used as it is: no chain call on the request (two missed cron runs tolerated). */
export const FLOOR_FRESH_MS = 3 * 60_000;
/** Past this age with no good read, unlock, wake and touch answer 503 `sessions_floor_unavailable` (D1077 answer 1a). */
export const FLOOR_GRACE_MS = 15 * 60_000;
/** A read from a block older than this is not a good read (a node answering from an old block). */
export const FLOOR_BLOCK_MAX_AGE_MS = 60_000;
/** A value past now + this is refused (the contract never lets the floor pass the block time). */
export const FLOOR_FUTURE_MARGIN_MS = 2 * 60_000;
/**
 * A request's own read (only past the grace, or with no row) waits at most this long in all: the view and its block's
 * time together, every provider side by side. The design's 1.5 s, as a total, not per call.
 */
export const REQUEST_READ_TIMEOUT_MS = 1_500;
/** The sweep's page and its pages per run (a run that doesn't finish leaves `swept_ms`; the next run continues). */
export const SWEEP_PAGE = 2_000;
export const SWEEP_PAGES_PER_RUN = 10;

export interface FloorRow {
  floorMs: number;
  checkedAt: number;
  sweptMs: number;
}

export async function getFloorRow(db: D1Database, signer: string): Promise<FloorRow | null> {
  const r = await db.prepare('SELECT floor_ms, checked_at, swept_ms FROM sessions_floor WHERE signer = ?1').bind(signer).first<{ floor_ms: number; checked_at: number; swept_ms: number }>();
  return r ? { floorMs: r.floor_ms, checkedAt: r.checked_at, sweptMs: r.swept_ms } : null;
}

/**
 * Why one provider's read was not good (D1082: logged per provider with its host, never the URL: its path or query can
 * carry an API key). From the transport (as near/rpc.ts fails over): `timeout` (its own or the read's whole bound),
 * `network`, `http_429`, `http_5xx`, `not_jsonrpc` (no JSON-RPC answer, e.g. an HTML page), `not_synced`; `rpc_error`
 * (the node answered a JSON-RPC error, e.g. "THIS ENDPOINT IS DEPRECATED" on a 403); or from the answer: `shape`,
 * `no_block_time`, `old_block`, `future_value`; `subrequest_limit` when the platform refused the fetch (the
 * invocation's subrequests spent, D1141: the provider was never asked); `internal` for anything else.
 */
export type FloorReadFailure =
  | 'timeout'
  | 'network'
  | 'http_429'
  | 'http_5xx'
  | 'not_jsonrpc'
  | 'not_synced'
  | 'rpc_error'
  | 'shape'
  | 'no_block_time'
  | 'old_block'
  | 'future_value'
  | 'subrequest_limit'
  | 'out_of_budget'
  | 'internal';
/** Which call a failed read stopped at: the `get_config` view or the `block` read for its time. */
export type FloorReadStep = 'view' | 'block';
export type FloorRead =
  | { ok: true; floorMs: number; retries?: number }
  | {
      ok: false;
      reason: FloorReadFailure;
      /** The HTTP status, when the provider answered one. */
      status?: number;
      step?: FloorReadStep;
      /** `old_block`: how old the block was (ms). */
      blockAgeMs?: number;
      /** How many times a 429 was retried before this result (D1082). */
      retries?: number;
    };

/** D1082: a provider's 429 is retried at most this many times within the read's bound, after a jittered wait. */
export const FLOOR_429_RETRIES = 2;
/**
 * D1082 (PR 429's review): at most this many 429 retries in one run, over every provider together, so the cron's
 * worst case is 2 fetches per provider + this (10 with four providers) of the free plan's 50 outside fetches a run
 * (docs/operations.md "The providers it reads"). A request's own read retries nothing.
 */
export const FLOOR_RUN_RETRIES = 2;
/** A provider's read: the `get_config` view and its block's time (readFloorAt), one fetch each. */
export const FLOOR_CALLS_PER_PROVIDER = 2;
/** The cron's read at most, with this many providers (D1141, docs/operations.md "The API cron's call budget"). */
export const floorRunCalls = (endpoints: number): number => FLOOR_CALLS_PER_PROVIDER * endpoints + FLOOR_RUN_RETRIES;
/**
 * A request's own read (D1082, PR 429's reviews): once every provider but one has answered (all of them with two or
 * fewer) and at least two answers (REQUEST_GOOD_QUORUM, or all of them with fewer providers) are good reads, the last
 * gets at most this much longer, so a provider slower than the request's bound (Intear: about 1.3 s a call) never
 * holds the request up, and no single provider decides while others may still answer. A failed read never counts
 * toward the good ones: two fast failures and one good read wait for the rest (the security review after PR 429).
 */
export const REQUEST_SETTLE_MS = 250;
/** Good reads a request's read needs before it stops waiting for a provider still in flight (fewer providers: all). */
export const REQUEST_GOOD_QUORUM = 2;
/**
 * A request's read whose good read came from one provider alone, with others configured, or that stopped waiting for
 * a provider, keeps the row fresh this long, not FLOOR_FRESH_MS (its `checked_at` is recorded as if made
 * FLOOR_FRESH_MS - this earlier): a read that may have missed a provider's raise is read again soon.
 */
export const ONE_READ_FRESH_MS = 30_000;
/** How long a request's read result is reused by the isolate's other requests (a value with its time, never a promise). */
export const REQUEST_SHARE_MS = 2_000;
/** The wait before a 429's retry: FLOOR_429_WAIT_MS plus up to FLOOR_429_JITTER_MS at random. */
export const FLOOR_429_WAIT_MS = 150;
export const FLOOR_429_JITTER_MS = 250;
/** A retry is made only when this long is left of the bound after its wait (a call needs time to answer). */
export const FLOOR_RETRY_MIN_LEFT_MS = 300;

export interface FloorReadOptions {
  /** How many 429s this provider may retry (default FLOOR_429_RETRIES; 0 on a request's read). */
  max429Retries?: number;
  /** The run's retries left over every provider (default: no run limit); each retry takes one. */
  runRetries?: { left: number };
  /** The cron's cap on the run's fetches over every provider (D1141: floorRunCalls); none on a request's read. */
  budget?: CallBudget;
  /** The wall clock for the bound (default Date.now; `now` stays the judge's time). */
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 0 ≤ x < 1 (default Math.random): the jitter. */
  random?: () => number;
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A failed call's reason: the transport's when it gave no answer, `rpc_error` for a node's JSON-RPC error, else `shape`. */
function failureOf(err: unknown, step: FloorReadStep, retries: number): Extract<FloorRead, { ok: false }> {
  const extra = { step, ...(retries ? { retries } : {}) };
  if (isSubrequestLimit(err)) return { ok: false, reason: 'subrequest_limit', ...extra };
  if (err instanceof OutOfBudget) return { ok: false, reason: 'out_of_budget', ...extra };
  if (!(err instanceof RpcError)) return { ok: false, reason: 'shape', ...extra };
  const status = err.httpStatus !== undefined ? { status: err.httpStatus } : {};
  if (err.failover === undefined) return { ok: false, reason: err.rpc ? 'rpc_error' : 'internal', ...status, ...extra };
  return { ok: false, reason: err.failover, ...status, ...extra };
}

/**
 * One provider's `get_config().sessions_valid_from_ms`, with its block's own time. Its own Rpc over that one URL with
 * its own health record: no failover inside it, and nothing marked down for the isolate's other calls or the other
 * providers, so one provider's 429 never counts against another. A 429 (on the view or the block read) is retried up
 * to FLOOR_429_RETRIES times after a jittered wait while the bound leaves room (D1082): a provider that limits bursts
 * (shared Workers egress addresses) usually answers the next call. Never throws.
 */
export async function readFloorAt(url: string, signer: string, now: number, timeoutMs: number, opts: FloorReadOptions = {}): Promise<FloorRead> {
  const clock = opts.clock ?? Date.now;
  const sleep = opts.sleep ?? sleepMs;
  const random = opts.random ?? Math.random;
  const deadline = clock() + timeoutMs;
  let retries = 0;
  /** One call with the time left, retried on a 429 while the bound allows. */
  const attempt = async <T>(step: FloorReadStep, run: (rpc: Rpc) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; failure: Extract<FloorRead, { ok: false }> }> => {
    for (;;) {
      const left = deadline - clock();
      if (left <= 0) return { ok: false, failure: { ok: false, reason: 'timeout', step, ...(retries ? { retries } : {}) } };
      try {
        return { ok: true, value: await run(nearRpcEndpoint(url, { viewTimeoutMs: left, health: new RpcHealth(), ...(opts.budget ? { budget: opts.budget } : {}) })) };
      } catch (err) {
        const failure = failureOf(err, step, retries);
        // A Retry-After longer than the jittered wait is honoured; one the bound can't hold means no retry.
        const asked = err instanceof RpcError ? (err.retryAfterMs ?? 0) : 0;
        const wait = Math.max(asked, FLOOR_429_WAIT_MS + Math.floor(random() * FLOOR_429_JITTER_MS));
        const budget = opts.runRetries;
        if (failure.reason !== 'http_429' || retries >= (opts.max429Retries ?? FLOOR_429_RETRIES) || (budget && budget.left <= 0) || deadline - clock() - wait < FLOOR_RETRY_MIN_LEFT_MS) {
          return { ok: false, failure };
        }
        retries++;
        if (budget) budget.left--;
        await sleep(wait);
      }
    }
  };
  const view = await attempt('view', (rpc) => rpc.viewInBlock<unknown>(signer, 'get_config', {}, 'optimistic'));
  if (!view.ok) return view.failure;
  const { value, blockHash } = view.value;
  const done = retries ? { retries } : {};
  const floor = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as { sessions_valid_from_ms?: unknown }).sessions_valid_from_ms : undefined;
  if (!Number.isSafeInteger(floor) || (floor as number) < 0) return { ok: false, reason: 'shape', step: 'view', ...done };
  if (blockHash === null) return { ok: false, reason: 'no_block_time', step: 'view', ...done };
  const block = await attempt('block', (rpc) => rpc.blockTime(blockHash));
  if (!block.ok) return block.failure;
  const blockTime = block.value;
  const after = retries ? { retries } : {};
  if (blockTime === null) return { ok: false, reason: 'no_block_time', step: 'block', ...after };
  if (now - blockTime >= FLOOR_BLOCK_MAX_AGE_MS) return { ok: false, reason: 'old_block', blockAgeMs: now - blockTime, ...after };
  if ((floor as number) > now + FLOOR_FUTURE_MARGIN_MS) return { ok: false, reason: 'future_value', ...after };
  return { ok: true, floorMs: floor as number, ...after };
}

/** One provider's result, as the refresher returns it (and `floor:refresh` prints): its host only, never the URL. */
export interface FloorProviderResult {
  host: string;
  ok: boolean;
  /** `not_waited`: a request's read had a good read already and stopped waiting for this one (not a failure). */
  reason?: FloorReadFailure | 'not_waited';
  status?: number;
  step?: FloorReadStep;
  blockAgeMs?: number;
  retries?: number;
}

export interface FloorReads {
  /** The highest good read, or null when no read was good. */
  best: number | null;
  good: number;
  /** Reads that failed (one a request stopped waiting for is neither good nor failed). */
  failed: number;
  /** Every provider's result, in the API's endpoint order (NEAR_RPC first). */
  providers: FloorProviderResult[];
}

/** A URL's host (no path, query or credentials: they can carry an API key); `invalid` when it isn't one. */
export function rpcHost(url: string): string {
  try {
    return new URL(url).host || 'invalid';
  } catch {
    return 'invalid';
  }
}

/** Which read: the cron's or staff's (`cron`, 8 s, 429s retried) or a request's own (`request`, 1.5 s, no retry). */
export type FloorRun = 'cron' | 'request';

/**
 * Every configured provider read side by side (`rpcEndpoints`: NEAR_RPC and each fallback); the highest good read.
 * `timeoutMs` bounds each provider's whole read (its view, its block's time and any 429 retry), so the call returns by
 * then. `run`:
 * - `cron`: every provider is waited for (the highest of every good read, so one lagging provider can't hide a raise);
 *   429s retried, FLOOR_RUN_RETRIES over the run.
 * - `request`: nothing retried; once every provider but one has answered (every one, with two or fewer) and
 *   REQUEST_GOOD_QUORUM of the answers are good reads (failures don't count), the last gets REQUEST_SETTLE_MS more: a
 *   provider slower than the bound never holds a request up, and the fastest provider never decides alone while the
 *   others may still answer (PR 429's reviews).
 * Each failed provider is logged (`sessions_floor_provider_failed`, warn) with its index, host, reason and the run and
 * bound it had (D1082), also when another read was good; one a request stopped waiting for is not.
 */
export async function readFloor(env: Env, now: number, timeoutMs: number, read: typeof readFloorAt = readFloorAt, run: FloorRun = 'cron', budget?: CallBudget): Promise<FloorReads> {
  const late: FloorRead = { ok: false, reason: 'timeout' };
  const urls = rpcEndpoints(env);
  // D1141: the cron's read takes at most floorRunCalls fetches, every provider's together (its declared worst case),
  // from the run's share when the cron gives one (cron-run.ts: the floor's is reserved first). A request's: no budget.
  const opts: FloorReadOptions = run === 'request' ? { max429Retries: 0 } : { runRetries: { left: FLOOR_RUN_RETRIES }, budget: budget ?? new CallBudget(floorRunCalls(urls.length)) };
  const reads: (FloorRead | null)[] = urls.map(() => null);
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Before the last provider is given only REQUEST_SETTLE_MS: answers from all but one (all of one or two), and of
   * them REQUEST_GOOD_QUORUM good reads (all, with fewer providers). A failure is an answer, never a good read.
   */
  const quorum = urls.length <= 2 ? urls.length : urls.length - 1;
  const goodQuorum = Math.min(REQUEST_GOOD_QUORUM, urls.length);
  let answered = 0;
  let goodSoFar = 0;
  const bounded = (url: string, i: number): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<FloorRead>((resolve) => {
      timer = setTimeout(() => resolve(late), timeoutMs);
    });
    return Promise.race([read(url, env.SIGNER_ACCOUNT, now, timeoutMs, opts).catch((): FloorRead => ({ ok: false, reason: 'internal' })), bound])
      .then((r) => {
        reads[i] = r;
        answered++;
        if (r.ok) goodSoFar++;
        if (run === 'request' && goodSoFar >= goodQuorum && answered >= quorum && settleTimer === undefined) settleTimer = setTimeout(settle, REQUEST_SETTLE_MS);
      })
      .finally(() => clearTimeout(timer));
  };
  await Promise.race([Promise.all(urls.map(bounded)), settled]);
  clearTimeout(settleTimer);
  let best: number | null = null;
  let good = 0;
  let failed = 0;
  const providers: FloorProviderResult[] = [];
  reads.forEach((r, i) => {
    const host = rpcHost(urls[i] as string);
    if (r === null) {
      providers.push({ host, ok: false, reason: 'not_waited' });
      return;
    }
    if (r.ok) {
      good++;
      best = best === null ? r.floorMs : Math.max(best, r.floorMs);
      providers.push({ host, ok: true, ...(r.retries ? { retries: r.retries } : {}) });
      return;
    }
    failed++;
    const { ok: _ok, ...why } = r;
    providers.push({ host, ok: false, ...why });
    log(
      {
        event: 'sessions_floor_provider_failed',
        outcome: 'error',
        code: r.reason,
        rpcEndpoint: i,
        rpcHost: host,
        floorRun: run,
        boundMs: timeoutMs,
        ...(r.status !== undefined ? { status: r.status } : {}),
        ...(r.step ? { floorStep: r.step } : {}),
        ...(r.blockAgeMs !== undefined ? { blockAgeMs: r.blockAgeMs } : {}),
        ...(r.retries ? { retries: r.retries } : {}),
      },
      'warn',
    );
  });
  return { best, good, failed, providers };
}

/** The isolate's last request read per signer and endpoint list: its result and when it was made. */
const requestReads = new Map<string, { at: number; reads: FloorReads }>();

/** Tests only. */
export function clearRequestReads(): void {
  requestReads.clear();
}

/**
 * A request's own read (`request`, REQUEST_READ_TIMEOUT_MS). A result another request in the isolate got under
 * REQUEST_SHARE_MS ago (by `now`) is reused, so a burst of requests during an outage costs one read's fetches every 2 s, not
 * one per request; after an outage the first good read can be up to that late. Only a finished result is shared, never a promise (PR 429's review: a promise made in
 * another request's context can hang or be cancelled in Workers): a request that finds none does its own read.
 */
export async function requestRead(env: Env, now: number, read: typeof readFloorAt = readFloorAt): Promise<{ at: number; reads: FloorReads }> {
  const key = `${env.SIGNER_ACCOUNT}|${rpcEndpoints(env).join('|')}`;
  const last = requestReads.get(key);
  if (last && now >= last.at && now - last.at < REQUEST_SHARE_MS) return last;
  const result = { at: now, reads: await readFloor(env, now, REQUEST_READ_TIMEOUT_MS, read, 'request') };
  const newer = requestReads.get(key);
  if (!newer || newer.at <= now) requestReads.set(key, result);
  return result;
}

/**
 * When a request's read is recorded as made (`checked_at`): `now`, unless its good read came from one provider alone
 * while others are configured, or it stopped waiting for a provider (`not_waited`, which may have held a raise), then
 * as if made FLOOR_FRESH_MS - ONE_READ_FRESH_MS earlier, so the row is fresh for ONE_READ_FRESH_MS only and the next
 * read (the cron's, if it runs) comes soon (PR 429's reviews).
 */
export const requestCheckedAt = (reads: FloorReads, now: number): number =>
  (reads.good === 1 && reads.providers.length > 1) || reads.providers.some((p) => p.reason === 'not_waited') ? now - FLOOR_FRESH_MS + ONE_READ_FRESH_MS : now;

/**
 * Records a good read: the stored floor becomes MAX(stored, value) and `checked_at` the read's time (never moved back
 * by a slower writer). The row as it is after the write.
 */
export async function recordFloor(db: D1Database, signer: string, floorMs: number, now: number): Promise<FloorRow> {
  const r = await db
    .prepare(
      `INSERT INTO sessions_floor (signer, floor_ms, checked_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (signer) DO UPDATE SET floor_ms = MAX(floor_ms, excluded.floor_ms), checked_at = MAX(checked_at, excluded.checked_at)
       RETURNING floor_ms, checked_at, swept_ms`,
    )
    .bind(signer, floorMs, now)
    .first<{ floor_ms: number; checked_at: number; swept_ms: number }>();
  return { floorMs: r!.floor_ms, checkedAt: r!.checked_at, sweptMs: r!.swept_ms };
}

export interface SweepResult {
  /** Shares this run revoked and blanked. */
  ended: number;
  /** Whether the sweep finished (`swept_ms` moved up to the floor). */
  done: boolean;
}

/**
 * Ends every live share the stored floor cuts off: `revoked_at` and the blanked key in one statement per page
 * (D1008's rule), counted with RETURNING. When a page comes back short the sweep is done and `swept_ms` moves up to
 * the floor it swept for (last, so a run that fails half way is continued by the next). One `sessions_floor_raised`
 * security event and log line per finished sweep. Nothing when `swept_ms` is already at the floor.
 */
export async function sweepFloor(db: D1Database, signer: string, now: number, pages: number = SWEEP_PAGES_PER_RUN, pageSize: number = SWEEP_PAGE): Promise<SweepResult | null> {
  const row = await getFloorRow(db, signer);
  if (!row || row.floorMs <= row.sweptMs) return null;
  const floor = row.floorMs;
  let ended = 0;
  for (let page = 0; page < pages; page++) {
    const { results } = await db
      .prepare(
        `UPDATE vault_shares SET revoked_at = ?2, ${BLANK_SHARE}
          WHERE share_id IN (SELECT share_id FROM vault_shares WHERE revoked_at IS NULL AND ${cutOffSql('session_opened_at', 'created_at', '?1')} LIMIT ?3)
          RETURNING revoked_at`,
      )
      .bind(floor, now, pageSize)
      .all();
    ended += results.length;
    if (results.length < pageSize) {
      await db.prepare('UPDATE sessions_floor SET swept_ms = ?2 WHERE signer = ?1 AND swept_ms < ?2').bind(signer, floor).run();
      log({ event: 'sessions_floor_raised', outcome: 'ok', floorMs: floor, previousFloorMs: row.sweptMs, ended }, 'warn');
      try {
        await db
          .prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'sessions_floor_raised', ?3) ON CONFLICT (id) DO NOTHING")
          .bind(await eventId('sessions_floor_raised', signer, String(floor)), now, JSON.stringify({ signer, fromMs: row.sweptMs, toMs: floor, sharesEndedThisRun: ended }))
          .run();
      } catch {
        log({ event: 'sessions_floor_raised', outcome: 'error', code: 'event_write_failed', floorMs: floor }, 'error');
      }
      return { ended, done: true };
    }
  }
  log({ event: 'sessions_floor_sweep', outcome: 'ok', code: 'more', floorMs: floor, ended }, 'warn');
  return { ended, done: false };
}

export interface FloorRefresh {
  /** The stored floor after the run (null: no row, no good read). */
  floorMs: number | null;
  /** The API's clock at the last good read (null: none yet). */
  checkedAt: number | null;
  good: number;
  failed: number;
  /** Each provider's result, NEAR_RPC first (hosts only): what `floor:refresh` prints (D1082). */
  providers: FloorProviderResult[];
  /** The sweep's result when the floor was above `swept_ms`. */
  sweep: SweepResult | null;
}

/** Whether a staleness level was crossed since the run a minute before (each is logged once, not every minute). */
const crossed = (ageMs: number, level: number): boolean => ageMs >= level && ageMs - 60_000 < level;

/**
 * The refresher: every provider read (VIEW_TIMEOUT_MS each, side by side), the highest good read recorded, then the
 * sweep when the floor is above `swept_ms` (also after a run with no good read: a sweep a failure stopped goes on).
 * Run by the 1-minute cron and by staff's "refresh now". Never throws for a failed read: each failed provider is logged
 * (`sessions_floor_provider_failed`, warn: readFloor), and with no good read `sessions_floor_read_failed` (error), and
 * `sessions_floor_stale` (error) when the last good read turns 3 and 15 minutes old.
 */
export async function refreshSessionsFloor(env: Env, now: number = Date.now(), read: typeof readFloorAt = readFloorAt, timeoutMs?: number, budget?: CallBudget): Promise<FloorRefresh> {
  const signer = env.SIGNER_ACCOUNT;
  const reads = await readFloor(env, now, timeoutMs ?? 8_000, read, 'cron', budget);
  let row: FloorRow | null;
  if (reads.best !== null) {
    const before = await getFloorRow(env.DB, signer);
    row = await recordFloor(env.DB, signer, reads.best, now);
    if (before && row.floorMs > before.floorMs) log({ event: 'sessions_floor_seen', outcome: 'ok', floorMs: row.floorMs, previousFloorMs: before.floorMs }, 'warn');
  } else {
    row = await getFloorRow(env.DB, signer);
    const ageMs = row ? now - row.checkedAt : null;
    // D1141: every read refused by the platform's limit is said by its own name, not as NEAR being down.
    const limited = reads.failed > 0 && reads.providers.every((p) => p.ok || p.reason === 'subrequest_limit' || p.reason === 'not_waited');
    log({ event: 'sessions_floor_read_failed', outcome: 'error', code: limited ? 'subrequest_limit' : 'near_unavailable', failedReads: reads.failed, ...(ageMs !== null ? { floorAgeMs: ageMs } : {}) }, 'error');
    if (ageMs === null || crossed(ageMs, FLOOR_FRESH_MS) || crossed(ageMs, FLOOR_GRACE_MS)) {
      log({ event: 'sessions_floor_stale', outcome: 'error', code: ageMs !== null && ageMs < FLOOR_GRACE_MS ? 'stale' : 'unavailable', ...(ageMs !== null ? { floorAgeMs: ageMs } : {}) }, 'error');
    }
  }
  const sweep = row && row.floorMs > row.sweptMs ? await sweepFloor(env.DB, signer, now) : null;
  return { floorMs: row?.floorMs ?? null, checkedAt: row?.checkedAt ?? null, good: reads.good, failed: reads.failed, providers: reads.providers, sweep };
}

/** Whether the stored floor is used as it is (a row whose last good read is under FLOOR_FRESH_MS old). */
export const floorFresh = (stored: { floorMs: number | null; checkedAt: number | null }, now: number): boolean =>
  stored.floorMs !== null && stored.checkedAt !== null && now - stored.checkedAt < FLOOR_FRESH_MS;

/** Whether a request must wait for its own chain read (past the grace, or no row): only then is it timed apart. */
export const floorWaits = (stored: { floorMs: number | null; checkedAt: number | null }, now: number): boolean =>
  stored.floorMs === null || stored.checkedAt === null || now - stored.checkedAt >= FLOOR_GRACE_MS;

/** What a share action may go on with: the floor to judge the share by, or the 503 to answer. */
export type FloorJudgement = { ok: true; floorMs: number; readChain: boolean } | { ok: false; readChain: true };

/** The refresh a stale request started in this isolate, if one is running (one at a time). */
let backgroundRefresh: Promise<unknown> | null = null;

/** Tests only. */
export function backgroundRefreshRunning(): Promise<unknown> | null {
  return backgroundRefresh;
}

/** Reads every provider and records a good read; never throws (a stale request's refresh, behind its answer). */
async function refreshQuietly(env: Env, now: number, read: typeof readFloorAt): Promise<void> {
  try {
    const { at, reads } = await requestRead(env, now, read);
    if (reads.best !== null) await recordFloor(env.DB, env.SIGNER_ACCOUNT, reads.best, requestCheckedAt(reads, at));
  } catch {
    // The minute's run reads again; the next stale request tries again.
  }
}

/**
 * The floor an unlock, wake or touch judges its share by, from the floor columns its share row was read with
 * (`floorMs`/`checkedAt`, null when there is no row).
 * - Fresh (under FLOOR_FRESH_MS): used as it is, no chain call.
 * - Stale but inside FLOOR_GRACE_MS: used as it is at once, and a refresh of the row starts behind the answer
 *   (`background`, the request's `waitUntil`; one at a time per isolate): the request waits for no chain call, and the
 *   next request after the read sees a raise it found. (A missing `background` reads inline, as below.)
 * - Past the grace, or no row: the request reads the chain itself (REQUEST_READ_TIMEOUT_MS in all) and records a good
 *   read; no good read: `{ ok: false }` (the caller's 503: nothing is revoked).
 */
export async function judgeFloor(
  env: Env,
  stored: { floorMs: number | null; checkedAt: number | null },
  now: number,
  read: typeof readFloorAt = readFloorAt,
  background?: (p: Promise<unknown>) => void,
): Promise<FloorJudgement> {
  const age = stored.checkedAt === null ? Infinity : now - stored.checkedAt;
  if (floorFresh(stored, now)) return { ok: true, floorMs: stored.floorMs!, readChain: false };
  if (age < FLOOR_GRACE_MS && stored.floorMs !== null && background) {
    if (!backgroundRefresh) {
      const p = refreshQuietly(env, now, read).finally(() => {
        backgroundRefresh = null;
      });
      backgroundRefresh = p;
      background(p);
    }
    return { ok: true, floorMs: stored.floorMs, readChain: false };
  }
  const { at, reads } = await requestRead(env, now, read);
  if (reads.best !== null) {
    try {
      const row = await recordFloor(env.DB, env.SIGNER_ACCOUNT, reads.best, requestCheckedAt(reads, at));
      return { ok: true, floorMs: row.floorMs, readChain: true };
    } catch {
      // The read is still the chain's: judge by it (the statement's own condition reads the stored row).
      return { ok: true, floorMs: Math.max(reads.best, stored.floorMs ?? 0), readChain: true };
    }
  }
  if (age < FLOOR_GRACE_MS && stored.floorMs !== null) return { ok: true, floorMs: stored.floorMs, readChain: true };
  return { ok: false, readChain: true };
}
