// admin.ts usage:rollup: the per-app usage roll-up's backfill (D1132, phase 1). The hourly job (apps/api
// src/usage/rollup.ts) only reads the last few days; this copies the ledger's counts for a past range into the hot DB's
// `app_usage_days` (API migration 0054) by the same rules (console-core usage-rollup.ts): the same apps (platform-made,
// live, of orgs whose switch is on), the same ledger function (`usage.platform_report`, migrations-usage 0014), the same
// upsert (only rows whose figures changed, never a final row) and the same finality (a day from D+3, a month from the
// 4th of the next). Only whole months get a month row (from their 1st to their last day, or to today for the current
// month), so a range ending mid-month never writes a partial month; only rows of its own range and apps are marked
// final. `--from` is at most 24 months back, less a day: the ledger strips older uids and the app_users rows of users
// last seen before then (D90), so an older day would read lower active and new users than it had. Run once after the
// migrations, and after an outage longer than the job's 7-day catch-up (the rows the job could not reread stay open or
// missing until then).
//
// The ledger is read as usage_admin over .secrets/<env>/neon-usage-admin.url (as support:lookup reads it; the URL and
// password never reach a message). The API's D1 is reached privately (lib/d1.ts apiPrivateD1Execute), local by default,
// --remote for the deployed database. Counts only: nothing read or written names a person. Dry run by default (reads
// and counts); --yes writes.
//
// Phase 4 (D1158): with --yes it also copies the range's real-money pilot signatures, counted by chain, from the API's
// own `user_events` into `app_usage_days.pilot_json` (migration 0058), by the hourly job's statement (console-core
// pilotUsageDaysSql), for the same apps, days and whole months; `user_events` keeps 24 months (D433), as --from does.
import {
  ROLLUP_APPS_SQL,
  ROLLUP_GROUPS_PER_STATEMENT,
  ROLLUP_LEDGER_SQL,
  type PlatformReportSqlRow,
  type UsageDayRow,
  finalThrough,
  finalizeUsageDaysSql,
  pilotUsageDaysCountSql,
  pilotUsageDaysSql,
  isUtcDay,
  rollupGroups,
  sqlText,
  upsertUsageDaysSql,
  usageDayRowOf,
  monthsBefore,
  utcDay,
} from '@hana-id/console-core';
import { type Args, CliError } from './cli.ts';
import type { SupportLedgerConn } from './admin-support.ts';

export const USAGE_ROLLUP_USAGE = `  usage:rollup --from <YYYY-MM-DD> [--to <YYYY-MM-DD>] [--yes]
               backfill the per-app usage report's copy (app_usage_days, D1132) from the usage ledger for the days
               --from to --to (default today, UTC; at most 24 months back, less a day) and the months they cover
               whole, as the hourly job writes it (a final row is never changed). Reads the ledger as usage_admin
               (.secrets/<env>/neon-usage-admin.url). Without --yes: reads and counts only`;

/** The ledger's raw usage period (D90): uids and app_users rows older than this are stripped. */
export const BACKFILL_MAX_MONTHS = 24;

/** Rows per D1 statement: the rows go in the statement as one JSON literal (well under D1's 100 KB statement size). */
export const BACKFILL_ROWS_PER_STATEMENT = 150;

export interface UsageRollupDeps {
  /** One statement on the API's D1, privately (its rows, RETURNING included). */
  apiD1: (statement: string) => Promise<Record<string, unknown>[]>;
  /** The usage_admin connection; null without `.secrets/<env>/neon-usage-admin.url`. */
  ledger: () => Promise<SupportLedgerConn | null>;
  ledgerFile: string;
  now: () => number;
  log: (line: string) => void;
}

export interface UsageRollupResult {
  apps: number;
  months: number;
  rows: number;
  /** Rows written (new or changed); 0 without --yes. */
  written: number;
  /** Open rows marked final; 0 without --yes. */
  finalized: number;
  /**
   * Pilot signatures (D1158): with --yes, the rows whose counts were written (new or changed); without, the periods
   * (days and whole months) of the range that have any.
   */
  pilot: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDayOf = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};
const nextMonth = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};

/**
 * One ledger window per calendar month of from..to: its days inside the range, and whether the range covers the
 * month whole (from its 1st to its last day, or to `today` for the current month): only then is its month row kept.
 */
export function backfillWindows(from: string, to: string, today = to): { dayFrom: string; monthFrom: string; to: string; wholeMonth: boolean }[] {
  const out: { dayFrom: string; monthFrom: string; to: string; wholeMonth: boolean }[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    const first = `${m}-01`;
    const last = lastDayOf(m);
    const end = to < last ? to : last;
    out.push({ dayFrom: from > first ? from : first, monthFrom: first, to: end, wholeMonth: from <= first && (end === last || (end === today && m === today.slice(0, 7))) });
  }
  return out;
}

/** `usage:rollup --from <day> [--to <day>] [--yes]`. */
export async function usageRollup(args: Args, where: string, deps: UsageRollupDeps): Promise<UsageRollupResult> {
  const now = deps.now();
  const today = utcDay(now);
  const from = args.str('from');
  const to = args.str('to') ?? today;
  if (from === undefined || !isUtcDay(from)) throw new CliError('usage:rollup needs --from <YYYY-MM-DD> (a UTC day)');
  if (!isUtcDay(to)) throw new CliError('--to must be a UTC day YYYY-MM-DD');
  if (from > to) throw new CliError('--from must not be after --to');
  if (to > today) throw new CliError(`--to must not be after today (${today}, UTC)`);
  const oldest = utcDay(monthsBefore(now, BACKFILL_MAX_MONTHS) + 86_400_000);
  if (from < oldest) throw new CliError(`--from must not be before ${oldest}: older days have lost their uids in the ledger (D90), so their user counts would read low`);
  const yes = args.flag('yes');

  const apps = (await deps.apiD1(ROLLUP_APPS_SQL)).map((r) => ({ id: String(r.id), org_id: String(r.org_id) }));
  const windows = backfillWindows(from, to, today);
  if (apps.length === 0) {
    deps.log(`No platform-made apps of orgs with the platform switch on in ${where}: nothing to copy.`);
    return { apps: 0, months: windows.length, rows: 0, written: 0, finalized: 0, pilot: 0 };
  }
  const conn = await deps.ledger();
  if (!conn) throw new CliError(`No ${deps.ledgerFile}: the ledger can't be read (docs/operations.md "Per-app usage roll-up")`);
  const groups = rollupGroups(apps);
  const rows: UsageDayRow[] = [];
  try {
    for (const w of windows) {
      let n = 0;
      for (let i = 0; i < groups.length; i += ROLLUP_GROUPS_PER_STATEMENT) {
        const got = await conn.query(ROLLUP_LEDGER_SQL, [JSON.stringify(groups.slice(i, i + ROLLUP_GROUPS_PER_STATEMENT)), w.dayFrom, w.monthFrom, w.to]);
        for (const r of got) {
          const row = usageDayRowOf(r as unknown as PlatformReportSqlRow, now);
          // A month row only for a month the range covers whole (or the current month through today).
          if (row.period.length === 7 && !w.wholeMonth) continue;
          rows.push(row);
          n++;
        }
      }
      deps.log(`  ${w.monthFrom.slice(0, 7)} (days ${w.dayFrom} to ${w.to}${w.wholeMonth ? '' : '; no month row: not covered whole'}): ${n} row(s) in the ledger`);
    }
  } finally {
    await conn.close();
  }
  const ids = sqlText(JSON.stringify(apps.map((a) => a.id)));
  const whole = windows.filter((w) => w.wholeMonth).map((w) => w.monthFrom.slice(0, 7));
  // The pilot's signatures (D1158), for the same days and whole months.
  const [pilotFrom, pilotTo] = whole.length ? [whole[0]!, whole.at(-1)!] : ['9999-12', '0000-01'];
  if (!yes) {
    const pilot = Number((await deps.apiD1(pilotUsageDaysCountSql(ids, sqlText(from), sqlText(to), sqlText(pilotFrom), sqlText(pilotTo))))[0]?.n ?? 0);
    deps.log(`Usage roll-up backfill (${where}): ${apps.length} app(s), ${windows.length} month(s), ${rows.length} row(s) read, ${pilot} period(s) with pilot signatures. Dry run: --yes writes them (final rows are never changed).`);
    return { apps: apps.length, months: windows.length, rows: rows.length, written: 0, finalized: 0, pilot };
  }
  // First, so the ledger's upsert then makes the past days final with their counts in them (a final row never takes
  // them after).
  const pilot = (await deps.apiD1(`${pilotUsageDaysSql(ids, sqlText(from), sqlText(to), sqlText(pilotFrom), sqlText(pilotTo), String(now))} RETURNING 1 AS x`)).length;
  let written = 0;
  for (let i = 0; i < rows.length; i += BACKFILL_ROWS_PER_STATEMENT) {
    const part = JSON.stringify(rows.slice(i, i + BACKFILL_ROWS_PER_STATEMENT));
    written += (await deps.apiD1(`${upsertUsageDaysSql(sqlText(part), String(now))} RETURNING 1 AS x`)).length;
  }
  // Only the range's own rows and apps: days --from..--to, the months it covered whole.
  const f = finalThrough(now);
  const dayTo = to < f.day ? to : f.day;
  const [monthFrom, monthTo] = whole.length ? [whole[0]!, whole.at(-1)! < f.month ? whole.at(-1)! : f.month] : ['9999-12', '0000-01'];
  const finalized = (await deps.apiD1(`${finalizeUsageDaysSql(sqlText(from), sqlText(dayTo), sqlText(monthFrom), sqlText(monthTo), ids)} RETURNING 1 AS x`)).length;
  deps.log(`Usage roll-up backfill (${where}): ${apps.length} app(s), ${windows.length} month(s), ${rows.length} row(s) read, ${written} written, ${finalized} marked final, ${pilot} with pilot signatures written.`);
  return { apps: apps.length, months: windows.length, rows: rows.length, written, finalized, pilot };
}
