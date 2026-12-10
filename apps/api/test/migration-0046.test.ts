// Migration 0046 (D1008, D1004 item 5): an app's session length may be up to 7 days less 10 minutes. `apps` is not
// rebuilt (it is the parent of most tables, with ON DELETE CASCADE): its two limit columns are replaced by two new
// ones with the new CHECKs. Applied to a database holding apps on every kind of limits (the columns' own defaults,
// limits someone chose, the longest of before, a deleted app, a 'none'-mode app) with keys' worth of child rows (live
// and revoked shares, a ledger row): every app's row is equal column by column, no row of any other table changes
// (no cascade ran), the only schema object that changes is `apps` itself, the new range is taken and everything
// outside it still refused, and applying the migrations again changes nothing. Times are the test's own.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { IDLE_TTL_MIN_MS, LONG_SESSION_TTL_MAX_MS, SESSION_TTL_MAX_MS, SESSION_TTL_MIN_MS } from '../src/vault/settings.ts';

const db = env.FRESH_DB;
const FILE = '0046_session_ttl_week.sql';
const HOUR = 3_600_000;
const MIN = 60_000;
const OLD_MAX = 23 * HOUR + 50 * MIN;
const NEW_MAX = 7 * 24 * HOUR - 10 * MIN;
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
const shareId = (n: number) => new Uint8Array(16).fill(n);

let before: Map<string, Obj>;
let beforeApps: Record<string, unknown>[];
let beforeColumns: Awaited<ReturnType<typeof columns>>;
let beforeRows: Record<string, unknown[]>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // 0047 (D1014, the record of revoked shares emptied) follows it; the API's deploy requires the last one's name
  // (package.json `deploy`).
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0), ('sl', 'org_b', 'live', 1, 1, 1, 0)");
  // The columns' own defaults (12 h and 2 h, by naming neither), limits someone chose, the longest of before, the
  // shortest of each, a deleted app, a 'none'-mode app.
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids) VALUES
       ('app_default', 'Default', 'st', 'org_a', 'pk_test_Dddddddddddddddddddddd', 10, 'hana', 'scope'),
       ('app_gone', 'Gone', 'st', 'org_a', 'pk_test_Gggggggggggggggggggggg', 11, 'hana', 'scope')`,
  );
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids, session_ttl_ms, idle_ttl_ms, settings_version) VALUES
       ('app_chosen', 'Chosen', 'sl', 'org_b', 'pk_live_Cccccccccccccccccccccc', 12, 'hana', 'scope', ?1, ?2, 4),
       ('app_longest', 'Longest', 'st', 'org_a', 'pk_test_Llllllllllllllllllllll', 13, 'hana', 'scope', ?3, ?3, 2),
       ('app_shortest', 'Shortest', 'st', 'org_a', 'pk_test_Ssssssssssssssssssssss', 14, 'hana', 'scope', ?4, ?5, 0),
       ('app_none', 'None', 'st', 'org_a', 'pk_test_Nnnnnnnnnnnnnnnnnnnnnn', 15, 'hana', 'scope', ?3, ?5, 1)`,
    2 * HOUR,
    HOUR,
    OLD_MAX,
    HOUR,
    15 * MIN,
  );
  await run("UPDATE apps SET deleted_at = 5 WHERE id = 'app_gone'");
  await run("UPDATE apps SET persistence = 'none' WHERE id = 'app_none'");
  // Before it, a length over 23 h 50 min is refused (why this migration exists).
  expect(await accepted("UPDATE apps SET session_ttl_ms = ?1 WHERE id = 'app_longest'", OLD_MAX + 1)).toBe(false);
  expect(await accepted("UPDATE apps SET session_ttl_ms = ?1 WHERE id = 'app_longest'", NEW_MAX)).toBe(false);
  // Child rows a cascade from `apps` would delete: a ledger row, a live share, and a revoked share with its record.
  await run("INSERT INTO app_changes (at, org_id, app_id, scope_id, kind, detail_json, actor_kind, actor_id, request_id) VALUES (1, 'org_b', 'app_chosen', 'sl', 'settings.changed', '{\"sessionTtlMs\":7200000}', 'member', 'usr_1', 'r_before')");
  const insert =
    'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_key, revoked_pk) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 3, ?7, ?8, ?9, ?10, ?11)';
  await run(insert, shareId(1), 'app_longest', new Uint8Array(32).fill(1), new Uint8Array(32).fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + OLD_MAX, T0 + OLD_MAX, new Uint8Array(32).fill(3), new Uint8Array(32).fill(4));
  await run(insert, shareId(2), 'app_chosen', new Uint8Array(32).fill(2), new Uint8Array(32).fill(9), 'https://partner.example', new Uint8Array(60).fill(7), T0, T0 + HOUR, T0 + 2 * HOUR, new Uint8Array(32).fill(5), new Uint8Array(32).fill(6));
  await run('UPDATE vault_shares SET revoked_at = ?1 WHERE share_id = ?2', T0 + MIN, shareId(2));
  expect((await db.prepare('SELECT COUNT(*) AS n FROM revoked_shares').first<{ n: number }>())!.n).toBe(1);

  before = await schema();
  beforeApps = await appRows();
  beforeColumns = await columns();
  beforeRows = Object.fromEntries(await Promise.all(otherTables(before).map(async (t) => [t, await rowsOf(t)])));
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0046_session_ttl_week', () => {
  it('the figures: the API’s own ranges, and the file’s statements never drop, delete from or rebuild `apps`', () => {
    expect([SESSION_TTL_MIN_MS, SESSION_TTL_MAX_MS, LONG_SESSION_TTL_MAX_MS, IDLE_TTL_MIN_MS]).toEqual([HOUR, OLD_MAX, NEW_MAX, 15 * MIN]);
    expect(NEW_MAX).toBe(604_200_000);
    const sql = env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries.join('\n').replace(/--[^\n]*/gu, '');
    // The only numbers of milliseconds: the two defaults, the two lower bounds and the new upper bound.
    expect([...new Set(sql.match(/\b\d{6,}\b/gu))].sort()).toEqual(['3600000', '43200000', '604200000', '7200000', '900000']);
    // The one table created and dropped is the copy's own check; `apps` is only ever ALTERed and UPDATEd.
    expect(sql.match(/\bDROP\s+TABLE\s+(\w+)/giu)).toEqual(['DROP TABLE ledger_copy_check']);
    expect(sql.match(/\bCREATE\s+TABLE\s+(\w+)/giu)).toEqual(['CREATE TABLE ledger_copy_check']);
    expect(sql).not.toMatch(/\b(DELETE|REPLACE|PRAGMA)\b/iu);
    expect(sql.match(/\bUPDATE\s+(\w+)/giu)).toEqual(['UPDATE apps']);
  });

  it('every app keeps its row exactly, its two limits included (the defaults, chosen ones, the longest, a deleted app, a ‘none’-mode app)', async () => {
    expect(await appRows()).toEqual(beforeApps);
    expect((await db.prepare('SELECT id, session_ttl_ms, idle_ttl_ms, settings_version FROM apps ORDER BY id').all()).results).toEqual([
      { id: 'app_chosen', session_ttl_ms: 2 * HOUR, idle_ttl_ms: HOUR, settings_version: 4 },
      { id: 'app_default', session_ttl_ms: 12 * HOUR, idle_ttl_ms: 2 * HOUR, settings_version: 0 },
      { id: 'app_gone', session_ttl_ms: 12 * HOUR, idle_ttl_ms: 2 * HOUR, settings_version: 0 },
      { id: 'app_longest', session_ttl_ms: OLD_MAX, idle_ttl_ms: OLD_MAX, settings_version: 2 },
      { id: 'app_none', session_ttl_ms: OLD_MAX, idle_ttl_ms: 15 * MIN, settings_version: 1 },
      { id: 'app_shortest', session_ttl_ms: HOUR, idle_ttl_ms: 15 * MIN, settings_version: 0 },
    ]);
  });

  it('no row of any other table changes: no cascade ran (shares, the record of a revoked share, the ledger row all stay)', async () => {
    const tables = otherTables(await schema());
    expect(tables).toEqual(otherTables(before));
    expect(tables).toEqual(expect.arrayContaining(['vault_shares', 'revoked_shares', 'app_changes', 'scopes', 'app_keys', 'app_origins']));
    for (const t of tables) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
    expect(beforeRows.vault_shares).toHaveLength(2);
    expect(beforeRows.revoked_shares).toHaveLength(1);
    expect(beforeRows.app_changes).toHaveLength(1);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });

  it('the only schema object that changes is `apps`: same columns, the two limits now last, with 0003’s defaults and the new CHECKs', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, o] of after) if (name !== 'apps') expect(o, name).toEqual(before.get(name));
    const cols = await columns();
    const byName = (list: typeof cols) => [...list].sort((a, b) => a.name.localeCompare(b.name));
    expect(byName(cols)).toEqual(byName(beforeColumns));
    expect(cols.slice(-2)).toEqual([
      { name: 'session_ttl_ms', type: 'INTEGER', notnull: 1, dflt_value: '43200000' },
      { name: 'idle_ttl_ms', type: 'INTEGER', notnull: 1, dflt_value: '7200000' },
    ]);
    // Every other column keeps its place.
    expect(cols.slice(0, -2).map((c) => c.name)).toEqual(beforeColumns.map((c) => c.name).filter((n) => n !== 'session_ttl_ms' && n !== 'idle_ttl_ms'));
    const sql = after.get('apps')!.sql!;
    expect(sql).toContain('CHECK (session_ttl_ms BETWEEN 3600000 AND 604200000)');
    expect(sql).toContain('CHECK (idle_ttl_ms >= 900000 AND idle_ttl_ms <= session_ttl_ms)');
    expect(sql).not.toContain('85800000');
    expect(sql).not.toContain('_new');
    // The columns' own DEFAULTs are still 12 h and 2 h (no writer reaches them: every INSERT names both).
    await run("INSERT INTO apps (id, name, scope_id, org_id, publishable_key, user_ids) VALUES ('app_bare', 'Bare', 'st', 'org_a', 'pk_test_Bbbbbbbbbbbbbbbbbbbbbb', 'scope')");
    expect(await db.prepare("SELECT session_ttl_ms, idle_ttl_ms FROM apps WHERE id = 'app_bare'").first()).toEqual({ session_ttl_ms: 12 * HOUR, idle_ttl_ms: 2 * HOUR });
  });

  it('the new range, to the millisecond: 1 hour to 7 days less 10 minutes; the idle limit 15 minutes up to the app’s own length', async () => {
    const set = (session: number, idle: number) => accepted("UPDATE apps SET session_ttl_ms = ?1, idle_ttl_ms = ?2 WHERE id = 'app_bare'", session, idle);
    for (const s of [HOUR, OLD_MAX, OLD_MAX + 1, 24 * HOUR, 3 * 24 * HOUR, NEW_MAX - 1, NEW_MAX]) expect(await set(s, 15 * MIN), String(s)).toBe(true);
    for (const s of [0, HOUR - 1, NEW_MAX + 1, 7 * 24 * HOUR, 30 * 24 * HOUR]) expect(await set(s, 15 * MIN), String(s)).toBe(false);
    expect(await set(NEW_MAX, NEW_MAX)).toBe(true);
    expect(await set(NEW_MAX, NEW_MAX + 1)).toBe(false);
    expect(await set(2 * HOUR, 2 * HOUR + 1)).toBe(false);
    expect(await set(2 * HOUR, 15 * MIN - 1)).toBe(false);
    // A length lowered under the idle limit alone is refused, as before.
    expect(await set(NEW_MAX, NEW_MAX)).toBe(true);
    expect(await accepted("UPDATE apps SET session_ttl_ms = ?1 WHERE id = 'app_bare'", HOUR)).toBe(false);
    // The triggers on `apps` are the ones it had (the schema is equal above) and still fire: an app's ids rule is fixed.
    expect(await accepted("UPDATE apps SET user_ids = 'app' WHERE id = 'app_bare'")).toBe(false);
    await run("UPDATE apps SET session_ttl_ms = ?1, idle_ttl_ms = ?2 WHERE id = 'app_bare'", 12 * HOUR, 2 * HOUR);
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
