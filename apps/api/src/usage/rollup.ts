// The per-app usage roll-up (D1132, phase 1): once an hour, right after the identity and email copies (cron-run.ts), in
// the hour's Neon window that ensureUsagePartitions already opened (no extra wake-up), the ledger's counts for the
// platform-made apps of every org whose platform switch is on are copied into the hot DB's `app_usage_days`
// (migration 0054), so a network's platform read (phase 2) never wakes Neon. Billing does not read it: the monthly
// statement stays the only billing source (D31, D1132 item 2).
//
// A run: one D1 read (the apps and the run state), one ledger statement (`usage.platform_report` for the run's slice of
// at most 40 apps, console-core rollupSlice: by day for today − 3 to today and by month for the current month, with
// the previous one until its 4th; after an outage from the last good run's window, at most 7 days back: console-core
// `rollupWindow`), and one D1 batch (the upsert, which writes only rows whose figures changed and never a final one;
// marking final the due rows of the apps it just read; the run's state). An app it didn't read (its org's switch off,
// or another slice's) keeps its open rows; a day it never read stays missing (never a zero), for a later read or the
// backfill (`admin <env> usage:rollup`). Idempotent: a second run over the same ledger writes nothing. Fails open as
// the other usage jobs do: a failure is logged (`usage_rollup_failed`, a code, never the connection string or a
// driver message) and the next hour repairs it. After ROLLUP_STALE_MS with no good run, one `usage_rollup_stale`
// security event a stretch, which the admin's feed emails: raised by the failing run, and by checkRollupStale in the
// quarter-hour run at :15 (a separate invocation), so a job that never runs is noticed too. Without `USAGE_DB` nothing
// runs. Its cost is in docs/operations.md "Per-app usage roll-up" (one Hyperdrive connection a run).
//
// Phase 4 (D1158): the same batch also copies the run's apps' real-money pilot signatures, counted by chain, from the
// hot DB's own `user_events` into `app_usage_days.pilot_json` (migration 0058; console-core pilotUsageDaysSql), for the
// same window, before the ledger's upsert (so a row it makes final has its count) and the finalize: one more D1
// statement, no Neon read.
import {
  ROLLUP_APPS_SQL,
  ROLLUP_GROUPS_PER_STATEMENT,
  ROLLUP_LEDGER_SQL,
  ROLLUP_STALE_MS,
  type PlatformReportSqlRow,
  rollupSlice,
  rollupStateCode,
  type UsageDayRow,
  finalThrough,
  finalizeUsageDaysSql,
  pilotUsageDaysSql,
  rollupGroups,
  rollupWindow,
  upsertUsageDaysSql,
  usageDayRowOf,
} from '@hana-id/console-core';
import type { CallBudget } from '../call-limit.ts';
import { eventId } from '../changes/guard.ts';
import type { Env } from '../env.ts';
import { log } from '../log.ts';
import { withNeonWake } from './neon-compute.ts';
import { classifyWriteError } from './record.ts';
import { reportTransport } from './reports.ts';

/** The ledger statement (console-core ROLLUP_LEDGER_SQL), under the name the tests read. */
export const ROLLUP_SQL = ROLLUP_LEDGER_SQL;
/** Rows per D1 upsert statement (one bound JSON value, well under D1's 2 MB row limit). */
export const ROLLUP_ROWS_PER_WRITE = 500;

export const ROLLUP_OK_SQL = `INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at) VALUES (1, ?1, NULL, NULL, ?1, ?1)
  ON CONFLICT (id) DO UPDATE SET ok_at = excluded.ok_at, failing_since = NULL, last_code = NULL, updated_at = excluded.updated_at`;
const ROLLUP_FAILED_SQL = `INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at) VALUES (1, NULL, ?1, ?2, ?1, ?1)
  ON CONFLICT (id) DO UPDATE SET failing_since = COALESCE(usage_rollup_state.failing_since, excluded.failing_since), last_code = excluded.last_code, updated_at = excluded.updated_at
  RETURNING ok_at, failing_since, last_code, created_at`;
const ROLLUP_STATE_SQL = 'SELECT ok_at, failing_since, last_code, created_at FROM usage_rollup_state WHERE id = 1';

interface RollupState {
  ok_at: number | null;
  failing_since: number | null;
  last_code: string | null;
  created_at: number;
}

export interface RollupResult {
  /** Apps read this run (this hour's slice). */
  apps: number;
  /** Slices the apps are cut into (1 up to ROLLUP_APPS_PER_RUN apps). */
  slices: number;
  rows: number;
  /** Rows the upsert wrote (new or changed). */
  written: number;
  /** Rows whose pilot signature counts the run wrote (new or changed; D1158). */
  pilot: number;
  /** Open rows the run marked final. */
  finalized: number;
}

/**
 * Raises `usage_rollup_stale` when no run has been good for ROLLUP_STALE_MS: since the last good run, or since the
 * state row exists (migration 0054) when none was. One event a stretch: its id is the stretch's start.
 */
async function raiseIfStale(env: Pick<Env, 'DB'>, now: number, st: RollupState, code: string): Promise<boolean> {
  const since = st.ok_at ?? st.created_at;
  if (now - since < ROLLUP_STALE_MS) return false;
  const detail = { lastOkAt: st.ok_at, failingSince: st.failing_since, hours: Math.floor((now - since) / 3_600_000), code };
  const r = await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'usage_rollup_stale', ?3) ON CONFLICT (id) DO NOTHING")
    .bind(await eventId('usage_rollup_stale', String(since)), now, JSON.stringify(detail))
    .run();
  if (!r.meta.changes) return false;
  log({ event: 'usage_rollup_stale', outcome: 'ok', code, hours: detail.hours }, 'warn');
  return true;
}

/**
 * Logs the failure, notes it (its code lower-cased: a SQLSTATE may hold capitals) and raises the stale notice when
 * due. A state write that fails doesn't silence the notice: the state is read as it stands and judged the same way.
 */
async function failed(env: Pick<Env, 'DB'>, now: number, code: string): Promise<null> {
  log({ event: 'usage_rollup_failed', code }, 'error');
  let st: RollupState | null = null;
  try {
    st = await env.DB.prepare(ROLLUP_FAILED_SQL).bind(now, rollupStateCode(code)).first<RollupState>();
  } catch {
    log({ event: 'usage_rollup_failed', code: 'state_unwritten' }, 'warn');
    try {
      st = await env.DB.prepare(ROLLUP_STATE_SQL).first<RollupState>();
    } catch {
      return null;
    }
  }
  if (!st) return null;
  try {
    await raiseIfStale(env, now, st, code);
  } catch {
    log({ event: 'usage_rollup_failed', code: 'stale_unwritten' }, 'warn');
  }
  return null;
}

/**
 * The stale check alone (the quarter-hour run at :15, never the roll-up's own invocation): raises the notice when no
 * run has been good for ROLLUP_STALE_MS, whether the runs fail or never happen. One D1 read; nothing without USAGE_DB
 * (the roll-up is off by design) or before migration 0054. Never throws.
 */
export async function checkRollupStale(env: Pick<Env, 'DB' | 'USAGE_DB'>, now = Date.now()): Promise<boolean> {
  if (!env.USAGE_DB) return false;
  try {
    const st = await env.DB.prepare(ROLLUP_STATE_SQL).first<RollupState>();
    return st ? await raiseIfStale(env, now, st, st.last_code ?? 'not_run') : false;
  } catch (err) {
    if (!/no such table/u.test(String(err))) log({ event: 'usage_rollup_check', outcome: 'error', code: 'd1_unavailable' }, 'warn');
    return false;
  }
}

/**
 * One run at `now`. Returns what it did, `off` without USAGE_DB, or null after a failure (logged and noted). Never
 * throws.
 */
export async function rollupUsage(env: Env, now = Date.now(), budget?: CallBudget): Promise<RollupResult | 'off' | null> {
  const binding = env.USAGE_DB;
  if (!binding) return 'off';
  let all: { id: string; org_id: string }[];
  let lastOkAt: number | null;
  try {
    const [list, st] = await env.DB.batch([env.DB.prepare(ROLLUP_APPS_SQL), env.DB.prepare('SELECT ok_at FROM usage_rollup_state WHERE id = 1')]);
    all = (list!.results ?? []) as { id: string; org_id: string }[];
    lastOkAt = ((st!.results ?? [])[0] as { ok_at: number | null } | undefined)?.ok_at ?? null;
  } catch {
    return failed(env, now, 'd1_unavailable');
  }
  // This hour's slice (at most ROLLUP_APPS_PER_RUN apps), and from the slice's previous turn after an outage.
  const { apps, slices } = rollupSlice(all, now);
  const window = rollupWindow(now, lastOkAt, slices);
  const groups = rollupGroups(apps);
  const fetched: Record<string, unknown>[] = [];
  for (let i = 0; i < groups.length; i += ROLLUP_GROUPS_PER_STATEMENT) {
    const params = [JSON.stringify(groups.slice(i, i + ROLLUP_GROUPS_PER_STATEMENT)), window.dayFrom, window.monthFrom, window.to];
    // D1141: the cron's share has no connection left: nothing is written, and the next hour reads the slice again.
    if (budget && !budget.take()) return failed(env, now, 'out_of_budget');
    try {
      fetched.push(...(await withNeonWake(env, () => reportTransport.rows(binding, ROLLUP_SQL, params))));
    } catch (err) {
      return failed(env, now, classifyWriteError(err).code);
    }
  }
  let rows: UsageDayRow[];
  try {
    rows = fetched.map((r) => usageDayRowOf(r as unknown as PlatformReportSqlRow, now));
  } catch {
    return failed(env, now, 'bad_row');
  }
  const f = finalThrough(now);
  const ids = JSON.stringify(apps.map((a) => a.id));
  // The pilot's signatures first (D1158): a row the ledger's upsert makes final in this run (its 3rd day) has its count
  // already, and a period with signatures and no ledger row is made final with the rest.
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(pilotUsageDaysSql('?1', '?2', '?3', '?4', '?5', '?6')).bind(ids, window.dayFrom, window.to, window.monthFrom.slice(0, 7), window.to.slice(0, 7), now),
  ];
  for (let i = 0; i < rows.length; i += ROLLUP_ROWS_PER_WRITE) {
    statements.push(env.DB.prepare(upsertUsageDaysSql('?1', '?2')).bind(JSON.stringify(rows.slice(i, i + ROLLUP_ROWS_PER_WRITE)), now));
  }
  // Only the apps just read: an app of an org switched off keeps its open rows (never frozen with partial figures).
  statements.push(
    env.DB.prepare(finalizeUsageDaysSql('?1', '?2', '?3', '?4', '?5')).bind(window.dayFrom, f.day, window.monthFrom.slice(0, 7), f.month, ids),
    env.DB.prepare(ROLLUP_OK_SQL).bind(now),
  );
  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch {
    return failed(env, now, 'd1_unavailable');
  }
  const written = results.slice(1, -2).reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  const out = { apps: apps.length, slices, rows: rows.length, written, pilot: results[0]?.meta.changes ?? 0, finalized: results.at(-2)?.meta.changes ?? 0 };
  log({ event: 'usage_rollup', outcome: 'ok', rollup: out });
  return out;
}
