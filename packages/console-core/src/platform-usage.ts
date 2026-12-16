// The platform API's usage report (D1132, phase 2): `GET /v1/platform/usage` and `GET /v1/platform/apps/:appId/usage`,
// read by a network's backend with its platform key, from the hot DB's `app_usage_days` (API migration 0054, filled
// hourly by the roll-up: usage-rollup.ts), never from the usage ledger. What a caller may ask (the query), the limits,
// and the answer, which is built through an allowlist: every field is named here and checked by a strict schema, so a
// column added to the table later never reaches a network until someone adds it here.
//
// Counts per app and period only (D1132 items 4, 5): exact, small numbers included; no figure across apps (no distinct
// users of several apps, no overlap, no share of a total); no uid, User ID, address, email, token or money. Billing
// never reads it: the monthly statement stays the only billing source (D31, D1132 item 2).
import { z } from '@hana-id/env/zod';
import { ROLLUP_STALE_MS, isUtcDay, utcDay } from './usage-rollup.ts';

/**
 * The report's limits. Its own windows per platform key, on top of the key's ordinary ones (60 a minute, 2 000 a UTC
 * day) and counted with them, so polling the report can't use up a day's budget for app operations: the figures
 * change once an hour, so one all-apps call an hour (24 a day) is plenty.
 */
export const PLATFORM_USAGE_LIMITS = {
  perKeyPerMinute: 10,
  perKeyPerDay: 300,
  /** Rows a page (ordered by app, then period). */
  pageRows: 500,
  /** `by=day`: at most this many days, `from` and `to` included. */
  maxDays: 92,
  /** `by=month`: at most this many months, the months of `from` and `to` included (the 25 months the rows are kept). */
  maxMonths: 25,
  /** No `from`: `by=day` reads the last 30 days (today included). */
  defaultDays: 30,
  /** No `from`: `by=month` reads the last 12 months (this month included). */
  defaultMonths: 12,
} as const;

export type PlatformUsageBy = 'day' | 'month';

/** A parsed query: the range (UTC days, inclusive), the period kind, and where the page starts. */
export interface PlatformUsageQuery {
  from: string;
  to: string;
  by: PlatformUsageBy;
  /** The last row of the previous page: this page starts after it. */
  after: { appId: string; period: string } | null;
}

const DAY_MS = 86_400_000;
const QUERY_NAMES = new Set(['from', 'to', 'by', 'cursor']);
/** `nextCursor`: the last row's app id and period, joined by `_` (an app id has no `_` past its prefix). */
const CURSOR_RE = /^(app_[A-Za-z0-9]{1,64})_(\d{4}-\d{2}(?:-\d{2})?)$/u;

const monthIndex = (day: string): number => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const firstOfMonthBefore = (day: string, months: number): string => {
  const i = monthIndex(day) - months;
  return `${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}-01`;
};

/** The months (`YYYY-MM`) from `from`'s to `to`'s (UTC days), in order: at most maxMonths for a parsed query. */
export function platformUsageMonths(from: string, to: string): string[] {
  const out: string[] = [];
  for (let i = monthIndex(from); i <= monthIndex(to); i++) out.push(`${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}`);
  return out;
}

/** The cursor that follows a row. */
export const platformUsageCursor = (appId: string, period: string): string => `${appId}_${period}`;

/**
 * The query of either route at `now`: `from`, `to` (UTC days `YYYY-MM-DD`), `by` (`day`, the default, or `month`) and
 * `cursor` (a previous answer's `nextCursor`), each at most once and nothing else. Without `to`, today; without `from`,
 * the last 30 days (`day`) or the last 12 months (`month`) up to `to`. A range longer than 92 days or 25 months, `from`
 * after `to`, or a cursor of the other period kind is refused. Returns the query, or what's wrong.
 */
export function parsePlatformUsageQuery(query: URLSearchParams, now: number): { ok: true; query: PlatformUsageQuery } | { ok: false; error: string } {
  const names: string[] = [];
  query.forEach((_v, k) => names.push(k));
  if (names.some((n) => !QUERY_NAMES.has(n)) || new Set(names).size !== names.length) return { ok: false, error: 'The query takes from, to, by and cursor, each at most once' };
  const byRaw = query.get('by');
  if (byRaw !== null && byRaw !== 'day' && byRaw !== 'month') return { ok: false, error: 'by is day or month' };
  const by: PlatformUsageBy = byRaw ?? 'day';
  const toRaw = query.get('to');
  const fromRaw = query.get('from');
  for (const [name, v] of [
    ['from', fromRaw],
    ['to', toRaw],
  ] as const) {
    if (v !== null && !isUtcDay(v)) return { ok: false, error: `${name} is a UTC day, YYYY-MM-DD` };
  }
  const L = PLATFORM_USAGE_LIMITS;
  const to = toRaw ?? utcDay(now);
  const from = fromRaw ?? (by === 'day' ? utcDay(Date.parse(`${to}T00:00:00Z`) - (L.defaultDays - 1) * DAY_MS) : firstOfMonthBefore(to, L.defaultMonths - 1));
  // A computed `from` (PR 505's review: `to=0000-01-05` alone gives no real day 29 days back) is held to the same rule
  // as a given one, so the range caps below always measure real days.
  if (!isUtcDay(from)) return { ok: false, error: 'from is a UTC day, YYYY-MM-DD' };
  if (from > to) return { ok: false, error: 'from is after to' };
  if (by === 'day' && (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1 > L.maxDays) return { ok: false, error: `by=day reads at most ${L.maxDays} days` };
  if (by === 'month' && monthIndex(to) - monthIndex(from) + 1 > L.maxMonths) return { ok: false, error: `by=month reads at most ${L.maxMonths} months` };
  const cursor = query.get('cursor');
  let after: PlatformUsageQuery['after'] = null;
  if (cursor !== null) {
    const m = CURSOR_RE.exec(cursor);
    const period = m?.[2];
    const fits = period !== undefined && (by === 'day' ? isUtcDay(period) : period.length === 7 && isUtcDay(`${period}-01`));
    if (!m || !fits) return { ok: false, error: 'cursor is not a nextCursor of this query' };
    after = { appId: m[1]!, period: period! };
  }
  return { ok: true, query: { from, to, by, after } };
}

const count = z.number().int().nonnegative().max(1_000_000_000_000);
const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/u;

/** One app and period of the report (the allowlist). */
export const platformUsageRow = z
  .object({
    appId: z.string().regex(/^app_[A-Za-z0-9]{1,64}$/u),
    /** Test or live (D39, D51; D1132 item 9): every app a platform key reaches today is a test app. */
    environment: z.enum(['test', 'live']),
    /** A UTC day `YYYY-MM-DD` (`by=day`) or month `YYYY-MM` (`by=month`). */
    period: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/u),
    /** Final: its period ended 3 days ago (a month on the 4th of the next) and it never changes again; else still open. */
    final: z.boolean(),
    signIns: count,
    walletOpens: count,
    unlocks: count,
    signOuts: count,
    newUsers: count,
    /** Distinct people in this app and period (a month's is its own count, not the sum of its days). */
    activeUsers: count,
    identityTokens: count,
    failed: z
      .object({
        rejected: count,
        error: count,
        /** By the API's stable code: the 30 largest, the rest summed under `other`. */
        byCode: z.record(z.string().regex(CODE_RE), count),
      })
      .strict(),
  })
  .strict();
export type PlatformUsageRow = z.infer<typeof platformUsageRow>;

/** The answer of either route (the allowlist). */
export const platformUsageAnswer = z
  .object({
    /** False when this env records no usage at all (no usage ledger): then no rows, ever. */
    available: z.boolean(),
    from: z.string(),
    to: z.string(),
    by: z.enum(['day', 'month']),
    /** When the roll-up last ran well (ms since the epoch); null before its first good run. Figures lag up to an hour. */
    asOf: z.number().int().positive().nullable(),
    /** No good roll-up run for 6 hours: the figures may be behind (staff are told, playbook `usage-rollup-stale`). */
    stale: z.boolean(),
    rows: z.array(platformUsageRow),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type PlatformUsageAnswer = z.infer<typeof platformUsageAnswer>;

/** An `app_usage_days` row as the report's read gives it (with its scope's environment). */
export interface PlatformUsageSqlRow {
  app_id: string;
  period: string;
  environment: string;
  final: number;
  sign_ins: number;
  wallet_opens: number;
  unlocks: number;
  sign_outs: number;
  new_users: number;
  active_users: number;
  identity_tokens: number;
  rejected: number;
  errors: number;
  failures_json: string;
}

/** A row of the answer, named field by field (a column the read gives and this doesn't name never leaves); throws when out of shape. */
export function platformUsageRowOf(r: PlatformUsageSqlRow): PlatformUsageRow {
  const byCode = JSON.parse(r.failures_json) as unknown;
  return platformUsageRow.parse({
    appId: r.app_id,
    environment: r.environment,
    period: r.period,
    final: r.final === 1,
    signIns: r.sign_ins,
    walletOpens: r.wallet_opens,
    unlocks: r.unlocks,
    signOuts: r.sign_outs,
    newUsers: r.new_users,
    activeUsers: r.active_users,
    identityTokens: r.identity_tokens,
    failed: { rejected: r.rejected, error: r.errors, byCode },
  });
}

/**
 * Whether the figures are stale at `now`: no good roll-up run for ROLLUP_STALE_MS, since the last good one, or since
 * the roll-up's state row exists when there was none (the same rule as the `usage_rollup_stale` notice).
 */
export function platformUsageStale(state: { ok_at: number | null; created_at: number | null } | null, now: number): boolean {
  const since = state?.ok_at ?? state?.created_at ?? null;
  return since !== null && now - since >= ROLLUP_STALE_MS;
}
