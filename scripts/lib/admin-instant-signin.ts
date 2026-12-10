// admin <env> instant-signin:* (D982; docs/instant-signin-spec.md "Off switches"): the env's instant sign-in switches,
// in the API's hot D1 (migration 0040), each change one transaction with its append-only audit line
// (`env_setting_changes`: when, which switch, the new value, who, why).
//
//   instant-signin:status                                  the switches, the latest audit lines, the disputed rows
//   instant-signin:on  --reason "<why>" [--yes]            decision 17's switch on (dry run without --yes)
//   instant-signin:off --reason "<why>" [--yes]            and off: the API then serves no lookup, writes no row,
//                                                           relays and confirms nothing (withdrawals still taken)
//   instant-signin:member-pin --set on|off --reason "<why>" [--yes]   decision 16's member pin rule
//   instant-signin:release <scope id | *> --reason "<why>" [--yes]   ends a scope's held reports (D986); `*`: every hold
//   instant-signin:resolve-disputed <scope id | *> --as withdrawn|restored [--support-id <id> | --release]
//                                                           the scope's disputed records; `--release` then releases its
//                                                           hold (every hold for `*`) in the same transaction
//   instant-signin:stop-sending <scope id | *>             confirmed records back to on_chain
//   instant-signin:replay <scope id> --support-id <id> --chain <chain>   a withdrawal a D1 restore lost, again
//   instant-signin:check-record <support id> [--chain <chain>]   read only: does each of the wallet's records match the
//                                                           entry on chain (both providers)? Never a salt, an entry or
//                                                           an address in the output (the alerts piece's playbook)
//
// Held reports (D986, refining decision 19): past a scope's threshold the API holds its reports (`fingerprint_holds`),
// so each later report makes only its own record `disputed` instead of final (`withdrawn`); every other record keeps
// working. Past the env-wide spike rule it also holds the env's (`*`) and switches the env off. "Release" ends a
// scope's held reports: its later reports are final again; `release '*'` ends every hold at once, the env's and every
// scope's (a scope hold left would set `*` again at the next report while two are fresh). It is refused while the scope
// (for `*`, any scope) has a `disputed` record (resolve them first), and the check is in the write itself, as is `on`'s.
// Each release's audit line names the holds it removes, built inside the same write.
//
// `on` checks first, refusing with the reason: migration 0040 applied; no `disputed` row (resolve them first, the
// playbook "Instant sign-in: reports held"); the env's contract has the fingerprint views (a v5 contract); every
// session-pool relayer key may call `record_wallet_fingerprints` (the access-key change: `deploy-contract <env> --yes`
// swaps the keys; before it, a relay of the write would be refused by its key and cost a nonce, so the API never sends
// one either, apps/api/src/fingerprints/pool.ts); and it releases every hold (the env's `*` and every scope's) in the
// same transaction, listing them in its dry run and its result. Off never checks anything: it must always work. The API
// sets the switch off by itself only on the env-wide spike rule; only this command sets it on. Every command that
// changes records (resolve-disputed, stop-sending, replay) writes one append-only audit line in the same transaction.
import { formatSupportId, parseSupportId, parseSupportQuery } from '@hana-id/console-core';
import { bytesEqual } from '@hana-id/core';
import { FINGERPRINT_CHAINS, FINGERPRINT_ENTRY_BYTES, FINGERPRINT_GENERATION, type FingerprintChain, walletFingerprint } from '@hana-id/core/wallet-fingerprint';
import type { Manifest } from '@hana-id/env';
import { parseWalletUserRow, walletUsersSql } from './admin-users.ts';
import { CliError } from './cli.ts';
import type { CliActor } from './admin-sql.ts';
import { sql } from './sql.ts';

export type EnvSwitch = 'instant_signin' | 'member_pin_rule' | 'early_close' | 'late_match';

export interface InstantSigninDeps {
  d1: (statement: string) => Record<string, unknown>[];
  /** True when the env's signer has `get_session_opened` (v5), false when the method is missing; throws when unreadable. */
  contractHasViews: () => Promise<boolean>;
  /** The relayer account's access keys (`view_access_key_list`); throws when unreadable. */
  relayerKeys: () => Promise<RelayerKeyEntry[]>;
  /** The contract's `get_config().sponsors` (null: the field is missing); throws when unreadable. */
  contractSponsors: () => Promise<string[] | null>;
  /** Whether the API Worker has the secret FINGERPRINT_SALT_KEY (its name, from `wrangler secret list`; never a value); throws when unreadable. */
  saltKeySet: () => Promise<boolean>;
  now: () => number;
  log: (line: string) => void;
  actor: CliActor;
  newRequestId: () => string;
}

const REASON_MAX = 500;

/** The fingerprint write the session pool relays (contract v5, D982). */
export const WRITE_METHOD = 'record_wallet_fingerprints';

/** One entry of `view_access_key_list`. */
export interface RelayerKeyEntry {
  public_key: string;
  access_key: { permission: 'FullAccess' | { FunctionCall: { receiver_id: string; method_names: string[] } } };
}

/**
 * The session-pool keys (function-call keys for the signer that may call `derive_key`, as the watchdog classifies them)
 * that can't call `record_wallet_fingerprints` yet, or null when there is at least one key and every one can. From the
 * public key list only: no secret is read.
 */
export function sessionKeysMissingWrite(keys: readonly RelayerKeyEntry[], signer: string): string[] | null {
  const session = keys.flatMap((k) => {
    const p = k.access_key.permission;
    return p !== 'FullAccess' && p.FunctionCall.receiver_id === signer && p.FunctionCall.method_names.includes('derive_key') ? [{ key: k.public_key, methods: p.FunctionCall.method_names }] : [];
  });
  if (session.length === 0) return ['(no session-pool key on the relayer account)'];
  const missing = session.filter((s) => !s.methods.includes(WRITE_METHOD)).map((s) => s.key);
  return missing.length ? missing : null;
}

/**
 * Whether the env's signer has the fingerprint views: `get_session_opened` for an all-zero key answers null on v5 and
 * `MethodNotFound` before it. Throws on anything else (the caller says it could not read the contract).
 */
export async function contractHasFingerprintViews(rpc: { view<T>(account: string, method: string, args: unknown): Promise<T> }, signer: string): Promise<boolean> {
  try {
    await rpc.view<unknown>(signer, 'get_session_opened', { session_public_key: Array.from(new Uint8Array(32)) });
    return true;
  } catch (e) {
    if (/MethodNotFound|MethodResolveError/u.test((e as Error).message)) return false;
    throw e;
  }
}

/** `--reason`: 1 to 500 characters, one line. */
export function parseReason(reason: string | undefined): string {
  const r = reason?.trim();
  if (!r) throw new CliError('--reason "<why>" is required: it goes in the audit line');
  if (r.length > REASON_MAX || /[\r\n]/u.test(r)) throw new CliError(`--reason must be one line of at most ${REASON_MAX} characters`);
  return r;
}

/** `--set on|off`. */
export function parseOnOff(v: string | undefined, flag: string): boolean {
  if (v !== 'on' && v !== 'off') throw new CliError(`${flag} must be 'on' or 'off'`);
  return v === 'on';
}

export const STATUS_SQL = "SELECT name, value, changed_at, changed_by FROM env_settings WHERE name IN ('instant_signin', 'member_pin_rule', 'early_close', 'late_match')";
/** Whether migration 0043 is applied: `env_settings` allows `early_close` (D990). */
export const EARLY_CLOSE_SCHEMA_SQL = "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'env_settings' AND sql LIKE '%early_close%'";
/** Whether migration 0045 is applied: `env_settings` allows `late_match` (D995). */
export const LATE_MATCH_SCHEMA_SQL = "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = 'env_settings' AND sql LIKE '%late_match%'";
export const AUDIT_SQL = 'SELECT at, name, value, actor, reason FROM env_setting_changes ORDER BY seq DESC LIMIT 5';
export const DISPUTED_SQL = "SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE state = 'disputed'";
export const STATES_SQL = 'SELECT state, COUNT(*) AS n FROM wallet_fingerprints GROUP BY state ORDER BY state';
export const HOLDS_SQL = 'SELECT scope_id, held_at FROM fingerprint_holds ORDER BY held_at';
/** A scope's disputed rows (its wallets are its directory users'). */
export const scopeDisputedSql = (scopeId: string): string =>
  sql`SELECT COUNT(*) AS n FROM wallet_fingerprints f JOIN end_users u ON u.user_id = f.user_id WHERE f.state = 'disputed' AND u.scope_id = ${scopeId}`;

/** No `disputed` record in the scope (or, for `*`, anywhere): the condition every release and `on` writes under. */
const noDisputedSql = (scopeId: string): string =>
  scopeId === '*'
    ? "NOT EXISTS (SELECT 1 FROM wallet_fingerprints WHERE state = 'disputed')"
    : sql`NOT EXISTS (SELECT 1 FROM wallet_fingerprints f JOIN end_users u ON u.user_id = f.user_id WHERE f.state = 'disputed' AND u.scope_id = ${scopeId})`;

/**
 * The statements that release one scope's held reports, or with `*` every hold (the env's `*` and every scope's: a
 * scope hold left in place would set `*` again at the next report while two are fresh, D986's A4 rule; final check of
 * PR 246, item 3): the audit line, then the delete, each only while the scope (or env) has no `disputed` record: the
 * check is in the write, so a record disputed after the command's own check keeps the hold (review of PR 246, item 11).
 */
export function releaseHoldSql(scopeId: string, w: { now: number; actor: string; reason: string; requestId: string }): string {
  const all = scopeId === '*';
  // For `*` the line names every hold it removes, read inside this INSERT (which runs before the DELETE below).
  const reason = all
    ? sql`substr('environment and every scope (holds: ' || (SELECT group_concat(scope_id, ', ') FROM (SELECT scope_id FROM fingerprint_holds ORDER BY scope_id)) || '): ' || ${w.reason}, 1, 500)`
    : sql`${`scope ${scopeId}: ${w.reason}`.slice(0, 500)}`;
  const holds = all ? 'fingerprint_holds' : sql`fingerprint_holds WHERE scope_id = ${scopeId}`;
  return [
    sql`INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) SELECT ${w.now}, 'withdrawal_hold', 0, ${w.actor}, ` +
      reason +
      sql`, ${`${w.requestId}_release`} WHERE EXISTS (SELECT 1 FROM ` +
      holds +
      ') AND ' +
      noDisputedSql(scopeId),
    `DELETE FROM ${holds} ${all ? 'WHERE' : 'AND'} ` + noDisputedSql(scopeId),
    // Remembered only when a hold went (M1): the hold rules then count only reports made after it. The time is D1's own
    // clock (RELEASE_CLOCK_SQL), not this machine's: reports are stamped by the API Worker's clock, and D1's is the
    // closest to it this command can reach (a laptop clock ahead by X minutes would make every report final for X).
    sql`INSERT INTO fingerprint_hold_releases (scope_id, released_at) SELECT ${scopeId}, ` + RELEASE_CLOCK_SQL + ` WHERE changes() > 0 ON CONFLICT (scope_id) DO UPDATE SET released_at = excluded.released_at`,
  ].join(';\n');
}

/** D1's clock in ms (the form apps/api/src/changes/confirm.ts uses), for the release time (review of PR 258, item 2). */
export const RELEASE_CLOCK_SQL = `CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)`;

/**
 * The reports of the last hour a release of `scopeId` sets aside (M1): counted reports in the scope (for `*`, in every
 * scope) made after the latest release already covering it. The hold rules count only reports made after a release.
 */
export const setAsideSql = (scopeId: string, now: number): string =>
  sql`SELECT COUNT(*) AS n FROM fingerprint_withdrawals fw WHERE fw.counted = 1 AND fw.at > MAX(${now - 3_600_000}, COALESCE((SELECT r.released_at FROM fingerprint_hold_releases r WHERE r.scope_id = fw.scope_id), 0), COALESCE((SELECT r.released_at FROM fingerprint_hold_releases r WHERE r.scope_id = '*'), 0))` +
  (scopeId === '*' ? '' : sql` AND fw.scope_id = ${scopeId}`);
const setAside = (deps: Pick<InstantSigninDeps, 'd1'>, scopeId: string, now: number): number => Number(deps.d1(setAsideSql(scopeId, now))[0]?.n ?? 0);

/** The holds a release of `scopeId` covers (every one for `*`). */
const heldFor = (deps: Pick<InstantSigninDeps, 'd1'>, scopeId: string): string[] =>
  (deps.d1(HOLDS_SQL) as unknown as { scope_id: string }[]).map((h) => h.scope_id).filter((id) => scopeId === '*' || id === scopeId);

/**
 * The statements that set one switch: the audit line, then the switch, then the value as now stored (one transaction).
 * Turning the env's switch on writes only while no record is `disputed` (the condition is in the write).
 */
export function setSwitchSql(name: EnvSwitch, on: boolean, w: { now: number; actor: string; reason: string; requestId: string }): string {
  const value = on ? 1 : 0;
  const guard = name === 'instant_signin' && on ? ` WHERE ${noDisputedSql('*')}` : ' WHERE 1';
  return [
    sql`INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) SELECT ${w.now}, ${name}, ${value}, ${w.actor}, ${w.reason}, ${w.requestId}` + guard,
    sql`INSERT INTO env_settings (name, value, changed_at, changed_by) SELECT ${name}, ${value}, ${w.now}, ${w.actor}` +
      guard +
      ' ON CONFLICT (name) DO UPDATE SET value = excluded.value, changed_at = excluded.changed_at, changed_by = excluded.changed_by',
    sql`SELECT value FROM env_settings WHERE name = ${name}`,
  ].join(';\n');
}

/** The switch as stored (absent = off), or null when migration 0040 isn't applied (no table). */
function readSwitches(deps: Pick<InstantSigninDeps, 'd1'>): Map<string, { value: number; changed_at: number; changed_by: string }> | null {
  try {
    const rows = deps.d1(STATUS_SQL) as unknown as { name: string; value: number; changed_at: number; changed_by: string }[];
    return new Map(rows.map((r) => [r.name, r]));
  } catch {
    return null;
  }
}

const NO_MIGRATION = "This env's D1 has no env_settings table: apply migration 0040 first (docs/operations.md \"Instant sign-in\")";

const at = (ms: number): string => new Date(ms).toISOString();

export async function instantSigninStatus(m: Pick<Manifest, 'name' | 'signer' | 'relayer'>, where: string, deps: InstantSigninDeps): Promise<void> {
  const switches = readSwitches(deps);
  if (!switches) throw new Error(NO_MIGRATION);
  deps.log(`instant sign-in in ${m.name} (${where}, signer ${m.signer})`);
  for (const [name, label] of [
    ['instant_signin', 'switch (decision 17)'],
    ['member_pin_rule', 'member pin rule (decision 16)'],
  ] as const) {
    const s = switches.get(name);
    deps.log(`  ${label}: ${s?.value === 1 ? 'on' : 'off'}${s ? ` (since ${at(Number(s.changed_at))}, by ${s.changed_by})` : ' (never set)'}`);
  }
  // D990: on unless its row says 0.
  const ec = switches.get('early_close');
  deps.log(`  early close of the sign-in window (D990): ${ec?.value === 0 ? 'off' : 'on'}${ec ? ` (since ${at(Number(ec.changed_at))}, by ${ec.changed_by})` : ' (never set: on by default)'}`);
  // D995: on unless its row says 0.
  const lm = switches.get('late_match');
  deps.log(`  sign-in without waiting for the email match (D995): ${lm?.value === 0 ? 'off' : 'on'}${lm ? ` (since ${at(Number(lm.changed_at))}, by ${lm.changed_by})` : ' (never set: on by default)'}`);
  const states = deps.d1(STATES_SQL) as unknown as { state: string; n: number }[];
  deps.log(`  records: ${states.length ? states.map((s) => `${s.state} ${s.n}`).join(', ') : 'none'}`);
  const disputed = Number(states.find((s) => s.state === 'disputed')?.n ?? 0);
  if (disputed > 0) deps.log(`  ${disputed} disputed record(s): reports were held. Resolve them (instant-signin:resolve-disputed, the playbook "Instant sign-in: reports held") before turning it on or releasing.`);
  const holds = deps.d1(HOLDS_SQL) as unknown as { scope_id: string; held_at: number }[];
  deps.log(
    `  reports held (each later report disputes only its own record): ${holds.length ? holds.map((h) => `${h.scope_id === '*' ? 'the whole env' : `scope ${h.scope_id}`} (since ${at(Number(h.held_at))})`).join(', ') : 'none'}`,
  );
  let views: string;
  try {
    views = (await deps.contractHasViews()) ? 'yes (v5)' : 'no (before v5: the API does nothing on chain for instant sign-in)';
  } catch {
    views = 'unknown (the RPC did not answer)';
  }
  deps.log(`  contract has the fingerprint views: ${views}`);
  let keys: string;
  try {
    const missing = sessionKeysMissingWrite(await deps.relayerKeys(), m.signer);
    keys = missing ? `no (${missing.join(', ')}: run deploy-contract ${m.name} --yes, docs/operations.md "Instant sign-in")` : 'yes';
  } catch {
    keys = 'unknown (the RPC did not answer)';
  }
  deps.log(`  session-pool keys can relay the write: ${keys}`);
  let sponsor: string;
  try {
    sponsor = (await relayerIsSponsor(m, deps)) ? 'yes' : `no (set_sponsors must list ${m.relayer}: the write's storage can't be paid by a function-call key)`;
  } catch {
    sponsor = 'unknown (the RPC did not answer)';
  }
  deps.log(`  the relayer is a contract sponsor: ${sponsor}`);
  let salt: string;
  try {
    salt = (await deps.saltKeySet()) ? 'yes (its name only: the value is never read)' : `no (without it the API writes no record: docs/operations.md "Instant sign-in")`;
  } catch {
    salt = 'unknown (wrangler could not list the API Worker\'s secret names)';
  }
  deps.log(`  the API has FINGERPRINT_SALT_KEY: ${salt}`);
  const audit = deps.d1(AUDIT_SQL) as unknown as { at: number; name: string; value: number; actor: string; reason: string }[];
  if (audit.length) deps.log('  latest changes:');
  for (const a of audit) deps.log(`    ${at(Number(a.at))} ${a.name} → ${Number(a.value) === 1 ? 'on' : 'off'} by ${a.actor}: ${a.reason}`);
}

/**
 * instant-signin:on|off and member-pin: the checks (for turning the env's switch on), then a dry run or the write.
 * Returns whether it wrote.
 */
/** Whether the relayer account is one of the contract's sponsors (the write's storage is then the contract's, re-review B5). */
async function relayerIsSponsor(m: Pick<Manifest, 'relayer'>, deps: InstantSigninDeps): Promise<boolean> {
  return ((await deps.contractSponsors()) ?? []).includes(m.relayer);
}

export async function instantSigninSet(
  m: Pick<Manifest, 'name' | 'signer' | 'relayer'>,
  name: EnvSwitch,
  on: boolean,
  opts: { reason: string; yes: boolean; where: string },
  deps: InstantSigninDeps,
): Promise<boolean> {
  const switches = readSwitches(deps);
  if (!switches) throw new Error(NO_MIGRATION);
  const current = switches.get(name)?.value === 1;
  const label = name === 'instant_signin' ? 'instant sign-in' : 'member pin rule';
  if (name === 'instant_signin' && on) {
    const disputed = Number(deps.d1(DISPUTED_SQL)[0]?.n ?? 0);
    if (disputed > 0) throw new CliError(`${disputed} record(s) are disputed (reports were held): resolve them first (playbook "Instant sign-in: reports held"), then turn it on`);
    let views: boolean;
    try {
      views = await deps.contractHasViews();
    } catch {
      throw new CliError("Could not read the env's contract: try again (instant sign-in is turned on only once the contract is known to have the fingerprint views)");
    }
    if (!views) throw new CliError(`The env's contract has no fingerprint views (it is before v5): upgrade the contract first (docs/operations.md "Instant sign-in")`);
    let missing: string[] | null;
    try {
      missing = sessionKeysMissingWrite(await deps.relayerKeys(), m.signer);
    } catch {
      throw new CliError("Could not read the relayer account's keys: try again (instant sign-in is turned on only once every session-pool key can relay the write)");
    }
    if (missing) {
      throw new CliError(
        `The session-pool relayer keys can't relay ${WRITE_METHOD} yet (${missing.join(', ')}): run deploy-contract ${m.name}, check its plan swaps them, then deploy-contract ${m.name} --yes (docs/operations.md "Instant sign-in")`,
      );
    }
    let sponsor: boolean;
    try {
      sponsor = await relayerIsSponsor(m, deps);
    } catch {
      throw new CliError("Could not read the contract's sponsors: try again (instant sign-in is turned on only once the relayer is a sponsor)");
    }
    if (!sponsor) {
      throw new CliError(`The relayer ${m.relayer} is not a contract sponsor: every write would fail on chain (its storage needs a deposit a function-call key can't attach). The owner adds it with set_sponsors first`);
    }
    let salt: boolean;
    try {
      salt = await deps.saltKeySet();
    } catch {
      throw new CliError("Could not list the API Worker's secret names: try again (instant sign-in is turned on only once the API has FINGERPRINT_SALT_KEY)");
    }
    if (!salt) throw new CliError(`The API Worker has no FINGERPRINT_SALT_KEY: without it no record is ever written. Set it first (env-secrets ${m.name} --secret FINGERPRINT_SALT_KEY --yes, docs/operations.md "Instant sign-in")`);
  }
  if (current === on) {
    deps.log(`${label} in ${m.name}: already ${on ? 'on' : 'off'}, nothing written`);
    return false;
  }
  // Turning the env on releases every hold: say which (the env's `*` and every scope's).
  const held = name === 'instant_signin' && on ? heldFor(deps, '*') : [];
  const aside = held.length ? setAside(deps, '*', deps.now()) : 0;
  const releases = held.length ? `; held reports released (holds: ${held.join(', ')}; ${aside} report(s) of the last hour set aside: the hold rules count only later ones)` : '';
  const line = `${label} in ${m.name} (${opts.where}): ${current ? 'on' : 'off'} → ${on ? 'on' : 'off'}${releases}, reason: ${opts.reason}`;
  if (!opts.yes) {
    deps.log(`Dry run: ${line}`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  const requestId = deps.newRequestId();
  const w = { now, actor: deps.actor.id, reason: opts.reason, requestId };
  // Turning the env's switch on also releases every hold, the env's and every scope's (the checks above found no
  // disputed row; a scope hold left in place would set the env's again at the next report).
  const release = name === 'instant_signin' && on ? `${releaseHoldSql('*', w)};\n` : '';
  const rows = deps.d1(release + setSwitchSql(name, on, w));
  if (Number(rows[rows.length - 1]?.value ?? -1) !== (on ? 1 : 0)) {
    if (name === 'instant_signin' && on) throw new CliError('Nothing written: a record became disputed after the check (reports were held). Resolve it first (instant-signin:resolve-disputed), then turn it on');
    throw new Error(`The switch did not read back as ${on ? 'on' : 'off'}: check with instant-signin:status`);
  }
  deps.log(`${at(now)} ${line}`);
  if (name === 'instant_signin' && on) deps.log('In force now (the wallet record sees it within 10 seconds). Early addresses also need each app’s own switch (app:settings <app> --early-addresses on).');
  return true;
}

/**
 * instant-signin:release <scope id | *>: a dry run, or the release (refused while the scope, or for `*` any scope, has a
 * disputed row). `*` releases every hold, the env's and every scope's, in one transaction. Returns whether it wrote.
 */
export async function instantSigninRelease(m: Pick<Manifest, 'name'>, scopeId: string | undefined, opts: { reason: string; yes: boolean; where: string }, deps: InstantSigninDeps): Promise<boolean> {
  if (!scopeId || (scopeId !== '*' && !/^[a-z0-9]{1,64}$/u.test(scopeId))) throw new CliError("instant-signin:release takes a scope id, or '*' for every scope's held reports (D986)");
  const switches = readSwitches(deps);
  if (!switches) throw new Error(NO_MIGRATION);
  const held = heldFor(deps, scopeId);
  if (held.length === 0) {
    deps.log(`${where(scopeId)} in ${m.name}: not held, nothing written`);
    return false;
  }
  const disputed = Number(deps.d1(scopeId === '*' ? DISPUTED_SQL : scopeDisputedSql(scopeId))[0]?.n ?? 0);
  if (disputed > 0) throw new CliError(`${disputed} record(s) of ${where(scopeId)} are disputed: resolve them first (playbook "Instant sign-in: reports held"), then release`);
  const aside = setAside(deps, scopeId, deps.now());
  const line = `held reports of ${scopeId === '*' ? `every scope (holds: ${held.join(', ')})` : where(scopeId)} in ${m.name} (${opts.where}): released; ${aside} report(s) of the last hour set aside (the hold rules count only later ones), reason: ${opts.reason}`;
  if (!opts.yes) {
    deps.log(`Dry run: ${line}`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  deps.d1(releaseHoldSql(scopeId, { now, actor: deps.actor.id, reason: opts.reason, requestId: deps.newRequestId() }));
  if (heldFor(deps, scopeId).length > 0) {
    throw new CliError(`Nothing written: a record of ${where(scopeId)} became disputed after the check. Resolve it first (instant-signin:resolve-disputed ${scopeId}), then release`);
  }
  deps.log(`${at(now)} ${line}`);
  return true;
}

const SCOPE_RE = /^[a-z0-9]{1,64}$/u;
const scopeArg = (command: string, v: string | undefined, allowEnv: boolean): string => {
  if (v === '*' && allowEnv) return v;
  if (!v || !SCOPE_RE.test(v)) throw new CliError(`${command} takes a scope id${allowEnv ? " or '*' (the whole env)" : ''}`);
  return v;
};
/** The records of a scope (its wallets are its directory users'), or every record for `*`. */
const inScope = (scopeId: string): string => (scopeId === '*' ? '1' : sql`user_id IN (SELECT user_id FROM end_users WHERE scope_id = ${scopeId})`);
const where = (scopeId: string): string => (scopeId === '*' ? 'the whole env' : `scope ${scopeId}`);
/**
 * The audit line, written first in the same transaction as the change, with the number of records it is about to
 * change counted inside the statement (`countWhere`: the records the change will touch), so the line can't disagree
 * with the change (re-review of PR 246, finding 11).
 */
const auditSql = (
  name: 'resolve_disputed' | 'stop_sending' | 'replay_withdrawal',
  value: 0 | 1,
  w: { now: number; actor: string; reason: string; requestId: string },
  before: string,
  countWhere: string,
  after: string,
): string =>
  sql`INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) SELECT ${w.now}, ${name}, ${value}, ${w.actor}, substr(${before} || (SELECT COUNT(*) FROM wallet_fingerprints WHERE ` +
  countWhere +
  sql`) || ${`${after}: ${w.reason}`}, 1, 500), ${w.requestId}`;

async function staffChange(
  m: Pick<Manifest, 'name'>,
  opts: { yes: boolean; where: string },
  deps: InstantSigninDeps,
  plan: { count: number; line: string; statements: (w: { now: number; actor: string; requestId: string }) => string[]; after: () => number },
): Promise<boolean> {
  if (plan.count === 0) {
    deps.log(`${plan.line} in ${m.name} (${opts.where}): nothing to change`);
    return false;
  }
  if (!opts.yes) {
    deps.log(`Dry run: ${plan.line} in ${m.name} (${opts.where}): ${plan.count} record(s)`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  deps.d1(plan.statements({ now, actor: deps.actor.id, requestId: deps.newRequestId() }).join(';\n'));
  const left = plan.after();
  if (left !== 0) throw new Error(`${left} record(s) were not changed (a concurrent change?): check with instant-signin:status and run it again`);
  deps.log(`${at(now)} ${plan.line} in ${m.name} (${opts.where}): ${plan.count} record(s), one audit line`);
  return true;
}

/**
 * instant-signin:resolve-disputed <scope id | *> --as withdrawn|restored [--support-id <HANA-XXXX-XXXX>] (the playbook
 * "Instant sign-in: reports held"): the scope's `disputed` records (or one wallet's, by its Support ID, in that scope),
 * with one audit line (`resolve_disputed`, 1 withdrawn, 0 restored). `withdrawn` (the reports were right): each
 * established record → `withdrawn`; one that was `pending` is deleted (nothing of it was ever on chain; the wallet's
 * next proven record makes it again). `restored` (the reports were wrong, e.g. a faulty release, rolled back first):
 * each back in service, but never straight to `confirmed`: one that was `confirmed` goes back to `on_chain`, so a later
 * sign-in must confirm it again before any page gets it (re-review of PR 246, A2); a `pending` one stays `pending`.
 */
export async function instantSigninResolveDisputed(
  m: Pick<Manifest, 'name'>,
  scope: string | undefined,
  as: string | undefined,
  opts: { reason: string; yes: boolean; where: string; supportId?: string; release?: boolean },
  deps: InstantSigninDeps,
): Promise<boolean> {
  const scopeId = scopeArg('instant-signin:resolve-disputed', scope, opts.supportId === undefined);
  if (opts.release && opts.supportId !== undefined) throw new CliError('--release resolves a whole scope (or every scope with *) and then releases its hold: not with --support-id');
  if (as !== 'withdrawn' && as !== 'restored') throw new CliError("--as must be 'withdrawn' (the reports were right) or 'restored' (they were wrong)");
  let target = inScope(scopeId);
  let label = where(scopeId);
  if (opts.supportId !== undefined) {
    const code = parseSupportId(opts.supportId);
    if (!code) throw new CliError('--support-id must be a Support ID (HANA-XXXX-XXXX)');
    target = sql`user_id = (SELECT user_id FROM end_users WHERE scope_id = ${scopeId} AND support_code = ${code})`;
    label = `${formatSupportId(code)} in scope ${scopeId}`;
  }
  if (!readSwitches(deps)) throw new Error(NO_MIGRATION);
  // --release needs a hold to release: a scope's own (records disputed only under the env's `*` hold have none), or for
  // `*` any. Decided here and enforced in the write (every statement below needs the hold to still be there).
  let holdGuard = '';
  if (opts.release) {
    const held = heldFor(deps, scopeId);
    if (held.length === 0) {
      const envHeld = scopeId !== '*' && heldFor(deps, '*').includes('*');
      throw new CliError(
        scopeId === '*'
          ? 'Nothing is held: run it without --release'
          : `Scope ${scopeId} has no hold of its own${envHeld ? ", and the env's (*) is still held: resolve and release with instant-signin:resolve-disputed '*' --as … --release" : ': run it without --release'}`,
      );
    }
    holdGuard = scopeId === '*' ? ' AND EXISTS (SELECT 1 FROM fingerprint_holds)' : sql` AND EXISTS (SELECT 1 FROM fingerprint_holds WHERE scope_id = ${scopeId})`;
  }
  const disputed = `state = 'disputed' AND ${target}`;
  const write = disputed + holdGuard;
  const countSql = `SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE ${disputed}`;
  const count = Number(deps.d1(countSql)[0]?.n ?? 0);
  if (opts.release && count === 0) throw new CliError(`No disputed record in ${label}: release its hold with instant-signin:release ${scopeId}`);
  const wrote = await staffChange(m, opts, deps, {
    count,
    line: `disputed records of ${label} ${as}${opts.release ? `, then the held reports of ${scopeId === '*' ? 'every scope' : label} released` : ''}`,
    statements: (w) => [
      auditSql('resolve_disputed', as === 'withdrawn' ? 1 : 0, { ...w, reason: opts.reason }, `${label}, `, write, ` record(s) ${as}`) + (holdGuard ? ` WHERE 1${holdGuard}` : ''),
      ...(as === 'withdrawn'
        ? [
            `DELETE FROM wallet_fingerprints WHERE ${write} AND prior_state = 'pending' AND on_chain_at IS NULL`,
            sql`UPDATE wallet_fingerprints SET state = 'withdrawn', prior_state = NULL, withdrawn_at = ${w.now} WHERE ` + write,
          ]
        : [
            `UPDATE wallet_fingerprints SET prior_state = 'on_chain', confirmed_at = NULL, confirmed_by_pk = NULL WHERE ${write} AND prior_state = 'confirmed'`,
            `UPDATE wallet_fingerprints SET state = prior_state, prior_state = NULL, disputed_at = NULL WHERE ${write}`,
          ]),
      // --release: in the same transaction, once nothing there is disputed any more (its own audit line).
      ...(opts.release ? [releaseHoldSql(scopeId, { ...w, reason: opts.reason })] : []),
    ],
    after: () => Number(deps.d1(countSql)[0]?.n ?? 0),
  });
  if (wrote && opts.release && heldFor(deps, scopeId).length > 0) {
    throw new CliError(`The records were resolved, but a record of ${where(scopeId)} became disputed meanwhile, so the hold stays: resolve it, then release`);
  }
  return wrote;
}

/**
 * instant-signin:stop-sending <scope id | *> (the playbook "Instant sign-in: stop sending addresses"): no record of the
 * scope counts as confirmed any more, so no vault sends its addresses to a page until a later sign-in confirms it
 * again: `confirmed` → `on_chain`, and a `disputed` record that was `confirmed` will go back to `on_chain`. One audit
 * line (`stop_sending`).
 */
export async function instantSigninStopSending(m: Pick<Manifest, 'name'>, scope: string | undefined, opts: { reason: string; yes: boolean; where: string }, deps: InstantSigninDeps): Promise<boolean> {
  const scopeId = scopeArg('instant-signin:stop-sending', scope, true);
  if (!readSwitches(deps)) throw new Error(NO_MIGRATION);
  const countSql = `SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE (state = 'confirmed' OR (state = 'disputed' AND prior_state = 'confirmed')) AND ${inScope(scopeId)}`;
  const count = Number(deps.d1(countSql)[0]?.n ?? 0);
  return staffChange(m, opts, deps, {
    count,
    line: `confirmed records of ${where(scopeId)} back to on_chain (stop sending)`,
    statements: (w) => [
      auditSql('stop_sending', 1, { ...w, reason: opts.reason }, `${where(scopeId)}, `, `(state = 'confirmed' OR (state = 'disputed' AND prior_state = 'confirmed')) AND ${inScope(scopeId)}`, ' record(s)'),
      `UPDATE wallet_fingerprints SET state = 'on_chain', confirmed_at = NULL, confirmed_by_pk = NULL WHERE state = 'confirmed' AND ${inScope(scopeId)}`,
      `UPDATE wallet_fingerprints SET prior_state = 'on_chain', confirmed_at = NULL, confirmed_by_pk = NULL WHERE state = 'disputed' AND prior_state = 'confirmed' AND ${inScope(scopeId)}`,
    ],
    after: () => Number(deps.d1(countSql)[0]?.n ?? 0),
  });
}

/**
 * instant-signin:replay <scope id> --support-id <HANA-XXXX-XXXX> --chain stellar|evm|near (the playbook "Instant
 * sign-in: after a database restore"): applies again a withdrawal the restore lost, found in the
 * `fingerprint_withdrawal_trail` log lines (scope, Support ID, chain; never an address). The wallet's record for the
 * chain is withdrawn: an established or disputed one → `withdrawn`; a `pending` one (or one disputed from `pending`) is
 * deleted. One audit line (`replay_withdrawal`).
 */
export async function instantSigninReplay(
  m: Pick<Manifest, 'name'>,
  scope: string | undefined,
  supportId: string | undefined,
  chain: string | undefined,
  opts: { reason: string; yes: boolean; where: string },
  deps: InstantSigninDeps,
): Promise<boolean> {
  const scopeId = scopeArg('instant-signin:replay', scope, false);
  const code = supportId === undefined ? null : parseSupportId(supportId);
  if (!code) throw new CliError('--support-id must be a Support ID (HANA-XXXX-XXXX)');
  if (chain !== 'stellar' && chain !== 'evm' && chain !== 'near') throw new CliError('--chain must be stellar, evm or near');
  if (!readSwitches(deps)) throw new Error(NO_MIGRATION);
  const wallet = sql`user_id = (SELECT user_id FROM end_users WHERE scope_id = ${scopeId} AND support_code = ${code}) AND chain = ${chain}`;
  const live = `${wallet} AND state IN ('pending', 'on_chain', 'confirmed', 'disputed')`;
  const countSql = `SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE ${live}`;
  const count = Number(deps.d1(countSql)[0]?.n ?? 0);
  return staffChange(m, opts, deps, {
    count,
    line: `the ${chain} record of ${formatSupportId(code)} in scope ${scopeId} withdrawn (replay)`,
    statements: (w) => [
      sql`INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (${w.now}, 'replay_withdrawal', 1, ${w.actor}, ${`scope ${scopeId}, ${formatSupportId(code)}, ${chain}: ${opts.reason}`.slice(0, 500)}, ${w.requestId})`,
      `DELETE FROM wallet_fingerprints WHERE ${wallet} AND on_chain_at IS NULL AND (state = 'pending' OR (state = 'disputed' AND prior_state = 'pending'))`,
      sql`UPDATE wallet_fingerprints SET state = 'withdrawn', prior_state = NULL, withdrawn_at = ${w.now} WHERE state IN ('on_chain', 'confirmed', 'disputed') AND ` + wallet,
    ],
    after: () => Number(deps.d1(countSql)[0]?.n ?? 0),
  });
}

// ---- instant-signin:check-record (read only; the playbook `fingerprint-record-unverified`) ----

/** One provider's read of a contract view; throws when it can't be read. */
export type ProviderView = (method: string, args: Record<string, unknown>) => Promise<unknown>;

export interface CheckRecordDeps {
  /** One read statement on the API's D1, privately (lib/d1.ts apiPrivateD1Execute: no id in a process argument). */
  apiD1: (statement: string) => Promise<Record<string, unknown>[]>;
  /** The env's two NEAR providers (`rpc`, `rpcFallback`), each read alone. */
  views: { primary: ProviderView; second: ProviderView };
  log: (line: string) => void;
  now?: () => number;
}

/** What one chain's check found (never a salt, an entry or an address). */
export type CheckOutcome = 'matches' | 'differs' | 'no entry on chain' | 'providers disagree' | 'generation differs';

/** The states whose records the lookup serves: only a difference on one of these is a real one (an incident). */
export const SERVED_STATES: readonly string[] = ['on_chain', 'confirmed'];

export const ONE_PROVIDER =
  "instant-signin:check-record needs both NEAR providers (rpc and rpcFallback in envs/<env>.json): a record is only checked against an entry both agree on. This env has one: nothing checked";

const FINGERPRINT_VIEW = 'get_wallet_fingerprints';
const DERIVATION_VERSION = 1;

type ChainView = { generation: number; entries: Map<string, Uint8Array> };

/** `get_wallet_fingerprints`' answer, strictly; null for another shape (as the vault reads it, early-wire.ts). */
export function parseChainView(v: unknown): ChainView | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!Number.isSafeInteger(o.generation) || (o.generation as number) < 1 || !Array.isArray(o.entries)) return null;
  const entries = new Map<string, Uint8Array>();
  for (const e of o.entries as unknown[]) {
    if (typeof e !== 'object' || e === null) return null;
    const { chain, entry } = e as Record<string, unknown>;
    if (typeof chain !== 'string' || entries.has(chain)) return null;
    if (!Array.isArray(entry) || entry.length !== FINGERPRINT_ENTRY_BYTES || !entry.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return null;
    entries.set(chain, Uint8Array.from(entry as number[]));
  }
  return { generation: o.generation as number, entries };
}

/**
 * One chain's verdict: both providers must agree on the generation and hold the same entry before a record is judged.
 * A chain generation other than the API's (`generation`) is `generation differs`, checked before any entry: the
 * contract and the API are at different generations (a release mismatch, not a record problem; the vault treats it
 * as `generation_differs` and reports nothing). Then the entry recomputed from the row (`mine`, null when there is no
 * row or it can't be recomputed) matches it or not.
 */
export function checkOutcome(p: ChainView, s: ChainView, chain: FingerprintChain, mine: Uint8Array | null, generation: number): CheckOutcome {
  const onP = p.entries.get(chain);
  const onS = s.entries.get(chain);
  if (p.generation !== s.generation) return 'providers disagree';
  if (p.generation !== generation) return 'generation differs';
  if (onP === undefined && onS === undefined) return 'no entry on chain';
  if (onP === undefined || onS === undefined || !bytesEqual(onP, onS)) return 'providers disagree';
  if (mine === null || !bytesEqual(mine, onP)) return 'differs';
  return 'matches';
}

/** True only for a real difference: `differs` or `no entry on chain` on a record the lookup serves. */
export const isRealDifference = (state: string | null, outcome: CheckOutcome): boolean =>
  state !== null && SERVED_STATES.includes(state) && (outcome === 'differs' || outcome === 'no entry on chain');

/** The line's verdict, saying when a difference is expected (a record that isn't served) and so not an incident. */
function verdictText(state: string | null, outcome: CheckOutcome): string {
  if (state === null) return outcome === 'differs' ? 'an entry on chain, no record here (not a served record)' : outcome;
  if (SERVED_STATES.includes(state)) return isRealDifference(state, outcome) ? `${outcome} (a served record: a real difference)` : outcome;
  if (outcome === 'differs' || outcome === 'no entry on chain') return `${outcome} (expected for a ${state} record: not a served record)`;
  return `${outcome} (not a served record)`;
}

/**
 * instant-signin:check-record <support id | hu_… | u1_…> [--chain stellar|evm|near]: reads the wallet's fingerprint
 * rows, reads `get_wallet_fingerprints` for its path (the account root's, as the contract stores it) on BOTH of the
 * env's providers, recomputes each row's entry here, and prints per chain only the row's state, whether the providers
 * agree, and `matches` / `differs` / `no entry on chain` / `providers disagree` / `generation differs`, marking a
 * difference on a record that isn't served (pending, refused, disputed, withdrawn) as expected, and naming the real
 * ones (a difference on an `on_chain` or `confirmed` record). Never the salt, an entry, an address,
 * the path or a sub. Read only: it writes nothing, and works whatever the env's switch says. Refuses an env with one
 * provider. Returns the outcomes (tests).
 */
export async function instantSigninCheckRecord(
  m: Pick<Manifest, 'name' | 'signer'> & { rpcFallback?: string | undefined },
  query: string | undefined,
  chainArg: string | undefined,
  where: string,
  deps: CheckRecordDeps,
): Promise<Partial<Record<FingerprintChain, { state: string | null; outcome: CheckOutcome; real: boolean }>>> {
  if (!m.rpcFallback) throw new CliError(ONE_PROVIDER);
  const q = query === undefined ? null : parseSupportQuery(query);
  if (!q) throw new CliError('instant-signin:check-record takes a Support ID (HANA-XXXX-XXXX), a User ID (u1_…) or an internal id (hu_…)');
  if (chainArg !== undefined && !(FINGERPRINT_CHAINS as readonly string[]).includes(chainArg)) throw new CliError('--chain must be stellar, evm or near');
  const chains = chainArg === undefined ? [...FINGERPRINT_CHAINS] : [chainArg as FingerprintChain];
  const now = (deps.now ?? Date.now)();
  const users = (await deps.apiD1(walletUsersSql(q))).map((r) => parseWalletUserRow(r, now));
  if (users.length === 0) throw new CliError('No wallet has that id in this env');
  if (users.length > 1) throw new CliError(`${users.length} wallets share that Support ID: run again with one internal id (${users.map((u) => `${u.internalId} in scope ${u.scopeId}`).join(', ')})`);
  const user = users[0]!;
  const root = user.identities.find((i) => i.role === 'root' && i.sub !== null);
  if (!root?.sub) throw new CliError('The wallet has no known root identity in the directory: its path can’t be named, nothing checked');
  const path = `${user.scopeId}#${root.provider}#${root.sub}#0`;
  let rows: { chain: string; salt: string; address: string; state: string }[];
  try {
    rows = (await deps.apiD1(
      sql`SELECT chain, address, lower(hex(salt)) AS salt, state FROM wallet_fingerprints WHERE user_id = ${user.internalId} AND key_index = 0 AND generation = ${FINGERPRINT_GENERATION} AND derivation_version = ${DERIVATION_VERSION}`,
    )) as unknown as typeof rows;
  } catch {
    throw new Error(NO_MIGRATION);
  }
  const read = async (view: ProviderView, which: string): Promise<ChainView> => {
    let raw: unknown;
    try {
      raw = await view(FINGERPRINT_VIEW, { path, derivation_version: DERIVATION_VERSION });
    } catch {
      throw new CliError(`The ${which} provider didn't answer ${FINGERPRINT_VIEW} (a contract before v5, or the RPC is down): nothing checked`);
    }
    const parsed = parseChainView(raw);
    if (!parsed) throw new CliError(`The ${which} provider's ${FINGERPRINT_VIEW} answer is malformed: nothing checked`);
    return parsed;
  };
  const [p, s] = await Promise.all([read(deps.views.primary, 'first (rpc)'), read(deps.views.second, 'second (rpcFallback)')]);
  deps.log(`instant-signin:check-record in ${m.name} (${where}, signer ${m.signer}): ${user.supportId} in scope ${user.scopeId}, generation ${FINGERPRINT_GENERATION} (on chain: ${p.generation === s.generation ? p.generation : 'the providers disagree'})`);
  const result: Partial<Record<FingerprintChain, { state: string | null; outcome: CheckOutcome; real: boolean }>> = {};
  for (const chain of chains) {
    const row = rows.find((r) => r.chain === chain);
    let mine: Uint8Array | null = null;
    if (row && /^[0-9a-f]{64}$/u.test(row.salt)) {
      const salt = Uint8Array.from(Buffer.from(row.salt, 'hex'));
      try {
        mine = walletFingerprint({ signer: m.signer, path, generation: FINGERPRINT_GENERATION, derivationVersion: DERIVATION_VERSION, chain, address: row.address, salt });
      } catch {
        mine = null;
      } finally {
        salt.fill(0);
      }
    }
    const outcome = checkOutcome(p, s, chain, mine, FINGERPRINT_GENERATION);
    mine?.fill(0);
    const agree = outcome === 'providers disagree' ? 'no' : 'yes';
    const state = row?.state ?? null;
    result[chain] = { state, outcome, real: isRealDifference(state, outcome) };
    deps.log(`  ${chain}: ${row ? `record ${row.state}` : 'no record at Journear'}; providers agree: ${agree}; ${verdictText(state, outcome)}`);
  }
  for (const r of rows) r.salt = '';
  const real = Object.entries(result).filter(([, v]) => v.real).map(([c]) => c);
  deps.log(real.length ? `A real difference (a served record): ${real.join(', ')}. Follow the playbook fingerprint-record-unverified.` : 'No real difference (none on a served record).');
  deps.log('Read only: nothing was changed.');
  return result;
}

/**
 * What `early-close:on|off` reaches, as the vault does it (vault.ts `newPending`, login.ts `leaveAtChain`): exactly
 * true, so staff know which sign-ins follow the change.
 */
export const EARLY_CLOSE_REACH =
  'From now on: a page opened after this, and a sign-in started 10 s or more after the page last read its settings (each sign-in re-reads them at its start). A sign-in whose re-read fails or hasn’t answered by its chain step keeps the earlier setting; one already past its chain step is unaffected.';

/**
 * D990 (the Tech Lead's option A): `early-close:on|off --reason "<why>" [--yes]`, the env's switch for the sign-in
 * window's early close. ON by default (no row); staff turn it off, and on again, with an audit line each, without a
 * deploy. Needs migration 0043 (before it `env_settings` refuses the name). A dry run without --yes. Returns whether
 * it wrote. A sign-in reads it at its chain step from the vault's newest GET /v1/app answer: a page loaded after the
 * change has it; an open page re-reads at the start of each sign-in when its answer is 10 s old or more
 * (POLICY_FRESH_MS), and uses that answer if it has come by the chain step, its earlier one otherwise (a failed or slow
 * read). A sign-in already past its chain step is unaffected.
 */
export async function earlyCloseSet(m: Pick<Manifest, 'name'>, on: boolean, opts: { reason: string; yes: boolean; where: string }, deps: Pick<InstantSigninDeps, 'd1' | 'now' | 'log' | 'actor' | 'newRequestId'>): Promise<boolean> {
  const switches = readSwitches(deps);
  if (!switches) throw new Error(NO_MIGRATION);
  if (Number(deps.d1(EARLY_CLOSE_SCHEMA_SQL)[0]?.n ?? 0) === 0) throw new CliError("This env's D1 doesn't allow the early-close switch yet: apply migration 0043 first (pnpm deploy:migrate, docs/operations.md \"The sign-in window closes early\")");
  const current = switches.get('early_close')?.value !== 0;
  if (current === on) {
    deps.log(`early close in ${m.name}: already ${on ? 'on' : 'off'}, nothing written`);
    return false;
  }
  const line = `early close in ${m.name} (${opts.where}): ${current ? 'on' : 'off'} → ${on ? 'on' : 'off'}, reason: ${opts.reason}`;
  if (!opts.yes) {
    deps.log(`Dry run: ${line}`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  const rows = deps.d1(setSwitchSql('early_close', on, { now, actor: deps.actor.id, reason: opts.reason, requestId: deps.newRequestId() }));
  if (Number(rows[rows.length - 1]?.value ?? -1) !== (on ? 1 : 0)) throw new Error(`The switch did not read back as ${on ? 'on' : 'off'}: check with instant-signin:status`);
  deps.log(`${at(now)} ${line}`);
  deps.log(
    on
      ? `${EARLY_CLOSE_REACH} The window closes at the chain step again.`
      : `${EARLY_CLOSE_REACH} The window stays to the last word, as before D990. Instant sign-in’s own switch is unchanged.`,
  );
  return true;
}

/**
 * What `late-match:on|off` reaches, as the vault does it (vault.ts `newPending`, login.ts `lateMatchAt`): exactly
 * true, so staff know which sign-ins follow the change.
 */
export const LATE_MATCH_REACH =
  'From now on: a page opened after this, and a sign-in started 10 s or more after the page last read its settings (each sign-in re-reads them at its start). A sign-in whose re-read fails or hasn’t answered by the time it decides (when Google’s answer has arrived and the two NEAR providers have answered) keeps the earlier setting; one that has already decided is unaffected.';

/**
 * D995 (the Tech Lead's "Staff switch for 3"): `late-match:on|off --reason "<why>" [--yes]`, the env's switch for
 * sign-in step 4: a returning Google user's sign-in goes ahead without waiting for the email match when both NEAR
 * providers say the account has its own opened wallet (the match then runs in the background). ON by default (no
 * row); staff turn it off, and on again, with an audit line each, without a deploy. Needs migration 0045 (before it
 * `env_settings` refuses the name). A dry run without --yes. Returns whether it wrote. A sign-in reads it when
 * Google's token arrives and again when the providers have answered (its decision), from the vault's newest GET
 * /v1/app answer: a page loaded after the change has it; an open page re-reads at the start of each sign-in when its
 * answer is 10 s old or more (POLICY_FRESH_MS), and uses that answer if it has come by then, its earlier one
 * otherwise (a failed or slow read). A sign-in that has already decided is unaffected. Off at either reading: the
 * sign-in waits for the match, as before D995.
 */
export async function lateMatchSet(m: Pick<Manifest, 'name'>, on: boolean, opts: { reason: string; yes: boolean; where: string }, deps: Pick<InstantSigninDeps, 'd1' | 'now' | 'log' | 'actor' | 'newRequestId'>): Promise<boolean> {
  const switches = readSwitches(deps);
  if (!switches) throw new Error(NO_MIGRATION);
  if (Number(deps.d1(LATE_MATCH_SCHEMA_SQL)[0]?.n ?? 0) === 0) throw new CliError("This env's D1 doesn't allow the late-match switch yet: apply migration 0045 first (pnpm deploy:migrate, docs/operations.md \"Sign-in step 4: the email match in the background\")");
  const current = switches.get('late_match')?.value !== 0;
  if (current === on) {
    deps.log(`sign-in without waiting for the email match in ${m.name}: already ${on ? 'on' : 'off'}, nothing written`);
    return false;
  }
  const line = `sign-in without waiting for the email match in ${m.name} (${opts.where}): ${current ? 'on' : 'off'} → ${on ? 'on' : 'off'}, reason: ${opts.reason}`;
  if (!opts.yes) {
    deps.log(`Dry run: ${line}`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  const rows = deps.d1(setSwitchSql('late_match', on, { now, actor: deps.actor.id, reason: opts.reason, requestId: deps.newRequestId() }));
  if (Number(rows[rows.length - 1]?.value ?? -1) !== (on ? 1 : 0)) throw new Error(`The switch did not read back as ${on ? 'on' : 'off'}: check with instant-signin:status`);
  deps.log(`${at(now)} ${line}`);
  deps.log(
    on
      ? `${LATE_MATCH_REACH} A returning Google user whose own wallet both NEAR providers confirm signs in without waiting for the email match again (it runs in the background).`
      : `${LATE_MATCH_REACH} Every Google sign-in of an app with email login waits for the email match, as before D995. Instant sign-in’s and the early close’s switches are unchanged.`,
  );
  return true;
}
