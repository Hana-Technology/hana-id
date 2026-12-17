// Migration 0048 (passkey-spec.md piece 6, P5-a): `apps.login_methods` may also hold 'google,passkey' and
// 'google,email,passkey'. `apps` is not rebuilt (it is the parent of most tables, with ON DELETE CASCADE, the passkey
// brakes' two tables among them): the column is replaced by a new one with the new CHECK. Applied to a database holding
// apps with every value the column took before (its default, 'google', 'email', 'google,email', a deleted app) and
// child rows a cascade would delete (a ledger row, a share, a `passkey_seen` row and a `passkey_relay_stops` row): every
// app's row is equal column by column, no row of any other table changes, the only schema object that changes is
// `apps` itself, the new values are taken and everything else still refused, and applying the migrations again changes
// nothing. Times are the test's own.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { appLoginMethods } from '../src/login-methods.ts';

const db = env.FRESH_DB;
const FILE = '0048_passkey_login_method.sql';
const T0 = 1_800_000_000_000;
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run();
const accepted = (sql: string, ...binds: unknown[]): Promise<boolean> =>
  run(sql, ...binds).then(
    () => true,
    () => false,
  );
/** A table's rows in a fixed order (some tables have no rowid): by their own JSON. Blobs come back as arrays of numbers. */
const rowsOf = async (t: string) => (await db.prepare(`SELECT * FROM ${t}`).all()).results.map((r) => JSON.stringify(r)).sort();
const appRows = async () => (await db.prepare('SELECT * FROM apps ORDER BY id').all<Record<string, unknown>>()).results;
const columns = async () => (await db.prepare("SELECT name, type, \"notnull\", dflt_value FROM pragma_table_info('apps') ORDER BY cid").all<{ name: string; type: string; notnull: number; dflt_value: string | null }>()).results;
/** Every table but `apps` and the migrations' own list. */
const otherTables = (s: Map<string, Obj>): string[] => [...s.values()].filter((o) => o.type === 'table' && o.name !== 'apps' && o.name !== 'd1_migrations').map((o) => o.name);
const setMethods = (id: string, value: string) => accepted('UPDATE apps SET login_methods = ?1 WHERE id = ?2', value, id);

let before: Map<string, Obj>;
let beforeApps: Record<string, unknown>[];
let beforeColumns: Awaited<ReturnType<typeof columns>>;
let beforeRows: Record<string, string[]>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Followed by 0049 (D1060), 0050 (D1077), 0051 (D1097), 0052 (D1099), 0053 (Sui) 0054 (D1132) and 0055 (its index), the last migration, which the API's deploy now requires (package.json `deploy`).
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0), ('sl', 'org_b', 'live', 1, 1, 1, 0)");
  // The column's own default (by naming it not), then each value 0010 allowed, and a deleted app.
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids) VALUES
       ('app_default', 'Default', 'st', 'org_a', 'pk_test_Dddddddddddddddddddddd', 10, 'hana', 'scope'),
       ('app_google', 'Google', 'st', 'org_a', 'pk_test_Gggggggggggggggggggggg', 11, 'hana', 'scope'),
       ('app_email', 'Email', 'sl', 'org_b', 'pk_live_Eeeeeeeeeeeeeeeeeeeeee', 12, 'hana', 'scope'),
       ('app_both', 'Both', 'st', 'org_a', 'pk_test_Bbbbbbbbbbbbbbbbbbbbbb', 13, 'hana', 'scope'),
       ('app_gone', 'Gone', 'st', 'org_a', 'pk_test_Xxxxxxxxxxxxxxxxxxxxxx', 14, 'hana', 'scope')`,
  );
  await run("UPDATE apps SET login_methods = 'google', settings_version = 3 WHERE id = 'app_google'");
  await run("UPDATE apps SET login_methods = 'email' WHERE id = 'app_email'");
  await run("UPDATE apps SET login_methods = 'google,email' WHERE id IN ('app_both', 'app_gone')");
  await run("UPDATE apps SET deleted_at = 5 WHERE id = 'app_gone'");
  // Before it, a passkey is refused (why this migration exists).
  for (const v of ['google,passkey', 'google,email,passkey', 'passkey']) expect(await setMethods('app_google', v), v).toBe(false);
  // Child rows a cascade from `apps` would delete: a ledger row, a share, and the passkey brakes' two tables (D972).
  await run("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (1, 'org_a', 'app_both', 'st', 'settings.changed', '{\"loginMethods\":\"google,email\"}', 'member', 'usr_1', 'r_before')");
  await run(
    'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 3, ?7, ?8, ?8)',
    new Uint8Array(16).fill(1),
    'app_both',
    new Uint8Array(32).fill(1),
    new Uint8Array(32).fill(9),
    'https://partner.example',
    new Uint8Array(60).fill(7),
    T0,
    T0 + 3_600_000,
  );
  await run("INSERT INTO passkey_seen (app_id, key_hash, first_ok_at, first_ok_day, returned_at) VALUES ('app_google', ?1, ?2, '2027-01-15', NULL)", 'a'.repeat(64), T0);
  await run('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, ?2, 0, NULL)', 'app_both', T0);

  before = await schema();
  beforeApps = await appRows();
  beforeColumns = await columns();
  beforeRows = Object.fromEntries(await Promise.all(otherTables(before).map(async (t) => [t, await rowsOf(t)])));
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0048_passkey_login_method', () => {
  it('the file’s statements never drop, delete from or rebuild `apps`, and its only values are the column’s', () => {
    const sql = env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries.join('\n').replace(/--[^\n]*/gu, '');
    expect(sql.match(/\bDROP\s+TABLE\s+(\w+)/giu)).toEqual(['DROP TABLE ledger_copy_check']);
    expect(sql.match(/\bCREATE\s+TABLE\s+(\w+)/giu)).toEqual(['CREATE TABLE ledger_copy_check']);
    expect(sql).not.toMatch(/\b(DELETE|REPLACE|PRAGMA|TRIGGER|INDEX|VIEW)\b/iu);
    expect(sql.match(/\bUPDATE\s+(\w+)/giu)).toEqual(['UPDATE apps']);
    expect([...new Set(sql.match(/'[a-z,]+'/gu))].sort()).toEqual(["'email'", "'google'", "'google,email'", "'google,email,passkey'", "'google,passkey'"]);
  });

  it('every app keeps its row exactly, its methods included (the default, each old value, a deleted app)', async () => {
    expect(await appRows()).toEqual(beforeApps);
    expect((await db.prepare('SELECT id, login_methods, settings_version FROM apps ORDER BY id').all()).results).toEqual([
      { id: 'app_both', login_methods: 'google,email', settings_version: 0 },
      { id: 'app_default', login_methods: 'google', settings_version: 0 },
      { id: 'app_email', login_methods: 'email', settings_version: 0 },
      { id: 'app_gone', login_methods: 'google,email', settings_version: 0 },
      { id: 'app_google', login_methods: 'google', settings_version: 3 },
    ]);
    // As the API reads them: unchanged.
    expect(await appLoginMethods(db, 'app_default')).toEqual(['google']);
    expect(await appLoginMethods(db, 'app_both')).toEqual(['google', 'email']);
    expect(await appLoginMethods(db, 'app_email')).toEqual(['email']);
  });

  it('no row of any other table changes: no cascade ran (the passkey brakes’ rows, the share and the ledger row all stay)', async () => {
    const tables = otherTables(await schema());
    expect(tables).toEqual(otherTables(before));
    expect(tables).toEqual(expect.arrayContaining(['passkey_seen', 'passkey_relay_stops', 'vault_shares', 'app_changes', 'app_keys', 'app_origins']));
    for (const t of tables) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
    expect(beforeRows.passkey_seen).toHaveLength(1);
    expect(beforeRows.passkey_relay_stops).toHaveLength(1);
    expect(beforeRows.vault_shares).toHaveLength(1);
    expect(beforeRows.app_changes).toHaveLength(1);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });

  it('the only schema object that changes is `apps`: same columns, `login_methods` now last, with 0010’s default and the new CHECK', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, o] of after) if (name !== 'apps') expect(o, name).toEqual(before.get(name));
    const cols = await columns();
    const byName = (list: typeof cols) => [...list].sort((a, b) => a.name.localeCompare(b.name));
    expect(byName(cols)).toEqual(byName(beforeColumns));
    expect(cols.at(-1)).toEqual({ name: 'login_methods', type: 'TEXT', notnull: 1, dflt_value: "'google'" });
    expect(cols.slice(0, -1).map((c) => c.name)).toEqual(beforeColumns.map((c) => c.name).filter((n) => n !== 'login_methods'));
    const sql = after.get('apps')!.sql!;
    expect(sql).toContain("CHECK (login_methods IN ('google', 'email', 'google,email', 'google,passkey', 'google,email,passkey'))");
    expect(sql).not.toContain('_new');
    // The default is still Google only.
    await run("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, user_ids) VALUES ('app_bare', 'Bare', 'st', 'org_a', 'pk_test_Nnnnnnnnnnnnnnnnnnnnnn', 'scope')");
    expect(await db.prepare("SELECT login_methods FROM apps WHERE id = 'app_bare'").first()).toEqual({ login_methods: 'google' });
  });

  it('the new values are taken; a passkey without Google, out of order, repeated or with anything else is refused', async () => {
    for (const v of ['google', 'email', 'google,email', 'google,passkey', 'google,email,passkey']) expect(await setMethods('app_bare', v), v).toBe(true);
    for (const v of ['passkey', 'email,passkey', 'passkey,google', 'google,passkey,email', 'email,google,passkey', 'google,passkey,passkey', 'google, passkey', 'Google,passkey', 'google,apple', '', 'google,']) {
      expect(await setMethods('app_bare', v), v).toBe(false);
    }
    expect(await accepted("UPDATE apps SET login_methods = NULL WHERE id = 'app_bare'")).toBe(false);
    // The API reads the new values in its fixed order.
    await setMethods('app_bare', 'google,email,passkey');
    expect(await appLoginMethods(db, 'app_bare')).toEqual(['google', 'email', 'passkey']);
    await setMethods('app_bare', 'google,passkey');
    expect(await appLoginMethods(db, 'app_bare')).toEqual(['google', 'passkey']);
    // The triggers on `apps` are the ones it had (the schema is equal above) and still fire: an app's ids rule is fixed.
    expect(await accepted("UPDATE apps SET user_ids = 'app' WHERE id = 'app_bare'")).toBe(false);
  });

  it('the migrations applied again change nothing', async () => {
    const apps = await appRows();
    const s = await schema();
    const names = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name);
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect((await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name)).toEqual(names);
    expect(await appRows()).toEqual(apps);
    expect(await schema()).toEqual(s);
  });
});
