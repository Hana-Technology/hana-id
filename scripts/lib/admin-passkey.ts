// admin.ts passkey:stop:list, passkey:stop:set and passkey:stop:clear: an app's passkey relay stop, as staff see it,
// write it and clear it (docs/passkey-spec.md "Before the switch goes on" line 4; docs/operations.md "Passkey brakes";
// D972). A stop is a row in `passkey_relay_stops` (hot-DB migration 0039): while it is in force every passkey sign-in
// to that app answers `503 passkey_relays_stopped` and the app's other sign-in methods go on. The API reads the row at
// every passkey sign-in (apps/api/src/passkey/limits.ts `passkeyStopped`), so a write or a clear holds from the next
// request.
//
// They do what the three D1 statements `operations.md` had staff type by hand did, and those statements are the
// UNGUARDED equivalents, not the same text: here the app is looked up first (so a mistyped id stops nothing and says
// so), a write is a dry run until `--yes`, a stop in force is not written twice, the clear's DELETE also names the
// row's time and end (so it removes only the row it showed; a stop written in between stays), both writes end in
// `RETURNING` (the row written or deleted comes back and is checked), and `stopped_at` is this machine's clock (the
// operator's), where the hand statement used the database's (`unixepoch`). Said against `--local`, each command also
// says that nothing deployed is affected.
//
// A stop is one of two kinds, told apart by `expires_at`:
//   a person's    no `expires_at`: it holds until it is cleared. Written here (or by the statement in operations.md).
//   automatic     an `expires_at` one hour after it was written: it lifts by itself. Written by the API only, and
//                 for the contract's listed passkey refusals (PASSKEY_VERIFIER_PANICS, filled since the contract piece, D1003).
// passkey:stop:set writes a person's stop, in place of an automatic one if there is one (the API never does the
// reverse: an automatic stop never replaces a person's).
//
// A person's act leaves a line in the app's history (D1005 d, decided by the Tech Lead 2026-12-10): `set` and `clear`
// take a required `--reason` and write one `app_changes` row (`passkey.stop_set` / `passkey.stop_cleared`, detail
// `{ reason }`, actor the staff CLI's) in the SAME command as the stop's row, the stop's write depending on that row
// (admin-sql.ts "The commit protocol"), so there is never one without the other. The partner reads the row in the
// console's Audit page and in the feed digest as `passkeyStopWords` (`@hana-id/console-core`), the reason as typed:
// the commands say so and print the sentence before `--yes`. An empty reason, one over `STOP_REASON_MAX` characters
// and one with a line break or a control, bidi or zero-width character are refused (`stopReason`); its words are not judged. Two things leave no row: the API's automatic stop (not a
// person's act; it raises a security event), and clearing a row that was not in force (an ended automatic stop, or
// the stop of a deleted app): nothing was switched back on, so the history must not say something was.
import { type PasskeyStopKind, passkeyStopWords } from '@hana-id/console-core';
import { findApp } from './admin-apps.ts';
import { type AppRow, type CliActor, UNSAFE_NAME_RE, committed, ledger, printable, writeCommand } from './admin-sql.ts';
import { type Args, CliError } from './cli.ts';
import { sql } from './sql.ts';

export interface PasskeyStopDeps {
  /** Runs SQL on the env's D1 (local or remote) and returns the rows of every statement, concatenated. */
  d1: (statement: string) => Record<string, unknown>[];
  now: () => number;
  log: (line: string) => void;
  /** Whether `d1` is the deployed database (`--remote`). The local one is a developer's copy: the deployed API never reads it. */
  remote: boolean;
  /** Who runs the command: the `app_changes` row's actor (the staff CLI's, as for every staff write). */
  actor: CliActor;
  /** A new request id for the `app_changes` row. */
  newRequestId: () => string;
}

/** A row of `passkey_relay_stops`. */
export interface StopRow {
  app_id: string;
  stopped_at: number;
  mismatches: number;
  expires_at: number | null;
}

export const NO_STOPS_TABLE = "This env's D1 has no passkey_relay_stops table: apply migration 0039 first (pnpm deploy:migrate, docs/operations.md \"Passkey brakes\")";
export const STOP_NOT_WRITTEN = 'The stop did not come back as written: check with passkey:stop:list';
export const STOP_SET_CHANGED = 'The app or its stop changed since it was read (another operator stopped it, or the app was deleted): nothing was written. Run passkey:stop:list and the command again.';
/** The longest reason, in characters: one line of the partner's history. */
export const STOP_REASON_MAX = 200;
export const REASON_REQUIRED = '--reason "<why>" is required: the partner reads it in the app\'s history, as typed';
export const REASON_TOO_LONG = `--reason must be at most ${STOP_REASON_MAX} characters`;
export const REASON_UNSAFE = '--reason must be one line of plain text: no line breaks, control, format (bidi, zero-width), separator or unassigned characters';
/** Said when a clear removes a row that was not in force: nothing was switched back on, so the history says nothing. */
export const NO_HISTORY_LINE = "No line in the app's history: this stop was not in force, so nothing was switched back on.";

/**
 * `--reason`: what the partner reads, as typed, NFC-normalised and less the spaces around it. Refused when missing,
 * empty or all spaces, over `STOP_REASON_MAX` characters, or holding a character an app's name may not hold
 * (`UNSAFE_NAME_RE`: a line break, a control, a bidi or zero-width character), since it is shown in the partner's
 * console and email. Its words are not judged.
 */
export function stopReason(reason: string | undefined): string {
  const r = reason?.normalize('NFC').trim();
  if (!r) throw new CliError(REASON_REQUIRED);
  if (UNSAFE_NAME_RE.test(r)) throw new CliError(REASON_UNSAFE);
  if ([...r].length > STOP_REASON_MAX) throw new CliError(REASON_TOO_LONG);
  return r;
}

/** What the command prints about the history line: the sentence itself, safe to print. */
const historyLine = (kind: PasskeyStopKind, reason: string, written: boolean): string =>
  `${written ? "Written to the app's history, where the partner reads it" : "The partner will read this in the app's history"}: "${printable(passkeyStopWords(kind, reason))}"`;

interface StopWrite {
  now: number;
  app: Pick<AppRow, 'id' | 'org_id' | 'scope_id'>;
  reason: string;
  actor: CliActor;
  requestId: string;
}

const historyRow = (w: StopWrite, kind: PasskeyStopKind) => ({ at: w.now, orgId: w.app.org_id, appId: w.app.id, scopeId: w.app.scope_id, kind, detail: { reason: w.reason }, actor: w.actor, requestId: w.requestId });

/**
 * A person's stop with its history row, one command: the row first, only while the app is not deleted and has no
 * person's stop; then the stop, only if that row was written.
 */
export function setStopWrite(w: StopWrite): string {
  const holds = `EXISTS (SELECT 1 FROM apps WHERE ${sql`id = ${w.app.id}`} AND deleted_at IS NULL) AND NOT EXISTS (SELECT 1 FROM passkey_relay_stops WHERE ${sql`app_id = ${w.app.id}`} AND expires_at IS NULL)`;
  const stop = `${sql`INSERT INTO passkey_relay_stops (app_id, stopped_at) SELECT ${w.app.id}, ${w.now}`} WHERE ${committed(w.requestId)} ON CONFLICT (app_id) DO UPDATE SET stopped_at = excluded.stopped_at, mismatches = 0, expires_at = NULL`;
  return writeCommand({ statements: [ledger(historyRow(w, 'passkey.stop_set'), holds), stop], requestId: w.requestId });
}

/** The clearing of the stop that was read, with its history row: the row first, only while that very stop is there; then its DELETE, only if the row was written. */
export function clearStopWrite(w: StopWrite, row: StopRow): string {
  const same = `${sql`app_id = ${row.app_id} AND stopped_at = ${row.stopped_at}`} AND ${row.expires_at === null ? 'expires_at IS NULL' : sql`expires_at = ${row.expires_at}`}`;
  return writeCommand({
    statements: [ledger(historyRow(w, 'passkey.stop_cleared'), `EXISTS (SELECT 1 FROM passkey_relay_stops WHERE ${same})`), `DELETE FROM passkey_relay_stops WHERE ${same} AND ${committed(w.requestId)}`],
    requestId: w.requestId,
  });
}

/** Whether a write's history row is there: the last row the command answers (admin-sql.ts `committedSql`). */
const wasCommitted = (rows: Record<string, unknown>[]): boolean => Number(rows[rows.length - 1]?.committed ?? 0) === 1;
export const STOP_CHANGED = 'The stop changed since it was read (the API or another operator wrote one): nothing was cleared. Run passkey:stop:list and the command again.';
/** What a stop does and when, exactly as the API applies it: said after every write, so staff know what follows. */
export const STOP_REACH = 'From the next request: every passkey sign-in to this app answers 503 passkey_relays_stopped; its other sign-in methods go on.';
export const CLEAR_REACH = 'From the next request: passkey sign-ins to this app are relayed again (where passkey sign-in is switched on).';
/** Said in place of the two above when the database is the local one: nothing deployed reads it. */
export const LOCAL_ONLY = 'This is the LOCAL database: the deployed API is not affected, and the app there is as it was. Run again with --remote to change the deployed one.';

const TABLE_SQL = "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'passkey_relay_stops'";
const stopSql = (appId: string): string => sql`SELECT app_id, stopped_at, mismatches, expires_at FROM passkey_relay_stops WHERE app_id = ${appId}`;
/** Every stop with its app's name, the newest first. */
export const LIST_STOPS_SQL = 'SELECT s.app_id, s.stopped_at, s.mismatches, s.expires_at, a.name, a.deleted_at FROM passkey_relay_stops s LEFT JOIN apps a ON a.id = s.app_id ORDER BY s.stopped_at DESC, s.app_id';

/**
 * A person's stop: no `expires_at`, `mismatches` 0 (migration 0039: "0: written by a person"). In place of whatever
 * row the app has: an automatic stop, live or ended, becomes a person's.
 */
export function setStopSql(appId: string, now: number): string {
  return sql`INSERT INTO passkey_relay_stops (app_id, stopped_at) VALUES (${appId}, ${now}) ON CONFLICT (app_id) DO UPDATE SET stopped_at = excluded.stopped_at, mismatches = 0, expires_at = NULL RETURNING app_id, stopped_at, mismatches, expires_at`;
}

/**
 * Deletes the stop that was read (`stopped_at` and `expires_at` as read), and no other: a stop written since stays.
 * Answers the deleted row, or nothing when the row is no longer the one that was read.
 */
export function clearStopSql(row: StopRow): string {
  return `${sql`DELETE FROM passkey_relay_stops WHERE app_id = ${row.app_id} AND stopped_at = ${row.stopped_at}`} AND ${row.expires_at === null ? 'expires_at IS NULL' : sql`expires_at = ${row.expires_at}`} RETURNING app_id`;
}

const at = (ms: number): string => new Date(ms).toISOString();

function assertTable(deps: Pick<PasskeyStopDeps, 'd1'>): void {
  if (Number(deps.d1(TABLE_SQL)[0]?.n ?? 0) === 0) throw new CliError(NO_STOPS_TABLE);
}

function stopRow(r: Record<string, unknown>): StopRow {
  const n = (v: unknown, name: string): number => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new Error(`passkey_relay_stops.${name} is not a number: ${String(v)}`);
    return v;
  };
  return { app_id: String(r.app_id), stopped_at: n(r.stopped_at, 'stopped_at'), mismatches: n(r.mismatches, 'mismatches'), expires_at: r.expires_at === null || r.expires_at === undefined ? null : n(r.expires_at, 'expires_at') };
}

function readStop(deps: Pick<PasskeyStopDeps, 'd1'>, appId: string): StopRow | null {
  const rows = deps.d1(stopSql(appId));
  return rows[0] ? stopRow(rows[0]) : null;
}

/** Whether the API refuses the app's passkey sign-ins at `now` for this row: its own test (`passkeyStopped`). */
export const stopInForce = (row: Pick<StopRow, 'expires_at'>, now: number): boolean => row.expires_at === null || row.expires_at > now;

/** One stop in words: whose it is, since when, and whether it holds. */
export function describeStop(row: StopRow, now: number): string {
  if (row.expires_at === null) return `stopped by a person since ${at(row.stopped_at)}, until it is cleared`;
  const refusals = `${row.mismatches} refused proof${row.mismatches === 1 ? '' : 's'}`;
  return stopInForce(row, now)
    ? `stopped automatically since ${at(row.stopped_at)} (${refusals}), lifts by itself at ${at(row.expires_at)}`
    : `not stopped: an automatic stop of ${at(row.stopped_at)} (${refusals}) ended at ${at(row.expires_at)}`;
}

const DELETED = ' (deleted app)';
const appLabel = (app: Pick<AppRow, 'id' | 'name' | 'deleted_at'>): string => `${app.id} "${printable(app.name)}"${app.deleted_at === null ? '' : DELETED}`;

/**
 * The app a stop command names with --app (an app id or a publishable key). A deleted app has no sign-ins to stop,
 * so `set` refuses it. `clear` takes it (`deleted: true`): an app is deleted softly, its row and so its stop stay,
 * and a stop written before the deletion must still be clearable.
 */
function stopApp(deps: Pick<PasskeyStopDeps, 'd1'>, args: Args, opts: { deleted: boolean }): AppRow {
  const app = findApp(deps, args.required('app'));
  if (app.deleted_at !== null && !opts.deleted) throw new Error(`App ${app.id} is deleted`);
  return app;
}

/**
 * passkey:stop:list: every stop row, in force or ended. Read only. Returns the rows in force. A row of a deleted app
 * is marked and never counted as in force (a deleted app has no sign-ins; the row is left over and can be cleared).
 */
export function passkeyStopList(where: string, deps: PasskeyStopDeps): StopRow[] {
  assertTable(deps);
  const now = deps.now();
  const rows = deps.d1(LIST_STOPS_SQL);
  if (rows.length === 0) {
    deps.log(`No passkey relay stops (${where}).`);
    return [];
  }
  const inForce: StopRow[] = [];
  let deleted = 0;
  for (const r of rows) {
    const row = stopRow(r);
    const gone = r.deleted_at !== null && r.deleted_at !== undefined;
    if (gone) deleted++;
    else if (stopInForce(row, now)) inForce.push(row);
    deps.log(`${row.app_id} ${typeof r.name === 'string' ? `"${printable(r.name)}"` : '(no such app)'}${gone ? DELETED : ''}: ${describeStop(row, now)}`);
  }
  deps.log(`${inForce.length} in force of ${rows.length}${deleted ? `, ${deleted} of a deleted app (left over: clear with passkey:stop:clear)` : ''} (${where}). Read only: nothing was changed.`);
  if (!deps.remote) deps.log('This is the LOCAL database: the deployed one is read with --remote.');
  return inForce;
}

/**
 * passkey:stop:set --app <app> --reason "<why>" [--yes]: a person's stop on the app's passkey relays, until it is
 * cleared, and its line in the app's history. A dry run without --yes. Returns whether it wrote.
 */
export function passkeyStopSet(args: Args, where: string, deps: PasskeyStopDeps): boolean {
  const reason = stopReason(args.str('reason'));
  assertTable(deps);
  const app = stopApp(deps, args, { deleted: false });
  const now = deps.now();
  const current = readStop(deps, app.id);
  if (current && current.expires_at === null) {
    deps.log(`${appLabel(app)}: already ${describeStop(current, now)}; nothing written (${where})`);
    return false;
  }
  const before = current ? describeStop(current, now) : 'not stopped';
  const line = `${appLabel(app)} (${where}): passkey sign-in ${before} → stopped by a person, until it is cleared`;
  if (!args.flag('yes')) {
    deps.log(`Dry run: ${line}`);
    deps.log(historyLine('passkey.stop_set', reason, false));
    deps.log('Run again with --yes to write it.');
    if (!deps.remote) deps.log(LOCAL_ONLY);
    return false;
  }
  if (!wasCommitted(deps.d1(setStopWrite({ now, app, reason, actor: deps.actor, requestId: deps.newRequestId() })))) throw new Error(STOP_SET_CHANGED);
  const written = readStop(deps, app.id);
  if (!written || written.app_id !== app.id || written.expires_at !== null || written.stopped_at !== now || written.mismatches !== 0) throw new Error(STOP_NOT_WRITTEN);
  deps.log(`${at(now)} ${line}`);
  deps.log(historyLine('passkey.stop_set', reason, true));
  deps.log(deps.remote ? `${STOP_REACH} Clear it with passkey:stop:clear once the cause is known.` : LOCAL_ONLY);
  return true;
}

/**
 * passkey:stop:clear --app <app> --reason "<why>" [--yes]: deletes the app's stop row, a person's or an automatic
 * one, live or ended, and writes its line in the app's history when the stop was in force (clearing a row that was
 * not, an ended automatic stop or a deleted app's, switches nothing back on and writes no line). A dry run without
 * --yes. Returns whether it deleted.
 */
export function passkeyStopClear(args: Args, where: string, deps: PasskeyStopDeps): boolean {
  const reason = stopReason(args.str('reason'));
  assertTable(deps);
  const app = stopApp(deps, args, { deleted: true });
  const now = deps.now();
  const current = readStop(deps, app.id);
  if (!current) {
    deps.log(`${appLabel(app)}: no passkey relay stop; nothing to clear (${where})`);
    return false;
  }
  const line = `${appLabel(app)} (${where}): passkey sign-in ${describeStop(current, now)} → not stopped`;
  // Only a stop the API was refusing on is "turned back on" by its clearing.
  const inHistory = app.deleted_at === null && stopInForce(current, now);
  if (!args.flag('yes')) {
    deps.log(`Dry run: ${line}`);
    deps.log(inHistory ? historyLine('passkey.stop_cleared', reason, false) : NO_HISTORY_LINE);
    deps.log('Run again with --yes to clear it.');
    if (!deps.remote) deps.log(LOCAL_ONLY);
    return false;
  }
  if (inHistory) {
    if (!wasCommitted(deps.d1(clearStopWrite({ now, app, reason, actor: deps.actor, requestId: deps.newRequestId() }, current)))) throw new Error(STOP_CHANGED);
    if (readStop(deps, app.id)) throw new Error(STOP_CHANGED);
  } else if (deps.d1(clearStopSql(current)).length !== 1) throw new Error(STOP_CHANGED);
  deps.log(`${at(now)} ${line}`);
  deps.log(inHistory ? historyLine('passkey.stop_cleared', reason, true) : NO_HISTORY_LINE);
  deps.log(deps.remote ? `${CLEAR_REACH} An automatic stop can be written again if the contract goes on refusing proofs the API accepted.` : LOCAL_ONLY);
  return true;
}
