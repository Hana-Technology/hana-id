// D1077: the owner's "end every session" time (`sessions_valid_from_ms`, the contract's floor: a session opened before
// it reads as absent on chain) applied to the vault's shares, so a still-unlocked browser profile can no longer get its
// K_s back from POST /v1/vault/unlock once the owner has acted (docs/security.md "Ending every session").
//
// - The chain's value is kept in one D1 row per signer (`sessions_floor`, migration 0050), refreshed off the request
//   path: every minute by the API's cron (index.ts `scheduled`), by staff's "refresh now" (AdminRpc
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
//   read, all providers side by side and REQUEST_READ_TIMEOUT_MS in all; no good read then: `503
//   sessions_floor_unavailable` (nothing revoked, nobody signed out: the vault treats it as no answer).
// - A raise ends what already exists (`sweepFloor`): every live share cut off by the new floor is revoked and blanked,
//   in pages, then `swept_ms` moves up; a run that stops half way is continued by the next.
import { eventId } from '../changes/guard.ts';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { RpcHealth, nearRpcEndpoint, rpcEndpoints } from '../near/rpc.ts';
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

/** Why one provider's read was not good (logged as counts only, never the URL: it can carry an API key). */
export type FloorReadFailure = 'unreachable' | 'shape' | 'no_block_time' | 'old_block' | 'future_value';
export type FloorRead = { ok: true; floorMs: number } | { ok: false; reason: FloorReadFailure };

/**
 * One provider's `get_config().sessions_valid_from_ms`, with its block's own time. Its own Rpc over that one URL with
 * its own health record: no failover inside it, and nothing marked down for the isolate's other calls.
 */
export async function readFloorAt(url: string, signer: string, now: number, timeoutMs: number): Promise<FloorRead> {
  const rpc = nearRpcEndpoint(url, { viewTimeoutMs: timeoutMs, health: new RpcHealth() });
  let value: unknown;
  let blockHash: string | null;
  let blockTime: number | null;
  try {
    ({ value, blockHash } = await rpc.viewInBlock<unknown>(signer, 'get_config', {}, 'optimistic'));
    blockTime = blockHash === null ? null : await rpc.blockTime(blockHash);
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
  const floor = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as { sessions_valid_from_ms?: unknown }).sessions_valid_from_ms : undefined;
  if (!Number.isSafeInteger(floor) || (floor as number) < 0) return { ok: false, reason: 'shape' };
  if (blockTime === null) return { ok: false, reason: 'no_block_time' };
  if (now - blockTime >= FLOOR_BLOCK_MAX_AGE_MS) return { ok: false, reason: 'old_block' };
  if ((floor as number) > now + FLOOR_FUTURE_MARGIN_MS) return { ok: false, reason: 'future_value' };
  return { ok: true, floorMs: floor as number };
}

export interface FloorReads {
  /** The highest good read, or null when no read was good. */
  best: number | null;
  good: number;
  failed: number;
}

/**
 * Every configured provider read side by side (`rpcEndpoints`: NEAR_RPC and each fallback); the highest good read.
 * `timeoutMs` bounds each provider's whole read (its view and its block's time), so the call returns by then.
 */
export async function readFloor(env: Env, now: number, timeoutMs: number, read: typeof readFloorAt = readFloorAt): Promise<FloorReads> {
  const unreachable: FloorRead = { ok: false, reason: 'unreachable' };
  const bounded = (url: string): Promise<FloorRead> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<FloorRead>((resolve) => {
      timer = setTimeout(() => resolve(unreachable), timeoutMs);
    });
    return Promise.race([read(url, env.SIGNER_ACCOUNT, now, timeoutMs).catch((): FloorRead => unreachable), late]).finally(() => clearTimeout(timer));
  };
  const reads = await Promise.all(rpcEndpoints(env).map(bounded));
  let best: number | null = null;
  let good = 0;
  for (const r of reads) {
    if (!r.ok) continue;
    good++;
    best = best === null ? r.floorMs : Math.max(best, r.floorMs);
  }
  return { best, good, failed: reads.length - good };
}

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
  /** The sweep's result when the floor was above `swept_ms`. */
  sweep: SweepResult | null;
}

/** Whether a staleness level was crossed since the run a minute before (each is logged once, not every minute). */
const crossed = (ageMs: number, level: number): boolean => ageMs >= level && ageMs - 60_000 < level;

/**
 * The refresher: every provider read (VIEW_TIMEOUT_MS each, side by side), the highest good read recorded, then the
 * sweep when the floor is above `swept_ms` (also after a run with no good read: a sweep a failure stopped goes on).
 * Run by the 1-minute cron and by staff's "refresh now". Never throws for a failed read: it logs
 * `sessions_floor_read_failed` (error), and `sessions_floor_stale` (error) when the last good read turns 3 and 15
 * minutes old.
 */
export async function refreshSessionsFloor(env: Env, now: number = Date.now(), read: typeof readFloorAt = readFloorAt, timeoutMs?: number): Promise<FloorRefresh> {
  const signer = env.SIGNER_ACCOUNT;
  const reads = await readFloor(env, now, timeoutMs ?? 8_000, read);
  let row: FloorRow | null;
  if (reads.best !== null) {
    const before = await getFloorRow(env.DB, signer);
    row = await recordFloor(env.DB, signer, reads.best, now);
    if (before && row.floorMs > before.floorMs) log({ event: 'sessions_floor_seen', outcome: 'ok', floorMs: row.floorMs, previousFloorMs: before.floorMs }, 'warn');
  } else {
    row = await getFloorRow(env.DB, signer);
    const ageMs = row ? now - row.checkedAt : null;
    log({ event: 'sessions_floor_read_failed', outcome: 'error', code: 'near_unavailable', failedReads: reads.failed, ...(ageMs !== null ? { floorAgeMs: ageMs } : {}) }, 'error');
    if (ageMs === null || crossed(ageMs, FLOOR_FRESH_MS) || crossed(ageMs, FLOOR_GRACE_MS)) {
      log({ event: 'sessions_floor_stale', outcome: 'error', code: ageMs !== null && ageMs < FLOOR_GRACE_MS ? 'stale' : 'unavailable', ...(ageMs !== null ? { floorAgeMs: ageMs } : {}) }, 'error');
    }
  }
  const sweep = row && row.floorMs > row.sweptMs ? await sweepFloor(env.DB, signer, now) : null;
  return { floorMs: row?.floorMs ?? null, checkedAt: row?.checkedAt ?? null, good: reads.good, failed: reads.failed, sweep };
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
    const reads = await readFloor(env, now, REQUEST_READ_TIMEOUT_MS, read);
    if (reads.best !== null) await recordFloor(env.DB, env.SIGNER_ACCOUNT, reads.best, now);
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
  const reads = await readFloor(env, now, REQUEST_READ_TIMEOUT_MS, read);
  if (reads.best !== null) {
    try {
      const row = await recordFloor(env.DB, env.SIGNER_ACCOUNT, reads.best, now);
      return { ok: true, floorMs: row.floorMs, readChain: true };
    } catch {
      // The read is still the chain's: judge by it (the statement's own condition reads the stored row).
      return { ok: true, floorMs: Math.max(reads.best, stored.floorMs ?? 0), readChain: true };
    }
  }
  if (age < FLOOR_GRACE_MS && stored.floorMs !== null) return { ok: true, floorMs: stored.floorMs, readChain: true };
  return { ok: false, readChain: true };
}
