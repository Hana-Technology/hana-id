// The per-app usage roll-up (D1132, phase 1): the rules the API's hourly job (apps/api/src/usage/rollup.ts) and staff's
// backfill (`admin <env> usage:rollup`, scripts/lib/admin-usage-rollup.ts) share. The ledger's
// `usage.platform_report` (migrations-usage 0014) gives counts per (app, UTC day or month); they are written to the
// hot DB's `app_usage_days` (API migration 0054) by one statement, which takes each row's org and scope from the `apps`
// row and writes only rows of a live platform-made app whose org matches. Counts only: nothing here carries a uid, a
// User ID, an address, a token or a message.
//
// When a period is final: a day from its 3rd day after (day D on D+3), a month from the 4th of the next month. Each
// hourly run recomputes the days from today − 3 to today and the current month (with the previous one until its 4th),
// so the run that makes a row final also recomputes it. After an outage the run reads back from the last good run's
// window instead (at most ROLLUP_CATCH_UP_DAYS), so the days and months that closed meanwhile are recomputed before
// they are made final. Only rows the run has just recomputed are made final: an app it didn't read keeps its open
// rows (a day or month it never read stays missing, never a zero), for a later run or the backfill.
/** Days after its own that a day row stays open (recomputed each hour); on the 3rd it is final. */
export const ROLLUP_OPEN_DAYS = 3;
/** No good run this long: one `usage_rollup_stale` security event (once per stretch of failures). */
export const ROLLUP_STALE_MS = 6 * 60 * 60_000;
/** Codes kept per row in `failures`; the rest are summed under `other`. */
export const ROLLUP_FAILURE_CODES = 30;
/** `failures_json` at most this long (the table's CHECK). */
export const ROLLUP_FAILURES_MAX_CHARS = 2048;
/** `usage.platform_report`'s own limit on its app list. */
export const ROLLUP_APPS_PER_CALL = 100;
/** `usage.platform_report`'s own limit on its range (days, inclusive). */
export const ROLLUP_MAX_RANGE_DAYS = 400;
/** Groups per ledger statement (each one call of the function per window): a run's slice is always one statement. */
export const ROLLUP_GROUPS_PER_STATEMENT = 40;
/**
 * Apps an hourly run recomputes (the free plan's 10 ms CPU and 50 subrequests a run): with more, the apps are cut
 * into slices of this size and each run takes the slice of its hour (rollupSlice), so each app is recomputed every
 * `slices` hours (once an hour up to 40 apps, at least once a day up to 960).
 */
export const ROLLUP_APPS_PER_RUN = 40;

/**
 * Every org's platform report in one ledger statement: `$1` the groups `[{org, apps}]` (each at most
 * ROLLUP_APPS_PER_CALL apps: rollupGroups), `$2` the first day, `$3` the first month's first day, `$4` the last day.
 * The function filters each source by the group's org itself, so an app of another org in a group gives no row.
 */
export const ROLLUP_LEDGER_SQL = `WITH g AS (
    SELECT x ->> 'org' AS org_id, ARRAY(SELECT jsonb_array_elements_text(x -> 'apps')) AS apps FROM jsonb_array_elements($1::jsonb) x
  ),
  w (p_by, f, t) AS (VALUES ('day', $2::date, $4::date), ('month', $3::date, $4::date))
SELECT g.org_id, r.* FROM g CROSS JOIN w CROSS JOIN LATERAL usage.platform_report(g.org_id, w.f, w.t, w.p_by, g.apps) r`;

/** The hot DB's platform-made, live apps of orgs whose platform switch is on (frozen or not: the read checks that). */
export const ROLLUP_APPS_SQL = `SELECT a.id, a.org_id FROM apps a JOIN platform_orgs o ON o.org_id = a.org_id AND o.enabled = 1
  WHERE a.created_by_kind = 'platform' AND a.deleted_at IS NULL ORDER BY a.org_id, a.id`;

/** The (org, apps) groups of the ledger call (apps sorted by org), each at most ROLLUP_APPS_PER_CALL apps. */
export function rollupGroups(apps: readonly { id: string; org_id: string }[]): { org: string; apps: string[] }[] {
  const groups: { org: string; apps: string[] }[] = [];
  for (const a of apps) {
    const last = groups.at(-1);
    if (last && last.org === a.org_id && last.apps.length < ROLLUP_APPS_PER_CALL) last.apps.push(a.id);
    else groups.push({ org: a.org_id, apps: [a.id] });
  }
  return groups;
}

/** How far back an hourly run reads after an outage (from the last good run): longer ones need the backfill. */
export const ROLLUP_CATCH_UP_DAYS = 7;

/** The apps of the run at `now` (apps sorted by org and id): its hour's slice of ROLLUP_APPS_PER_RUN, and how many. */
export function rollupSlice<T>(apps: readonly T[], now: number): { apps: T[]; slices: number } {
  const slices = Math.max(1, Math.ceil(apps.length / ROLLUP_APPS_PER_RUN));
  const i = Math.floor(now / 3_600_000) % slices;
  return { apps: apps.slice(i * ROLLUP_APPS_PER_RUN, (i + 1) * ROLLUP_APPS_PER_RUN), slices };
}

/** A failure code as `usage_rollup_state.last_code` stores it: lower case, `[a-z0-9_]`, at most 64 (pg_57P01 → pg_57p01). */
export const rollupStateCode = (code: string): string => code.toLowerCase().replace(/[^a-z0-9_]/gu, '_').slice(0, 64) || 'unknown';

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
/** `YYYY-MM-DD` of `t` in UTC. */
export const utcDay = (t: number): string => new Date(t).toISOString().slice(0, 10);
const monthOf = (y: number, m: number): string => {
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};

/** What an hourly run at `now` recomputes: days `dayFrom`..`to`, months `monthFrom`..`to` (all inclusive, UTC). */
export interface RollupWindow {
  dayFrom: string;
  monthFrom: string;
  to: string;
}

/**
 * The window of a run at `now` whose last good run was at `lastOkAt` (null: none yet), with the apps cut into `slices`
 * (rollupSlice): the window of the slice's previous turn (`slices` − 1 hours before `lastOkAt`) through today, so
 * nothing that closed in between is made final unread; at most ROLLUP_CATCH_UP_DAYS back.
 */
export function rollupWindow(now: number, lastOkAt: number | null = null, slices = 1): RollupWindow {
  const prev = lastOkAt === null ? null : lastOkAt - (slices - 1) * 3_600_000;
  const from = prev === null || prev >= now ? now : Math.max(prev, now - ROLLUP_CATCH_UP_DAYS * DAY_MS);
  const d = new Date(from);
  const prevMonth = d.getUTCDate() <= ROLLUP_OPEN_DAYS + 1;
  return {
    dayFrom: utcDay(from - ROLLUP_OPEN_DAYS * DAY_MS),
    monthFrom: `${monthOf(d.getUTCFullYear(), d.getUTCMonth() - (prevMonth ? 1 : 0))}-01`,
    to: utcDay(now),
  };
}

/** The last final day and month at `now`: a period at or before these is final. */
export function finalThrough(now: number): { day: string; month: string } {
  const d = new Date(now);
  return {
    day: utcDay(now - ROLLUP_OPEN_DAYS * DAY_MS),
    month: monthOf(d.getUTCFullYear(), d.getUTCMonth() - (d.getUTCDate() > ROLLUP_OPEN_DAYS ? 1 : 2)),
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/u;
const MONTH_RE = /^\d{4}-\d{2}$/u;
/** A real UTC day `YYYY-MM-DD`. */
export const isUtcDay = (s: string): boolean => {
  if (!DAY_RE.test(s)) return false;
  // A month or day out of range (`2026-13-01`) parses to NaN: not a day (never a RangeError).
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && utcDay(t) === s;
};

/** Whether the row of `period` (a day or a month) is final at `now`. */
export function isFinalPeriod(period: string, now: number): boolean {
  const f = finalThrough(now);
  if (DAY_RE.test(period)) return period <= f.day;
  if (MONTH_RE.test(period)) return period <= f.month;
  throw new TypeError(`Not a period: ${period}`);
}

const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/u;
const count = (v: unknown, what: string): number => {
  const n = typeof v === 'string' && /^(0|[1-9]\d{0,15})$/u.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > 1_000_000_000_000) throw new TypeError(`Not a count: ${what}`);
  return n;
};

/**
 * `failures` as stored: the 30 largest codes (ties by code), the rest summed under `other` (a code `other` merges with
 * it), dropping the smallest kept codes into `other` while the JSON is longer than ROLLUP_FAILURES_MAX_CHARS. Keys
 * sorted, so the same figures are the same text (the upsert compares it). A key that isn't an API code goes to `other`.
 */
export function capFailures(failures: unknown): Record<string, number> {
  const entries: [string, number][] = [];
  let other = 0;
  if (failures !== null && typeof failures === 'object' && !Array.isArray(failures)) {
    for (const [k, v] of Object.entries(failures)) {
      const n = count(v, `failures.${k.slice(0, 64)}`);
      if (n === 0) continue;
      if (k === 'other' || !CODE_RE.test(k)) other += n;
      else entries.push([k, n]);
    }
  } else if (failures !== null && failures !== undefined) throw new TypeError('Not a failures object');
  entries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const kept = entries.slice(0, ROLLUP_FAILURE_CODES);
  for (const [, n] of entries.slice(ROLLUP_FAILURE_CODES)) other += n;
  const build = (): Record<string, number> => {
    const out: [string, number][] = [...kept];
    if (other > 0) out.push(['other', other]);
    return Object.fromEntries(out.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  };
  let out = build();
  while (JSON.stringify(out).length > ROLLUP_FAILURES_MAX_CHARS && kept.length > 0) {
    other += kept.pop()![1];
    out = build();
  }
  return out;
}

/** A row of the roll-up's ledger call: `usage.platform_report`'s columns and the org it was asked for. */
export interface PlatformReportSqlRow {
  org_id: string;
  period: string;
  app_id: string;
  sign_ins: number | string;
  wallet_opens: number | string;
  unlocks: number | string;
  sign_outs: number | string;
  new_users: number | string;
  active_users: number | string;
  identity_tokens: number | string;
  rejected: number | string;
  errors: number | string;
  failures: unknown;
}

/** One `app_usage_days` row as written (the D1 statement takes the org's apps row for the scope). */
export interface UsageDayRow {
  app_id: string;
  org_id: string;
  period: string;
  sign_ins: number;
  wallet_opens: number;
  unlocks: number;
  sign_outs: number;
  new_users: number;
  active_users: number;
  identity_tokens: number;
  rejected: number;
  errors: number;
  failures: Record<string, number>;
  final: 0 | 1;
}

const APP_ID_RE = /^app_[A-Za-z0-9_-]{1,76}$/u;
const ORG_ID_RE = /^org_[A-Za-z0-9_-]{1,60}$/u;

/** A ledger row as stored at `now`; throws on anything out of shape (the run then fails and logs it). */
export function usageDayRowOf(r: PlatformReportSqlRow, now: number): UsageDayRow {
  if (typeof r.app_id !== 'string' || !APP_ID_RE.test(r.app_id)) throw new TypeError('Not an app id');
  if (typeof r.org_id !== 'string' || !ORG_ID_RE.test(r.org_id)) throw new TypeError('Not an org id');
  if (typeof r.period !== 'string' || !(isUtcDay(r.period) || (MONTH_RE.test(r.period) && isUtcDay(`${r.period}-01`)))) throw new TypeError('Not a period');
  const failures = capFailures(typeof r.failures === 'string' ? (JSON.parse(r.failures) as unknown) : r.failures);
  return {
    app_id: r.app_id,
    org_id: r.org_id,
    period: r.period,
    sign_ins: count(r.sign_ins, 'sign_ins'),
    wallet_opens: count(r.wallet_opens, 'wallet_opens'),
    unlocks: count(r.unlocks, 'unlocks'),
    sign_outs: count(r.sign_outs, 'sign_outs'),
    new_users: count(r.new_users, 'new_users'),
    active_users: count(r.active_users, 'active_users'),
    identity_tokens: count(r.identity_tokens, 'identity_tokens'),
    rejected: count(r.rejected, 'rejected'),
    errors: count(r.errors, 'errors'),
    failures,
    final: isFinalPeriod(r.period, now) ? 1 : 0,
  };
}

const COUNT_COLUMNS = ['sign_ins', 'wallet_opens', 'unlocks', 'sign_outs', 'new_users', 'active_users', 'identity_tokens', 'rejected', 'errors'] as const;

/**
 * The upsert of a JSON array of UsageDayRow (`rows`: `?1` bound, or a quoted literal for wrangler) at `computedAt`
 * (`?2`, or a number). Each row is written only for a live platform-made app whose org is the row's (its org and scope
 * from the `apps` row); a final row is left out (its trigger would refuse it), and an existing row is updated only
 * when a figure changed, so an unchanged run writes nothing.
 */
export function upsertUsageDaysSql(rows: string, computedAt: string): string {
  const v = (k: string) => `json_extract(j.value, '$.${k}')`;
  const changed = [...COUNT_COLUMNS, 'failures_json', 'final'].map((c) => `app_usage_days.${c} IS NOT excluded.${c}`).join(' OR ');
  return `INSERT INTO app_usage_days (app_id, period, org_id, scope_id, ${COUNT_COLUMNS.join(', ')}, failures_json, computed_at, final)
SELECT a.id, ${v('period')}, a.org_id, a.scope_id, ${COUNT_COLUMNS.map(v).join(', ')}, json(${v('failures')}), ${computedAt}, ${v('final')}
  FROM json_each(${rows}) j JOIN apps a ON a.id = ${v('app_id')} AND a.org_id = ${v('org_id')}
 WHERE a.created_by_kind = 'platform' AND a.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM app_usage_days d WHERE d.app_id = a.id AND d.period = ${v('period')} AND d.final = 1)
ON CONFLICT (app_id, period) DO UPDATE SET ${[...COUNT_COLUMNS, 'failures_json', 'computed_at', 'final'].map((c) => `${c} = excluded.${c}`).join(', ')}
 WHERE app_usage_days.final = 0 AND (${changed})`;
}

/**
 * Marks final the open rows that are final by now among those the run has just recomputed: apps `apps` (a JSON array
 * of ids), days `dayFrom`..`day`, months `monthFrom`..`month` (`YYYY-MM`); `?1`..`?5` or literals. An app the run
 * didn't read (its org switched off, another slice's) and a row older than the range keep their open rows, so a
 * later read or the backfill still rebuilds them.
 */
export const finalizeUsageDaysSql = (dayFrom: string, day: string, monthFrom: string, month: string, apps: string): string =>
  `UPDATE app_usage_days SET final = 1 WHERE final = 0 AND app_id IN (SELECT value FROM json_each(${apps})) AND ((length(period) = 10 AND period >= ${dayFrom} AND period <= ${day}) OR (length(period) = 7 AND period >= ${monthFrom} AND period <= ${month}))`;

/** A SQLite string literal (for wrangler, which takes no bound values). */
export const sqlText = (s: string): string => `'${s.replace(/'/gu, "''")}'`;

/**
 * The chains a real-money pilot signature can carry (D1158): a `user_events` row of kind `mainnet_signature` names
 * `evm` or `stellar` only (API migration 0053), and `app_usage_days.pilot_json` (migration 0058) takes no other.
 */
export const PILOT_SIGNATURE_CHAINS = ['evm', 'stellar'] as const;
export type PilotSignatureChain = (typeof PILOT_SIGNATURE_CHAINS)[number];

/** The pilot statement's reads (pilotUsageDaysSql): `ap` the run's live platform apps, `pj` the periods with signatures. */
function pilotCtes(apps: string, dayFrom: string, to: string, monthFrom: string, monthTo: string): string {
  const C = PILOT_SIGNATURE_CHAINS;
  const json = `'{' || ltrim(${C.map((c) => `iif(c.n_${c} > 0, ',"${c}":' || c.n_${c}, '')`).join(' || ')}, ',') || '}'`;
  const lowest = `min(${dayFrom}, ${monthFrom} || '-01')`;
  const sums = C.map((ch) => `sum(n_${ch}) AS n_${ch}`).join(', ');
  // The events are read once (`dc`, down `user_events_app`, counted per app, day and chain); the days and the months
  // are both counted from those day counts. MATERIALIZED: each is run once, though read twice.
  return `WITH ap AS (SELECT a.id, a.org_id, a.scope_id FROM json_each(${apps}) j JOIN apps a ON a.id = j.value WHERE a.created_by_kind = 'platform' AND a.deleted_at IS NULL),
  dc AS MATERIALIZED (SELECT e.app_id, strftime('%Y-%m-%d', e.at / 1000, 'unixepoch') AS day, ${C.map((ch) => `sum(e.chain = '${ch}') AS n_${ch}`).join(', ')}
          FROM ap JOIN user_events e ON e.app_id = ap.id AND e.kind = 'mainnet_signature'
          WHERE e.at >= unixepoch(${lowest}) * 1000 AND e.at < unixepoch(${to}, '+1 day') * 1000 GROUP BY e.app_id, day),
  c AS (SELECT app_id, day AS period, ${C.map((ch) => `n_${ch}`).join(', ')} FROM dc WHERE day >= ${dayFrom} AND day <= ${to}
        UNION ALL SELECT app_id, substr(day, 1, 7) AS period, ${sums} FROM dc WHERE substr(day, 1, 7) >= ${monthFrom} AND substr(day, 1, 7) <= ${monthTo} GROUP BY app_id, substr(day, 1, 7)),
  pj AS MATERIALIZED (SELECT c.app_id, c.period, ${json} AS pilot_json FROM c)`;
}

/**
 * How many periods (days and months) of the apps `apps` have pilot signatures in the range (pilotUsageDaysSql's
 * arguments): the backfill's dry run. One row, `n`. Reads the events once, as the write does.
 */
export const pilotUsageDaysCountSql = (apps: string, dayFrom: string, to: string, monthFrom: string, monthTo: string): string =>
  `${pilotCtes(apps, dayFrom, to, monthFrom, monthTo)}
SELECT count(*) AS n FROM pj`;

/**
 * Phase 4 (D1158, D1132 item 10): the real-money pilot's signatures by chain, from the hot DB's own `user_events`
 * (kind `mainnet_signature`, D428), into `app_usage_days.pilot_json` (API migration 0058) as `{"evm": n, "stellar": n}`
 * (a chain only when above 0; keys in PILOT_SIGNATURE_CHAINS order, so the same counts are the same text). Counts only:
 * the statement reads an event's app, chain and time, and never its address, user id, network, value or request id.
 *
 * For the apps `apps` (a JSON array of ids: the run's own, so the same apps the ledger was read for), of a live
 * platform-made app only, days `dayFrom`..`to` and months `monthFrom`..`monthTo` (`YYYY-MM`; an empty range, such as
 * `9999-12`..`0000-01`, for none); `?1`..`?6` or literals, `computedAt` a number. Run before the ledger's upsert (so a
 * row the upsert makes final already has its count) and the finalize. Writes each period with pilot signatures (a new row has zeros for the ledger's counts: the
 * ledger was read for it and had nothing) and clears an open row whose signatures are gone (an erased person's,
 * `uid-erase`); an existing row is written only when its count changed, and a final row never (left out, as the
 * ledger's upsert does: its trigger would refuse it). Reads the events down `user_events_app` (app, kind, time).
 */
export function pilotUsageDaysSql(apps: string, dayFrom: string, to: string, monthFrom: string, monthTo: string, computedAt: string): string {
  const inWindow = (t: string) => `((length(${t}.period) = 10 AND ${t}.period >= ${dayFrom} AND ${t}.period <= ${to}) OR (length(${t}.period) = 7 AND ${t}.period >= ${monthFrom} AND ${t}.period <= ${monthTo}))`;
  const zeros = COUNT_COLUMNS.map(() => '0').join(', ');
  return `${pilotCtes(apps, dayFrom, to, monthFrom, monthTo)},
  t AS (SELECT app_id, period FROM pj
        UNION SELECT d.app_id, d.period FROM app_usage_days d JOIN ap ON ap.id = d.app_id WHERE d.final = 0 AND d.pilot_json <> '{}' AND ${inWindow('d')})
INSERT INTO app_usage_days (app_id, period, org_id, scope_id, ${COUNT_COLUMNS.join(', ')}, failures_json, computed_at, final, pilot_json)
SELECT ap.id, t.period, ap.org_id, ap.scope_id, ${zeros}, '{}', ${computedAt}, 0, coalesce(pj.pilot_json, '{}')
  FROM t JOIN ap ON ap.id = t.app_id LEFT JOIN pj ON pj.app_id = t.app_id AND pj.period = t.period
 WHERE NOT EXISTS (SELECT 1 FROM app_usage_days d WHERE d.app_id = ap.id AND d.period = t.period AND d.final = 1)
ON CONFLICT (app_id, period) DO UPDATE SET pilot_json = excluded.pilot_json, computed_at = excluded.computed_at
 WHERE app_usage_days.final = 0 AND app_usage_days.pilot_json IS NOT excluded.pilot_json`;
}
