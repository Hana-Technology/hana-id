// Migration 0057 (D1144, phase 3 of D1132): `app_activity_days`, the browser-counted approvals. Applied to a database at
// 0056: only the new table, its index and its triggers are added; nothing else in the schema changes. Its CHECKs refuse
// every malformed id, day, chain, kind, outcome and count, and every one of core's approval kinds fits its kind CHECK;
// its triggers keep a row's keys fixed and its count only growing (the API's upsert adds to it), and refuse a delete
// before 25 months or 30 days after the app's deletion, by the database's clock. It holds no column for a session,
// share, user, address or web address. It is the last migration (the API's deploy requires its name). Applying the
// migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { ACTIVITY_KINDS as APPROVAL_KINDS } from '@hana-id/core/activity';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0057_app_activity_days.sql';
const DAY = 86_400_000;
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const accepted = (sql: string, ...binds: unknown[]): Promise<boolean> =>
  db
    .prepare(sql)
    .bind(...binds)
    .run()
    .then(
      () => true,
      () => false,
    );

interface Row {
  app_id: unknown;
  org_id: unknown;
  day: unknown;
  chain: unknown;
  kind: unknown;
  outcome: unknown;
  n: unknown;
}
const row = (o: Partial<Row> = {}): Row => ({ app_id: 'app_a1', org_id: 'org_a', day: '2026-12-01', chain: 'evm', kind: 'evm_tx', outcome: 'shown', n: 3, ...o });
const insert = (r: Row) => accepted('INSERT INTO app_activity_days (app_id, org_id, day, chain, kind, outcome, n) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)', ...Object.values(r));
const nOf = async (r: Partial<Row> = {}) => {
  const x = row(r);
  return (await db.prepare('SELECT n FROM app_activity_days WHERE app_id = ?1 AND day = ?2 AND chain = ?3 AND kind = ?4 AND outcome = ?5').bind(x.app_id, x.day, x.chain, x.kind, x.outcome).first<{ n: number }>())?.n ?? null;
};

let before: Map<string, Obj>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  expect(at).toBe(migrations.length - 1);
  await applyD1Migrations(db, migrations.slice(0, at));
  before = await schema();
  await applyD1Migrations(db, migrations.slice(0, at + 1));
  const now = Date.now();
  await db.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s_a', 'org_a', 'test', NULL, 1, 1)").run();
  for (const [id, deleted] of [
    ['app_a1', null],
    ['app_gone31', now - 31 * DAY],
    ['app_gone29', now - 29 * DAY],
  ] as const) {
    await db
      .prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan, org_id, created_by_kind, deleted_at) VALUES (?1, ?1, 's_a', ?2, 'active', 'free', 'org_a', 'platform', ?3)")
      .bind(id, `pk_test_${id.padEnd(32, 'x')}`, deleted)
      .run();
  }
});

describe('migration 0057_app_activity_days', () => {
  it('adds only the table, its index and its triggers; the rest of the schema is unchanged', async () => {
    const after = await schema();
    for (const [name, o] of before) expect(after.get(name), name).toEqual(o);
    const added = ['app_activity_days', 'app_activity_days_day', 'app_activity_days_keys_fixed', 'app_activity_days_only_grows', 'app_activity_days_no_early_delete'];
    expect([...after.keys()].sort()).toEqual([...before.keys(), ...added].sort());
  });

  it('counts only: no column for a session, share, user, address, message, amount or web address', async () => {
    const { results } = await db.prepare("SELECT name FROM pragma_table_info('app_activity_days') ORDER BY cid").all<{ name: string }>();
    expect(results.map((c) => c.name)).toEqual(['app_id', 'org_id', 'day', 'chain', 'kind', 'outcome', 'n']);
  });

  it('takes a well-formed row (every one of the approval window’s kinds), and refuses every malformed field', async () => {
    expect(await insert(row())).toBe(true);
    for (const [i, kind] of APPROVAL_KINDS.entries()) expect(await insert(row({ kind, day: `2026-11-${String(i + 1).padStart(2, '0')}` })), kind).toBe(true);
    const bad: [string, Partial<Row>][] = [
      ['an app id without app_', { app_id: 'a1' }],
      ['an org id without org_', { org_id: 'legacy' }],
      ['an impossible day', { day: '2026-02-30' }],
      ['a month', { day: '2026-12' }],
      ['a time', { day: '2026-12-01T10:00' }],
      ['an unknown chain', { chain: 'bitcoin' }],
      ['a chain in capitals', { chain: 'EVM' }],
      ['an unknown outcome', { outcome: 'closed' }],
      ['a kind in capitals', { kind: 'EVM_TX' }],
      ['a kind with a space', { kind: 'evm tx' }],
      ['a kind starting with a digit', { kind: '1evm' }],
      ['a kind of 33 characters', { kind: 'k'.repeat(33) }],
      ['an empty kind', { kind: '' }],
      ['an address in the kind', { kind: '0xcd2a3d9f938e13cd947ec05abc7fe734df8dd826' }],
      ['a count of 0', { n: 0, day: '2026-12-02' }],
      ['a negative count', { n: -1, day: '2026-12-02' }],
      ['a fractional count', { n: 1.5, day: '2026-12-02' }],
      ['a count as text', { n: 'three', day: '2026-12-02' }],
      ['a count over 10^12', { n: 1_000_000_000_001, day: '2026-12-02' }],
      ['no count', { n: null, day: '2026-12-02' }],
    ];
    for (const [why, o] of bad) expect(await insert(row(o)), why).toBe(false);
    // The same key twice is refused (the API adds to the row instead).
    expect(await insert(row())).toBe(false);
  });

  it('the API’s upsert adds to a row; a count never goes down; a row’s keys never change', async () => {
    const upsert = (n: number) =>
      accepted(
        "INSERT INTO app_activity_days (app_id, org_id, day, chain, kind, outcome, n) VALUES ('app_a1', 'org_a', '2026-12-01', 'evm', 'evm_tx', 'shown', ?1) ON CONFLICT (app_id, day, chain, kind, outcome) DO UPDATE SET n = app_activity_days.n + excluded.n",
        n,
      );
    expect(await upsert(1)).toBe(true);
    expect(await upsert(2)).toBe(true);
    expect(await nOf()).toBe(6);
    expect(await accepted("UPDATE app_activity_days SET n = 5 WHERE app_id = 'app_a1' AND day = '2026-12-01' AND kind = 'evm_tx' AND outcome = 'shown'")).toBe(false);
    expect(await accepted("UPDATE app_activity_days SET n = 7 WHERE app_id = 'app_a1' AND day = '2026-12-01' AND kind = 'evm_tx' AND outcome = 'shown'")).toBe(true);
    for (const set of ["app_id = 'app_a2'", "org_id = 'org_b'", "day = '2026-12-09'", "chain = 'stellar'", "kind = 'eip712'", "outcome = 'approved'"]) {
      expect(await accepted(`UPDATE app_activity_days SET ${set} WHERE app_id = 'app_a1' AND day = '2026-12-01' AND kind = 'evm_tx' AND outcome = 'shown'`), set).toBe(false);
    }
    expect(await nOf()).toBe(7);
  });

  it('a delete is refused before 25 months, and allowed past them or 30 days after the app’s deletion, by the database’s clock', async () => {
    const oldest = (await db.prepare("SELECT date('now', '-25 months') AS d").first<{ d: string }>())!.d;
    const older = (await db.prepare("SELECT date('now', '-25 months', '-1 day') AS d").first<{ d: string }>())!.d;
    for (const day of [oldest, older]) expect(await insert(row({ day })), day).toBe(true);
    for (const app of ['app_gone31', 'app_gone29']) expect(await insert(row({ app_id: app, day: '2026-12-05' })), app).toBe(true);
    const del = (app: string, day: string) => accepted("DELETE FROM app_activity_days WHERE app_id = ?1 AND day = ?2 AND kind = 'evm_tx' AND outcome = 'shown'", app, day);
    expect(await del('app_a1', oldest)).toBe(false);
    expect(await del('app_a1', '2026-12-01')).toBe(false);
    expect(await del('app_gone29', '2026-12-05')).toBe(false);
    expect(await del('app_a1', older)).toBe(true);
    expect(await del('app_gone31', '2026-12-05')).toBe(true);
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = (await db.prepare('SELECT * FROM app_activity_days ORDER BY rowid').all()).results;
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    expect(await schema()).toEqual(now);
    expect((await db.prepare('SELECT * FROM app_activity_days ORDER BY rowid').all()).results).toEqual(kept);
  });
});
