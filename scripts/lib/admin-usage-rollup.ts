// admin.ts usage:rollup: the per-app usage roll-up's backfill (D1132, phase 1). The hourly job (apps/api
// src/usage/rollup.ts) only reads the last few days; this copies the ledger's counts for a past range into the hot DB's
// `app_usage_days` (API migration 0054) by the same rules (console-core usage-rollup.ts): the same apps (platform-made,
// live, of orgs whose switch is on), the same ledger function (`usage.platform_report`, migrations-usage 0014), the same
// upsert (only rows whose figures changed, never a final row) and the same finality (a day from D+3, a month from the
// 4th of the next; only rows of its range are marked final). Run once after the migrations, and after an outage longer
// than the job's 31-day catch-up (the rows the job could not reread stay open until then).
//
// The ledger is read as usage_admin over .secrets/<env>/neon-usage-admin.url (as support:lookup reads it; the URL and
// password never reach a message). The API's D1 is reached privately (lib/d1.ts apiPrivateD1Execute), local by default,
// --remote for the deployed database. Counts only: nothing read or written names a person. Dry run by default (reads
// and counts); --yes writes.
import {
  ROLLUP_APPS_SQL,
  ROLLUP_GROUPS_PER_STATEMENT,
  ROLLUP_LEDGER_SQL,
  type PlatformReportSqlRow,
  type UsageDayRow,
  finalThrough,
  finalizeUsageDaysSql,
  isUtcDay,
  rollupGroups,
  sqlText,
  upsertUsageDaysSql,
  usageDayRowOf,
  usageDaysCutoff,
  utcDay,
} from '@hana-id/console-core';
import { type Args, CliError } from './cli.ts';
import type { SupportLedgerConn } from './admin-support.ts';

export const USAGE_ROLLUP_USAGE = `  usage:rollup --from <YYYY-MM-DD> [--to <YYYY-MM-DD>] [--yes]
               backfill the per-app usage report's copy (app_usage_days, D1132) from the usage ledger for the days
               --from to --to (default today, UTC; at most 25 months back) and their months, as the hourly job
               writes it (a final row is never changed). Reads the ledger as usage_admin
               (.secrets/<env>/neon-usage-admin.url). Without --yes: reads and counts only`;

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

/** One ledger window per calendar month of from..to: its days inside the range, and the whole month. */
export function backfillWindows(from: string, to: string): { dayFrom: string; monthFrom: string; to: string }[] {
  const out: { dayFrom: string; monthFrom: string; to: string }[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    const first = `${m}-01`;
    const last = lastDayOf(m);
    out.push({ dayFrom: from > first ? from : first, monthFrom: first, to: to < last ? to : last });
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
  const oldest = utcDay(usageDaysCutoff(now));
  if (from < oldest) throw new CliError(`--from must not be before ${oldest}: the copy is kept 25 months (D1132), older rows would be purged`);
  const yes = args.flag('yes');

  const apps = (await deps.apiD1(ROLLUP_APPS_SQL)).map((r) => ({ id: String(r.id), org_id: String(r.org_id) }));
  const windows = backfillWindows(from, to);
  if (apps.length === 0) {
    deps.log(`No platform-made apps of orgs with the platform switch on in ${where}: nothing to copy.`);
    return { apps: 0, months: windows.length, rows: 0, written: 0, finalized: 0 };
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
        for (const r of got) rows.push(usageDayRowOf(r as unknown as PlatformReportSqlRow, now));
        n += got.length;
      }
      deps.log(`  ${w.monthFrom.slice(0, 7)} (days ${w.dayFrom} to ${w.to}): ${n} row(s) in the ledger`);
    }
  } finally {
    await conn.close();
  }
  if (!yes) {
    deps.log(`Usage roll-up backfill (${where}): ${apps.length} app(s), ${windows.length} month(s), ${rows.length} row(s) read. Dry run: --yes writes them (final rows are never changed).`);
    return { apps: apps.length, months: windows.length, rows: rows.length, written: 0, finalized: 0 };
  }
  let written = 0;
  for (let i = 0; i < rows.length; i += BACKFILL_ROWS_PER_STATEMENT) {
    const part = JSON.stringify(rows.slice(i, i + BACKFILL_ROWS_PER_STATEMENT));
    written += (await deps.apiD1(`${upsertUsageDaysSql(sqlText(part), String(now))} RETURNING 1 AS x`)).length;
  }
  const f = finalThrough(now);
  const finalized = (await deps.apiD1(`${finalizeUsageDaysSql(sqlText(from), sqlText(f.day), sqlText(from.slice(0, 7)), sqlText(f.month))} RETURNING 1 AS x`)).length;
  deps.log(`Usage roll-up backfill (${where}): ${apps.length} app(s), ${windows.length} month(s), ${rows.length} row(s) read, ${written} written, ${finalized} marked final.`);
  return { apps: apps.length, months: windows.length, rows: rows.length, written, finalized };
}
