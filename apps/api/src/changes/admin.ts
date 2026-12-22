// AdminRpc's own writes and reads (docs/batch-c-spec.md "Apps, scopes and client mode", "Notice and cancel", "RPC
// interfaces"): creating an app, assigning a legacy scope to an org, the security contacts (hot DB, Hana staff only,
// never ConsoleRpc), and the feeds the admin Worker reads (scopes, the change ledger, security events, the relayer
// pools' public keys).
import { KeyPair } from '@near-js/crypto';
import { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS, type Environment, LEGACY_ORG_ID, SHARED_SCOPE_POLICY_IN_THE_WAY, SHARED_SCOPE_TEST_ONLY, newAppSignIn, newId, newPublishableKey, scopeLoginMethods, scopeLoginMethodsSql } from '@hana-id/console-core';
import type { Env } from '../env.ts';
import { POOLS, type Pool, parseRelayerKeys, poolsSharingAKey } from '../relayer-config.ts';
import { getApp } from './apps.ts';
import { type Writer, actorId, commitOn, committed, refuse, refuseReplay, replayRow, runWrite, expectReplay } from './cas.ts';
import { requireOwnersInOrg } from './chain.ts';
import type { HotDb } from './db.ts';
import { checkOriginRules, normaliseAll, requireChangeConfig, staffWaits } from './origins.ts';
import { appName } from './settings.ts';
import { sessionTtlMaxMs } from '../vault/settings.ts';
import { addGoogleOn } from '../login-methods.ts';
import { type Q, q, raw } from './sql.ts';
import { APP_CHANGE_COLUMNS, type AppChangeRow, type SecurityEventRow, appChangeView, scopeView, securityEventView } from './views.ts';

const DEFAULT_PLAN = 'free';

interface ScopeRead {
  replay: string | null;
  contacts: number;
  scope_id: string | null;
  org_id: string | null;
  environment: Environment | null;
  assigned_at: number | null;
  app_user_ids: number | null;
  /** The `login_methods` of the scope's apps (not deleted), a JSON array. */
  sign_in: string;
}

const readScope = (db: HotDb, w: Writer, scopeId: string, orgId: string) =>
  db.first<ScopeRead>(
    q`SELECT ${replayRow(w.requestId)} AS replay, (SELECT COUNT(*) FROM org_security_contacts WHERE org_id = ${orgId}) AS contacts,
             s.scope_id, s.org_id, s.environment, s.assigned_at, s.app_user_ids, ${raw(scopeLoginMethodsSql('s.scope_id'))} AS sign_in
        FROM (SELECT 1) LEFT JOIN scopes s ON s.scope_id = ${scopeId}`,
  );

/**
 * AdminRpc.createApp: refuses `no_security_contact`; reads the scope on chain uncached and refuses `scope_conflict` unless
 * every `Owner::Oidc` is an owner of the org; writes the scope row (or refuses another org or environment for an
 * existing one), the app with its first key (`apps.publishable_key` = that key, the legacy column), and the origins as
 * staff proposals. The `no_session` waiver candidate is recorded only on the origins of a scope row this call creates
 * (granted or not when the notice is acked, lifecycle.ts). On an existing scope, initial origins wait for
 * `appChangeDelayMs` after its last assignment like every staff proposal (D206).
 *
 * `appUserIds` (D915 after PR 145's review): the scope this call creates is marked as shared in the same batch (its
 * row inserted with the mark, and a `scope.app_user_ids` ledger row beside `app.created`), so a network's scope can be
 * marked before its first partner app. A test scope only (`env_mismatch`); on an existing scope it must already be
 * marked (`conflict`: mark it with setScopeAppUserIds, which checks its apps' policies).
 *
 * The app's ways to sign in are worked out, never asked for (console-core `newAppSignIn`): those of the scope's other
 * apps, and for a scope's first app what the scope takes on chain. So an app on a scope registered email only offers
 * email alone from its first minute.
 */
export async function createApp(
  db: HotDb,
  env: Env,
  w: Writer,
  i: { orgId: string; scopeId: string; environment: Environment; name: string; origins: readonly string[]; orgOwnerSubs: readonly string[]; appUserIds?: boolean },
) {
  expectReplay(w, ['app.created']);
  const config = requireChangeConfig(env);
  const name = appName(i.name);
  const origins = normaliseAll(i.origins);
  checkOriginRules(env, i.environment, origins);
  const s = await readScope(db, w, i.scopeId, i.orgId);
  refuseReplay(s?.replay, w);
  if (!s || s.contacts === 0) refuse('no_security_contact', 'The org has no security contact: set them first');
  const createScope = s!.scope_id === null;
  if (!createScope) {
    if (s!.org_id !== i.orgId) refuse('scope_conflict', 'The scope belongs to another org');
    if (s!.environment !== i.environment) refuse('env_mismatch', `The scope is a ${s!.environment} scope`);
    if (origins.length && s!.assigned_at! > w.now - config.delayMs) refuse('conflict', 'The scope was assigned to this org less than appChangeDelayMs ago: staff proposals wait for it');
  }
  const mark = i.appUserIds === true;
  if (mark && i.environment !== 'test') refuse('env_mismatch', SHARED_SCOPE_TEST_ONLY);
  if (mark && !createScope && s!.app_user_ids !== 1) refuse('conflict', 'The scope exists and isn’t marked as shared: mark it from one of its apps first (that checks their auto-approve policies)');
  const onChain = await requireOwnersInOrg(env, i.scopeId, i.orgOwnerSubs);
  const signIn = newAppSignIn({ others: scopeLoginMethods(s!.sign_in), scopeId: i.scopeId, scope: onChain });
  const methods = signIn.ok ? signIn.methods : refuse('conflict', signIn.problem);

  const appId = newId('app');
  const keyId = newId('key');
  const publishableKey = newPublishableKey(i.environment);
  // D931: a scope this call marks as shared gives its first origins no waiver: they wait for a second person (four eyes).
  const waiver = createScope && !mark ? 'no_session' : null;
  const changes = origins.map((origin) => ({ changeId: newId('guardedChange'), origin }));
  const scopeHolds: Q = createScope
    ? q`NOT EXISTS (SELECT 1 FROM scopes WHERE scope_id = ${i.scopeId})`
    : // The mark as read, too (D919): the ledger row records the app's User ID mode, so a mark set between the read and
      // the batch commits nothing (`version_conflict`) rather than a row that says the other mode.
      q`EXISTS (SELECT 1 FROM scopes WHERE scope_id = ${i.scopeId} AND org_id = ${i.orgId} AND environment = ${i.environment} AND assigned_at = ${s!.assigned_at} AND app_user_ids = ${s!.app_user_ids})`;
  // D919: the mode the app's insert below gets from the mark the predicate holds.
  const userIds = (createScope ? mark : s!.app_user_ids === 1) ? 'app' : 'scope';
  const when = committed(w.requestId);
  const list = JSON.stringify(changes);
  const stmts: Q[] = [
    commitOn(
      w,
      { kind: 'app.created', detail: { name, plan: DEFAULT_PLAN, environment: i.environment, keyId, scopeCreated: createScope, waiver, origins: changes, userIds, ...(mark ? { appUserIds: true } : {}), ...(methods === 'google' ? {} : { loginMethods: methods }) } },
      { orgId: i.orgId, appId, scopeId: i.scopeId },
      // The scope's other apps still offer what this one was given.
      q`${scopeHolds} AND EXISTS (SELECT 1 FROM org_security_contacts WHERE org_id = ${i.orgId})
        AND (SELECT json_group_array(login_methods) FROM (SELECT login_methods FROM apps WHERE scope_id = ${i.scopeId} AND deleted_at IS NULL ORDER BY id)) = ${s!.sign_in}`,
    ),
  ];
  if (createScope) {
    stmts.push(
      q`INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) SELECT ${i.scopeId}, ${i.orgId}, ${i.environment}, NULL, ${w.now}, ${w.now}, ${mark ? 1 : 0} WHERE ${when}`,
      // A scope made while the check before a new wallet decides has every wallet known to it, from the first (one-wallet.ts).
      q`INSERT INTO one_wallet_scopes (scope_id, at, how) SELECT ${i.scopeId}, ${w.now}, 'created' FROM one_wallet WHERE id = 1 AND state = 'on' AND ${when}`,
    );
    // The mark's own ledger row (drift reads it, and retention keeps it), under a request id derived from this one.
    if (mark) {
      stmts.push(
        q`INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, actor_sub, request_id)
          SELECT ${w.now}, ${i.orgId}, NULL, ${i.scopeId}, 'scope.app_user_ids', ${JSON.stringify({ appUserIds: 1, apps: [appId], atCreate: true })}, ${w.actor.kind}, ${actorId(w.actor)}, NULL, ${`${w.requestId}:mark`} WHERE ${when}`,
      );
    }
  }
  stmts.push(
    // D919 (migration 0030): the app's User ID mode from the scope's mark as the batch sees it (`INSERT … SELECT`, after
    // the scope's own insert above when it is new), so a mark set between the plan read and this batch is never missed:
    // 'app' on a marked scope, 'scope' otherwise; any other mark matches neither, the NOT NULL column refuses the row
    // and 0030's trigger refuses a mode that contradicts the mark (fail closed).
    // D967: the session limits are named here (DEFAULT_SESSION_TTL_MS, DEFAULT_IDLE_TTL_MS), never left to the columns'
    // DEFAULTs (migration 0003's 12 h and 2 h).
    q`INSERT INTO apps (id, name, scope_id, org_id, publishable_key, status, plan, created_at, origins_version, session_ttl_ms, idle_ttl_ms, login_methods, user_ids)
      SELECT ${appId}, ${name}, ${i.scopeId}, ${i.orgId}, ${publishableKey}, 'active', ${DEFAULT_PLAN}, ${w.now}, ${changes.length ? 1 : 0}, ${DEFAULT_SESSION_TTL_MS}, ${DEFAULT_IDLE_TTL_MS}, ${methods},
             (SELECT CASE s.app_user_ids WHEN 1 THEN 'app' WHEN 0 THEN 'scope' END FROM scopes s WHERE s.scope_id = ${i.scopeId})
       WHERE ${when}`,
    q`INSERT INTO app_keys (id, app_id, key, created_by, created_at) SELECT ${keyId}, ${appId}, ${publishableKey}, ${actorId(w.actor)}, ${w.now} WHERE ${when}`,
  );
  if (changes.length) {
    stmts.push(
      // D931: on a shared wallet the initial origins are staff proposals under four eyes (their waits first).
      staffWaits(env, w, appId, list, 'changeId', config.delayMs),
      q`INSERT INTO guarded_changes (id, app_id, kind, origin, status, proposed_by_kind, proposed_by, proposed_at, waiver, request_id)
        SELECT json_extract(value, '$.changeId'), ${appId}, 'origin_add', json_extract(value, '$.origin'), 'pending', 'hana', ${actorId(w.actor)}, ${w.now}, ${waiver}, ${w.requestId}
          FROM json_each(${list}) WHERE ${when}`,
      q`INSERT INTO app_origins (app_id, origin, active_from, change_id)
        SELECT ${appId}, json_extract(value, '$.origin'), NULL, json_extract(value, '$.changeId') FROM json_each(${list}) WHERE ${when}`,
    );
  }
  await runWrite(db, w, stmts);
  return { app: await getApp(db, appId, i.orgId, w.now, env.FILES_ORIGIN, { sessionTtlMaxMs: sessionTtlMaxMs(env), canAddGoogle: addGoogleOn(env) }), publishableKey, createdScope: createScope };
}

/**
 * AdminRpc.assignScopeOrg: only while the scope is in `org_legacy` (staff can't move a scope out of a real org); the same
 * owner check as createApp; every app of the scope moves in the same statement (the scopes_org_update trigger), and
 * `assigned_at` restarts the staff-proposal wait.
 */
export async function assignScopeOrg(db: HotDb, env: Env, w: Writer, i: { scopeId: string; orgId: string; orgOwnerSubs: readonly string[] }) {
  expectReplay(w, ['scope.assigned'], null);
  if (i.orgId === LEGACY_ORG_ID) refuse('bad_request', `A scope can't be assigned to ${LEGACY_ORG_ID}`);
  const s = await readScope(db, w, i.scopeId, i.orgId);
  refuseReplay(s?.replay, w);
  if (!s || s.scope_id === null) return refuse('not_found', 'No such scope');
  if (s.org_id !== LEGACY_ORG_ID) refuse('scope_conflict', 'The scope already belongs to an org');
  await requireOwnersInOrg(env, i.scopeId, i.orgOwnerSubs);
  const results = await runWrite(db, w, [
    commitOn(
      w,
      { kind: 'scope.assigned', detail: q`json_object('from', ${LEGACY_ORG_ID}, 'to', ${i.orgId}, 'apps', (SELECT COUNT(*) FROM apps WHERE scope_id = ${i.scopeId}))` },
      { orgId: i.orgId, scopeId: i.scopeId },
      q`EXISTS (SELECT 1 FROM scopes WHERE scope_id = ${i.scopeId} AND org_id = ${LEGACY_ORG_ID})`,
    ),
    q`UPDATE scopes SET org_id = ${i.orgId}, assigned_at = ${w.now} WHERE scope_id = ${i.scopeId} AND org_id = ${LEGACY_ORG_ID} AND ${committed(w.requestId)}`,
    q`SELECT COUNT(*) AS n FROM apps WHERE scope_id = ${i.scopeId}`,
  ]);
  return { apps: (results[2]!.results[0] as { n: number }).n };
}

/** An app of scope `s` (not deleted) with an auto-approve policy in force, waiting in its columns, or proposed. */
/**
 * D931 (after PR 159's review, L1): an app of the scope has a staff web address not working yet (pending and not in
 * force: one waiting for its email, or for its time, a `no_session` waiver candidate among them). Marking the scope then
 * would leave it on the plain path (no four eyes, no 24 h), so the mark waits until it is cancelled or working.
 */
export const SCOPE_HAS_WAITING_STAFF_ORIGIN = (scopeId: string, now: number): Q =>
  q`EXISTS (SELECT 1 FROM guarded_changes g JOIN apps a ON a.id = g.app_id WHERE a.scope_id = ${scopeId} AND a.deleted_at IS NULL
              AND g.kind = 'origin_add' AND g.proposed_by_kind = 'hana' AND g.status = 'pending' AND (g.active_from IS NULL OR g.active_from > ${now}))`;

/** In words: why the scope can't be marked yet. */
export const SHARED_SCOPE_STAFF_ORIGIN_WAITING =
  'An app of this scope has web addresses Journear staff added that aren’t working yet: cancel them, or wait until they work, then mark the scope as shared';

const SCOPE_HAS_POLICY = (scopeId: string): Q =>
  q`EXISTS (SELECT 1 FROM apps a WHERE a.scope_id = ${scopeId} AND a.deleted_at IS NULL
              AND (a.auto_approve_policy IS NOT NULL OR a.auto_approve_pending IS NOT NULL
                   OR EXISTS (SELECT 1 FROM guarded_changes g WHERE g.app_id = a.id AND g.kind = 'policy_set' AND g.status IN ('pending', 'active'))))`;

/**
 * AdminRpc.setScopeAppUserIds (D915; docs/partner-platform-spec.md P0, B3): Journear staff mark the org's scope as shared
 * by several partners' apps (`scopes.app_user_ids` = 1). One way: there is no "off", and a scope already marked answers
 * `{changed: false}` with nothing written. Refused (`conflict`) while any app of the scope has an auto-approve policy in
 * force, waiting or proposed, in the plan read and again in the commit predicate (migration 0026's trigger is the
 * backstop). Another org's scope, or none, is `not_found`; a live scope `env_mismatch` (D915 after PR 145's review: a
 * live shared scope needs its own review first; a trigger refuses it too). The ledger row `scope.app_user_ids` lists
 * the scope's apps.
 */
export async function setScopeAppUserIds(db: HotDb, w: Writer, i: { scopeId: string; orgId: string }): Promise<{ changed: boolean }> {
  expectReplay(w, ['scope.app_user_ids'], null);
  const r = await db.first<{ replay: string | null; org_id: string | null; environment: Environment | null; app_user_ids: number | null; has_policy: number; staff_waiting: number }>(
    q`SELECT ${replayRow(w.requestId)} AS replay, s.org_id, s.environment, s.app_user_ids, ${SCOPE_HAS_POLICY(i.scopeId)} AS has_policy,
             ${SCOPE_HAS_WAITING_STAFF_ORIGIN(i.scopeId, w.now)} AS staff_waiting
        FROM (SELECT 1) LEFT JOIN scopes s ON s.scope_id = ${i.scopeId}`,
  );
  refuseReplay(r?.replay, w);
  if (!r || r.org_id !== i.orgId) return refuse('not_found', 'No such scope in this organisation');
  if (r.app_user_ids === 1) return { changed: false };
  if (r.environment !== 'test') refuse('env_mismatch', SHARED_SCOPE_TEST_ONLY);
  if (r.has_policy) refuse('conflict', SHARED_SCOPE_POLICY_IN_THE_WAY);
  if (r.staff_waiting) refuse('conflict', SHARED_SCOPE_STAFF_ORIGIN_WAITING);
  await runWrite(db, w, [
    commitOn(
      w,
      {
        kind: 'scope.app_user_ids',
        detail: q`json_object('appUserIds', 1, 'apps', (SELECT json_group_array(id) FROM (SELECT id FROM apps WHERE scope_id = ${i.scopeId} AND deleted_at IS NULL ORDER BY created_at, id)))`,
      },
      { orgId: i.orgId, scopeId: i.scopeId },
      q`EXISTS (SELECT 1 FROM scopes WHERE scope_id = ${i.scopeId} AND org_id = ${i.orgId} AND environment = 'test' AND app_user_ids = 0) AND NOT ${SCOPE_HAS_POLICY(i.scopeId)}
        AND NOT ${SCOPE_HAS_WAITING_STAFF_ORIGIN(i.scopeId, w.now)}`,
    ),
    q`UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ${i.scopeId} AND org_id = ${i.orgId} AND ${committed(w.requestId)}`,
  ]);
  return { changed: true };
}

// ---- security contacts ----

export async function getSecurityContacts(db: HotDb, orgId: string): Promise<string[]> {
  return (await db.all<{ email: string }>(q`SELECT email FROM org_security_contacts WHERE org_id = ${orgId} ORDER BY email`)).map((r) => r.email);
}

/**
 * AdminRpc.setSecurityContacts: replaces the org's contacts (1–10, lowercased) as one CAS write on the set as read;
 * `app_changes org.security_contacts` lists the old and the new set (the admin feed emails both).
 */
export async function setSecurityContacts(db: HotDb, w: Writer, i: { orgId: string; emails: readonly string[] }) {
  expectReplay(w, ['org.security_contacts'], null);
  const emails = [...new Set(i.emails)].sort();
  const r = await db.first<{ replay: string | null; current: string }>(
    q`SELECT ${replayRow(w.requestId)} AS replay, (SELECT json_group_array(email) FROM (SELECT email FROM org_security_contacts WHERE org_id = ${i.orgId} ORDER BY email)) AS current`,
  );
  refuseReplay(r?.replay, w);
  const old = JSON.parse(r?.current ?? '[]') as string[];
  if (JSON.stringify(old) === JSON.stringify(emails)) return { emails };
  const list = JSON.stringify(emails);
  await runWrite(db, w, [
    commitOn(
      w,
      { kind: 'org.security_contacts', detail: { old, new: emails } },
      { orgId: i.orgId },
      q`(SELECT json_group_array(email) FROM (SELECT email FROM org_security_contacts WHERE org_id = ${i.orgId} ORDER BY email)) = ${JSON.stringify(old)}`,
    ),
    q`DELETE FROM org_security_contacts WHERE org_id = ${i.orgId} AND ${committed(w.requestId)}`,
    q`INSERT INTO org_security_contacts (org_id, email, added_by, added_at) SELECT ${i.orgId}, value, ${actorId(w.actor)}, ${w.now} FROM json_each(${list}) WHERE ${committed(w.requestId)}`,
  ]);
  return { emails };
}

// ---- feeds ----

export async function listScopes(db: HotDb, cursor: string | undefined, limit: number) {
  const after = cursor === undefined ? raw('1') : q`scope_id > ${cursor}`;
  const rows = await db.all<{ scope_id: string; org_id: string; environment: Environment; assigned_at: number }>(
    q`SELECT scope_id, org_id, environment, assigned_at FROM scopes WHERE ${after} ORDER BY scope_id LIMIT ${limit + 1}`,
  );
  const page = rows.slice(0, limit).map(scopeView);
  return rows.length > limit ? { scopes: page, next: page[page.length - 1]!.scopeId } : { scopes: page };
}

export async function changesSince(db: HotDb, seq: number, limit: number) {
  const rows = await db.all<AppChangeRow>(q`SELECT ${raw(APP_CHANGE_COLUMNS)} FROM app_changes WHERE seq > ${seq} ORDER BY seq LIMIT ${limit}`);
  return rows.map(appChangeView);
}

export async function securityEvents(db: HotDb, unnotifiedOnly: boolean, limit: number) {
  const rows = await db.all<SecurityEventRow>(
    q`SELECT id, detected_at, kind, org_id, app_id, scope_id, detail_json, notified_at FROM security_events
       WHERE ${unnotifiedOnly ? raw('notified_at IS NULL') : raw('1')} ORDER BY detected_at, id LIMIT ${limit}`,
  );
  return rows.map(securityEventView);
}

/** Marks events emailed (once: an event already marked keeps its first time). Not an app change: no ledger row. */
export async function markSecurityEventNotified(db: HotDb, ids: readonly string[], now: number): Promise<void> {
  await db.batch([q`UPDATE security_events SET notified_at = ${now} WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) AND notified_at IS NULL`]);
}

/** What `AdminRpc.relayerKeys` answers: the pools' public keys (never a secret) and what the admin needs to judge them. */
export interface RelayerPoolsView {
  keys: { pool: Pool; publicKey: string }[];
  /** Whether this API writes usage events (`USAGE_DB` bound). Off: the ledger can't explain any key's nonce. */
  capture: boolean;
  /** Pools whose secret doesn't parse, or that share a key with another pool: none of their keys is listed. */
  unreadablePools: Pool[];
}

const POOL_ENV = { session: 'RELAYER_KEYS', owner: 'OWNER_RELAYER_KEYS', home: 'HOME_RELAYER_KEYS' } as const;

/**
 * Every relayer pool's public keys, for the admin Worker's nonce check, settlement and status page; the Home pool's are
 * here too (readiness 7.4a), so a Home key spending outside the API is seen. Each pool is read on its own: a secret that
 * doesn't parse, or a pool sharing a key with another, loses only its own keys, so one bad secret can't stop the check
 * and settlement for the other pools.
 */
export function relayerPools(env: Env): RelayerPoolsView {
  const pub = (secret: string) => KeyPair.fromString(secret as `ed25519:${string}`).getPublicKey().toString();
  const sharing = poolsSharingAKey(env);
  const keys: RelayerPoolsView['keys'] = [];
  const unreadablePools: Pool[] = [];
  for (const pool of POOLS) {
    if (sharing.includes(pool)) {
      unreadablePools.push(pool);
      continue;
    }
    try {
      keys.push(...parseRelayerKeys(env[POOL_ENV[pool]], POOL_ENV[pool]).map((k) => ({ pool, publicKey: pub(k) })));
    } catch {
      unreadablePools.push(pool);
    }
  }
  return { keys, capture: env.USAGE_DB !== undefined, unreadablePools };
}

/** The pools' public keys alone (see `relayerPools`). */
export const relayerKeys = (env: Env): RelayerPoolsView['keys'] => relayerPools(env).keys;
