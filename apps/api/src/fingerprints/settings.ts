// Instant sign-in's switches (D982; docs/instant-signin-spec.md "Off switches"), all in the hot D1 (migration 0040), so
// none needs a deploy:
//
// - `instant_signin` (the env's switch, decision 17): off unless its row says 1. Off, the API serves no lookup
//   (`{known: false}`), writes no fingerprint row, relays nothing and confirms nothing; the wallet record's answer is
//   exactly as before. Withdrawals are still taken (they only take records out of service). Staff set it with
//   `admin <env> instant-signin:on|off` (scripts/lib/admin-instant-signin.ts), each with an audit line; the API sets it
//   off by itself when withdrawals cross the environment-wide hold rule (withdraw.ts, decision 19 as refined). Only staff
//   set it on.
// - `fingerprint_holds` (D986, refining decision 19): a scope's hold and the env's (`*`, every scope). A hold changes
//   only what a later report does: the reported record becomes `disputed` instead of final (withdraw.ts). Lookups and
//   confirms go on in a held scope (an abuser takes away only their own early display). Set by the API, released by
//   staff only (`instant-signin:release`, `instant-signin:on`).
// - `member_pin_rule` (decision 16): off unless its row says 1; served in the lookup's answer as `memberPinRule`.
// - `early_close` (D990, migration 0043): the sign-in window's early close, ON unless its row says 0 (staff's
//   `admin <env> early-close:off`); served by GET /v1/app on the vault's read as `earlyClose: false` only when off.
// - `late_match` (D995, migration 0044): sign-in step 4 (a returning Google user's sign-in goes ahead without waiting
//   for the email match), ON unless its row says 0 (staff's `admin <env> late-match:off`); served by GET /v1/app on the
//   vault's read as `lateMatch: false` only when off.
// - `apps.early_addresses` (decision 12's first layer, per app): served by GET /v1/app as `earlyAddresses: true` only
//   when it is 1 and the env's switch is on; otherwise the field is left out, so the answer is exactly as before.
//
// Every read fails closed: a missing table or column (migration 0040 not applied, or a D1 restored to before it) or a
// failed read is off, and never fails the request around it. `readInstantSignin` and the wallet record's cached read
// answer off; GET /v1/app's read falls back to its statement before 0040 (vault/settings.ts `getSettingsRow`, early
// addresses off). The holds are read only inside the withdrawal's own statements (withdraw.ts HELD_CTE). Off, the only
// reads of the new tables are the switch itself (folded into GET /v1/app's own
// statement; for the wallet record at most once per RECORD_SWITCH_TTL_MS per API instance) and the hourly prune.
import type { Env } from '../env.ts';

export interface InstantSigninSettings {
  /** The env's switch (decision 17). */
  on: boolean;
  /** Decision 16's member pin rule. */
  memberPinRule: boolean;
}

export const OFF: InstantSigninSettings = Object.freeze({ on: false, memberPinRule: false });

/** The env's two switches, read now (one statement, no cache: a staff change is in the next read). Off on any failure. */
export async function readInstantSignin(env: Pick<Env, 'DB'>): Promise<InstantSigninSettings> {
  try {
    const rows = (await env.DB.prepare("SELECT name, value FROM env_settings WHERE name IN ('instant_signin', 'member_pin_rule')").all<{ name: string; value: number }>()).results;
    const v = (name: string): boolean => rows.some((r) => r.name === name && r.value === 1);
    return { on: v('instant_signin'), memberPinRule: v('member_pin_rule') };
  } catch {
    return OFF;
  }
}

/** How long the wallet record's read of the env's switch is kept per isolate (a change is seen within this). */
export const RECORD_SWITCH_TTL_MS = 10_000;
let recordSwitch: { value: InstantSigninSettings; until: number } | null = null;

/**
 * The env's switches for POST /v1/wallets/record (every sign-in sends one): `readInstantSignin`, kept RECORD_SWITCH_TTL_MS
 * per isolate, so with the switch off a record costs no statement more than before (review of PR 246, item 10). A
 * stale "on" for a few seconds after it goes off writes at most a `pending` row, which nothing shows.
 */
export async function readInstantSigninForRecord(env: Pick<Env, 'DB'>, now: number = Date.now()): Promise<InstantSigninSettings> {
  if (recordSwitch && now < recordSwitch.until) return recordSwitch.value;
  const value = await readInstantSignin(env);
  recordSwitch = { value, until: now + RECORD_SWITCH_TTL_MS };
  return value;
}

/** Tests, and this isolate after it switched the env off itself. */
export function clearInstantSigninCache(): void {
  recordSwitch = null;
}

/**
 * Sets the env's switch off on the API's own account (decision 19): the audit line first, written only while the switch
 * is on, then the switch, in one batch (one transaction). True when this call turned it off (the caller raises the alert
 * then); false when it was already off, or the write failed (logged by the caller).
 */
export async function holdInstantSignin(env: Pick<Env, 'DB'>, now: number, requestId: string): Promise<boolean> {
  const [audit] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) SELECT ?1, 'instant_signin', 0, 'api', 'Reports crossed the spike rule (D986): switched off until staff turn it on', ?2 WHERE EXISTS (SELECT 1 FROM env_settings WHERE name = 'instant_signin' AND value = 1)",
    ).bind(now, `hold_${requestId}`),
    env.DB.prepare("UPDATE env_settings SET value = 0, changed_at = ?1, changed_by = 'api' WHERE name = 'instant_signin' AND value = 1").bind(now),
  ]);
  clearInstantSigninCache();
  return (audit?.meta.changes ?? 0) === 1;
}

/** The env-wide hold's key in `fingerprint_holds` (a scope id is never `*`). */
export const ENV_HOLD = '*';

/**
 * Sets a hold on the API's own account (decision 19 as refined, withdraw.ts): its audit line (`withdrawal_hold`, the
 * scope or `*` in the reason) only when the hold is new, then the hold, in one batch. True when this call set it.
 */
export async function setHold(env: Pick<Env, 'DB'>, scopeId: string, now: number, requestId: string, why: string): Promise<boolean> {
  const [audit] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) SELECT ?1, 'withdrawal_hold', 1, 'api', ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM fingerprint_holds WHERE scope_id = ?4)",
    ).bind(now, `${scopeId === ENV_HOLD ? 'environment' : `scope ${scopeId}`}: ${why}`.slice(0, 500), `hold_${scopeId === ENV_HOLD ? 'env' : 'scope'}_${requestId}`, scopeId),
    env.DB.prepare('INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES (?1, ?2, ?3) ON CONFLICT (scope_id) DO NOTHING').bind(scopeId, now, requestId),
  ]);
  return (audit?.meta.changes ?? 0) === 1;
}

/**
 * GET /v1/app's `earlyAddresses` for the vault's read, from its settings row (vault/settings.ts getSettingsRow with
 * `earlyAddresses`): true only when the app's switch is 1 and the env's switch is on. Undefined (the field left out,
 * which the vault takes as off) on anything else: no row, a row read without the switches.
 */
export function earlyAddressesOn(row: { early_addresses?: number; instant_signin?: number | null } | null): true | undefined {
  return row?.early_addresses === 1 && row.instant_signin === 1 ? true : undefined;
}

/**
 * GET /v1/app's `instantSignin` for the vault's read (D988 point 1): true when the env's switch is on, whatever the app's
 * own setting, so Journear's own sign-in window may show the early addresses for every app; the partner's page gets them
 * only with `earlyAddresses` too. Undefined (left out: off) on anything else, a read without the switches included.
 */
export function instantSigninOn(row: { instant_signin?: number | null } | null): true | undefined {
  return row?.instant_signin === 1 ? true : undefined;
}

/**
 * GET /v1/app's `earlyClose` for the vault's read (D990, the Tech Lead's option A): `false` only when the env's
 * `early_close` row says 0 (staff's `admin <env> early-close:off`); undefined (left out: on) otherwise, a missing row
 * and a read before migration 0043 included (the row can't exist then; the SELECT itself needs no migration). ON by
 * default: the vault takes a missing field, from this API or an older one, as on.
 */
export function earlyCloseOff(row: { early_close?: number | null } | null): false | undefined {
  return row?.early_close === 0 ? false : undefined;
}

/**
 * GET /v1/app's `lateMatch` for the vault's read (D995, the Tech Lead's "Staff switch for 3"): `false` only when the
 * env's `late_match` row says 0 (staff's `admin <env> late-match:off`); undefined (left out: on) otherwise, a missing
 * row and a read before migration 0044 included (the row can't exist then; the SELECT itself needs no migration). ON
 * by default: the vault takes a missing field, from this API or an older one, as on.
 */
export function lateMatchOff(row: { late_match?: number | null } | null): false | undefined {
  return row?.late_match === 0 ? false : undefined;
}

/**
 * Whether the app has opted in to early addresses for its own page (`apps.early_addresses` = 1). A report that says a
 * partner page was sent addresses is impossible for an app that hasn't (D988): the withdrawal and discard routes refuse
 * such a report quietly. Throws on a failed read.
 */
export async function appSendsToPage(env: Pick<Env, 'DB'>, appId: string): Promise<boolean> {
  return (await env.DB.prepare('SELECT early_addresses FROM apps WHERE id = ?1').bind(appId).first<{ early_addresses: number }>())?.early_addresses === 1;
}
