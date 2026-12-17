// Migration 0057 (D1144, phase 3 of D1132): `app_activity_days`, the browser-counted approvals. Applied to a database at
// 0056: only the new table, its index and its triggers are added; nothing else in the schema changes. One row per app
// and period (a day or a month) holding a JSON object of `chain:kind` members; its CHECKs and triggers refuse every
// malformed id, period, object and member (not text, an escape or NUL, a space, a chain or kind out of form, the four
// counts, a key twice), and every one of core's approval kinds fits; its triggers keep a row's keys fixed and no count
// shrinking or disappearing, by UPDATE and by INSERT OR REPLACE / REPLACE INTO alike (the API's upsert adds to them),
// and refuse a delete before 25 months or 30 days after the app's deletion, by the database's clock. It holds no column for a session,
// share, user, address or web address. It is followed by 0058 (the API's deploy requires the last one's name). Applying the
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
  period: unknown;
  approvals_json: unknown;
}
type Members = Record<string, unknown>;
const M: Members = { 'evm:evm_tx': [3, 1, 0, 0] };
const row = (o: Partial<Row> & { m?: Members } = {}): Row => {
  const { m, ...rest } = o;
  return { app_id: 'app_a1', org_id: 'org_a', period: '2026-12-01', approvals_json: JSON.stringify(m ?? M), ...rest };
};
const insert = (r: Row, verb = 'INSERT') => accepted(`${verb} INTO app_activity_days (app_id, org_id, period, approvals_json) VALUES (?1, ?2, ?3, ?4)`, r.app_id, r.org_id, r.period, r.approvals_json);
const update = (m: Members, where = "app_id = 'app_a1' AND period = '2026-12-01'") => accepted(`UPDATE app_activity_days SET approvals_json = ?1 WHERE ${where}`, JSON.stringify(m));
const stored = async (period = '2026-12-01', app = 'app_a1') =>
  (await db.prepare('SELECT org_id, approvals_json AS j FROM app_activity_days WHERE app_id = ?1 AND period = ?2').bind(app, period).first<{ org_id: string; j: string }>()) ?? null;

let before: Map<string, Obj>;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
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
    const added = [
      'app_activity_days',
      'app_activity_days_period',
      'app_activity_days_shape',
      'app_activity_days_shape_update',
      'app_activity_days_only_grows',
      'app_activity_days_no_replace',
      'app_activity_days_keys_fixed',
      'app_activity_days_no_early_delete',
    ];
    expect([...after.keys()].sort()).toEqual([...before.keys(), ...added].sort());
  });

  it('one row per app and period, counts only: no column for a session, share, user, address, message, amount or web address', async () => {
    const { results } = await db.prepare("SELECT name, pk FROM pragma_table_info('app_activity_days') ORDER BY cid").all<{ name: string; pk: number }>();
    expect(results.map((c) => c.name)).toEqual(['app_id', 'period', 'org_id', 'approvals_json']);
    expect(results.filter((c) => c.pk > 0).map((c) => c.name)).toEqual(['app_id', 'period']);
  });

  it('takes a well-formed row (a day or a month; every one of the approval window’s kinds), and refuses every malformed field or member', async () => {
    expect(await insert(row())).toBe(true);
    expect(await insert(row({ period: '2026-12' }))).toBe(true);
    expect(await insert(row({ period: '2026-11-30', m: Object.fromEntries(APPROVAL_KINDS.map((kind, i) => [`${i % 2 ? 'evm' : 'stellar'}:${kind}`, [1, 0, 0, 0]])) }))).toBe(true);
    const p = { period: '2026-10-02' };
    const bad: [string, Partial<Row> & { m?: Members }][] = [
      ['an app id without app_', { app_id: 'a1', period: '2026-10-01' }],
      ['an org id without org_', { org_id: 'legacy', period: '2026-10-01' }],
      ['an impossible day', { period: '2026-02-30' }],
      ['an impossible month', { period: '2026-13' }],
      ['a time', { period: '2026-12-01T10:00' }],
      ['a year', { period: '2026' }],
      ['not JSON', { ...p, approvals_json: 'shown=3' }],
      ['an array, not an object', { ...p, approvals_json: '[[1,0,0,0]]' }],
      ['a blob', { ...p, approvals_json: new Uint8Array([123, 125]) }],
      ['a number', { ...p, approvals_json: 7 }],
      ['an empty object', { ...p, m: {} }],
      ['33 members', { ...p, m: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`evm:k${i}`, [1, 0, 0, 0]])) }],
      ['a key twice', { ...p, approvals_json: '{"evm:evm_tx":[1,0,0,0],"evm:evm_tx":[2,0,0,0]}' }],
      ['a space', { ...p, approvals_json: '{"evm:evm_tx": [1,0,0,0]}' }],
      ['a NUL in the kind (escaped)', { ...p, approvals_json: '{"evm:evm\\u0000tx":[1,0,0,0]}' }],
      ['a NUL in the chain (raw)', { ...p, approvals_json: '{"evm\u0000:evm_tx":[1,0,0,0]}' }],
      ['a newline in the kind (escaped)', { ...p, approvals_json: '{"evm:evm\\ntx":[1,0,0,0]}' }],
      ['an address as a member', { ...p, m: { 'evm:evm_tx': [1, 0, 0, 0], 'evm:x0xcd2a3d9f938e13cd947ec05abc7fe734df8dd826': [1, 0, 0, 0], '0xcd2a': [1, 0, 0, 0] } }],
      ['no colon', { ...p, m: { evm_tx: [1, 0, 0, 0] } }],
      ['an unknown chain', { ...p, m: { 'bitcoin:btc_tx': [1, 0, 0, 0] } }],
      ['a chain in capitals', { ...p, m: { 'EVM:evm_tx': [1, 0, 0, 0] } }],
      ['a kind in capitals', { ...p, m: { 'evm:EVM_TX': [1, 0, 0, 0] } }],
      ['a kind with a second colon', { ...p, m: { 'evm:evm:tx': [1, 0, 0, 0] } }],
      ['a kind starting with a digit', { ...p, m: { 'evm:1evm': [1, 0, 0, 0] } }],
      ['a kind of 33 characters', { ...p, m: { [`evm:${'k'.repeat(33)}`]: [1, 0, 0, 0] } }],
      ['an empty kind', { ...p, m: { 'evm:': [1, 0, 0, 0] } }],
      ['three counts', { ...p, m: { 'evm:evm_tx': [1, 0, 0] } }],
      ['five counts', { ...p, m: { 'evm:evm_tx': [1, 0, 0, 0, 0] } }],
      ['an object for the counts', { ...p, m: { 'evm:evm_tx': { shown: 1 } } }],
      ['all counts 0', { ...p, m: { 'evm:evm_tx': [0, 0, 0, 0] } }],
      ['a negative count', { ...p, m: { 'evm:evm_tx': [1, 0, -1, 0] } }],
      ['a fractional count', { ...p, m: { 'evm:evm_tx': [1.5, 0, 0, 0] } }],
      ['an exponent', { ...p, approvals_json: '{"evm:evm_tx":[1e3,0,0,0]}' }],
      ['a count as text', { ...p, m: { 'evm:evm_tx': ['3', 0, 0, 0] } }],
      ['a count of true', { ...p, m: { 'evm:evm_tx': [true, 0, 0, 0] } }],
      ['a count over 10^12', { ...p, m: { 'evm:evm_tx': [1_000_000_000_001, 0, 0, 0] } }],
    ];
    for (const [why, o] of bad) expect(await insert(row(o)), why).toBe(false);
    // The same period twice is refused (the API adds to the row instead).
    expect(await insert(row())).toBe(false);
  });

  it('an update keeps the shape; no count ever shrinks or disappears; a row’s keys never change', async () => {
    const two = { 'evm:evm_tx': [4, 1, 0, 0], 'near:near_tx': [1, 0, 0, 0] };
    expect(await update(two)).toBe(true);
    expect(await update({ ...two, 'near:near_tx': [1, 0, 0, 1] })).toBe(true);
    for (const [why, m] of [
      ['a count lower', { 'evm:evm_tx': [3, 1, 0, 0], 'near:near_tx': [1, 0, 0, 1] }],
      ['a member gone', { 'evm:evm_tx': [9, 9, 9, 9] }],
      ['out of shape', { 'evm:evm_tx': [9, 1, 0, 0], 'near:near_tx': [1, 0, 0, 1], 'evm:Bad': [1, 0, 0, 0] }],
    ] as const) {
      expect(await update(m as unknown as Members), why).toBe(false);
    }
    expect(JSON.parse((await stored())!.j)).toEqual({ ...two, 'near:near_tx': [1, 0, 0, 1] });
    for (const set of ["app_id = 'app_a2'", "org_id = 'org_b'", "period = '2026-12-09'"]) {
      expect(await accepted(`UPDATE app_activity_days SET ${set} WHERE app_id = 'app_a1' AND period = '2026-12-01'`), set).toBe(false);
    }
  });

  it('INSERT OR REPLACE and REPLACE INTO can do no more than an update: never shrink a count, drop a member or change the org', async () => {
    const kept = { 'evm:evm_tx': [4, 1, 0, 0], 'near:near_tx': [1, 0, 0, 1] };
    for (const verb of ['INSERT OR REPLACE', 'REPLACE']) {
      for (const [why, o] of [
        ['a count lower', { m: { ...kept, 'evm:evm_tx': [3, 1, 0, 0] } }],
        ['a member dropped', { m: { 'evm:evm_tx': [9, 9, 9, 9] } }],
        ['another org', { m: { ...kept, 'evm:evm_tx': [9, 9, 9, 9] }, org_id: 'org_b' }],
      ] as const) {
        expect(await insert(row(o as Partial<Row> & { m: Members }), verb), `${verb}: ${why}`).toBe(false);
      }
      expect(await stored()).toEqual({ org_id: 'org_a', j: JSON.stringify(kept) });
    }
    // One that holds every count only adds (as an update may).
    const grown = { ...kept, 'evm:evm_tx': [5, 1, 0, 0] };
    expect(await insert(row({ m: grown }), 'REPLACE')).toBe(true);
    expect(JSON.parse((await stored())!.j)).toEqual(grown);
    // The API's upsert onto the same row still works.
    expect(
      await accepted(
        `INSERT INTO app_activity_days (app_id, org_id, period, approvals_json) VALUES ('app_a1', 'org_a', '2026-12-01', ?1)
         ON CONFLICT (app_id, period) DO UPDATE SET approvals_json = excluded.approvals_json`,
        JSON.stringify({ ...grown, 'sui:sui_tx': [0, 0, 1, 0] }),
      ),
    ).toBe(true);
  });

  it('a delete is refused before 25 months (a day or a month), and allowed past them or 30 days after the app’s deletion, by the database’s clock', async () => {
    const at = async (sql: string) => (await db.prepare(`SELECT ${sql} AS v`).first<{ v: string }>())!.v;
    const oldest = await at("date('now', '-25 months')");
    const older = await at("date('now', '-25 months', '-1 day')");
    const oldMonth = await at("strftime('%Y-%m', 'now', '-25 months')");
    const olderMonth = await at("strftime('%Y-%m', 'now', '-26 months')");
    for (const period of [oldest, older, oldMonth, olderMonth]) expect(await insert(row({ period })), period).toBe(true);
    for (const app of ['app_gone31', 'app_gone29']) expect(await insert(row({ app_id: app, period: '2026-12-05' })), app).toBe(true);
    const del = (app: string, period: string) => accepted('DELETE FROM app_activity_days WHERE app_id = ?1 AND period = ?2', app, period);
    expect(await del('app_a1', oldest)).toBe(false);
    expect(await del('app_a1', oldMonth)).toBe(false);
    expect(await del('app_a1', '2026-12-01')).toBe(false);
    expect(await del('app_gone29', '2026-12-05')).toBe(false);
    expect(await del('app_a1', older)).toBe(true);
    expect(await del('app_a1', olderMonth)).toBe(true);
    expect(await del('app_gone31', '2026-12-05')).toBe(true);
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = (await db.prepare('SELECT * FROM app_activity_days ORDER BY rowid').all()).results;
    // Up to this file again: later ones (0058, which adds a column to `app_usage_days`, and 0059) add their own.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect((await db.prepare('SELECT * FROM app_activity_days ORDER BY rowid').all()).results).toEqual(kept);
  });
});
