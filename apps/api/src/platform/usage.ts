// The platform API's usage report (D1132, phase 2): what a network's backend reads with its platform key, per app and
// UTC day or month, from the hot DB's `app_usage_days` (migration 0054, which the hourly roll-up fills from the usage
// ledger: usage/rollup.ts). It reads D1 only, never the usage ledger, so a call never wakes Neon.
//
//   GET /v1/platform/usage?from=&to=&by=&cursor=                 every app in the key's reach
//   GET /v1/platform/apps/:appId/usage?from=&to=&by=&cursor=     one app in the reach, or `not_found`
//
// Held to the platform's reach (ops.ts platformReach, H1) in the one statement that reads the rows: the key's org,
// created through the platform, not deleted (a deleted app leaves the report at once, D1132 item 8), on a test scope the
// key names, the key in force, the org's switch on and not frozen; and the row's own `org_id` compared too, so two
// independent filters hold it. An app outside the reach answers `not_found`, exactly like an app that doesn't exist.
// The same statement reads the roll-up's state (`usage_rollup_state`) for `asOf` and `stale`. The answer is built
// through console-core's allowlist (platform-usage.ts). Counts only, per app: nothing across apps (D1132 item 4).
//
// Phase 3 (D1144): each row carries `approvals`, the vault frame's own count of its approval windows (the hot DB's
// `app_activity_days`, migration 0057, written by POST /v1/vault/activity), marked `reportedByBrowser: true`: the
// browser's word, an estimate, never billed on. Read in the same statement, under the same two filters.
//
// Phase 4 (D1158): each row carries `pilotSignatures`, the real-money pilot's signatures by chain, no amounts: the
// ledger row's own `pilot_json` (migration 0058, which the hourly roll-up copies from the hot DB's `user_events`), so
// it is read with the row, under the same filters, at no extra cost; marked `reportedByBrowser: true`, never billed on.
import {
  PLATFORM_USAGE_LIMITS,
  type PlatformUsageAnswer,
  type PlatformUsageQuery,
  type PlatformUsageSqlRow,
  parsePlatformUsageQuery,
  platformUsageAnswer,
  platformUsageCursor,
  platformUsageMonths,
  platformUsageRowOf,
  platformUsageStale,
} from '@hana-id/console-core';
import { refuse } from '../changes/cas.ts';
import { type Q, join, q, raw } from '../changes/sql.ts';
import { type OpAnswer, type OpContext, platformReach } from './ops.ts';

interface ReadRow extends Partial<PlatformUsageSqlRow> {
  ok_at: number | null;
  created_at: number | null;
  in_reach: number;
}

const LEDGER_COLUMNS = raw(
  'd.app_id, d.period, sc.environment, d.final, d.sign_ins, d.wallet_opens, d.unlocks, d.sign_outs, d.new_users, d.active_users, d.identity_tokens, d.rejected, d.errors, d.failures_json, d.pilot_json',
);
/** A browser-only period's row: its key and environment, and null for every ledger column. */
const NO_LEDGER_COLUMNS = raw(
  'NULL AS final, NULL AS sign_ins, NULL AS wallet_opens, NULL AS unlocks, NULL AS sign_outs, NULL AS new_users, NULL AS active_users, NULL AS identity_tokens, NULL AS rejected, NULL AS errors, NULL AS failures_json, NULL AS pilot_json',
);

/**
 * The one read: the roll-up's state, whether `appId` (when given) is in the reach, and the page of rows (at most
 * pageRows + 1, by app and period), all in one statement; a row of state alone when the page is empty.
 *
 * The page is a keyset walk (PR 505's review): the org's apps in id order down `apps_platform_org_id` (migration 0055: `apps (org_id, id)`, partial to the
 * platform's live apps, which the reach's own terms let the planner use),
 * from the cursor's app on, and per app only its rows of the range down `app_usage_days`' primary key (days: a range of
 * `period`; months: each month by equality, since a month's days sort among the months), so a page reads about its
 * own rows and the apps it walks, and stops at its LIMIT; never every row of the range of every app.
 *
 * Phase 3 (D1144): the page's keys are the ledger's rows and, for a period with browser-counted approvals and no
 * ledger row, that period (`app_activity_days`, migration 0057: one row per app and period, so its walk reads one row
 * a key, down its primary key, as the ledger's). The second walk is bounded by the first: when the ledger's walk fills
 * its LIMIT, its last key (`edge`) is the furthest a page can reach, so the approvals walk stops there (by the apps'
 * index and the primary key, never past it); when it doesn't, there are less than a page of ledger rows from the
 * cursor on. Either way the walk passes at most a page of the ledger's own periods (each skipped after one look-up of
 * its ledger row) and at most a page of browser-only ones (its LIMIT): so a page reads about two pages of keys and the
 * apps it walks, whatever the number of approval rows (measured: about 8 to 14 rows read a row sent).
 * Each walk is held to the reach on its own and to the row's own `org_id`. Each row then carries its approvals: its
 * period's one `app_activity_days` row (a month has a row of its own), one look-up a row.
 */
function readSql(c: OpContext, query: PlatformUsageQuery, appId: string | null): Q {
  const org = c.key.org_id;
  const reach = platformReach(c.key, c.now).app;
  const limit = PLATFORM_USAGE_LIMITS.pageRows + 1;
  const months = query.by === 'month' ? platformUsageMonths(query.from, query.to) : null;
  const periodOf = (t: 'd' | 'x'): Q =>
    months === null
      ? q`${raw(t)}.period >= ${query.from} AND ${raw(t)}.period <= ${query.to} AND length(${raw(t)}.period) = 10`
      : q`${raw(t)}.period IN (${join(months.map((m) => q`${m}`), ', ')})`;
  // The cursor narrows each walk itself: apps from its app on, and within its app, periods after it.
  const after = query.after;
  const afterOf = (t: 'd' | 'x'): Q => (after === null ? raw('') : q` AND a.id >= ${after.appId} AND (a.id > ${after.appId} OR ${raw(t)}.period > ${after.period})`);
  const one = appId === null ? raw('') : q` AND a.id = ${appId}`;
  const inReach = appId === null ? raw('1') : q`EXISTS (SELECT 1 FROM apps a WHERE a.id = ${appId} AND ${reach})`;
  const ledger = q`SELECT ${LEDGER_COLUMNS} FROM apps a
                 JOIN app_usage_days d ON d.app_id = a.id
                 JOIN scopes sc ON sc.scope_id = a.scope_id
                WHERE a.org_id = ${org} AND ${reach} AND d.org_id = ${org} AND ${periodOf('d')}${one}${afterOf('d')}
                ORDER BY a.id, d.period LIMIT ${limit}`;
  // `edge`: the ledger page's last key when it is full (none otherwise); a key past it can't be on this page, since the
  // ledger alone fills it up to there. '~' sorts after every app id. MATERIALIZED: the ledger's walk is run once.
  // The scope's environment is read only for a period the walk sends (never for one it skips).
  const browserRows = q`SELECT * FROM (SELECT a.id AS app_id, x.period, (SELECT sc.environment FROM scopes sc WHERE sc.scope_id = a.scope_id) AS environment, ${NO_LEDGER_COLUMNS} FROM apps a
                 JOIN app_activity_days x ON x.app_id = a.id
                WHERE a.org_id = ${org} AND ${reach} AND x.org_id = ${org} AND ${periodOf('x')}${one}${afterOf('x')}
                  AND a.id <= coalesce((SELECT app_id FROM edge), '~')
                  AND (NOT EXISTS (SELECT 1 FROM edge) OR a.id < (SELECT app_id FROM edge) OR x.period <= (SELECT period FROM edge))
                  AND NOT EXISTS (SELECT 1 FROM app_usage_days d WHERE d.app_id = x.app_id AND d.period = x.period AND d.org_id = ${org})
                ORDER BY a.id, x.period LIMIT ${limit})`;
  const approvals = q`(SELECT x.approvals_json FROM app_activity_days x WHERE x.app_id = k.app_id AND x.period = k.period AND x.org_id = ${org})`;
  return q`WITH led AS MATERIALIZED (${ledger}),
         edge AS (SELECT app_id, period FROM led ORDER BY app_id, period LIMIT 1 OFFSET ${limit - 1})
    SELECT s.ok_at, s.created_at, ${inReach} AS in_reach, r.*
    FROM (SELECT 1) o
    LEFT JOIN usage_rollup_state s ON s.id = 1
    LEFT JOIN (SELECT k.*, ${approvals} AS approvals_json
                 FROM (SELECT * FROM led UNION ALL ${browserRows} ORDER BY 1, 2 LIMIT ${limit}) k) r ON 1
   ORDER BY r.app_id, r.period`;
}

async function report(c: OpContext, query: URLSearchParams, appId: string | null): Promise<OpAnswer> {
  const parsed = parsePlatformUsageQuery(query, c.now);
  if (!parsed.ok) return refuse('bad_request', parsed.error);
  const qy = parsed.query;
  const read = await c.db.all<ReadRow>(readSql(c, qy, appId));
  const head = read[0];
  if (appId !== null && head?.in_reach !== 1) return refuse('not_found', 'No such app');
  // No usage ledger in this env: the roll-up never runs, so there is nothing to report (and never will be).
  const available = c.env.USAGE_DB !== undefined;
  const found = available ? read.filter((r) => r.app_id !== null && r.app_id !== undefined) : [];
  const page = found.slice(0, PLATFORM_USAGE_LIMITS.pageRows);
  const rows = page.map((r) => platformUsageRowOf(r as PlatformUsageSqlRow, c.now));
  const last = rows.at(-1);
  const answer: PlatformUsageAnswer = platformUsageAnswer.parse({
    available,
    from: qy.from,
    to: qy.to,
    by: qy.by,
    asOf: available ? (head?.ok_at ?? null) : null,
    stale: available && platformUsageStale(head ? { ok_at: head.ok_at, created_at: head.created_at } : null, c.now),
    rows,
    nextCursor: found.length > page.length && last ? platformUsageCursor(last.appId, last.period) : null,
  });
  return { status: 200, body: { ...answer }, ...(appId === null ? {} : { appId }) };
}

/** `GET /v1/platform/usage`: every app in the key's reach. One read. */
export const listPlatformUsage = (c: OpContext, query: URLSearchParams): Promise<OpAnswer> => report(c, query, null);

/** `GET /v1/platform/apps/:appId/usage`: one app in the key's reach, or `not_found`. One read. */
export const getPlatformAppUsage = (c: OpContext, appId: string, query: URLSearchParams): Promise<OpAnswer> => report(c, query, appId);
