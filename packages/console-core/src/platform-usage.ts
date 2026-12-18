// The platform API's usage report (D1132, phase 2): `GET /v1/platform/usage` and `GET /v1/platform/apps/:appId/usage`,
// read by a network's backend with its platform key, from the hot DB's `app_usage_days` (API migration 0054, filled
// hourly by the roll-up: usage-rollup.ts), never from the usage ledger. What a caller may ask (the query), the limits,
// and the answer, which is built through an allowlist: every field is named here and checked by a strict schema, so a
// column added to the table later never reaches a network until someone adds it here.
//
// Counts per app and period only (D1132 items 4, 5): exact, small numbers included; no figure across apps (no distinct
// users of several apps, no overlap, no share of a total); no uid, User ID, address, email, token or money. Billing
// never reads it: the monthly statement stays the only billing source (D31, D1132 item 2).
//
// Phase 3 (D1144): each row also carries `approvals`, the vault frame's own count of its approval windows by chain and
// kind (API migration 0057, `app_activity_days`), marked `reportedByBrowser: true`: the browser's word, an estimate that
// a person with a session on the app can raise up to the API's caps, never billed on. A period with browser-counted
// approvals and no ledger row has a row too, with zeros for the ledger's counts.
//
// Phase 4 (D1158, D1132 item 10): each row also carries `pilotSignatures`, the real-money pilot's signatures (D428's
// staff mainnet demo) counted by chain, no amounts: `app_usage_days.pilot_json` (API migration 0058), copied hourly by
// the roll-up from the hot DB's `user_events`. Also the vault's word, so also `reportedByBrowser: true`; never billed on.
import { z } from '@hana-id/env/zod';
import { PILOT_SIGNATURE_CHAINS, ROLLUP_STALE_MS, finalThrough, isUtcDay, utcDay } from './usage-rollup.ts';

/**
 * The report's limits. Its own windows per platform key, on top of the key's ordinary ones (60 a minute, 2 000 a UTC
 * day) and counted with them, so polling the report can't use up a day's budget for app operations: the figures
 * change once an hour, so one all-apps call an hour (24 a day) is plenty.
 */
export const PLATFORM_USAGE_LIMITS = {
  perKeyPerMinute: 10,
  /**
   * 100 a UTC day: a full page reads up to about 6 900 rows (with the browser-counted approvals, D1144), so one key's
   * day stays near 0.7 M of D1's free 5 M rows read (D417). An hourly walk of four pages fits.
   */
  perKeyPerDay: 100,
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

/** The chains an approval is counted on (the approval window's). */
export const PLATFORM_USAGE_APPROVAL_CHAINS = ['stellar', 'evm', 'near', 'solana', 'sui'] as const;
/** An approval kind's form (the API counts only the approval window's own kinds). */
const KIND_RE = /^[a-z][a-z0-9_]{0,31}$/u;

/**
 * One chain and kind of an app's approvals in a period: windows shown, approved and signed, rejected or closed, and
 * signed under an accepted auto-approve policy with no window. Signatures are `approved + auto`.
 */
export const platformUsageApprovalRow = z
  .object({
    chain: z.enum(PLATFORM_USAGE_APPROVAL_CHAINS),
    kind: z.string().regex(KIND_RE),
    shown: count,
    approved: count,
    rejected: count,
    auto: count,
  })
  .strict();
export type PlatformUsageApprovalRow = z.infer<typeof platformUsageApprovalRow>;

/**
 * The approvals block of a row: counted by the vault frame in the browser and reported by it, so always marked
 * `reportedByBrowser: true`. An estimate, never billing-grade.
 */
export const platformUsageApprovals = z
  .object({
    reportedByBrowser: z.literal(true),
    rows: z.array(platformUsageApprovalRow).max(100),
  })
  .strict();
export type PlatformUsageApprovals = z.infer<typeof platformUsageApprovals>;

/** One chain of an app's real-money pilot signatures in a period: how many, and nothing else (no amount, no address). */
export const platformUsagePilotRow = z
  .object({
    chain: z.enum(PILOT_SIGNATURE_CHAINS),
    n: count.min(1),
  })
  .strict();
export type PlatformUsagePilotRow = z.infer<typeof platformUsagePilotRow>;

/**
 * The pilot signatures block of a row (D1158): reported by the vault frame, one report a signature, so always marked
 * `reportedByBrowser: true`; at most one row a chain, in PILOT_SIGNATURE_CHAINS order. Counts only.
 */
export const platformUsagePilotSignatures = z
  .object({
    reportedByBrowser: z.literal(true),
    rows: z.array(platformUsagePilotRow).max(PILOT_SIGNATURE_CHAINS.length),
  })
  .strict();
export type PlatformUsagePilotSignatures = z.infer<typeof platformUsagePilotSignatures>;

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
    approvals: platformUsageApprovals,
    pilotSignatures: platformUsagePilotSignatures,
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

/**
 * A row as the report's read gives it: the `app_usage_days` columns (all null for a period with browser-counted
 * approvals and no ledger row), its scope's environment, and its approvals as a JSON array (null when none).
 */
export interface PlatformUsageSqlRow {
  app_id: string;
  period: string;
  environment: string;
  final: number | null;
  sign_ins: number | null;
  wallet_opens: number | null;
  unlocks: number | null;
  sign_outs: number | null;
  new_users: number | null;
  active_users: number | null;
  identity_tokens: number | null;
  rejected: number | null;
  errors: number | null;
  failures_json: string | null;
  /** `{"evm": n, "stellar": n}` (migration 0058); null on a browser-only row (none). */
  pilot_json: string | null;
  approvals_json: string | null;
}

/**
 * The approvals block from the stored JSON object (null or absent: none): `{"<chain>:<kind>": [shown, approved,
 * rejected, auto]}`, as migration 0057 holds it. Each row named field by field and sorted by chain then kind here, so
 * the stored order never matters. Throws when out of shape.
 */
export function platformUsageApprovalsOf(json: string | null | undefined): PlatformUsageApprovals {
  const raw = json === null || json === undefined ? {} : (JSON.parse(json) as unknown);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('approvals are not an object');
  const rows = Object.entries(raw as Record<string, unknown>)
    .map(([key, v]) => {
      const at = key.indexOf(':');
      if (at < 0 || !Array.isArray(v) || v.length !== 4) throw new TypeError('an approvals entry is out of shape');
      return { chain: key.slice(0, at), kind: key.slice(at + 1), shown: v[0], approved: v[1], rejected: v[2], auto: v[3] };
    })
    .sort((x, y) => (x.chain !== y.chain ? (x.chain < y.chain ? -1 : 1) : x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0));
  return platformUsageApprovals.parse({ reportedByBrowser: true, rows });
}

/**
 * The pilot signatures block from the stored JSON object (null or absent: none): `{"<chain>": n}`, as migration 0058
 * holds it. Each chain named here, in PILOT_SIGNATURE_CHAINS order, and only its count read: a member this doesn't name
 * never leaves. Throws when out of shape (a member not a chain, a count not a positive integer).
 */
export function platformUsagePilotOf(json: string | null | undefined): PlatformUsagePilotSignatures {
  const raw = json === null || json === undefined ? {} : (JSON.parse(json) as unknown);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new TypeError('pilot signatures are not an object');
  const stored = raw as Record<string, unknown>;
  if (Object.keys(stored).some((k) => !(PILOT_SIGNATURE_CHAINS as readonly string[]).includes(k))) throw new TypeError('a pilot signatures member is not a chain');
  const rows = PILOT_SIGNATURE_CHAINS.filter((chain) => Object.hasOwn(stored, chain)).map((chain) => ({ chain, n: stored[chain] }));
  return platformUsagePilotSignatures.parse({ reportedByBrowser: true, rows });
}

/**
 * A row of the answer, named field by field (a column the read gives and this doesn't name never leaves); throws when
 * out of shape. `now` decides `final` for a period with no ledger row (by the roll-up's own rule).
 */
export function platformUsageRowOf(r: PlatformUsageSqlRow, now: number): PlatformUsageRow {
  const ledger = r.final !== null && r.final !== undefined;
  const byCode = ledger ? (JSON.parse(r.failures_json ?? '{}') as unknown) : {};
  const final = ledger ? r.final === 1 : r.period <= (r.period.length === 10 ? finalThrough(now).day : finalThrough(now).month);
  const n = (v: number | null): number => (ledger ? (v as number) : 0);
  return platformUsageRow.parse({
    appId: r.app_id,
    environment: r.environment,
    period: r.period,
    final,
    signIns: n(r.sign_ins),
    walletOpens: n(r.wallet_opens),
    unlocks: n(r.unlocks),
    signOuts: n(r.sign_outs),
    newUsers: n(r.new_users),
    activeUsers: n(r.active_users),
    identityTokens: n(r.identity_tokens),
    failed: { rejected: n(r.rejected), error: n(r.errors), byCode },
    approvals: platformUsageApprovalsOf(r.approvals_json),
    pilotSignatures: platformUsagePilotOf(r.pilot_json),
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
