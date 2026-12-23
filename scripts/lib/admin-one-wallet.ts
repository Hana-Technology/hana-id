// admin <env> one-wallet:* : the switch of the check before a new wallet (one wallet per person; apps/api
// src/one-wallet.ts, API migration 0062, issuer migration 0007). Nothing else changes it, and every command but `status`
// leaves one append-only line in `one_wallet_changes` in the same transaction as the change.
//
//   one-wallet:status                                   the switch, its last changes, today's and 7 days' counts
//   one-wallet:report   --reason "<why>" [--yes]         mark new wallets and count what the check would refuse
//   one-wallet:on       --reason "<why>" [--yes]         the check decides; takes a minute, new wallets wait meanwhile
//   one-wallet:off      --reason "<why>" [--yes]         an outage only, with the Tech Lead's yes each time
//   one-wallet:complete --scope <id> --reason "<why>" [--yes]   every wallet ever opened in the scope is known
//   one-wallet:reset    --reason "<why>" [--yes]         after a restore or move of either database
//
// What `on` asks for first. The contract's owner has accepted its unrecorded wallets (`unrecorded_wallets` is false):
// until then NEAR may call an old wallet a new one. And, the first time and after a reset, the
// hourly job has sent the wallet directory's older sign-ins to the email service: their wallets opened when nobody marked
// them, so the check would not see them.
//
// How `on` leaves no gap: with the door still open it copies the sign-ins listed while nobody checked into the issuer's
// marks, however many, up to the last minute's. Then it closes the door (`closing`: no new wallets), waits a minute so that
// every request that still held the old state has ended, copies the few left, counts both sides, and only then turns the
// check on. So the door is closed for about a minute, whatever the list's length. Stopped before the door closed, nothing
// changed; stopped later, it stays closed. Either way the same command carries on: what was copied is not copied twice.
//
// `off`, `reset`, and `report` while the check is on take effect at once. Outside a dev env (`local*`, `sandbox*`) they also
// ask for the environment's name.
//
// The list and the marks name sign-ins by pseudonym (a Google account id, `e1.…`): both databases are read and written
// through the private executor (lib/d1.ts), and no output or error here carries one.
import { type Manifest, isDevEnv } from '@hana-id/env';
import { dueSignIns } from '../../apps/api/src/one-wallet-page.ts';
import type { CliActor } from './admin-sql.ts';
import { CliError } from './cli.ts';
import { sql } from './sql.ts';

export type OneWalletState = 'off' | 'report' | 'closing' | 'on';
export type OneWalletCommand = 'status' | 'report' | 'on' | 'off' | 'complete' | 'reset';

/** How long a server of an older build may still run once the switch has left `off` or was reset. */
export const OLD_SERVER_MS = 10 * 60_000;
/** Before the first `on`, and after a reset: that, and the hour a sign-in token sent by such a server can still be used. */
export const READY_AFTER_MS = OLD_SERVER_MS + 60 * 60_000;
/** After closing the door: every request that read the old state has ended (the API reads a state older than 20 s again). */
export const CLOSING_WAIT_MS = 60_000;
/** List entries copied in one statement (well under D1's 100 KB). */
export const COPY_PAGE = 100;
const DAY_MS = 86_400_000;

export interface OneWalletDeps {
  /** Statements on the API's D1, privately, as one transaction (their rows). */
  api: (statement: string) => Promise<Record<string, unknown>[]>;
  /** The same on the email issuer's D1; null in an env without an issuer. */
  issuer: ((statement: string) => Promise<Record<string, unknown>[]>) | null;
  /** The contract's `get_config` from NEAR; throws when it can't be read. */
  signerConfig: () => Promise<unknown>;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  log: (line: string) => void;
  actor: CliActor;
  /** One line typed by a person; throws without a terminal. */
  typeLine: (prompt: string) => Promise<string>;
  newRequestId: () => string;
}

export interface OneWalletOptions {
  reason: string;
  yes: boolean;
  where: string;
}

export const ONE_WALLET_USAGE = `  one-wallet:status   the check before a new wallet (one wallet per person): the switch, its last changes, the counts
               of today and of 7 days, the list still to be copied. Reads only
  one-wallet:report --reason "<why>" [--yes]   new wallets are marked and what the check would refuse is counted;
               nobody is refused. While on, it stops the check as off does: in production also type the
               env's name. Dry run without --yes (as every one-wallet command)
  one-wallet:on --reason "<why>" [--yes]   the check decides. Refused the first time, and after a reset, until the
               switch has been on report or closing for 70 minutes and the hourly job has sent the older sign-ins;
               and always while the contract says unrecorded_wallets. Takes about a minute: new wallets are refused
               meanwhile. Stopped half-way: run it again
  one-wallet:off --reason "<why>" [--yes]   no check: for an outage only, with the Tech Lead's yes each time. Two
               wallets a person opens meanwhile can't be made one again. In production also type the env's name
  one-wallet:complete --scope <scope id> --reason "<why>" [--yes]   only while on: marks a scope nobody has ever used,
               so its new wallets need no read of NEAR. Refused with any sign of use
  one-wallet:reset --reason "<why>" [--yes]   after a restore or move of either database, a new EMAIL_SUB_KEY, and
               before and after running an API from before the check: no new wallets until 70 minutes later and the
               next one-wallet:on. In production also type the env's name`;

const at = (ms: number): string => new Date(ms).toISOString();
const NO_API_MIGRATION = 'This env\'s API database lacks migration 0062 (pnpm deploy:migrate <env>, docs/operations.md "One wallet per person")';

interface Switch {
  state: OneWalletState;
  changedAt: number;
  changedBy: string;
  readyAt: number | null;
}

export async function hasTable(run: (statement: string) => Promise<Record<string, unknown>[]>, table: string): Promise<boolean> {
  return Number((await run(sql`SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = ${table}`))[0]?.n ?? 0) === 1;
}

async function readSwitch(deps: OneWalletDeps): Promise<Switch> {
  if (!(await hasTable(deps.api, 'one_wallet'))) throw new CliError(NO_API_MIGRATION);
  const r = (await deps.api('SELECT state, changed_at, changed_by, ready_at FROM one_wallet WHERE id = 1'))[0];
  if (!r) throw new Error('one_wallet has no row: no new wallet can open. Put it back with docs/operations.md "One wallet per person"');
  return { state: r.state as OneWalletState, changedAt: Number(r.changed_at), changedBy: String(r.changed_by), readyAt: r.ready_at === null ? null : Number(r.ready_at) };
}

/** Since when the switch has been on report or closing without a break; null: it is off, or that was never recorded. */
async function markedSince(deps: OneWalletDeps): Promise<number | null> {
  const r = (await deps.api("SELECT MAX(at) AS since FROM one_wallet_changes WHERE from_state = 'off' OR action = 'reset'"))[0];
  return r?.since == null ? null : Number(r.since);
}

const CHANGED = 'The switch or what the command checked changed meanwhile: nothing was written. Look at one-wallet:status and run it again';

interface Change {
  action: Exclude<OneWalletCommand, 'status'>;
  from: OneWalletState;
  to: OneWalletState;
  scope?: string;
  /** A condition the change is written under, besides the state it was read in. */
  only?: string;
  /** More statements of the same transaction, each run only if the change was written. */
  then?: (written: string) => string[];
}

/**
 * One change with its audit line, written only while the switch is still as it was read. `since` is that switch's
 * `changed_at`: the state alone isn't enough, since a reset leaves `closing` as `closing`. The time of this change.
 */
async function write(deps: OneWalletDeps, reason: string, since: number, c: Change): Promise<number> {
  const [now, id] = [deps.now(), deps.newRequestId()];
  const written = sql`EXISTS (SELECT 1 FROM one_wallet_changes WHERE request_id = ${id})`;
  const statements = [
    `${sql`INSERT INTO one_wallet_changes (at, action, from_state, to_state, scope_id, actor, reason, request_id) SELECT ${now}, ${c.action}, ${c.from}, ${c.to}, ${c.scope ?? null}, ${deps.actor.id}, ${reason}, ${id} FROM one_wallet WHERE id = 1 AND state = ${c.from} AND changed_at = ${since}`}${c.only ? ` AND ${c.only}` : ''}`,
    ...(c.from === c.to && c.action !== 'reset' ? [] : [`${sql`UPDATE one_wallet SET state = ${c.to}, changed_at = ${now}, changed_by = ${deps.actor.id}`}${c.to === 'on' ? sql`, ready_at = COALESCE(ready_at, ${now})` : ''}${c.action === 'reset' ? ', ready_at = NULL' : ''} WHERE id = 1 AND ${written}`]),
    ...(c.then?.(written) ?? []),
    sql`SELECT COUNT(*) AS written FROM one_wallet_changes WHERE request_id = ${id}`,
  ];
  const rows = await deps.api(statements.join(';\n'));
  if (Number(rows.at(-1)?.written ?? 0) !== 1) throw new Error(CHANGED);
  return now;
}

/** Sign-ins of the wallet directory older than `before` that the hourly job still has to send to the email service. */
async function leftToSend(deps: OneWalletDeps, before: number): Promise<number> {
  const place = (await deps.api('SELECT scope_id, identity_key, row_at FROM one_wallet_import WHERE id = 1'))[0];
  const due = dueSignIns({ at: sql`${Number(place?.row_at ?? 0)}`, scopeId: sql`${String(place?.scope_id ?? '')}`, identityKey: sql`${String(place?.identity_key ?? '')}`, before: sql`${before}` });
  return Number((await deps.api(`SELECT COUNT(*) AS n FROM (${due})`))[0]?.n ?? 0);
}

const waiting = async (deps: OneWalletDeps): Promise<number> => Number((await deps.api('SELECT COUNT(*) AS n FROM one_wallet_unchecked WHERE copied_at IS NULL'))[0]?.n ?? 0);

export async function oneWalletStatus(m: Pick<Manifest, 'name'>, where: string, deps: OneWalletDeps): Promise<void> {
  const s = await readSwitch(deps);
  deps.log(`one wallet per person in ${m.name} (${where}): ${s.state}, since ${at(s.changedAt)} by ${s.changedBy}${s.readyAt === null ? '; never on since the last reset' : `; first on ${at(s.readyAt)}`}`);
  const now = deps.now();
  const today = now - (now % DAY_MS);
  const counts = await deps.api(sql`SELECT metric, SUM(CASE WHEN hour_ms >= ${today} THEN count ELSE 0 END) AS today, SUM(count) AS week FROM one_wallet_hours WHERE hour_ms >= ${today - 6 * DAY_MS} GROUP BY metric ORDER BY metric`);
  deps.log('  counts (today since 00:00 UTC / 7 days):');
  // Said at 0 too while on report: that nobody would be turned away for it is what to look for before `on`.
  if (s.state === 'report' && !counts.some((c) => c.metric === UNAVAILABLE)) counts.push({ metric: UNAVAILABLE, today: 0, week: 0 });
  if (counts.length === 0) deps.log('    none');
  for (const c of counts) deps.log(`    ${c.metric}: ${c.today} / ${c.week}`);
  if (counts.some((c) => c.metric === UNAVAILABLE)) {
    deps.log(`    (${UNAVAILABLE} is how many new people \`on\` would turn away because the check had no answer in time: the email service or NEAR`);
    deps.log('    down or too slow. On report they got in. Each is counted under one would: only. Near zero before `on`)');
  }
  deps.log(`  sign-ins listed and not yet copied to the email service: ${await waiting(deps)}`);
  const since = s.readyAt === null && s.state !== 'off' ? await markedSince(deps) : null;
  deps.log(`  wallet directory sign-ins not yet sent to the email service: ${await leftToSend(deps, now)}${since === null ? '' : `; ${await leftToSend(deps, since + OLD_SERVER_MS)} of them must go before one-wallet:on`}`);
  deps.log(`  scopes with every wallet known: ${Number((await deps.api('SELECT COUNT(*) AS n FROM one_wallet_scopes'))[0]?.n ?? 0)}`);
  deps.log('  last changes:');
  const changes = await deps.api('SELECT at, action, from_state, to_state, scope_id, actor, reason FROM one_wallet_changes ORDER BY seq DESC LIMIT 5');
  if (changes.length === 0) deps.log('    none');
  for (const c of changes) deps.log(`    ${at(Number(c.at))} ${c.action} (${c.from_state} → ${c.to_state})${c.scope_id ? ` scope ${c.scope_id}` : ''} by ${c.actor}: ${JSON.stringify(c.reason)}`);
}

/** The count of report's sign-ins that got no answer. */
const UNAVAILABLE = 'would:unavailable';

/** Prints what would be written; true when it may be. */
function mayWrite(line: string, o: OneWalletOptions, deps: OneWalletDeps): boolean {
  if (o.yes) return true;
  deps.log(`Dry run: ${line}`);
  deps.log('Run again with --yes to write it.');
  return false;
}

/** `off`, `reset`, and `report` from `on` change what happens to people at once: in production `--yes` alone isn't enough. */
async function askForName(m: Pick<Manifest, 'name'>, line: string, deps: OneWalletDeps): Promise<void> {
  if (isDevEnv(m.name)) return;
  deps.log(line);
  if ((await deps.typeLine(`This takes effect at once. Type the environment's name (${m.name}) to go on: `)).trim() !== m.name) throw new CliError('That is not the environment’s name: nothing was written');
}

export async function oneWalletReport(m: Pick<Manifest, 'name'>, o: OneWalletOptions, deps: OneWalletDeps): Promise<boolean> {
  const s = await readSwitch(deps);
  if (s.state === 'report') return (deps.log(`one wallet per person in ${m.name}: already report, nothing written`), false);
  const line = `one wallet per person in ${m.name} (${o.where}): ${s.state} → report, reason: ${o.reason}`;
  if (!mayWrite(line, o, deps)) return false;
  // From `on` it lets second wallets open again, as `off` does.
  if (s.state === 'on') await askForName(m, line, deps);
  await write(deps, o.reason, s.changedAt, { action: 'report', from: s.state, to: 'report' });
  deps.log(`${at(deps.now())} ${line}`);
  if (s.readyAt === null) deps.log(`one-wallet:on is possible 70 minutes after the switch left off or was reset (${at(((await markedSince(deps)) ?? deps.now()) + READY_AFTER_MS)}).`);
  return true;
}

export async function oneWalletOff(m: Pick<Manifest, 'name'>, o: OneWalletOptions, deps: OneWalletDeps): Promise<boolean> {
  const s = await readSwitch(deps);
  if (s.state === 'off') return (deps.log(`one wallet per person in ${m.name}: already off, nothing written`), false);
  const line = `one wallet per person in ${m.name} (${o.where}): ${s.state} → off, reason: ${o.reason}`;
  deps.log('Off is for an outage only, with the Tech Lead’s yes each time: a person who opens two wallets meanwhile keeps two.');
  if (!mayWrite(line, o, deps)) return false;
  await askForName(m, line, deps);
  await write(deps, o.reason, s.changedAt, { action: 'off', from: s.state, to: 'off' });
  deps.log(`${at(deps.now())} ${line}`);
  return true;
}

/**
 * Copies the listed sign-ins into the issuer's marks, page by page; each page is counted there before it is ticked off
 * here. It stops when the switch has changed since `since` (its `changed_at`): after a reset the whole list has to go
 * again. With the door open (`open`) the last minute's entries stay: the attempts behind them may still be on their way,
 * and one that sends nothing takes its entry back.
 */
async function copyList(deps: OneWalletDeps, issuer: NonNullable<OneWalletDeps['issuer']>, since: number, open: boolean): Promise<number> {
  let copied = 0;
  for (;;) {
    const rows = await deps.api(`SELECT mark_id, scope_id, provider, sub, at, token_end_ms FROM one_wallet_unchecked WHERE copied_at IS NULL${open ? sql` AND at <= ${deps.now() - CLOSING_WAIT_MS}` : ''} ORDER BY at, mark_id LIMIT ${COPY_PAGE}`);
    if (rows.length === 0) return copied;
    const list = JSON.stringify(rows.map((r) => [r.mark_id, r.scope_id, r.provider, r.sub, r.at, r.token_end_ms]));
    const ids = JSON.stringify(rows.map((r) => r.mark_id));
    const there = await issuer(
      [
        sql`INSERT INTO wallet_marks (scope_id, sign_in, mark_id, how, at_ms, token_end_ms, no_address)
  SELECT json_extract(value, '$[1]'), json_extract(value, '$[2]') || ':' || json_extract(value, '$[3]'), json_extract(value, '$[0]'), 'list', json_extract(value, '$[4]'), json_extract(value, '$[5]'),
         CASE WHEN json_extract(value, '$[2]') = 'google' AND NOT EXISTS (SELECT 1 FROM google_addresses WHERE google_sub = json_extract(value, '$[3]')) THEN 1 ELSE 0 END
    FROM json_each(${list}) WHERE true
  ON CONFLICT (scope_id, sign_in, mark_id) DO NOTHING`,
        sql`SELECT COUNT(*) AS n FROM json_each(${list}) l JOIN wallet_marks w ON w.scope_id = json_extract(l.value, '$[1]') AND w.mark_id = json_extract(l.value, '$[0]') AND w.sign_in = json_extract(l.value, '$[2]') || ':' || json_extract(l.value, '$[3]')`,
      ].join(';\n'),
    );
    const n = Number(there.at(-1)?.n ?? 0);
    if (n !== rows.length) throw new Error(`The email service holds ${n} of the ${rows.length} sign-ins just copied. ${open ? 'The switch is as it was' : 'New wallets stay closed'}. Run one-wallet:on again`);
    const still = sql`EXISTS (SELECT 1 FROM one_wallet WHERE id = 1 AND changed_at = ${since})`;
    const ticked = await deps.api([`${sql`UPDATE one_wallet_unchecked SET copied_at = ${deps.now()} WHERE copied_at IS NULL AND mark_id IN (SELECT value FROM json_each(${ids}))`} AND ${still}`, `SELECT ${still} AS ok`].join(';\n'));
    if (Number(ticked.at(-1)?.ok ?? 0) !== 1) throw new Error(CHANGED);
    copied += rows.length;
  }
}

export async function oneWalletOn(m: Pick<Manifest, 'name'>, o: OneWalletOptions, deps: OneWalletDeps): Promise<boolean> {
  const s = await readSwitch(deps);
  if (s.state === 'on') return (deps.log(`one wallet per person in ${m.name}: already on, nothing written`), false);
  if (!deps.issuer) throw new CliError(`envs/${m.name}.json has no emailIssuer: nobody could answer the check`);
  if (!(await hasTable(deps.issuer, 'wallet_marks'))) throw new CliError('The email issuer’s database lacks migration 0007 (pnpm deploy:migrate <env>): its check has nowhere to write');
  let config: unknown;
  try {
    config = await deps.signerConfig();
  } catch {
    throw new Error('The contract’s get_config can’t be read on NEAR: nothing was written. Try again');
  }
  if ((config as { unrecorded_wallets?: unknown } | null)?.unrecorded_wallets !== false) throw new CliError('The contract still has unrecorded wallets (get_config().unrecorded_wallets is not false): NEAR would call an old wallet a new one. Finish the migration first (docs/operations.md "One wallet per person")');
  if (s.readyAt === null) {
    if (s.state === 'off') throw new CliError('Before the first on, the switch must be on report for 70 minutes: run one-wallet:report first');
    const since = await markedSince(deps);
    const left = since === null ? READY_AFTER_MS : since + READY_AFTER_MS - deps.now();
    if (left > 0) throw new CliError(`Too early: the switch must have been on report or closing for 70 minutes, ${Math.ceil(left / 60_000)} more to go (sign-ins sent by a server of the build before it must have ended)`);
    // What an old server let through until then is in the directory only. Later sign-ins are marked or listed.
    const old = await leftToSend(deps, since! + OLD_SERVER_MS);
    if (old > 0) throw new CliError(`Too early: ${old} older sign-in(s) of the wallet directory are not at the email service yet, and the check would not see their wallets. The hourly job sends up to 1000 at minute 31: follow it with one-wallet:status`);
  }
  const line = `one wallet per person in ${m.name} (${o.where}): ${s.state} → on, reason: ${o.reason}`;
  deps.log(`${await waiting(deps)} listed sign-in(s) to copy to the email service. New wallets and links are refused for about a minute; everybody else signs in as before.`);
  if (!mayWrite(line, o, deps)) return false;
  // What this command read or wrote itself, never read again: a reset in between must not pass for it.
  let closedAt = s.changedAt;
  if (s.state !== 'closing') {
    const copied = await copyList(deps, deps.issuer, s.changedAt, true);
    if (copied > 0) deps.log(`${at(deps.now())} copied ${copied} listed sign-in(s) with new wallets still open.`);
    closedAt = await write(deps, o.reason, s.changedAt, { action: 'on', from: s.state, to: 'closing' });
    deps.log(`${at(deps.now())} closing: no new wallets while the last minute’s sign-ins are copied. If this command stops now, run it again.`);
  }
  // From the moment the door closed, however often the command was started since.
  const left = closedAt + CLOSING_WAIT_MS - deps.now();
  if (left > 0) await deps.wait(left);
  deps.log(`${at(deps.now())} copied ${await copyList(deps, deps.issuer, closedAt, false)} listed sign-in(s); both sides agree.`);
  await write(deps, o.reason, closedAt, { action: 'on', from: 'closing', to: 'on', only: 'NOT EXISTS (SELECT 1 FROM one_wallet_unchecked WHERE copied_at IS NULL)' });
  deps.log(`${at(deps.now())} ${line}`);
  return true;
}

/** Signs that somebody may have a wallet in the scope: the ones the `no_session` waiver looks at, and the wallet directory. */
const usedSql = (scope: string): string => {
  const apps = sql`(SELECT id FROM apps WHERE scope_id = ${scope})`;
  return `(${sql`EXISTS (SELECT 1 FROM scopes WHERE scope_id = ${scope} AND first_session_at IS NOT NULL)`}
    OR EXISTS (SELECT 1 FROM vault_shares WHERE app_id IN ${apps})
    OR EXISTS (SELECT 1 FROM session_markers WHERE app_id IN ${apps})
    OR EXISTS (SELECT 1 FROM identity_usage WHERE app_id IN ${apps})
    OR ${sql`EXISTS (SELECT 1 FROM end_user_identities WHERE scope_id = ${scope})`})`;
};

export async function oneWalletComplete(m: Pick<Manifest, 'name'>, scope: string | undefined, o: OneWalletOptions, deps: OneWalletDeps): Promise<boolean> {
  if (!scope) throw new CliError('--scope <scope id> is required');
  const s = await readSwitch(deps);
  if (s.state !== 'on') throw new CliError(`Only while the check is on (it is ${s.state}): before that, a wallet could open unseen`);
  if (!deps.issuer) throw new CliError(`envs/${m.name}.json has no emailIssuer`);
  const r = (await deps.api(`SELECT ${sql`(SELECT COUNT(*) FROM scopes WHERE scope_id = ${scope})`} AS known, ${sql`(SELECT COUNT(*) FROM one_wallet_scopes WHERE scope_id = ${scope})`} AS complete, ${usedSql(scope)} AS used`))[0]!;
  if (Number(r.known) !== 1) throw new CliError(`No scope ${JSON.stringify(scope)}`);
  if (Number(r.complete) === 1) return (deps.log(`scope ${scope}: already complete, nothing written`), false);
  const marks = async (): Promise<number> => Number((await deps.issuer!(sql`SELECT COUNT(*) AS n FROM wallet_marks WHERE scope_id = ${scope}`))[0]?.n ?? 0);
  if (Number(r.used) !== 0 || (await marks()) !== 0) throw new CliError(`Scope ${scope} has been used: a wallet from before the check may exist there, so its new wallets keep being checked on NEAR`);
  const line = `scope ${scope} in ${m.name} (${o.where}): every wallet known, reason: ${o.reason}`;
  if (!mayWrite(line, o, deps)) return false;
  // Judged again in the write itself; the email service's side just before it.
  if ((await marks()) !== 0) throw new CliError(`Scope ${scope} was used just now: nothing was written`);
  await write(deps, o.reason, s.changedAt, { action: 'complete', from: 'on', to: 'on', scope, only: `NOT ${usedSql(scope)}`, then: (written) => [`${sql`INSERT INTO one_wallet_scopes (scope_id, at, how) SELECT ${scope}, ${deps.now()}, ${'staff'}`} WHERE ${written} ON CONFLICT (scope_id) DO NOTHING`] });
  deps.log(`${at(deps.now())} ${line}`);
  return true;
}

export async function oneWalletReset(m: Pick<Manifest, 'name'>, o: OneWalletOptions, deps: OneWalletDeps): Promise<boolean> {
  const s = await readSwitch(deps);
  const line = `one wallet per person in ${m.name} (${o.where}): ${s.state} → closing (reset), reason: ${o.reason}`;
  deps.log('A reset refuses new wallets until the next one-wallet:report or one-wallet:on, forgets which scopes are complete, and sends the list and the wallet directory to the email service again.');
  if (!mayWrite(line, o, deps)) return false;
  await askForName(m, line, deps);
  await write(deps, o.reason, s.changedAt, {
    action: 'reset',
    from: s.state,
    to: 'closing',
    // The email service may have lost what it was given: the list and the directory go to it once more.
    then: (written) => [`DELETE FROM one_wallet_scopes WHERE ${written}`, `DELETE FROM one_wallet_import WHERE ${written}`, `UPDATE one_wallet_unchecked SET copied_at = NULL WHERE ${written}`],
  });
  deps.log(`${at(deps.now())} ${line}`);
  deps.log(`one-wallet:on is possible from ${at(deps.now() + READY_AFTER_MS)}. After running an API from before the check, reset once more when the new one is back.`);
  return true;
}
