// Migration 0055 (D1132 phase 2, PR 505's review): one partial index, `apps_platform_org_id` on `apps (org_id, id)` for
// the platform's live apps, for the platform usage report's keyset walk (src/platform/usage.ts). Applied to a database
// at the migration before it holding apps: the index is added and nothing else changes (every other object's SQL,
// every row); the walk's shape (one org's live platform apps from an id on, in id order) is served by it with no sort,
// and a read without the platform's terms can't use it (so no other read of `apps` changes plan). It is the last migration (the API's deploy requires its
// name). Applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0055_platform_apps_index.sql';
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async () => (await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results;
const apps = async () => (await db.prepare('SELECT * FROM apps ORDER BY id').all()).results;

let schemaBefore: Obj[];
let appsBefore: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Followed by 0056 (D1141), the last migration, which the API's deploy requires (package.json `deploy`).
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  await db.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('sa', 'org_a', 'test', NULL, 1, 1), ('sb', 'org_b', 'test', NULL, 1, 1)").run();
  for (const [id, scope, org] of [
    ['app_a2', 'sa', 'org_a'],
    ['app_a1', 'sa', 'org_a'],
    ['app_b1', 'sb', 'org_b'],
  ] as const) {
    await db
      .prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan, org_id, created_by_kind) VALUES (?1, ?1, ?2, ?3, 'active', 'free', ?4, 'platform')")
      .bind(id, scope, `pk_test_${id.padEnd(32, 'x')}`, org)
      .run();
  }
  schemaBefore = await schema();
  appsBefore = await apps();
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0055_platform_apps_index', () => {
  it('adds `apps_platform_org_id` on apps (org_id, id), and nothing else changes', async () => {
    const after = await schema();
    const added = after.filter((o) => !schemaBefore.some((b) => b.name === o.name));
    expect(added.map((o) => [o.type, o.name, o.tbl_name])).toEqual([['index', 'apps_platform_org_id', 'apps']]);
    expect(after.filter((o) => o.name !== 'apps_platform_org_id')).toEqual(schemaBefore);
    const cols = (await db.prepare("SELECT name FROM pragma_index_info('apps_platform_org_id') ORDER BY seqno").all<{ name: string }>()).results.map((r) => r.name);
    expect(cols).toEqual(['org_id', 'id']);
    expect(after.find((o) => o.name === 'apps_platform_org_id')!.sql).toBe("CREATE INDEX apps_platform_org_id ON apps (org_id, id) WHERE created_by_kind = 'platform' AND deleted_at IS NULL");
    expect(await apps()).toEqual(appsBefore);
  });

  it('serves the report’s walk: one org’s live platform apps from an id on, in id order, with no sort; nothing else', async () => {
    const other = "SELECT id FROM apps WHERE org_id = 'org_a' AND id >= 'app_a1' AND deleted_at IS NULL ORDER BY id";
    const otherPlan = (await db.prepare(`EXPLAIN QUERY PLAN ${other}`).all<{ detail: string }>()).results.map((r) => r.detail);
    expect(otherPlan.join('\n')).not.toContain('apps_platform_org_id');
    const sql = "SELECT id FROM apps WHERE org_id = 'org_a' AND created_by_kind = 'platform' AND deleted_at IS NULL AND id >= 'app_a1' ORDER BY id";
    const plan = (await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all<{ detail: string }>()).results.map((r) => r.detail);
    expect(plan.join('\n')).toMatch(/USING (COVERING )?INDEX apps_platform_org_id \(org_id=\? AND id>\?\)/u);
    expect(plan.join('\n')).not.toMatch(/TEMP B-TREE/u);
    expect((await db.prepare(sql).all<{ id: string }>()).results.map((r) => r.id)).toEqual(['app_a1', 'app_a2']);
  });

  it('applying the migrations again changes nothing', async () => {
    const before = await schema();
    // Up to this file: a later one (0056) adds its own table.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(before);
  });
});
