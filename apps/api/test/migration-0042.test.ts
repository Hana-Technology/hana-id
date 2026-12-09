// Migration 0042 (D986 as decided on 2026-12-09): `fingerprint_withdrawals.spike_counted`. Applied to a database holding
// a counted and an uncounted report: both kept, each with spike_counted 0; the column takes only 0 or 1; the only
// change to the schema is the table's new column; applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0042_instant_signin_spike_age.sql';
type Obj = { type: string; name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const accepted = (sql: string): Promise<boolean> =>
  db
    .prepare(sql)
    .run()
    .then(
      () => true,
      () => false,
    );

let before: Map<string, Obj>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  await applyD1Migrations(db, migrations.slice(0, at));
  await db.batch([
    db.prepare("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (1, 0, 'vault', 's_a', 'hu_a', 1)"),
    db.prepare("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (2, 1, 'home', 's_a', 'hu_b', 0)"),
  ]);
  before = await schema();
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0042_instant_signin_spike_age', () => {
  it('keeps every report, each not spike-counted; the only schema change is the new column', async () => {
    expect((await db.prepare('SELECT user_id, counted, held, spike_counted FROM fingerprint_withdrawals ORDER BY id').all()).results).toEqual([
      { user_id: 'hu_a', counted: 1, held: 0, spike_counted: 0 },
      { user_id: 'hu_b', counted: 0, held: 1, spike_counted: 0 },
    ]);
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, o] of after) if (name !== 'fingerprint_withdrawals') expect(o, name).toEqual(before.get(name));
    expect(after.get('fingerprint_withdrawals')!.sql).toContain('spike_counted INTEGER NOT NULL DEFAULT 0 CHECK (spike_counted IN (0, 1))');
  });

  it('the column takes only 0 or 1', async () => {
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted, spike_counted) VALUES (3, 0, 'vault', 's_a', 'hu_c', 1, 1)")).toBe(true);
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted, spike_counted) VALUES (4, 0, 'vault', 's_a', 'hu_d', 1, 2)")).toBe(false);
  });

  it('applying the migrations again changes nothing', async () => {
    const s = await schema();
    // Up to this file again: a later migration (0043 rebuilds env_settings and env_setting_changes) is not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(s);
  });
});
