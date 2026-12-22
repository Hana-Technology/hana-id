// Off-chain app config in D1: publishable keys (app_keys), origins, plans, scopes, suspension, session markers. The two login-path
// reads (docs/batch-c-spec.md §Hot DB "Login-path reads"): the app behind an unrevoked key, then its origins in force.

export type Environment = 'test' | 'live';

export interface App {
  id: string;
  name: string;
  scope_id: string;
  /** The app's org (`org_legacy` until Hana assigns the scope). */
  org_id: string;
  /** The key the request named (an unrevoked `app_keys` row): never `apps.publishable_key`. */
  publishable_key: string;
  /** The legacy status column, kept equal to `suspended_by != 0` by a trigger; the gate reads both (appSuspended). */
  status: 'active' | 'suspended' | string;
  /** Suspension bitmask: hana = 1, org = 2, partner = 4. Active iff 0. */
  suspended_by: number;
  plan: string;
  per_minute: number;
  per_day: number;
  per_ip_minute: number;
  /** The scope's Google client GET /v1/app hands out, when set (a scope may also hold iOS/Android clients). */
  google_web_client_id: string | null;
  logo_key: string | null;
  /** The ways to sign in the app offers (login-methods.ts reads the column); here for the refusal of a Google token. */
  login_methods: string;
  /** The scope's environment (`scopes.environment`): loopback origins and dev-env partner calls only for `test`. */
  environment: Environment;
  /** When the scope saw its first successful login, or null (no user has a key in it yet). */
  first_session_at: number | null;
  /** When this app saw its first successful login, or null (Hana Home doesn't list it to strangers, D462). */
  first_login_at: number | null;
  /**
   * Migration 0030 (D919): which User ID the app gives its users, fixed at creation. 'scope': the person's scope-level
   * User ID (every app made before per-app IDs, and every app on a scope not marked as shared); 'app': its own
   * (core identity.ts `appSub`). Anything else is refused where it is read (core `subForApp` throws), never guessed.
   */
  user_ids: 'scope' | 'app' | (string & {});
  /**
   * The key's prefix names the other environment than its scope. The 0006 triggers refuse such a row, so this is a
   * second check only: the gate refuses it (403 scope_conflict) so a test key's dev-env privileges never reach a live
   * scope even after a direct D1 write.
   */
  scope_conflict: boolean;
  /** The origins in force now (`active_from <= now`; NULL, not yet announced, never matches). */
  origins: string[];
  /**
   * D934 (migration 0035): those of `origins` the app may use only inside a frame: the vault takes one as its parent
   * only when the top-level page is another of the app's origins that isn't frame-only (packages/web vault.ts
   * `frameRule`), and a partner page on one never calls the dev-env session endpoints (origins.ts `checkCaller`).
   */
  frameOnlyOrigins: string[];
}

/**
 * The hot-DB migration this build needs: 0006's reads (keys in app_keys, origins in force by active_from, the
 * suspension bits) and 0009's session markers it writes (batch C4). Reported by GET /v1/health; the admin CLI needs
 * ≥ 6 before it writes a guarded proposal and ≥ 9 before it announces one (the waiver reads the markers).
 */
export const HOT_DB_SCHEMA = 9;

export const PUBLISHABLE_KEY_RE = /^pk_(test|live)_[1-9A-HJ-NP-Za-km-z]{16,64}$/u;

// Origin rules live in origins.ts (dev envs, Hana pages); re-exported for callers that only need these.
export { LOCALHOST_WILDCARD, originAllowed } from './origins.ts';

/** Whether the gate refuses the app as suspended: any suspension bit, or the legacy status column. */
export const appSuspended = (app: Pick<App, 'suspended_by' | 'status'>): boolean => app.suspended_by !== 0 || app.status !== 'active';

/** An app's row without its origins (`appRowByKey`). */
export type AppRow = Omit<App, 'origins' | 'frameOnlyOrigins' | 'scope_conflict'>;

/** The key and its app, and every condition on them: an unrevoked key (`?1`; `?2` is `now`, the rotation grace) of an app not deleted. */
const KEY_AND_APP = 'FROM app_keys k JOIN apps a ON a.id = k.app_id';
const KEY_IN_FORCE = 'k.key = ?1 AND (k.revoked_at IS NULL OR k.revoked_at > ?2) AND a.deleted_at IS NULL';

/** The app's row behind an unrevoked key: the key and its app, with the app's scope and plan rows (which carry no condition). */
const APP_BY_KEY = `${KEY_AND_APP} JOIN scopes s ON s.scope_id = a.scope_id JOIN plans p ON p.id = a.plan
        WHERE ${KEY_IN_FORCE}`;

/** `getAppByKey`'s first statement (`appRowByKey`). */
const APP_ROW_SQL = `SELECT a.id, a.name, a.scope_id, a.org_id, a.plan, a.suspended_by, a.status, a.logo_key, a.google_web_client_id, a.login_methods,
              k.key AS publishable_key, s.environment, s.first_session_at, a.first_login_at, a.user_ids, p.per_minute, p.per_day, p.per_ip_minute
         ${APP_BY_KEY}`;

/** `getAppByKey`'s second statement as `appWithOrigins` sends it: the origins of an app whose row is already read. */
const ORIGINS_BY_ID_SQL = 'SELECT origin, frame_only FROM app_origins WHERE app_id = ?1 AND active_from <= ?2';

/**
 * The same second statement for the batch, where the app's id is not known yet: the app is found by the key, through
 * the first statement's key and app tables and every one of its conditions (the same text, the same bound key and
 * `now`), without its scope and plan rows: 2 D1 rows read where the four tables were 4 (D1 bills rows read). A key is
 * one `app_keys` row (`key` is UNIQUE; the primary key is `id`), so the subquery is one id or none; none compares as
 * NULL and matches nothing.
 *
 * What the two tables left out decide: nothing but whether the first statement has a row at all. They are inner
 * joins with no condition of their own, so they only drop the row when the app's scope or plan row is missing, which
 * the schema refuses (`apps.plan` is a foreign key to `plans`; triggers refuse an app whose scope has no row, a scope
 * renamed, and a scope with apps deleted). If a database edited by hand had such an app, this statement would answer
 * its origins while the first answers no row: `getAppByKey` then discards them (null, as before). So for a key
 * without a row, origins are never used; they can leave D1 for the Worker's memory only in that state.
 */
const ORIGINS_BY_KEY_SQL = `SELECT origin, frame_only FROM app_origins WHERE app_id = (SELECT a.id ${KEY_AND_APP} WHERE ${KEY_IN_FORCE}) AND active_from <= ?2`;

type OriginRow = { origin: string; frame_only: number };

/** A row and its origins in force as an `App`, with the scope-conflict flag. */
function appOf(row: AppRow, origins: readonly OriginRow[]): App {
  const keyEnvironment = row.publishable_key.startsWith('pk_live_') ? 'live' : 'test';
  // Anything but exactly 0 reads as frame-only (fail closed: the stricter rule).
  const frameOnlyOrigins = origins.filter((r) => r.frame_only !== 0).map((r) => r.origin);
  return { ...row, scope_conflict: keyEnvironment !== row.environment, origins: origins.map((r) => r.origin), frameOnlyOrigins };
}

/**
 * The app behind an unrevoked publishable key (`revoked_at` NULL or still in the future: the rotation grace), with its
 * origins in force at `now`. Null for an unknown, revoked or deleted app's key: the gate answers 401 unknown_app.
 *
 * One round trip to D1 (2026-12-09, D982's dated line): the two statements, the app's row and its origins, go as one
 * batch. They were sent one after the other (`appRowByKey`, then `appWithOrigins`), the second only for a key that
 * had a row. What is answered is the same: the first statement is unchanged; the second finds the app by the key
 * through the first one's own conditions on the key and the app (see `ORIGINS_BY_KEY_SQL`), so for a key with a row
 * it answers exactly that app's origins in force at `now`, and without a row the origins are not used, whatever the
 * second statement answered (nothing, in any database the schema allows). A batch is one transaction, so the row and the origins are
 * of one moment (before, the origins could be a moment newer than the row).
 *
 * A batch that fails throws, as either statement's failure did, and nothing is tried again: every gate answers it
 * `503 config_unavailable`. One answer differs from the two statements' (accepted, D982's dated line, after PR 285's
 * review): a key without a row while the origins statement cannot run threw nothing before (the second statement was
 * not sent: null, 401) and throws now (503). That needs a database behind this code's schema, which the deploy
 * refuses and which is already 503 for every key that has a row.
 */
export async function getAppByKey(db: D1Database, publishableKey: string, now = Date.now()): Promise<App | null> {
  const [app, origins] = (await db.batch([db.prepare(APP_ROW_SQL).bind(publishableKey, now), db.prepare(ORIGINS_BY_KEY_SQL).bind(publishableKey, now)])) as [D1Result<AppRow>, D1Result<OriginRow>];
  // As `.first()`: the first row, or null.
  const row = app.results[0] ?? null;
  // No row, no app: the origins statement's answer is dropped here, never used (see `ORIGINS_BY_KEY_SQL`).
  return row ? appOf(row, origins.results) : null;
}

/** `getAppByKey`'s first statement: the app's row behind an unrevoked key, without its origins; null as `getAppByKey`. */
export async function appRowByKey(db: D1Database, publishableKey: string, now = Date.now()): Promise<AppRow | null> {
  return db.prepare(APP_ROW_SQL).bind(publishableKey, now).first<AppRow>();
}

/** `getAppByKey`'s second statement: `row`'s origins in force at `now` (the same `now` as its row's read), and the scope-conflict flag. */
export async function appWithOrigins(db: D1Database, row: AppRow, now: number): Promise<App> {
  const { results } = await db.prepare(ORIGINS_BY_ID_SQL).bind(row.id, now).all<OriginRow>();
  return appOf(row, results);
}

/**
 * Records the scope's first session attempt: called when a session-pool relay (`/v1/sessions`, `/v1/login`,
 * `/v1/derive`, `/v1/sessions/revoke`) is about to be sent, on a scope with no `first_session_at` yet, and run beside
 * the relay. At the attempt, not the success, so a relay whose answer is lost (a timeout, a 5xx after the transaction
 * landed) still ends the `no_session` waiver (fail closed). Set once; a failure is only logged (the next attempt
 * retries, and the waiver also needs no session marker, vault share or identity row in the scope). The promise never
 * rejects; null when there is nothing to write.
 */
export function startFirstSession(db: D1Database, app: Pick<App, 'scope_id' | 'first_session_at'>, onError: () => void, now = Date.now()): Promise<void> | null {
  if (app.first_session_at !== null) return null;
  return db
    .prepare('UPDATE scopes SET first_session_at = ?1 WHERE scope_id = ?2 AND first_session_at IS NULL')
    .bind(now, app.scope_id)
    .run()
    .then(
      () => undefined,
      () => onError(),
    );
}

/**
 * Records the app's first successful login (D462): only while the gate read it as null, so every later login sends no
 * statement at all, and conditional, so a race changes nothing. A failure is only logged; the next login retries. The
 * promise never rejects, even if the statement can't be built; null when there is nothing to write.
 */
export function markFirstLogin(db: D1Database, app: Pick<App, 'id' | 'first_login_at'>, onError: () => void, now = Date.now()): Promise<void> | null {
  if (app.first_login_at !== null) return null;
  return Promise.resolve()
    .then(() => db.prepare('UPDATE apps SET first_login_at = ?1 WHERE id = ?2 AND first_login_at IS NULL').bind(now, app.id).run())
    .then(
      () => undefined,
      () => onError(),
    );
}

/**
 * The app's session marker (migration 0009 `session_markers`): a second, independent sign that a user may hold a key
 * in the scope, written once the relay of a first session attempt settled (whatever its outcome), so a lost
 * `first_session_at` write still leaves one. The `no_session` waiver (scripts/lib/admin-sql.ts; AdminRpc's from C5)
 * reads it in place of the legacy D1 `usage` counters, which the API no longer writes (batch C4). Set once; a failure
 * is only logged. Never rejects.
 */
export function markSession(db: D1Database, appId: string, onError: () => void, now = Date.now()): Promise<void> {
  return db
    .prepare('INSERT INTO session_markers (app_id, first_at) VALUES (?1, ?2) ON CONFLICT (app_id) DO NOTHING')
    .bind(appId, now)
    .run()
    .then(
      () => undefined,
      () => onError(),
    );
}

/** The UTC day of `now`, `YYYY-MM-DD` (the identity token's per-app counts). */
export const usageDay = (now: number): string => new Date(now).toISOString().slice(0, 10);
