// Migration 0058 (D1158, phase 4 of D1132): `app_usage_days.pilot_json`, the real-money pilot's signatures by chain.
// Applied to a database at 0057 holding a roll-up row: the row is kept with `{}`, only `app_usage_days` changes (one
// column), and every other object of the schema is unchanged. Its CHECK takes only a JSON object of `evm` and
// `stellar` counts from 1 to 10^12 (every chain a `mainnet_signature` row may carry), and refuses any other member, an
// amount-like value, an address, a zero, a negative, a fraction, an escape, a space and a key twice. The table's
// triggers still cover the column: a final row's `pilot_json` never changes. It is the last migration (the API's
// deploy requires its name). Applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { PILOT_SIGNATURE_CHAINS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0058_app_usage_pilot.sql';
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
const COUNTS = 'sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors';
const insert = (period: string, pilot: unknown, final = 0) =>
  accepted(
    `INSERT INTO app_usage_days (app_id, period, org_id, scope_id, ${COUNTS}, failures_json, computed_at, final, pilot_json) VALUES ('app_a1', ?1, 'org_a', 's_a', 0, 0, 0, 0, 0, 0, 0, 0, 0, '{}', 1, ?2, ?3)`,
    period,
    final,
    pilot,
  );
const setPilot = (period: string, pilot: unknown) => accepted("UPDATE app_usage_days SET pilot_json = ?2 WHERE app_id = 'app_a1' AND period = ?1", period, pilot);
const pilotOf = async (period: string) => (await db.prepare("SELECT pilot_json AS j FROM app_usage_days WHERE app_id = 'app_a1' AND period = ?1").bind(period).first<{ j: string }>())?.j ?? null;

let before: Map<string, Obj>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  await db.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s_a', 'org_a', 'test', NULL, 1, 1)").run();
  await db
    .prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan, org_id, created_by_kind) VALUES ('app_a1', 'A', 's_a', ?1, 'active', 'free', 'org_a', 'platform')")
    .bind(`pk_test_${'a'.repeat(32)}`)
    .run();
  await db
    .prepare(`INSERT INTO app_usage_days (app_id, period, org_id, scope_id, ${COUNTS}, failures_json, computed_at, final) VALUES ('app_a1', '2026-11-01', 'org_a', 's_a', 3, 2, 1, 0, 1, 2, 4, 1, 0, '{"rate_limited":1}', 5, 1)`)
    .run();
  before = await schema();
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0058_app_usage_pilot', () => {
  it('adds only the column to app_usage_days; every other object, trigger and index is unchanged; the old row reads {}', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, o] of before) if (name !== 'app_usage_days') expect(after.get(name), name).toEqual(o);
    expect(after.get('app_usage_days')!.sql).toContain('pilot_json');
    const cols = (await db.prepare("SELECT name FROM pragma_table_info('app_usage_days')").all<{ name: string }>()).results.map((c) => c.name);
    expect(cols.at(-1)).toBe('pilot_json');
    // No column for an amount, an address, a user, a network or a transaction.
    expect(cols.filter((c) => /usd|amount|address|user_id|network|hash|request/u.test(c))).toEqual([]);
    expect(await db.prepare("SELECT sign_ins, failures_json, final, pilot_json FROM app_usage_days WHERE period = '2026-11-01'").first()).toEqual({ sign_ins: 3, failures_json: '{"rate_limited":1}', final: 1, pilot_json: '{}' });
  });

  it('takes counts of each chain a pilot signature can carry, alone or together', async () => {
    expect(PILOT_SIGNATURE_CHAINS).toEqual(['evm', 'stellar']);
    expect(await insert('2026-12-01', '{"evm":2}')).toBe(true);
    expect(await insert('2026-12-02', '{"stellar":1}')).toBe(true);
    expect(await insert('2026-12-03', '{"evm":1000000000000,"stellar":7}')).toBe(true);
    expect(await insert('2026-12', '{}')).toBe(true);
    expect(await pilotOf('2026-12-03')).toBe('{"evm":1000000000000,"stellar":7}');
  });

  it.each([
    ['another chain', '{"near":1}'],
    ['solana', '{"solana":1}'],
    ['sui', '{"sui":1}'],
    ['a zero', '{"evm":0}'],
    ['a negative', '{"evm":-1}'],
    ['a fraction', '{"evm":1.5}'],
    ['an exponent', '{"evm":1e3}'],
    ['past 10^12', '{"evm":1000000000001}'],
    ['a count as text', '{"evm":"2"}'],
    ['an amount', '{"evm":2,"usd":5}'],
    ['an amount by chain', '{"evm":{"n":2,"usd_micros":1000}}'],
    ['an address', '{"evm":1,"address":"0xabc"}'],
    ['a key twice', '{"evm":1,"evm":2}'],
    ['a space', '{"evm": 1}'],
    ['an escape', '{"ev\\u006d":1}'],
    ['an array', '[1]'],
    ['not JSON', 'evm:1'],
    ['NULL', null],
    ['a number', 1],
    ['too long', `{"evm":1${' '.repeat(60)}}`],
  ])('refuses %s', async (_what, pilot) => {
    expect(await insert('2026-11-15', pilot)).toBe(false);
    expect(await setPilot('2026-12-01', pilot)).toBe(false);
    expect(await pilotOf('2026-12-01')).toBe('{"evm":2}');
  });

  it('a final row’s pilot_json never changes (the table’s own trigger), and an open row’s does', async () => {
    expect(await setPilot('2026-11-01', '{"evm":1}')).toBe(false);
    expect(await pilotOf('2026-11-01')).toBe('{}');
    expect(await insert('2026-11-01', '{"evm":1}')).toBe(false);
    expect(await setPilot('2026-12-01', '{"evm":3}')).toBe(true);
    expect(await pilotOf('2026-12-01')).toBe('{"evm":3}');
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = (await db.prepare('SELECT * FROM app_usage_days ORDER BY rowid').all()).results;
    // Up to this file again: a later one (0059) adds its own table.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect((await db.prepare('SELECT * FROM app_usage_days ORDER BY rowid').all()).results).toEqual(kept);
  });
});
