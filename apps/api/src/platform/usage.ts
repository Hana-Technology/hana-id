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

const COLUMNS = raw(
  'd.app_id, d.period, sc.environment, d.final, d.sign_ins, d.wallet_opens, d.unlocks, d.sign_outs, d.new_users, d.active_users, d.identity_tokens, d.rejected, d.errors, d.failures_json',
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
 */
function readSql(c: OpContext, query: PlatformUsageQuery, appId: string | null): Q {
  const org = c.key.org_id;
  const period =
    query.by === 'day'
      ? q`d.period >= ${query.from} AND d.period <= ${query.to} AND length(d.period) = 10`
      : q`d.period IN (${join(platformUsageMonths(query.from, query.to).map((m) => q`${m}`), ', ')})`;
  // The cursor narrows the walk itself: apps from its app on (the index's range), and within its app, periods after it.
  const after = query.after === null ? raw('') : q` AND a.id >= ${query.after.appId} AND (a.id > ${query.after.appId} OR d.period > ${query.after.period})`;
  const one = appId === null ? raw('') : q` AND a.id = ${appId}`;
  const inReach = appId === null ? raw('1') : q`EXISTS (SELECT 1 FROM apps a WHERE a.id = ${appId} AND ${platformReach(c.key, c.now).app})`;
  return q`SELECT s.ok_at, s.created_at, ${inReach} AS in_reach, r.*
    FROM (SELECT 1) o
    LEFT JOIN usage_rollup_state s ON s.id = 1
    LEFT JOIN (SELECT ${COLUMNS} FROM apps a
                 JOIN app_usage_days d ON d.app_id = a.id
                 JOIN scopes sc ON sc.scope_id = a.scope_id
                WHERE a.org_id = ${org} AND ${platformReach(c.key, c.now).app} AND d.org_id = ${org} AND ${period}${one}${after}
                ORDER BY a.id, d.period LIMIT ${PLATFORM_USAGE_LIMITS.pageRows + 1}) r ON 1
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
  const rows = page.map((r) => platformUsageRowOf(r as PlatformUsageSqlRow));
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
