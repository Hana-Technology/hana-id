// Migration 0044 (D996): the record of explicitly revoked vault shares. Applied to a database that holds shares in
// every state under two apps: every share keeps every value it had and reads NULL in `revoked_key` and `revoked_pk`;
// the only schema changes are those two columns, the `revoked_shares` table, its two indexes and the trigger; no other
// table's rows change. Then the trigger itself, statement by statement: a share that gets its revoke time leaves a
// record with exactly its key, app, MASKED session public key (the row's `revoked_pk`, never its `session_pk`) and
// time, in that same statement, whichever statement it is; one without both values leaves none; a share that only ran
// out, a pruned row, a counter move or a second revoke leave none; an app's records go with the app.
// Migration 0047 (D1014) drops the trigger again and empties the table (migration-0047.test.ts); this file still
// holds 0044 to what it did, on a database at 0044, since every deployed env applied it.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0044_revoked_shares.sql';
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
/** A share's masked key as the API would store it: here just bytes that are not the session public key's. */
const masked = (n: number) => new Uint8Array(32).fill(100 + n);
const bytes = (v: unknown): number[] => (v instanceof ArrayBuffer ? [...new Uint8Array(v)] : [...(v as number[])]);
const records = async () =>
  (await db.prepare('SELECT share_key, app_id, masked_pk, revoked_at FROM revoked_shares ORDER BY revoked_at, app_id').all<Record<string, unknown>>()).results.map((r) => ({
    key: bytes(r.share_key)[0],
    app: r.app_id,
    pk: bytes(r.masked_pk)[0],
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

/**
 * A share as the API of 0044 to 0046 made it (its record key included, unless `keyed` is false). The API of D1014 no
 * longer writes the two columns, so the statement is written out here.
 */
const make = (n: number, app = 'app_day', keyed = true): Promise<boolean> =>
  db
    .prepare(
      `INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, device_label, last_opened_at, last_approved_at, revoked_key, revoked_pk)
       VALUES (?1, ?2, ?3, ?4, 'https://partner.example', ?5, 1, 0, ?6, ?7, ?7, NULL, ?6, ?6, ?8, ?9)
       ON CONFLICT (session_pk) DO NOTHING`,
    )
    .bind(shareId(n), app, pk(n), PATH, ENC, NOW, NOW + DAY, keyed ? key(n) : null, keyed ? masked(n) : null)
    .run()
    .then((r) => r.meta.changes === 1);

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // 0045 (D995), 0046 (D1008), 0047 (D1014, which drops this file's trigger and empties its table) and 0048 (P5-a) follow it; the API's deploy
  // requires the last one's name (package.json `deploy`).
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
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

describe('migration 0044_revoked_shares', () => {
  it('every share keeps every value and reads NULL in the two new columns; no record is made by the migration itself', async () => {
    expect(await rowsOf('vault_shares')).toEqual(beforeShares.map((r) => ({ ...r, revoked_key: null, revoked_pk: null })));
    expect(await records()).toEqual([]);
    for (const t of UNTOUCHED) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
  });

  it('the only schema changes: the two columns, the table, its indexes and the trigger', async () => {
    const after = await schema();
    const added = [...after.keys()].filter((n) => !before.has(n)).sort();
    expect(added).toEqual(['revoked_shares', 'revoked_shares_app', 'revoked_shares_revoked_at', 'vault_shares_revoked_record']);
    expect([...before.keys()].filter((n) => !after.has(n))).toEqual([]);
    for (const [name, o] of before) if (name !== 'vault_shares') expect(after.get(name), name).toEqual(o);
    expect(after.get('vault_shares')!.sql).toBe(
      `${before.get('vault_shares')!.sql!.replace(/\)\s*$/u, '')}, revoked_key BLOB CHECK (revoked_key IS NULL OR length(revoked_key) = 32), revoked_pk BLOB CHECK (revoked_pk IS NULL OR length(revoked_pk) = 32))`,
    );
    expect(after.get('vault_shares_revoked_record')).toMatchObject({ type: 'trigger', tbl_name: 'vault_shares' });
    // Nothing but the key, the app, the masked session public key and the time.
    const columns = (await db.prepare("SELECT name FROM pragma_table_info('revoked_shares') ORDER BY cid").all<{ name: string }>()).results.map((r) => r.name);
    expect(columns).toEqual(['share_key', 'app_id', 'masked_pk', 'revoked_at']);
  });

  it('a share from before the migration (no key) leaves no record when it is revoked; an already revoked one never does', async () => {
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1 AND revoked_at IS NULL', shareId(1), NOW);
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1', shareId(3), NOW + 1);
    expect(await records()).toEqual([]);
  });

  it('a keyed share that gets its revoke time leaves exactly its key, app, masked session public key and time, in that statement; never the key in the clear, nothing else about it', async () => {
    expect(await make(10)).toBe(true);
    expect(await make(11)).toBe(true);
    expect(await make(12, 'app_day', false)).toBe(true);
    expect(await records()).toEqual([]);
    // One share, by id (the device's own sign-out, Passport Home's).
    await run('UPDATE vault_shares SET counter = 1, revoked_at = ?2 WHERE share_id = ?1 AND revoked_at IS NULL', shareId(10), NOW + 10);
    expect(await records()).toEqual([{ key: 210, app: 'app_day', pk: 110, at: NOW + 10 }]);
    // Many at once, by path (sign out other devices, a change of the linked sign-in methods): each keyed one, once.
    await run('UPDATE vault_shares SET revoked_at = ?1 WHERE revoked_at IS NULL AND path_hash = ?2 AND app_id = ?3', NOW + 20, PATH, 'app_day');
    expect(await records()).toEqual([
      { key: 210, app: 'app_day', pk: 110, at: NOW + 10 },
      { key: 211, app: 'app_day', pk: 111, at: NOW + 20 },
    ]);
    // The whole masked value, as on the share's row; the row's session public key is in no column of the record.
    const whole = await db.prepare('SELECT masked_pk FROM revoked_shares WHERE share_key = ?1').bind(key(10)).first<{ masked_pk: unknown }>();
    expect(bytes(whole!.masked_pk)).toEqual([...masked(10)]);
    const stored = (await db.prepare('SELECT * FROM revoked_shares').all<Record<string, unknown>>()).results;
    for (const r of stored) {
      expect(Object.keys(r).sort()).toEqual(['app_id', 'masked_pk', 'revoked_at', 'share_key']);
      for (const v of Object.values(r)) if (v instanceof ArrayBuffer || Array.isArray(v)) expect([10, 11]).not.toContain(bytes(v)[0]);
    }
  });

  it('a share with only one of the two values (no code writes one) leaves no record, rather than one without its mask', async () => {
    const was = await records();
    expect(await make(14, 'app_day', false)).toBe(true);
    expect(await make(15, 'app_day', false)).toBe(true);
    await run('UPDATE vault_shares SET revoked_key = ?2 WHERE share_id = ?1', shareId(14), key(14));
    await run('UPDATE vault_shares SET revoked_pk = ?2 WHERE share_id = ?1', shareId(15), masked(15));
    await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id IN (?2, ?3)', NOW + 25, shareId(14), shareId(15));
    expect(await records()).toEqual(was);
    await run('DELETE FROM vault_shares WHERE share_id IN (?1, ?2)', shareId(14), shareId(15));
  });

  it('staff’s incident command (one UPDATE over every live share) leaves one record per keyed share', async () => {
    const was = await records();
    expect(await make(16)).toBe(true);
    expect(await make(17, 'app_gone')).toBe(true);
    // packages/playbooks `revokeAllShares`, word for word.
    await run("UPDATE vault_shares SET revoked_at = CAST(strftime('%s','now') AS INTEGER) * 1000 WHERE revoked_at IS NULL");
    const now = await records();
    expect(now.filter((r) => !was.some((w) => w.key === r.key)).map((r) => [r.key, r.app, r.pk]).sort()).toEqual([
      [216, 'app_day', 116],
      [217, 'app_gone', 117],
    ]);
    await run('DELETE FROM revoked_shares WHERE share_key IN (?1, ?2)', key(16), key(17));
    await run('DELETE FROM vault_shares WHERE share_id IN (?1, ?2)', shareId(16), shareId(17));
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
    const put = 'INSERT INTO revoked_shares (share_key, app_id, masked_pk, revoked_at) VALUES (?1, ?2, ?3, ?4)';
    expect(await accepted(put, new Uint8Array(31), 'app_day', pk(1), NOW)).toBe(false);
    expect(await accepted(put, 'x'.repeat(32), 'app_day', pk(1), NOW)).toBe(false);
    expect(await accepted(put, key(10), 'app_day', pk(1), NOW)).toBe(false);
    expect(await accepted(put, key(50), 'no_such_app', pk(1), NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', new Uint8Array(31), NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', 'y'.repeat(32), NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', null, NOW)).toBe(false);
    expect(await accepted(put, key(51), 'app_day', pk(1), 0)).toBe(false);
    expect(await accepted('UPDATE vault_shares SET revoked_key = ?2 WHERE share_id = ?1', shareId(2), new Uint8Array(8))).toBe(false);
    expect(await accepted('UPDATE vault_shares SET revoked_pk = ?2 WHERE share_id = ?1', shareId(2), new Uint8Array(8))).toBe(false);
    expect(await make(20, 'app_gone')).toBe(true);
    await run('UPDATE vault_shares SET revoked_at = ?2 WHERE share_id = ?1', shareId(20), NOW + 30);
    expect((await records()).filter((r) => r.app === 'app_gone')).toEqual([{ key: 220, app: 'app_gone', pk: 120, at: NOW + 30 }]);
    await run("DELETE FROM apps WHERE id = 'app_gone'");
    expect((await records()).filter((r) => r.app === 'app_gone')).toEqual([]);
    expect((await records()).length).toBe(2);
  });

  it('the migrations applied again change nothing; its first statement a second time is refused', async () => {
    const [shares, recs] = [await rowsOf('vault_shares'), await records()];
    const names = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name);
    // Up to this file again: later migrations (0045 to 0047) are not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect((await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name)).toEqual(names);
    expect(await rowsOf('vault_shares')).toEqual(shares);
    expect(await records()).toEqual(recs);
    await expect(db.prepare(env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries[0]!).run()).rejects.toThrow(/duplicate column name/u);
  });
});
