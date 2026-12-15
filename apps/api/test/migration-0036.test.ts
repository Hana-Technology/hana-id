// Migration 0036 (D967): data only. Applied to a database holding apps on every kind of limits (the old defaults, limits
// someone chose, the new values already, one of the two in a 'none'-mode app, a deleted app) and live shares made under the old limits:
// every app that isn't deleted ends on 23 h 50 min for both limits and nothing else of its row changes (its
// `settings_version` included); an app already there and a deleted app are untouched; no schema object changes; no row
// of any other table changes (the ledger takes no row: no migration writes it, scripts/test/ledger-check.test.ts; live
// shares keep their ends). Then what a share made under the old limits does at its
// next unlock or touch (shares.ts advanceShare): its absolute end stays, and its idle limit slides by the new value,
// up to that end. Times are relative to the test's own clock.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { DEFAULT_IDLE_TTL_MS, DEFAULT_SESSION_TTL_MS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { advanceShare } from '../src/vault/shares.ts';

const db = env.FRESH_DB;
const FILE = '0036_longer_stay_unlocked.sql';
const HOUR = 3_600_000;
const MIN = 60_000;
const NEW = 23 * HOUR + 50 * MIN;
const NOW = Date.now();
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run();
const rowsOf = async (t: string) => (await db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).results;
const app = (id: string) => db.prepare('SELECT session_ttl_ms, idle_ttl_ms, settings_version FROM apps WHERE id = ?1').bind(id).first<{ session_ttl_ms: number; idle_ttl_ms: number; settings_version: number }>();
const shareId = (n: number) => new Uint8Array(16).fill(n);
const share = (n: number) => db.prepare('SELECT counter, idle_until, abs_expires_at, revoked_at FROM vault_shares WHERE share_id = ?1').bind(shareId(n)).first<{ counter: number; idle_until: number; abs_expires_at: number; revoked_at: number | null }>();

/** Tables the migration must leave exactly as they were (it writes two columns of `apps` only). */
const UNTOUCHED = ['scopes', 'app_keys', 'app_origins', 'app_changes', 'guarded_changes', 'security_events', 'vault_shares', 'org_security_contacts'];
/** An app's row without the two limits. */
const rest = async (id: string) => {
  const { session_ttl_ms: _s, idle_ttl_ms: _i, ...others } = (await db.prepare('SELECT * FROM apps WHERE id = ?1').bind(id).first<Record<string, unknown>>())!;
  return others;
};
const CHANGED = ['app_old', 'app_chosen', 'app_half'];
/** A share made an hour ago under the old defaults (12 h, 2 h), used 30 minutes ago. */
const CREATED = NOW - HOUR;
const OLD_ABS = CREATED + 12 * HOUR;
const OLD_IDLE = NOW - 30 * MIN + 2 * HOUR;

let before: Map<string, Obj>;
let beforeRows: Record<string, unknown[]>;
let beforeDeleted: unknown;
let beforeRest: Record<string, unknown>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // The last migration today: a later one is applied after it, and this file's checks hold at 0036's level.
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0), ('sl', 'org_b', 'live', 1, 1, 1, 0)");
  // The old defaults (the columns' own, by leaving them out), limits someone chose, the new values already, the new
  // session length with a short idle limit, a deleted app on the old defaults, and an app with an earlier settings write.
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids) VALUES
       ('app_old', 'Old', 'st', 'org_a', 'pk_test_Oooooooooooooooooooooo', 10, 'hana', 'scope'),
       ('app_gone', 'Gone', 'st', 'org_a', 'pk_test_Gggggggggggggggggggggg', 11, 'hana', 'scope')`,
  );
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids, session_ttl_ms, idle_ttl_ms, settings_version) VALUES
       ('app_chosen', 'Chosen', 'sl', 'org_b', 'pk_live_Cccccccccccccccccccccc', 12, 'hana', 'scope', ?1, ?2, 4),
       ('app_new', 'New', 'st', 'org_a', 'pk_test_Nnnnnnnnnnnnnnnnnnnnnn', 13, 'hana', 'scope', ?3, ?3, 2),
       ('app_half', 'Half', 'st', 'org_a', 'pk_test_Hhhhhhhhhhhhhhhhhhhhhh', 14, 'hana', 'scope', ?3, ?4, 0)`,
    2 * HOUR,
    HOUR,
    NEW,
    30 * MIN,
  );
  await run("UPDATE apps SET deleted_at = 5 WHERE id = 'app_gone'");
  // A 'none'-mode app (nothing kept across reloads) is moved like the others.
  await run("UPDATE apps SET persistence = 'none' WHERE id = 'app_half'");
  await run("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (1, 'org_b', 'app_chosen', 'sl', 'settings.changed', '{\"sessionTtlMs\":7200000}', 'member', 'usr_1', 'r_before')");
  // Live shares made under the old limits: app_old's (12 h, 2 h) and app_chosen's (2 h, 1 h).
  const insert = 'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 3, ?7, ?8, ?9)';
  await run(insert, shareId(1), 'app_old', new Uint8Array(32).fill(1), new Uint8Array(32).fill(9), 'https://partner.example', new Uint8Array(60).fill(7), CREATED, OLD_IDLE, OLD_ABS);
  await run(insert, shareId(2), 'app_chosen', new Uint8Array(32).fill(2), new Uint8Array(32).fill(9), 'https://partner.example', new Uint8Array(60).fill(7), CREATED, CREATED + HOUR + 30 * MIN, CREATED + 2 * HOUR);
  before = await schema();
  beforeRows = Object.fromEntries(await Promise.all(UNTOUCHED.map(async (t) => [t, await rowsOf(t)])));
  beforeDeleted = await db.prepare("SELECT * FROM apps WHERE id = 'app_gone'").first();
  beforeRest = Object.fromEntries(await Promise.all(CHANGED.map(async (id) => [id, await rest(id)])));
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0036_longer_stay_unlocked', () => {
  it('the values it writes are console-core’s defaults for a new app, the longest an app may choose', () => {
    expect([DEFAULT_SESSION_TTL_MS, DEFAULT_IDLE_TTL_MS]).toEqual([NEW, NEW]);
    expect(NEW).toBe(85_800_000);
    // Its statements, comments aside.
    const sql = env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries.join('\n').replace(/--[^\n]*/gu, '');
    // No other number of milliseconds is written, and nothing is created, altered or dropped.
    expect([...new Set(sql.match(/\b\d{6,}\b/gu))]).toEqual(['85800000']);
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP|DELETE|INSERT|REPLACE)\b/iu);
    expect(sql.match(/\bUPDATE\s+(\w+)/giu)).toEqual(['UPDATE apps']);
  });

  it('every app that isn’t deleted ends on 23 h 50 min for both limits, whatever it had; nothing else of its row changes (its settings version included)', async () => {
    expect(await app('app_old')).toEqual({ session_ttl_ms: NEW, idle_ttl_ms: NEW, settings_version: 0 });
    expect(await app('app_chosen')).toEqual({ session_ttl_ms: NEW, idle_ttl_ms: NEW, settings_version: 4 });
    expect(await app('app_half')).toEqual({ session_ttl_ms: NEW, idle_ttl_ms: NEW, settings_version: 0 });
    // An app in 'none' mode is moved too, and stays in 'none' mode.
    expect(await db.prepare("SELECT persistence, session_ttl_ms, idle_ttl_ms FROM apps WHERE id = 'app_half'").first()).toEqual({ persistence: 'none', session_ttl_ms: NEW, idle_ttl_ms: NEW });
    for (const id of CHANGED) expect(await rest(id), id).toEqual(beforeRest[id]);
    const { results } = await db.prepare('SELECT COUNT(*) AS n FROM apps WHERE deleted_at IS NULL AND (session_ttl_ms <> ?1 OR idle_ttl_ms <> ?1)').bind(NEW).all<{ n: number }>();
    expect(results).toEqual([{ n: 0 }]);
  });

  it('an app already on both values, and a deleted app, are untouched', async () => {
    expect(await app('app_new')).toEqual({ session_ttl_ms: NEW, idle_ttl_ms: NEW, settings_version: 2 });
    expect(await db.prepare("SELECT * FROM apps WHERE id = 'app_gone'").first()).toEqual(beforeDeleted);
    expect(await app('app_gone')).toEqual({ session_ttl_ms: 12 * HOUR, idle_ttl_ms: 2 * HOUR, settings_version: 0 });
  });

  it('no schema object changes (0003’s CHECKs and column DEFAULTs included), and no row of any other table: the ledger takes no row, live shares keep the ends they had', async () => {
    expect(await schema()).toEqual(before);
    for (const t of UNTOUCHED) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
    expect(await share(1)).toEqual({ counter: 3, idle_until: OLD_IDLE, abs_expires_at: OLD_ABS, revoked_at: null });
    // The columns' own DEFAULTs are still 12 h and 2 h: an insert that names neither limit gets them, which is why every
    // writer names both (hot-db-reads.test.ts holds that).
    await run("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, user_ids) VALUES ('app_bare', 'Bare', 'st', 'org_a', 'pk_test_Bbbbbbbbbbbbbbbbbbbbbb', 'scope')");
    expect(await app('app_bare')).toEqual({ session_ttl_ms: 12 * HOUR, idle_ttl_ms: 2 * HOUR, settings_version: 0 });
    await run("DELETE FROM apps WHERE id = 'app_bare'");
  });

  it('running its statements again changes nothing, and the migrations applied again change nothing', async () => {
    const apps = await rowsOf('apps');
    for (const q of env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries) await db.prepare(q).run();
    expect(await rowsOf('apps')).toEqual(apps);
    const names = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name);
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect((await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name)).toEqual(names);
    expect(await rowsOf('apps')).toEqual(apps);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });
});

describe('a share made under the old limits, after 0036 (D967: the safer choice, its absolute end is never raised)', () => {
  // The API of this build names the columns migration 0038 adds in every share write (its deploy requires 0038, and
  // 0036 to 0038 are applied in one step), so its code is run here with the later migrations applied too.
  beforeAll(async () => {
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
  });

  it('its next touch keeps the absolute end it was made with (12 h after its sign-in, not 23 h 50 min) and slides its idle limit by the new value, up to that end', async () => {
    const moved = await advanceShare(db, 'app_old', shareId(1), 4, NOW, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT);
    // NOW + 23 h 50 min is past the share's own end, so the idle limit is that end.
    expect(moved).toEqual({ counter: 4, idleUntil: OLD_ABS, absExpiresAt: OLD_ABS });
    expect(await share(1)).toEqual({ counter: 4, idle_until: OLD_ABS, abs_expires_at: OLD_ABS, revoked_at: null });
    // One millisecond before its old end it still moves; at that end it is over, whatever the app's limits say now.
    expect(await advanceShare(db, 'app_old', shareId(1), 5, OLD_ABS - 1, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT)).toEqual({ counter: 5, idleUntil: OLD_ABS, absExpiresAt: OLD_ABS });
    expect(await advanceShare(db, 'app_old', shareId(1), 6, OLD_ABS, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT)).toBeNull();
    expect(await share(1)).toMatchObject({ counter: 5, abs_expires_at: OLD_ABS });
  });

  it('a share of an app that had chosen 2 h keeps its 2 h end; a revoke still ends it at once', async () => {
    const end = CREATED + 2 * HOUR;
    expect(await advanceShare(db, 'app_chosen', shareId(2), 4, NOW, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT)).toEqual({ counter: 4, idleUntil: end, absExpiresAt: end });
    expect(await advanceShare(db, 'app_chosen', shareId(2), 5, NOW + 1, { kind: 'revoke' }, env.SIGNER_ACCOUNT)).toMatchObject({ counter: 5 });
    expect((await share(2))!.revoked_at).toBe(NOW + 1);
    expect(await advanceShare(db, 'app_chosen', shareId(2), 6, NOW + 2, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT)).toBeNull();
  });
});
