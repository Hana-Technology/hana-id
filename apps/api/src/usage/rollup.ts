// The per-app usage roll-up (D1132, phase 1): once an hour, right after the identity and email copies (index.ts), in
// the hour's Neon window that ensureUsagePartitions already opened (no extra wake-up), the ledger's counts for the
// platform-made apps of every org whose platform switch is on are copied into the hot DB's `app_usage_days`
// (migration 0054), so a network's platform read (phase 2) never wakes Neon. Billing does not read it: the monthly
// statement stays the only billing source (D31, D1132 item 2).
//
// A run: one D1 read (the apps and the last good run), one ledger statement per 20 groups (`usage.platform_report` for
// every org, by day for today − 3 to today and by month for the current month, with the previous one until its 4th;
// after an outage from the last good run's window, at most 31 days back: console-core `rollupWindow`), and one
// D1 batch (the upsert, which writes only rows whose figures changed and never a final one; marking final the rows of
// the window that are; the run's state). A row older than the window (an outage past the catch-up) stays open for the
// backfill (`admin <env> usage:rollup`). Idempotent: a second run over the same ledger writes nothing. Fails open as the other usage jobs
// do: a failure is logged (`usage_rollup_failed`, a code, never the connection string or a driver message) and the
// next hour repairs it; after ROLLUP_STALE_MS with no good run, one `usage_rollup_stale` security event, which the
// admin's feed emails. Without `USAGE_DB` nothing runs.
import {
  ROLLUP_APPS_SQL,
  ROLLUP_GROUPS_PER_STATEMENT,
  ROLLUP_LEDGER_SQL,
  ROLLUP_STALE_MS,
  type PlatformReportSqlRow,
  type UsageDayRow,
  finalThrough,
  finalizeUsageDaysSql,
  rollupGroups,
  rollupWindow,
  upsertUsageDaysSql,
  usageDayRowOf,
} from '@hana-id/console-core';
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

export const ROLLUP_OK_SQL = `INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, updated_at) VALUES (1, ?1, NULL, NULL, ?1)
  ON CONFLICT (id) DO UPDATE SET ok_at = excluded.ok_at, failing_since = NULL, last_code = NULL, updated_at = excluded.updated_at`;
const ROLLUP_FAILED_SQL = `INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, updated_at) VALUES (1, NULL, ?1, ?2, ?1)
  ON CONFLICT (id) DO UPDATE SET failing_since = COALESCE(usage_rollup_state.failing_since, excluded.failing_since), last_code = excluded.last_code, updated_at = excluded.updated_at
  RETURNING ok_at, failing_since`;

/** The ledger connection (replaceable, so tests need no server): reportTransport's, one statement, closed after it. */
export const rollupTransport = {
  rows: (binding: Hyperdrive, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> => reportTransport.rows(binding, sql, params),
};

export interface RollupResult {
  apps: number;
  rows: number;
  /** Rows the upsert wrote (new or changed). */
  written: number;
  /** Open rows the run marked final. */
  finalized: number;
}

/** Logs the failure and notes it; one `usage_rollup_stale` event once no run has been good for ROLLUP_STALE_MS. */
async function failed(env: Pick<Env, 'DB'>, now: number, code: string): Promise<null> {
  log({ event: 'usage_rollup_failed', code }, 'error');
  try {
    const st = await env.DB.prepare(ROLLUP_FAILED_SQL).bind(now, code).first<{ ok_at: number | null; failing_since: number }>();
    if (!st) return null;
    const since = st.ok_at ?? st.failing_since;
    if (now - since < ROLLUP_STALE_MS) return null;
    const detail = { lastOkAt: st.ok_at, failingSince: st.failing_since, hours: Math.floor((now - since) / 3_600_000), code };
    const r = await env.DB.prepare("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES (?1, ?2, 'usage_rollup_stale', ?3) ON CONFLICT (id) DO NOTHING")
      .bind(await eventId('usage_rollup_stale', String(st.ok_at ?? 0), String(st.failing_since)), now, JSON.stringify(detail))
      .run();
    if (r.meta.changes) log({ event: 'usage_rollup_stale', outcome: 'ok', code, hours: detail.hours }, 'warn');
  } catch {
    log({ event: 'usage_rollup_failed', code: 'state_unwritten' }, 'warn');
  }
  return null;
}

/**
 * One run at `now`. Returns what it did, `off` without USAGE_DB, or null after a failure (logged and noted). Never
 * throws.
 */
export async function rollupUsage(env: Env, now = Date.now()): Promise<RollupResult | 'off' | null> {
  const binding = env.USAGE_DB;
  if (!binding) return 'off';
  let apps: { id: string; org_id: string }[];
  let lastOkAt: number | null;
  try {
    const [list, st] = await env.DB.batch([env.DB.prepare(ROLLUP_APPS_SQL), env.DB.prepare('SELECT ok_at FROM usage_rollup_state WHERE id = 1')]);
    apps = (list!.results ?? []) as { id: string; org_id: string }[];
    lastOkAt = ((st!.results ?? [])[0] as { ok_at: number | null } | undefined)?.ok_at ?? null;
  } catch {
    return failed(env, now, 'd1_unavailable');
  }
  // After an outage, from the last good run's window (console-core rollupWindow), so nothing closes unread.
  const window = rollupWindow(now, lastOkAt);
  const groups = rollupGroups(apps);
  const fetched: Record<string, unknown>[] = [];
  for (let i = 0; i < groups.length; i += ROLLUP_GROUPS_PER_STATEMENT) {
    const params = [JSON.stringify(groups.slice(i, i + ROLLUP_GROUPS_PER_STATEMENT)), window.dayFrom, window.monthFrom, window.to];
    try {
      fetched.push(...(await withNeonWake(env, () => rollupTransport.rows(binding, ROLLUP_SQL, params))));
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
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += ROLLUP_ROWS_PER_WRITE) {
    statements.push(env.DB.prepare(upsertUsageDaysSql('?1', '?2')).bind(JSON.stringify(rows.slice(i, i + ROLLUP_ROWS_PER_WRITE)), now));
  }
  statements.push(env.DB.prepare(finalizeUsageDaysSql('?1', '?2', '?3', '?4')).bind(window.dayFrom, f.day, window.monthFrom.slice(0, 7), f.month), env.DB.prepare(ROLLUP_OK_SQL).bind(now));
  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch {
    return failed(env, now, 'd1_unavailable');
  }
  const written = results.slice(0, -2).reduce((n, r) => n + (r.meta.changes ?? 0), 0);
  const out = { apps: apps.length, rows: rows.length, written, finalized: results.at(-2)?.meta.changes ?? 0 };
  log({ event: 'usage_rollup', outcome: 'ok', rollup: out });
  return out;
}
