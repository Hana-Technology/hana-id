// Migration 0045 (D996): the record of explicitly revoked vault shares. Applied to a database that holds shares in
// every state under two apps: every share keeps every value it had and reads NULL in `revoked_key`; the only schema
// changes are that column, the `revoked_shares` table, its two indexes and the trigger; no other table's rows change.
// Then the trigger itself, statement by statement: a share that gets its revoke time leaves a record with exactly its
// key, app, session public key and time, in that same statement, whichever statement it is; one without a key leaves none; a share that
// only ran out, a pruned row, a counter move or a second revoke leave none; an app's records go with the app.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertShare } from '../src/vault/shares.ts';

const db = env.FRESH_DB;
const FILE = '0045_revoked_shares.sql';
const HOUR = 3_600_000;
const DAY = 23 * HOUR + 50 * 60_000;
const NOW = Date.now();
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run();
const rowsOf = async (t: string) => (await db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all<Record<string, unknown>>()).results;
const shareId = (n: number) => new Uint8Array(16).fill(n);
const pk = (n: number) => new Uint8Array(32).fill(n);
const key = (n: number) => new Uint8Array(32).fill(200 + n);
const bytes = (v: unknown): number[] => (v instanceof ArrayBuffer ? [...new Uint8Array(v)] : [...(v as number[])]);
const records = async () =>
  (await db.prepare('SELECT share_key, app_id, session_pk, revoked_at FROM revoked_shares ORDER BY revoked_at, app_id').all<Record<string, unknown>>()).results.map((r) => ({
    key: bytes(r.share_key)[0],
    app: r.app_id,
    pk: bytes(r.session_pk)[0],
    at: r.revoked_at,
  }));
const accepted = (sql: string, ...binds: unknown[]): Promise<boolean> =>
  run(sql, ...binds).then(
    () => true,
    () => false,
  );

/** Tables the migration must leave exactly as they were. */
const UNTOUCHED = ['scopes', 'apps', 'app_keys', 'app_origins', 'app_changes', 'guarded_changes', 'security_events', 'vault_consents', 'env_setting_changes'];
const PATH = new Uint8Array(32).fill(9);
const ENC = new Uint8Array(60).fill(7);

let before: Map<string, Obj>;
let beforeRows: Record<string, unknown[]>;
let beforeShares: Record<string, unknown>[];

/** A share as the API of this build makes it (its record key included, unless `keyed` is false). */
const make = (n: number, app = 'app_day', keyed = true) =>
  insertShare(db, { shareId: shareId(n), appId: app, sessionPk: pk(n), pathHash: PATH, partnerOrigin: 'https://partner.example', shareEnc: ENC, kekId: 1, createdAt: NOW, idleUntil: NOW + DAY, absExpiresAt: NOW + DAY, deviceLabel: null, revokedKey: keyed ? key(n) : null });

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // The last migration: the API's deploy requires this file's name (package.json `deploy`).
  expect(at).toBe(migrations.length - 1);
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0)");
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids, session_ttl_ms, idle_ttl_ms) VALUES
       ('app_day', 'Day', 'st', 'org_a', 'pk_test_Dddddddddddddddddddddd', 10, 'hana', 'scope', ?1, ?1),
       ('app_gone', 'Gone', 'st', 'org_a', 'pk_test_Gggggggggggggggggggggg', 11, 'hana', 'scope', ?1, ?1)`,
    DAY,
  );
  const insert =
    'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_at, device_label, last_opened_at, last_approved_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?10, ?11, ?12, ?8, ?8)';
  // From before the migration: live, used, already revoked, and one under the other app.
  await run(insert, shareId(1), 'app_day', pk(1), PATH, 'https://partner.example', ENC, 4, NOW - 3 * HOUR, NOW + DAY, NOW + DAY, null, 'Chrome on macOS');
  await run(insert, shareId(2), 'app_day', pk(2), PATH, 'https://partner.example', ENC, 0, NOW - 5 * HOUR, NOW + DAY, NOW + DAY, null, null);
  await run(insert, shareId(3), 'app_day', pk(3), PATH, 'https://partner.example', ENC, 2, NOW - HOUR, NOW + DAY, NOW + DAY, NOW - 30 * 60_000, 'Safari on iOS');
  await run(insert, shareId(4), 'app_gone', pk(4), PATH, 'https://other.example', ENC, 1, NOW - 10 * 60_000, NOW + DAY, NOW + DAY, null, null);
  before = await schema();
  beforeRows = Object.fromEntries(await Promise.all(UNTOUCHED.map(async (t) => [t, await rowsOf(t)])));
  beforeShares = await rowsOf('vault_shares');
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0045_revoked_shares', () => {
  it('every share keeps every value and reads NULL in the new column; no record is made by the migration itself', async () => {
    expect(await rowsOf('vault_shares')).toEqual(beforeShares.map((r) => ({ ...r, revoked_key: null })));
    expect(await records()).toEqual([]);
    for (const t of UNTOUCHED) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
  });

  it('the only schema changes: the column, the table, its indexes and the trigger', async () => {
    const after = await schema();
    const added = [...after.keys()].filter((n) => !before.has(n)).sort();
    expect(added).toEqual(['revoked_shares', 'revoked_shares_app', 'revoked_shares_revoked_at', 'vault_shares_revoked_record']);
    expect([...before.keys()].filter((n) => !after.has(n))).toEqual([]);
    for (const [name, o] of before) if (name !== 'vault_shares') expect(after.get(name), name).toEqual(o);
    expect(after.get('vault_shares')!.sql).toBe(`${before.get('vault_shares')!.sql!.replace(/\)\s*$/u, '')}, revoked_key BLOB CHECK (revoked_key IS NULL OR length(revoked_key) = 32))`);
    expect(after.get('vault_shares_revoked_record')).toMatchObject({ type: 'trigger', tbl_name: 'vault_shares' });
    // Nothing but the key, the app, the session public key and the time.
    const columns = (await db.prepare("SELECT name FROM pragma_table_info('revoked_shares') ORDER BY cid").all<{ name: string }>()).results.map((r) => r.name);
    expect(columns).toEqual(['share_key', 'app_id', 'session_pk', 'revoked_at']);
  });

  it('a share from before the migration (no key) leaves no record when it is revoked; an already revoked one never does', async () => {
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1 AND revoked_at IS NULL', shareId(1), NOW);
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1', shareId(3), NOW + 1);
    expect(await records()).toEqual([]);
  });

  it('a keyed share that gets its revoke time leaves exactly its key, app, session public key and time, in that statement; nothing else about it', async () => {
    expect(await make(10)).toBe(true);
    expect(await make(11)).toBe(true);
    expect(await make(12, 'app_day', false)).toBe(true);
    expect(await records()).toEqual([]);
    // One share, by id (the device's own sign-out, Passport Home's).
    await run('UPDATE vault_shares SET counter = 1, revoked_at = ?2 WHERE share_id = ?1 AND revoked_at IS NULL', shareId(10), NOW + 10);
    expect(await records()).toEqual([{ key: 210, app: 'app_day', pk: 10, at: NOW + 10 }]);
    // Many at once, by path (sign out other devices, a change of the linked sign-in methods): each keyed one, once.
    await run('UPDATE vault_shares SET revoked_at = ?1 WHERE revoked_at IS NULL AND path_hash = ?2 AND app_id = ?3', NOW + 20, PATH, 'app_day');
    expect(await records()).toEqual([
      { key: 210, app: 'app_day', pk: 10, at: NOW + 10 },
      { key: 211, app: 'app_day', pk: 11, at: NOW + 20 },
    ]);
    // The whole session public key, as on the share's row.
    const whole = await db.prepare('SELECT session_pk FROM revoked_shares WHERE share_key = ?1').bind(key(10)).first<{ session_pk: unknown }>();
    expect(bytes(whole!.session_pk)).toEqual([...pk(10)]);
    const stored = (await db.prepare('SELECT * FROM revoked_shares').all<Record<string, unknown>>()).results;
    for (const r of stored) expect(Object.keys(r).sort()).toEqual(['app_id', 'revoked_at', 'session_pk', 'share_key']);
  });

  it('no record: a second revoke of the same share, a counter or expiry change, a share that only ran out, a pruned row', async () => {
    const was = await records();
    // Revoked again (no code does this): the first time stands, no second row.
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1', shareId(10), NOW + 99);
    // Moved, slid, capped, re-wrapped: not a revoke.
    expect(await make(13)).toBe(true);
    await run('UPDATE vault_shares SET counter = counter + 1, idle_until = ?2, abs_expires_at = ?2, share_enc = ?3, kek_id = 2, last_opened_at = ?2 WHERE share_id = ?1', shareId(13), NOW - 1, ENC);
    // Ran out and was pruned, never revoked.
    await run('DELETE FROM vault_shares WHERE share_id = ?1', shareId(13));
    // A revoked row pruned: its record stays.
    await run('DELETE FROM vault_shares WHERE share_id = ?1', shareId(11));
    expect(await records()).toEqual(was);
  });

  it('a record’s key and session public key are 32 bytes, the key once; an app’s records go with the app (as its shares do)', async () => {
    const put = 'INSERT INTO revoked_shares (share_key, app_id, session_pk, revoked_at) VALUES (?1, ?2, ?3, ?4)';
    expect(await accepted(put, new Uint8Array(31), 'app_day', pk(1), NOW)).toBe(false);
    expect(await accepted(put, 'x'.repeat(32), 'app_day', pk(1), NOW)).toBe(false);
    expect(await accepted(put, key(10), 'app_day', pk(1), NOW)).toBe(false);
    expect(await accepted(put, key(50), 'no_such_app', pk(1), NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', new Uint8Array(31), NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', 'y'.repeat(32), NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', null, NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', pk(1), 0)).toBe(false);
    expect(await accepted('UPDATE vault_shares SET revoked_key = ?2 WHERE share_id = ?1', shareId(2), new Uint8Array(8))).toBe(false);
    expect(await make(20, 'app_gone')).toBe(true);
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1', shareId(20), NOW + 30);
    expect((await records()).filter((r) => r.app === 'app_gone')).toEqual([{ key: 220, app: 'app_gone', pk: 20, at: NOW + 30 }]);
    await run("DELETE FROM apps WHERE id = 'app_gone'");
    expect((await records()).filter((r) => r.app === 'app_gone')).toEqual([]);
    expect((await records()).length).toBe(2);
  });

  it('the migrations applied again change nothing; its first statement a second time is refused', async () => {
    const [shares, recs] = [await rowsOf('vault_shares'), await records()];
    const names = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name);
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    expect((await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name)).toEqual(names);
    expect(await rowsOf('vault_shares')).toEqual(shares);
    expect(await records()).toEqual(recs);
    await expect(db.prepare(env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries[0]!).run()).rejects.toThrow(/duplicate column name/u);
  });
});
