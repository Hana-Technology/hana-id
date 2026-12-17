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
  'd.app_id, d.period, sc.environment, d.final, d.sign_ins, d.wallet_opens, d.unlocks, d.sign_outs, d.new_users, d.active_users, d.identity_tokens, d.rejected, d.errors, d.failures_json',
);
/** A browser-only period's row: its key and environment, and null for every ledger column. */
const NO_LEDGER_COLUMNS = raw(
  'NULL AS final, NULL AS sign_ins, NULL AS wallet_opens, NULL AS unlocks, NULL AS sign_outs, NULL AS new_users, NULL AS active_users, NULL AS identity_tokens, NULL AS rejected, NULL AS errors, NULL AS failures_json',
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
 * ledger row, that period (`app_activity_days`, migration 0057, by its primary key's (app_id, day) prefix). Each of the
 * two walks is held to the reach on its own (and to the row's own `org_id`) and stops at the page's LIMIT, so the two
 * together are at most two pages, merged and cut to one. Each row then carries its approvals: the period's
 * `app_activity_days` rows summed by chain and kind (a month's from its days).
 */
function readSql(c: OpContext, query: PlatformUsageQuery, appId: string | null): Q {
  const org = c.key.org_id;
  const reach = platformReach(c.key, c.now).app;
  const limit = PLATFORM_USAGE_LIMITS.pageRows + 1;
  const months = query.by === 'month' ? platformUsageMonths(query.from, query.to) : null;
  const period =
    months === null
      ? q`d.period >= ${query.from} AND d.period <= ${query.to} AND length(d.period) = 10`
      : q`d.period IN (${join(months.map((m) => q`${m}`), ', ')})`;
  // The activity rows' days that cover the query's periods, and their period (the day, or its month).
  const xFrom = months === null ? query.from : `${months[0]!}-01`;
  const xTo = months === null ? query.to : `${months.at(-1)!}-31`;
  const xPeriod = months === null ? raw('x.day') : raw('substr(x.day, 1, 7)');
  // The cursor narrows each walk itself: apps from its app on, and within its app, periods after it.
  const after = query.after;
  const afterLedger = after === null ? raw('') : q` AND a.id >= ${after.appId} AND (a.id > ${after.appId} OR d.period > ${after.period})`;
  const afterBrowser = after === null ? raw('') : q` AND a.id >= ${after.appId} AND (a.id > ${after.appId} OR ${xPeriod} > ${after.period})`;
  const one = appId === null ? raw('') : q` AND a.id = ${appId}`;
  const inReach = appId === null ? raw('1') : q`EXISTS (SELECT 1 FROM apps a WHERE a.id = ${appId} AND ${reach})`;
  const ledgerRows = q`SELECT * FROM (SELECT ${LEDGER_COLUMNS} FROM apps a
                 JOIN app_usage_days d ON d.app_id = a.id
                 JOIN scopes sc ON sc.scope_id = a.scope_id
                WHERE a.org_id = ${org} AND ${reach} AND d.org_id = ${org} AND ${period}${one}${afterLedger}
                ORDER BY a.id, d.period LIMIT ${limit})`;
  const browserRows = q`SELECT * FROM (SELECT DISTINCT a.id AS app_id, ${xPeriod} AS period, sc.environment, ${NO_LEDGER_COLUMNS} FROM apps a
                 JOIN app_activity_days x ON x.app_id = a.id
                 JOIN scopes sc ON sc.scope_id = a.scope_id
                WHERE a.org_id = ${org} AND ${reach} AND x.org_id = ${org} AND x.day >= ${xFrom} AND x.day <= ${xTo}${one}${afterBrowser}
                  AND NOT EXISTS (SELECT 1 FROM app_usage_days d WHERE d.app_id = x.app_id AND d.period = ${xPeriod})
                ORDER BY 1, 2 LIMIT ${limit})`;
  const xRange = months === null ? raw('x.day = k.period') : raw("x.day >= k.period || '-01' AND x.day <= k.period || '-31'");
  const approvals = q`(SELECT json_group_array(json_object('chain', g.chain, 'kind', g.kind, 'shown', g.shown, 'approved', g.approved, 'rejected', g.rejected, 'auto', g.auto))
      FROM (SELECT x.chain, x.kind,
                   SUM(CASE x.outcome WHEN 'shown' THEN x.n ELSE 0 END) AS shown,
                   SUM(CASE x.outcome WHEN 'approved' THEN x.n ELSE 0 END) AS approved,
                   SUM(CASE x.outcome WHEN 'rejected' THEN x.n ELSE 0 END) AS rejected,
                   SUM(CASE x.outcome WHEN 'auto' THEN x.n ELSE 0 END) AS auto
              FROM app_activity_days x
             WHERE x.app_id = k.app_id AND x.org_id = ${org} AND ${xRange}
             GROUP BY x.chain, x.kind ORDER BY x.chain, x.kind) g)`;
  return q`SELECT s.ok_at, s.created_at, ${inReach} AS in_reach, r.*
    FROM (SELECT 1) o
    LEFT JOIN usage_rollup_state s ON s.id = 1
    LEFT JOIN (SELECT k.*, ${approvals} AS approvals_json
                 FROM (${ledgerRows} UNION ALL ${browserRows} ORDER BY 1, 2 LIMIT ${limit}) k) r ON 1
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
