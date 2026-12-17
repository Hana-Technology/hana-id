// Migration 0060 (D1162 part B): `vault_shares.session_checked_at` and `session_check_counter`, when (and by which
// counter move) an unlock or wake last claimed the background read of the share's session (vault/session-check.ts).
// Applied to a database at the migration before it holding shares of every state: the two columns are added, NULL on every row that was there (no backfill: NULL counts `created_at` as the last check), and
// nothing else of the table, its rows or the schema changes. The API's deploy requires its name (package.json `deploy`);
// 0057 to 0059 come from other branches, so its place is checked by name, not as the last.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0060_share_session_checked.sql';
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const shares = async () => (await db.prepare('SELECT * FROM vault_shares ORDER BY rowid').all()).results as Record<string, unknown>[];
const shareId = (n: number) => new Uint8Array(16).fill(n);

let before: Map<string, Obj>;
let sharesBefore: Record<string, unknown>[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  const now = Date.now();
  await db.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s1', 'org_legacy', 'test', 1, 1, 1)").run();
  await db.prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan) VALUES ('app_a', 'A', 's1', 'pk_test_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'active', 'free')").run();
  // Live (with and without an open time), revoked and blanked, expired.
  for (const [n, revoked, enc, opened] of [
    [1, null, new Uint8Array(60).fill(7), now - 7_200_000],
    [2, now - 1000, new Uint8Array(0), null],
    [3, null, new Uint8Array(60).fill(8), null],
  ] as const) {
    await db
      .prepare(
        `INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_at, last_opened_at, last_approved_at, session_opened_at)
         VALUES (?1, 'app_a', ?2, ?3, 'https://partner.example', ?4, 1, ?5, ?6, ?7, ?8, ?9, ?6, ?6, ?10)`,
      )
      .bind(shareId(n), new Uint8Array(32).fill(n), new Uint8Array(32).fill(9), enc, n, now - n * 3_600_000, now + 3_600_000, n === 3 ? now - 1 : now + 7_200_000, revoked, opened)
      .run();
  }
  before = await schema();
  sharesBefore = await shares();
  expect(sharesBefore).toHaveLength(3);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0060_share_session_checked', () => {
  it('vault_shares gains session_checked_at and session_check_counter, NULL on every row that was there; every other value is unchanged', async () => {
    expect(await shares()).toEqual(sharesBefore.map((r) => ({ ...r, session_checked_at: null, session_check_counter: null })));
    const was = before.get('vault_shares')!.sql!;
    const is = (await schema()).get('vault_shares')!.sql!;
    expect(is.startsWith(was.slice(0, was.lastIndexOf(')')))).toBe(true);
    expect(is.slice(was.lastIndexOf(')'))).toMatch(/^, session_checked_at INTEGER, session_check_counter INTEGER\)$/u);
  });

  it('nothing else in the schema changes', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, obj] of before) if (name !== 'vault_shares') expect(after.get(name), name).toEqual(obj);
  });

  it('applying the migrations again changes nothing', async () => {
    const at = await schema();
    const rows = await shares();
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(at);
    expect(await shares()).toEqual(rows);
  });
});
