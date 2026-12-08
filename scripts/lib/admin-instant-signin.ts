// admin <env> instant-signin:* (D982; docs/instant-signin-spec.md "Off switches"): the env's instant sign-in switches,
// in the API's hot D1 (migration 0040), each change one transaction with its append-only audit line
// (`env_setting_changes`: when, which switch, the new value, who, why).
//
//   instant-signin:status                                  the switches, the latest audit lines, the disputed rows
//   instant-signin:on  --reason "<why>" [--yes]            decision 17's switch on (dry run without --yes)
//   instant-signin:off --reason "<why>" [--yes]            and off: the API then serves no lookup, writes no row,
//                                                           relays and confirms nothing (withdrawals still taken)
//   instant-signin:member-pin --set on|off --reason "<why>" [--yes]   decision 16's member pin rule
//   instant-signin:release <scope id> --reason "<why>" [--yes]   releases a scope's withdrawal hold (decision 19 as
//                                                           refined: apps/api/src/fingerprints/withdraw.ts)
//
// `on` checks first, refusing with the reason: migration 0040 applied; no `disputed` row (withdrawals were held:
// resolve them with the playbook "Instant sign-in: withdrawals held" first); the env's contract has the fingerprint
// views (a v5 contract); every session-pool relayer key may call `record_wallet_fingerprints` (the access-key change:
// `deploy-contract <env> --yes` swaps the keys; before it, a relay of the write would be refused by its key and cost a
// nonce, so the API never sends one either, apps/api/src/fingerprints/pool.ts); and it releases the env-wide
// withdrawal hold (`*`) in the same transaction. Off never checks
// anything: it must always work. The API sets the switch off by itself when withdrawals cross the env-wide hold rule;
// only this command sets it on. `release` refuses while the scope has a `disputed` row; it never touches the env's hold.
import type { Manifest } from '@hana-id/env';
import { CliError } from './cli.ts';
import type { CliActor } from './admin-sql.ts';
import { sql } from './sql.ts';

export type EnvSwitch = 'instant_signin' | 'member_pin_rule';

export interface InstantSigninDeps {
  d1: (statement: string) => Record<string, unknown>[];
  /** True when the env's signer has `get_session_opened` (v5), false when the method is missing; throws when unreadable. */
  contractHasViews: () => Promise<boolean>;
  /** The relayer account's access keys (`view_access_key_list`); throws when unreadable. */
  relayerKeys: () => Promise<RelayerKeyEntry[]>;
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

export const STATUS_SQL = "SELECT name, value, changed_at, changed_by FROM env_settings WHERE name IN ('instant_signin', 'member_pin_rule')";
export const AUDIT_SQL = 'SELECT at, name, value, actor, reason FROM env_setting_changes ORDER BY seq DESC LIMIT 5';
export const DISPUTED_SQL = "SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE state = 'disputed'";
export const STATES_SQL = 'SELECT state, COUNT(*) AS n FROM wallet_fingerprints GROUP BY state ORDER BY state';
export const HOLDS_SQL = 'SELECT scope_id, held_at FROM fingerprint_holds ORDER BY held_at';
/** A scope's disputed rows (its wallets are its directory users'). */
export const scopeDisputedSql = (scopeId: string): string =>
  sql`SELECT COUNT(*) AS n FROM wallet_fingerprints f JOIN end_users u ON u.user_id = f.user_id WHERE f.state = 'disputed' AND u.scope_id = ${scopeId}`;

/** The statements that release one hold (a scope's, or `*` with the switch): the audit line, then the delete. */
export function releaseHoldSql(scopeId: string, w: { now: number; actor: string; reason: string; requestId: string }): string {
  const what = scopeId === '*' ? 'environment' : `scope ${scopeId}`;
  return [
    sql`INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) SELECT ${w.now}, 'withdrawal_hold', 0, ${w.actor}, ${`${what}: ${w.reason}`.slice(0, 500)}, ${`${w.requestId}_release`} WHERE EXISTS (SELECT 1 FROM fingerprint_holds WHERE scope_id = ${scopeId})`,
    sql`DELETE FROM fingerprint_holds WHERE scope_id = ${scopeId}`,
  ].join(';\n');
}

/** The statements that set one switch: the audit line, then the switch, then the value as now stored (one transaction). */
export function setSwitchSql(name: EnvSwitch, on: boolean, w: { now: number; actor: string; reason: string; requestId: string }): string {
  const value = on ? 1 : 0;
  return [
    sql`INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (${w.now}, ${name}, ${value}, ${w.actor}, ${w.reason}, ${w.requestId})`,
    sql`INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES (${name}, ${value}, ${w.now}, ${w.actor}) ON CONFLICT (name) DO UPDATE SET value = excluded.value, changed_at = excluded.changed_at, changed_by = excluded.changed_by`,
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

export async function instantSigninStatus(m: Pick<Manifest, 'name' | 'signer'>, where: string, deps: InstantSigninDeps): Promise<void> {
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
  const states = deps.d1(STATES_SQL) as unknown as { state: string; n: number }[];
  deps.log(`  records: ${states.length ? states.map((s) => `${s.state} ${s.n}`).join(', ') : 'none'}`);
  const disputed = Number(states.find((s) => s.state === 'disputed')?.n ?? 0);
  if (disputed > 0) deps.log(`  ${disputed} disputed record(s): withdrawals were held. See the playbook "Instant sign-in: withdrawals held" before turning it on.`);
  const holds = deps.d1(HOLDS_SQL) as unknown as { scope_id: string; held_at: number }[];
  deps.log(`  withdrawal holds: ${holds.length ? holds.map((h) => `${h.scope_id === '*' ? 'the whole env' : `scope ${h.scope_id}`} (since ${at(Number(h.held_at))})`).join(', ') : 'none'}`);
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
  const audit = deps.d1(AUDIT_SQL) as unknown as { at: number; name: string; value: number; actor: string; reason: string }[];
  if (audit.length) deps.log('  latest changes:');
  for (const a of audit) deps.log(`    ${at(Number(a.at))} ${a.name} → ${Number(a.value) === 1 ? 'on' : 'off'} by ${a.actor}: ${a.reason}`);
}

/**
 * instant-signin:on|off and member-pin: the checks (for turning the env's switch on), then a dry run or the write.
 * Returns whether it wrote.
 */
export async function instantSigninSet(
  m: Pick<Manifest, 'name' | 'signer'>,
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
    if (disputed > 0) throw new CliError(`${disputed} record(s) are disputed (withdrawals were held): resolve them first (playbook "Instant sign-in: withdrawals held"), then turn it on`);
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
  }
  if (current === on) {
    deps.log(`${label} in ${m.name}: already ${on ? 'on' : 'off'}, nothing written`);
    return false;
  }
  const line = `${label} in ${m.name} (${opts.where}): ${current ? 'on' : 'off'} → ${on ? 'on' : 'off'}, reason: ${opts.reason}`;
  if (!opts.yes) {
    deps.log(`Dry run: ${line}`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  const requestId = deps.newRequestId();
  const w = { now, actor: deps.actor.id, reason: opts.reason, requestId };
  // Turning the env's switch on also releases the env-wide withdrawal hold (the checks above found no disputed row).
  const release = name === 'instant_signin' && on ? `${releaseHoldSql('*', w)};\n` : '';
  const rows = deps.d1(release + setSwitchSql(name, on, w));
  if (Number(rows[rows.length - 1]?.value ?? -1) !== (on ? 1 : 0)) throw new Error(`The switch did not read back as ${on ? 'on' : 'off'}: check with instant-signin:status`);
  deps.log(`${at(now)} ${line}`);
  if (name === 'instant_signin' && on) deps.log('The API reads the switch on every request: in force now. Early addresses also need each app’s own switch (app:settings <app> --early-addresses on).');
  return true;
}

/** instant-signin:release <scope id>: a dry run, or the release (refused while the scope has a disputed row). Returns whether it wrote. */
export async function instantSigninRelease(m: Pick<Manifest, 'name'>, scopeId: string | undefined, opts: { reason: string; yes: boolean; where: string }, deps: InstantSigninDeps): Promise<boolean> {
  if (!scopeId || !/^[a-z0-9]{1,64}$/u.test(scopeId)) throw new CliError('instant-signin:release takes a scope id (the whole env is released by instant-signin:on)');
  const switches = readSwitches(deps);
  if (!switches) throw new Error(NO_MIGRATION);
  const held = (deps.d1(HOLDS_SQL) as unknown as { scope_id: string }[]).some((h) => h.scope_id === scopeId);
  if (!held) {
    deps.log(`scope ${scopeId} in ${m.name}: not held, nothing written`);
    return false;
  }
  const disputed = Number(deps.d1(scopeDisputedSql(scopeId))[0]?.n ?? 0);
  if (disputed > 0) throw new CliError(`${disputed} record(s) of scope ${scopeId} are disputed: resolve them first (playbook "Instant sign-in: withdrawals held"), then release`);
  const line = `withdrawal hold of scope ${scopeId} in ${m.name} (${opts.where}): released, reason: ${opts.reason}`;
  if (!opts.yes) {
    deps.log(`Dry run: ${line}`);
    deps.log('Run again with --yes to write it.');
    return false;
  }
  const now = deps.now();
  deps.d1(releaseHoldSql(scopeId, { now, actor: deps.actor.id, reason: opts.reason, requestId: deps.newRequestId() }));
  if ((deps.d1(HOLDS_SQL) as unknown as { scope_id: string }[]).some((h) => h.scope_id === scopeId)) throw new Error('The hold is still there: check with instant-signin:status');
  deps.log(`${at(now)} ${line}`);
  return true;
}
