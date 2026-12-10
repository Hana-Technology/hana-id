// Migration 0047 (D1014): D996's record of revoked shares is dropped (migration 0044's table, its two indexes and its
// trigger). Applied to a database at 0046 that holds records and shares in every state (live and keyed, revoked and
// recorded, unkeyed, an app's other rows): the four objects are gone and nothing else in the schema changes
// (`vault_shares` keeps 0044's two columns); every record is deleted for good, and no row of any other table changes,
// the two columns' values included; a revoke afterwards writes nothing more and the API's own insert works; the
// file's statements are those four DROPs and nothing else; applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertShare } from '../src/vault/shares.ts';

const db = env.FRESH_DB;
const FILE = '0047_drop_revoked_shares.sql';
const DROPPED = ['revoked_shares', 'revoked_shares_app', 'revoked_shares_revoked_at', 'vault_shares_revoked_record'];
const HOUR = 3_600_000;
const T0 = 1_800_000_000_000;
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run();
/** A table's rows in a fixed order (some tables have no rowid): by their own JSON. Blobs come back as arrays of numbers. */
const rowsOf = async (t: string) => (await db.prepare(`SELECT * FROM ${t}`).all()).results.map((r) => JSON.stringify(r)).sort();
const tables = (s: Map<string, Obj>): string[] => [...s.values()].filter((o) => o.type === 'table' && o.name !== 'd1_migrations').map((o) => o.name);
const shareId = (n: number) => new Uint8Array(16).fill(n);
const fill = (n: number) => new Uint8Array(32).fill(n);

let before: Map<string, Obj>;
let beforeRows: Record<string, string[]>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // The last migration: the API's deploy requires this file's name (package.json `deploy`).
  expect(at).toBe(migrations.length - 1);
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0)");
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids) VALUES
       ('app_a', 'A', 'st', 'org_a', 'pk_test_Aaaaaaaaaaaaaaaaaaaaaa', 10, 'hana', 'scope'),
       ('app_b', 'B', 'st', 'org_a', 'pk_test_Bbbbbbbbbbbbbbbbbbbbbb', 11, 'hana', 'scope')`,
  );
  await run("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (1, 'org_a', 'app_a', 'st', 'settings.changed', '{\"sessionTtlMs\":7200000}', 'member', 'usr_1', 'r_before')");
  const insert =
    'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_key, revoked_pk) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 3, ?7, ?8, ?8, ?9, ?10)';
  // Keyed and live; keyed and revoked (with its record); unkeyed and revoked (no record); another app's, revoked.
  await run(insert, shareId(1), 'app_a', fill(1), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(101), fill(201));
  await run(insert, shareId(2), 'app_a', fill(2), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(102), fill(202));
  await run(insert, shareId(3), 'app_a', fill(3), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, null, null);
  await run(insert, shareId(4), 'app_b', fill(4), fill(9), 'https://other.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(104), fill(204));
  await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id IN (?2, ?3, ?4)', T0 + 60_000, shareId(2), shareId(3), shareId(4));
  // A record whose share's row the cron already pruned (the case the record existed for).
  await run('INSERT INTO revoked_shares (share_key, app_id, masked_pk, revoked_at) VALUES (?1, ?2, ?3, ?4)', fill(150), 'app_a', fill(250), T0 - HOUR);
  expect((await db.prepare('SELECT COUNT(*) AS n FROM revoked_shares').first<{ n: number }>())!.n).toBe(3);
  before = await schema();
  for (const name of DROPPED) expect(before.has(name), name).toBe(true);
  beforeRows = Object.fromEntries(await Promise.all(tables(before).map(async (t) => [t, await rowsOf(t)])));
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0047_drop_revoked_shares', () => {
  it('the file is exactly the four DROPs: the trigger, the two indexes, the table; nothing that writes a row', () => {
    const sql = env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries.join('\n').replace(/--[^\n]*/gu, '');
    expect(sql.match(/\bDROP\s+\w+\s+\w+/giu)).toEqual(['DROP TRIGGER vault_shares_revoked_record', 'DROP INDEX revoked_shares_revoked_at', 'DROP INDEX revoked_shares_app', 'DROP TABLE revoked_shares']);
    expect(sql).not.toMatch(/\b(DELETE|INSERT|UPDATE|REPLACE|ALTER|CREATE|PRAGMA)\b/iu);
  });

  it('the four objects are gone and every other schema object is as it was (`vault_shares` keeps `revoked_key` and `revoked_pk`)', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()].filter((n) => !DROPPED.includes(n)));
    for (const [name, o] of after) expect(o, name).toEqual(before.get(name));
    const columns = (await db.prepare("SELECT name FROM pragma_table_info('vault_shares')").all<{ name: string }>()).results.map((r) => r.name);
    expect(columns).toEqual(expect.arrayContaining(['revoked_key', 'revoked_pk']));
  });

  it('every record is deleted with the table; no row of any other table changes, the two columns’ values included', async () => {
    await expect(db.prepare('SELECT COUNT(*) FROM revoked_shares').first()).rejects.toThrow(/no such table/u);
    for (const t of tables(await schema())) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
    expect(beforeRows.vault_shares).toHaveLength(4);
    expect(beforeRows.app_changes).toHaveLength(1);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });

  it('afterwards a revoke writes only the share’s row, the API’s own insert leaves the two columns NULL, and an app still goes with its shares', async () => {
    await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id = ?2', T0 + 2 * 60_000, shareId(1));
    expect(await db.prepare('SELECT revoked_at FROM vault_shares WHERE share_id = ?1').bind(shareId(1)).first()).toEqual({ revoked_at: T0 + 2 * 60_000 });
    const s = { shareId: shareId(5), appId: 'app_b', sessionPk: fill(5), pathHash: fill(9), partnerOrigin: 'https://other.example', shareEnc: new Uint8Array(60).fill(7), kekId: 1, createdAt: T0, idleUntil: T0 + HOUR, absExpiresAt: T0 + HOUR, deviceLabel: null };
    expect(await insertShare(db, s)).toBe(true);
    expect(await db.prepare('SELECT revoked_key, revoked_pk FROM vault_shares WHERE share_id = ?1').bind(shareId(5)).first()).toEqual({ revoked_key: null, revoked_pk: null });
    await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id = ?2', T0 + 3 * 60_000, shareId(5));
    await run("DELETE FROM apps WHERE id = 'app_b'");
    expect((await db.prepare("SELECT COUNT(*) AS n FROM vault_shares WHERE app_id = 'app_b'").first<{ n: number }>())!.n).toBe(0);
  });

  it('the migrations applied again change nothing; its first statement a second time is refused', async () => {
    const s = await schema();
    const names = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name);
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect((await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name)).toEqual(names);
    expect(await schema()).toEqual(s);
    await expect(db.prepare(env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries[0]!).run()).rejects.toThrow(/no such trigger/u);
  });
});
