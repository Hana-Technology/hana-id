// The wallet directory's writes (migration 0011, D310, D312–D314): users, their wallets and their accounts'
// identities in the hot DB. Every statement is an upsert that only moves forward in time, so a write that lands late
// (the record and the login's sync race, `waitUntil` order isn't kept) never undoes a newer one, and a repeated write
// changes nothing:
//
// - users: `created_at` is the MIN and `last_seen_at` the MAX of every write's time;
// - wallets: `first_seen_at` MIN, `last_used_at` MAX;
// - identities: a row is rewritten only by a write whose `observed_at` (its chain read's time) is no older than the
//   row's; `first_seen_at` MIN.
//
// A user's three ids (D312, D346) come from two keys: the internal id (`hu_…`, the row's key) from USER_ID_KEY, the
// User ID (`u1_…`, the identity token's `sub`, core identity.ts `identitySub`) and its Support ID from
// IDENTITY_SUB_KEY. On a scope marked as shared (migration 0030, D919), each app the person signs in on also gets a row
// in `end_user_apps` with the User ID and Support ID that app gives them: its own for an app whose `user_ids` is 'app'
// (core `appSub`), the scope-level ones for a 'scope' app. Without either key nothing is written (`directory_unavailable`): a row without the id partners see
// would be a user the partner console can't name, and one without the internal id couldn't be joined to the ledger.
//
// SECURITY: the rows hold subs and wallet addresses (personal data, D269's cost): nothing here logs a row, a sub, a key
// or an address; failures log the endpoint, the app and a code.
import { formatSupportId, internalIdOf, supportCodeOf, uid } from '@hana-id/console-core';
import { identitySub, subForApp } from '@hana-id/core/identity';
import { hex } from '../bytes.ts';
import type { Env } from '../env.ts';
import { identitySubKey } from '../identity/signer.ts';
import { log } from '../log.ts';
import { identityKey } from '../session-crypto.ts';
import { userIdKey } from '../usage/uid-key.ts';

export interface IdentityRef {
  provider: string;
  sub: string;
}

export interface DirectoryUser {
  /** `hu_…`: the row's key (end_users.user_id), the ledger's uid. */
  internalId: string;
  /** `u1_…`: the identity token's `sub` (end_users.token_sub). */
  userId: string;
  /** The Support ID's 8 characters (end_users.support_code). */
  supportCode: string;
}

/** Why the directory can't be written in this env: a key missing or malformed (logged as this code, never a value). */
export type DirectoryKeyProblem = 'no_user_id_key' | 'no_sub_key' | 'bad_sub_key';

/** The user of the account rooted at `root` in `scopeId` (D312, D346), or which key is missing. */
export async function directoryUser(env: Pick<Env, 'USER_ID_KEY' | 'IDENTITY_SUB_KEY'>, scopeId: string, root: IdentityRef): Promise<DirectoryUser | DirectoryKeyProblem> {
  const key = userIdKey(env);
  if (!key) return 'no_user_id_key';
  const subKey = identitySubKey(env);
  if (typeof subKey === 'string') return subKey;
  const userId = identitySub(subKey, scopeId, root);
  return { internalId: internalIdOf(await uid(key, { scopeId, provider: root.provider, sub: root.sub })), userId, supportCode: supportCodeOf(userId) };
}

/** What of an app decides the User ID it gives (migration 0030, D919). */
export type AppIds = { id: string; scope_id: string; user_ids: string };

/**
 * The User ID (`u1_…`, the identity token's `sub`) and Support code `app` gives the account rooted at `root` (D919):
 * the scope-level ones for a 'scope' app, its own for an 'app' app (core `subForApp`). Null for a mode that is neither
 * (fail closed: never a guess at which ID a partner gets).
 */
export function appUserIds(subKey: Uint8Array, app: AppIds, root: IdentityRef): { userId: string; supportCode: string } | null {
  let userId: string;
  try {
    userId = subForApp(subKey, { scopeId: app.scope_id, appId: app.id, userIds: app.user_ids }, root);
  } catch {
    return null;
  }
  return { userId, supportCode: supportCodeOf(userId) };
}

/**
 * The Support ID (`HANA-XXXX-XXXX`) the session answers (`/v1/login`, `/v1/sessions`) carry for the account rooted at
 * `root` on `app` (C15, D276 as amended by D346; D919): the short form of the `sub` that app's identity tokens carry,
 * so `hana.supportId` equals `supportIdFromSub(token.sub)` in the partner's backend. For a 'scope' app that is exactly
 * `directoryUser`'s code, the value `end_users.support_code` holds (what staff look up); for an 'app' app it is that
 * app's own, the value its `end_user_apps` row holds. Undefined when the env can't write the directory (either key
 * missing or malformed: a code nobody could resolve is never shown) or the app's mode is unknown. No log here: the
 * directory's own sync notes the missing key (`noteDirectoryUnavailable`).
 */
export async function sessionSupportId(env: Pick<Env, 'USER_ID_KEY' | 'IDENTITY_SUB_KEY'>, app: AppIds, root: IdentityRef): Promise<string | undefined> {
  const user = await directoryUser(env, app.scope_id, root);
  if (typeof user === 'string') return undefined;
  const subKey = identitySubKey(env);
  if (typeof subKey === 'string') return undefined;
  const ids = appUserIds(subKey, app, root);
  return ids ? formatSupportId(ids.supportCode) : undefined;
}

/**
 * The scope-level Support ID of the account rooted at `root` (Passport Home's, D919: Home is Journear's own page, so it
 * keeps the person's one code for the scope, which staff and the scope's owner resolve). Undefined as
 * `sessionSupportId`.
 */
export async function scopeSupportId(env: Pick<Env, 'USER_ID_KEY' | 'IDENTITY_SUB_KEY'>, scopeId: string, root: IdentityRef): Promise<string | undefined> {
  const user = await directoryUser(env, scopeId, root);
  return typeof user === 'string' ? undefined : formatSupportId(user.supportCode);
}

/**
 * The person's row for `app` (migration 0030, D919): only for an app on a scope marked as shared (read in the statement
 * itself, so a stale cached app never writes one elsewhere, and the 0030 trigger refuses any other), with the User ID
 * and Support code that app gives them, chosen in the statement by the app's stored mode, rewritten with every write
 * (as `upsertUser` does: a row always carries what the env's key gives, also after a re-key). Times only move forward.
 * `ids` holds both forms; the statement keeps the one matching `apps.user_ids` (an unknown mode matches neither, and the
 * NOT NULL column then refuses the row: fail closed).
 */
export function upsertUserApp(
  db: D1Database,
  internalId: string,
  app: { id: string; scope_id: string },
  ids: { scope: { userId: string; supportCode: string }; app: { userId: string; supportCode: string } },
  at: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO end_user_apps (user_id, app_id, app_sub, support_code, first_seen_at, last_seen_at)
       SELECT ?1, a.id, CASE a.user_ids WHEN 'app' THEN ?4 WHEN 'scope' THEN ?6 END, CASE a.user_ids WHEN 'app' THEN ?5 WHEN 'scope' THEN ?7 END, ?8, ?8
         FROM apps a JOIN scopes s ON s.scope_id = a.scope_id
        WHERE a.id = ?2 AND a.scope_id = ?3 AND s.app_user_ids = 1
       ON CONFLICT (user_id, app_id) DO UPDATE SET app_sub = excluded.app_sub, support_code = excluded.support_code,
         first_seen_at = MIN(first_seen_at, excluded.first_seen_at), last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
    )
    .bind(internalId, app.id, app.scope_id, ids.app.userId, ids.app.supportCode, ids.scope.userId, ids.scope.supportCode, at);
}

/** Both of `app`'s possible IDs for `user` (the statement above picks by the stored mode); null without the sub key. */
export function userAppIds(env: Pick<Env, 'IDENTITY_SUB_KEY'>, app: { id: string; scope_id: string }, root: IdentityRef): Parameters<typeof upsertUserApp>[3] | null {
  const subKey = identitySubKey(env);
  if (typeof subKey === 'string') return null;
  const scope = appUserIds(subKey, { ...app, user_ids: 'scope' }, root)!;
  const own = appUserIds(subKey, { ...app, user_ids: 'app' }, root)!;
  return { scope, app: own };
}

/** The contract's identity key of `ref` in `scopeId`, hex. */
export const identityKeyHex = async (scopeId: string, ref: IdentityRef): Promise<string> => hex(await identityKey(scopeId, ref.provider, ref.sub));

/**
 * The user's row. The User ID and Support ID are rewritten with every write (the same values while IDENTITY_SUB_KEY
 * stays, which it must: D127), so a row always carries what the env's key gives.
 */
export function upsertUser(db: D1Database, u: DirectoryUser, scopeId: string, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT (user_id) DO UPDATE SET token_sub = excluded.token_sub, support_code = excluded.support_code,
         created_at = MIN(created_at, excluded.created_at), last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
    )
    .bind(u.internalId, u.userId, u.supportCode, scopeId, at);
}

/** A wallet of the user whose internal id (`hu_…`) is `internalId`. */
export function upsertWallet(db: D1Database, internalId: string, w: { chain: 'stellar' | 'evm' | 'near' | 'solana' | 'sui'; address: string; keyIndex: number }, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO end_user_wallets (user_id, chain, address, key_index, first_seen_at, last_used_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT (user_id, chain, address) DO UPDATE SET first_seen_at = MIN(first_seen_at, excluded.first_seen_at), last_used_at = MAX(last_used_at, excluded.last_used_at)`,
    )
    .bind(internalId, w.chain, w.address, w.keyIndex, at);
}

export interface IdentityRow {
  scopeId: string;
  identityKey: string;
  /** The user's internal id (`hu_…`). */
  internalId: string;
  provider: string;
  /** Null when only the chain named it (a member without a token Hana saw); an existing sub is kept. */
  sub: string | null;
  role: 'root' | 'member';
  status: 'active' | 'pending';
  effectiveAt: number | null;
}

/** The identity's row as of `at`: a write older than the row's `observed_at` changes nothing. */
export function upsertIdentity(db: D1Database, r: IdentityRow, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, effective_at, first_seen_at, observed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
       ON CONFLICT (scope_id, identity_key) DO UPDATE SET
         user_id = excluded.user_id, provider = excluded.provider, sub = COALESCE(excluded.sub, end_user_identities.sub),
         role = excluded.role, status = excluded.status, effective_at = excluded.effective_at,
         first_seen_at = MIN(end_user_identities.first_seen_at, excluded.first_seen_at), observed_at = excluded.observed_at
       WHERE excluded.observed_at >= end_user_identities.observed_at`,
    )
    .bind(r.scopeId, r.identityKey, r.internalId, r.provider, r.sub, r.role, r.status, r.effectiveAt, at);
}

/**
 * Members of the account of the user `internalId` (`hu_…`) that the chain no longer lists (`keep`: the account's
 * member keys as read at `at`): `cancelled` if still pending at `at`, else `unlinked`; `hint` names the change a relay
 * just made for one member (cancel → cancelled, unlink → unlinked), which wins. Rows written after `at`, and rows
 * already removed, stay.
 */
export function markRemovedMembers(db: D1Database, scopeId: string, internalId: string, keep: readonly string[], at: number, hint?: { memberKey: string; action: 'cancel' | 'unlink' }): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE end_user_identities SET
         status = CASE
           WHEN identity_key = ?5 THEN ?6
           WHEN status = 'pending' AND (effective_at IS NULL OR effective_at > ?4) THEN 'cancelled'
           ELSE 'unlinked' END,
         observed_at = ?4
       WHERE scope_id = ?1 AND user_id = ?2 AND role = 'member' AND status IN ('active', 'pending') AND observed_at <= ?4
         AND identity_key NOT IN (SELECT value FROM json_each(?3))`,
    )
    .bind(scopeId, internalId, JSON.stringify(keep), at, hint?.memberKey ?? '', hint ? (hint.action === 'cancel' ? 'cancelled' : 'unlinked') : '');
}

/**
 * The member a cancel or unlink the API just relayed removed, when the account can't be read afresh: `cancelled` or
 * `unlinked` by the action, whatever account it was in. Only a member row still `active` or `pending` and no newer than
 * `at` moves, so a later join elsewhere is never undone (D661).
 */
export function markHintedMember(db: D1Database, scopeId: string, hint: { memberKey: string; action: 'cancel' | 'unlink' }, at: number): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE end_user_identities SET status = ?3, observed_at = ?4
        WHERE scope_id = ?1 AND identity_key = ?2 AND role = 'member' AND status IN ('active', 'pending') AND observed_at <= ?4`,
    )
    .bind(scopeId, hint.memberKey, hint.action === 'cancel' ? 'cancelled' : 'unlinked', at);
}

/** Runs one directory batch; a failure is logged with its code and never thrown (the directory is best effort). */
export async function writeDirectory(env: Env, stmts: D1PreparedStatement[], at: { requestId: string; endpoint: string; appId?: string }): Promise<boolean> {
  if (stmts.length === 0) return true;
  try {
    await env.DB.batch(stmts);
    return true;
  } catch (e) {
    const code = /no such table/u.test(String(e)) ? 'no_table' : 'internal';
    log({ event: 'directory_write_failed', requestId: at.requestId, endpoint: at.endpoint, appId: at.appId, code }, 'error');
    return false;
  }
}

/**
 * Logs, at most once per isolate per 10 minutes, that the directory can't be written: `no_user_id_key` (USER_ID_KEY
 * missing or malformed), `no_sub_key` or `bad_sub_key` (IDENTITY_SUB_KEY).
 */
let lastUnavailableLog = 0;
export function noteDirectoryUnavailable(at: { requestId: string; endpoint: string; appId?: string }, code: DirectoryKeyProblem, now = Date.now()): void {
  if (now - lastUnavailableLog < 10 * 60_000) return;
  lastUnavailableLog = now;
  log({ event: 'directory_unavailable', requestId: at.requestId, endpoint: at.endpoint, appId: at.appId, code }, 'warn');
}
