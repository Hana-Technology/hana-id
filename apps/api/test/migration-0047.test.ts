// Migration 0047 (D1014): D996's record of revoked shares is retired. The trigger that wrote it is dropped and the
// table is emptied; the empty table, its two indexes and 0044's two `vault_shares` columns are kept, so an API from
// before D1014 (between `deploy:migrate` and `deploy:env`, or after a rollback) still runs as this one does. Applied
// to a database at 0046 holding records and shares in every state (live and keyed, revoked and recorded, unkeyed,
// another app's, a record whose row was already pruned): the trigger is the only schema object that goes; every record
// is deleted for good and no row of any other table changes, the two columns' values included; a revoke afterwards
// writes no record, under the old API's insert or this one's; the old API's two statements on the table (its lookup
// of a share with no row, its cron's delete) run and find nothing, which it answers `404 unknown_share`; the file is
// the DROP TRIGGER and the DELETE and nothing else; applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertShare } from '../src/vault/shares.ts';

const db = env.FRESH_DB;
const FILE = '0047_empty_revoked_shares.sql';
const HOUR = 3_600_000;
const T0 = 1_800_000_000_000;
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run();
/** A table's rows in a fixed order (some tables have no rowid): by their own JSON. Blobs come back as arrays of numbers. */
const rowsOf = async (t: string) => (await db.prepare(`SELECT * FROM ${t}`).all()).results.map((r) => JSON.stringify(r)).sort();
const tables = (s: Map<string, Obj>): string[] => [...s.values()].filter((o) => o.type === 'table' && o.name !== 'd1_migrations').map((o) => o.name);
const records = async (): Promise<number> => (await db.prepare('SELECT COUNT(*) AS n FROM revoked_shares').first<{ n: number }>())!.n;
const shareId = (n: number) => new Uint8Array(16).fill(n);
const fill = (n: number) => new Uint8Array(32).fill(n);
/** The share insert of the API from 0044 to D1014 (it names the two columns). */
const OLD_INSERT =
  'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_key, revoked_pk) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 3, ?7, ?8, ?8, ?9, ?10)';

let before: Map<string, Obj>;
let beforeRows: Record<string, string[]>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // 0048 (passkey-spec.md piece 6, P5-a: `passkey` as a value of `apps.login_methods`) follows it; the API's deploy
  // requires the last one's name (package.json `deploy`).
  expect(migrations[at + 1]?.name).toBe('0048_passkey_login_method.sql');
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0)");
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids) VALUES
       ('app_a', 'A', 'st', 'org_a', 'pk_test_Aaaaaaaaaaaaaaaaaaaaaa', 10, 'hana', 'scope'),
       ('app_b', 'B', 'st', 'org_a', 'pk_test_Bbbbbbbbbbbbbbbbbbbbbb', 11, 'hana', 'scope')`,
  );
  await run("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (1, 'org_a', 'app_a', 'st', 'settings.changed', '{\"sessionTtlMs\":7200000}', 'member', 'usr_1', 'r_before')");
  // Keyed and live; keyed and revoked (with its record); unkeyed and revoked (no record); another app's, revoked.
  await run(OLD_INSERT, shareId(1), 'app_a', fill(1), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(101), fill(201));
  await run(OLD_INSERT, shareId(2), 'app_a', fill(2), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(102), fill(202));
  await run(OLD_INSERT, shareId(3), 'app_a', fill(3), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, null, null);
  await run(OLD_INSERT, shareId(4), 'app_b', fill(4), fill(9), 'https://other.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(104), fill(204));
  await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id IN (?2, ?3, ?4)', T0 + 60_000, shareId(2), shareId(3), shareId(4));
  // A record whose share's row the cron already pruned (the case the record existed for).
  await run('INSERT INTO revoked_shares (share_key, app_id, masked_pk, revoked_at) VALUES (?1, ?2, ?3, ?4)', fill(150), 'app_a', fill(250), T0 - HOUR);
  expect(await records()).toBe(3);
  before = await schema();
  expect(before.has('vault_shares_revoked_record')).toBe(true);
  beforeRows = Object.fromEntries(await Promise.all(tables(before).map(async (t) => [t, await rowsOf(t)])));
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0047_empty_revoked_shares', () => {
  it('the file is the DROP TRIGGER and one unconditional DELETE of the record, nothing else', () => {
    const sql = env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries.join('\n').replace(/--[^\n]*/gu, '');
    expect(sql.match(/\bDROP\s+\w+\s+\w+/giu)).toEqual(['DROP TRIGGER vault_shares_revoked_record']);
    expect(sql.match(/\bDELETE\s+FROM\s+\w+[^;]*/giu)).toEqual(['DELETE FROM revoked_shares']);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|REPLACE|ALTER|CREATE|PRAGMA|WHERE)\b/iu);
  });

  it('the trigger is the only schema object that goes: the table, its two indexes and `vault_shares` (its two columns included) stay as they were', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()].filter((n) => n !== 'vault_shares_revoked_record'));
    for (const [name, o] of after) expect(o, name).toEqual(before.get(name));
    for (const name of ['revoked_shares', 'revoked_shares_app', 'revoked_shares_revoked_at']) expect(after.has(name), name).toBe(true);
    const columns = (await db.prepare("SELECT name FROM pragma_table_info('vault_shares')").all<{ name: string }>()).results.map((r) => r.name);
    expect(columns).toEqual(expect.arrayContaining(['revoked_key', 'revoked_pk']));
  });

  it('every record is deleted for good; no row of any other table changes, the two columns’ values included', async () => {
    expect(await records()).toBe(0);
    for (const t of tables(await schema()).filter((t) => t !== 'revoked_shares')) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
    expect(beforeRows.revoked_shares).toHaveLength(3);
    expect(beforeRows.vault_shares).toHaveLength(4);
    expect(beforeRows.app_changes).toHaveLength(1);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });

  it('afterwards a revoke writes no record, whether the share came from the old API’s insert (keyed) or this one’s (NULL columns)', async () => {
    await run(OLD_INSERT, shareId(5), 'app_a', fill(5), fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, fill(105), fill(205));
    // This build's insert, on this build's schema (D1077's 0050 adds the column it writes): the later migrations first.
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const s = { shareId: shareId(6), appId: 'app_b', sessionPk: fill(6), pathHash: fill(9), partnerOrigin: 'https://other.example', shareEnc: new Uint8Array(60).fill(7), kekId: 1, createdAt: T0, idleUntil: T0 + HOUR, absExpiresAt: T0 + HOUR, deviceLabel: null, sessionOpenedAt: null, signer: env.SIGNER_ACCOUNT };
    expect(await insertShare(db, s)).toBe('created');
    expect(await db.prepare('SELECT revoked_key, revoked_pk FROM vault_shares WHERE share_id = ?1').bind(shareId(6)).first()).toEqual({ revoked_key: null, revoked_pk: null });
    await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id IN (?2, ?3, ?4)', T0 + 2 * 60_000, shareId(1), shareId(5), shareId(6));
    expect((await db.prepare('SELECT COUNT(*) AS n FROM vault_shares WHERE revoked_at = ?1').bind(T0 + 2 * 60_000).first<{ n: number }>())!.n).toBe(3);
    expect(await records()).toBe(0);
  });

  it('the old API’s two statements on the table still run: its lookup of a share with no row finds nothing (its answer: 404 unknown_share), its cron’s delete deletes nothing', async () => {
    // apps/api before D1014, src/vault/revoked-shares.ts `revokedShareSessionPk` and `pruneRevokedShares`, word for word.
    const lookup = await db.prepare('SELECT masked_pk FROM revoked_shares WHERE share_key = ?1 AND app_id = ?2').bind(fill(150), 'app_a').first();
    expect(lookup).toBeNull();
    const prune = await db.prepare('DELETE FROM revoked_shares WHERE revoked_at < ?1').bind(T0).run();
    expect(prune.meta.changes).toBe(0);
    // An app still goes with its shares (and would with records).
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
