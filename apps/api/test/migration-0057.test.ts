// Migration 0057 (D1144, phase 3 of D1132): `app_activity_days`, the browser-counted approvals. Applied to a database at
// 0056: only the new table, its index and its triggers are added; nothing else in the schema changes. One row per app
// and period (a day or a month) holding a JSON array; its CHECKs and triggers refuse every malformed id, period, array
// and element (chain, kind, the four counts, an extra key, a (chain, kind) twice), and every one of core's approval
// kinds fits; its triggers keep a row's keys fixed and no count shrinking or disappearing (the API's merge adds to
// them), and refuse a delete before 25 months or 30 days after the app's deletion, by the database's clock. It holds no column for a session,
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
  period: unknown;
  approvals_json: unknown;
}
type El = Record<string, unknown>;
const el = (o: El = {}): El => ({ chain: 'evm', kind: 'evm_tx', shown: 3, approved: 1, rejected: 0, auto: 0, ...o });
const row = (o: Partial<Row> & { els?: El[] } = {}): Row => {
  const { els, ...rest } = o;
  return { app_id: 'app_a1', org_id: 'org_a', period: '2026-12-01', approvals_json: JSON.stringify(els ?? [el()]), ...rest };
};
const insert = (r: Row) => accepted('INSERT INTO app_activity_days (app_id, org_id, period, approvals_json) VALUES (?1, ?2, ?3, ?4)', r.app_id, r.org_id, r.period, r.approvals_json);
const update = (els: El[], where = "app_id = 'app_a1' AND period = '2026-12-01'") => accepted(`UPDATE app_activity_days SET approvals_json = ?1 WHERE ${where}`, JSON.stringify(els));
const stored = async (period = '2026-12-01') =>
  JSON.parse((await db.prepare("SELECT approvals_json AS j FROM app_activity_days WHERE app_id = 'app_a1' AND period = ?1").bind(period).first<{ j: string }>())!.j) as El[];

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
    const added = [
      'app_activity_days',
      'app_activity_days_period',
      'app_activity_days_shape',
      'app_activity_days_shape_update',
      'app_activity_days_only_grows',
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

  it('takes a well-formed row (a day or a month; every one of the approval window’s kinds), and refuses every malformed field or element', async () => {
    expect(await insert(row())).toBe(true);
    expect(await insert(row({ period: '2026-12' }))).toBe(true);
    expect(await insert(row({ period: '2026-11-30', els: APPROVAL_KINDS.map((kind, i) => el({ kind, chain: i % 2 ? 'evm' : 'stellar' })) }))).toBe(true);
    const bad: [string, Partial<Row> & { els?: El[] }][] = [
      ['an app id without app_', { app_id: 'a1', period: '2026-10-01' }],
      ['an org id without org_', { org_id: 'legacy', period: '2026-10-01' }],
      ['an impossible day', { period: '2026-02-30' }],
      ['an impossible month', { period: '2026-13' }],
      ['a time', { period: '2026-12-01T10:00' }],
      ['a year', { period: '2026' }],
      ['not JSON', { period: '2026-10-02', approvals_json: 'shown=3' }],
      ['an object, not an array', { period: '2026-10-02', approvals_json: JSON.stringify(el()) }],
      ['an empty array', { period: '2026-10-02', els: [] }],
      ['33 elements', { period: '2026-10-02', els: Array.from({ length: 33 }, (_, i) => el({ kind: `k${i}` })) }],
      ['an element that is a number', { period: '2026-10-02', approvals_json: '[1]' }],
      ['an extra key (an address)', { period: '2026-10-02', els: [el({ address: '0xcd2a3d9f938e13cd947ec05abc7fe734df8dd826' })] }],
      ['a missing count', { period: '2026-10-02', els: [{ chain: 'evm', kind: 'evm_tx', shown: 1, approved: 0, rejected: 0 }] }],
      ['a key renamed', { period: '2026-10-02', els: [{ network: 'evm', kind: 'evm_tx', shown: 1, approved: 0, rejected: 0, auto: 0 }] }],
      ['an unknown chain', { period: '2026-10-02', els: [el({ chain: 'bitcoin' })] }],
      ['a chain in capitals', { period: '2026-10-02', els: [el({ chain: 'EVM' })] }],
      ['a kind in capitals', { period: '2026-10-02', els: [el({ kind: 'EVM_TX' })] }],
      ['a kind with a space', { period: '2026-10-02', els: [el({ kind: 'evm tx' })] }],
      ['a kind starting with a digit', { period: '2026-10-02', els: [el({ kind: '1evm' })] }],
      ['a kind of 33 characters', { period: '2026-10-02', els: [el({ kind: 'k'.repeat(33) })] }],
      ['a kind that is a number', { period: '2026-10-02', els: [el({ kind: 7 })] }],
      ['all counts 0', { period: '2026-10-02', els: [el({ shown: 0, approved: 0 })] }],
      ['a negative count', { period: '2026-10-02', els: [el({ rejected: -1 })] }],
      ['a fractional count', { period: '2026-10-02', els: [el({ shown: 1.5 })] }],
      ['a count as text', { period: '2026-10-02', els: [el({ shown: '3' })] }],
      ['a count over 10^12', { period: '2026-10-02', els: [el({ auto: 1_000_000_000_001 })] }],
      ['a (chain, kind) twice', { period: '2026-10-02', els: [el(), el({ shown: 9 })] }],
    ];
    for (const [why, o] of bad) expect(await insert(row(o)), why).toBe(false);
    // The same period twice is refused (the API adds to the row instead).
    expect(await insert(row())).toBe(false);
  });

  it('an update keeps the shape; no count ever shrinks or disappears; a row’s keys never change', async () => {
    expect(await update([el({ shown: 4 }), el({ chain: 'near', kind: 'near_tx', shown: 1, approved: 0 })])).toBe(true);
    expect(await update([el({ shown: 4 }), el({ chain: 'near', kind: 'near_tx', shown: 1, approved: 0, auto: 1 })])).toBe(true);
    for (const [why, els] of [
      ['a count lower', [el({ shown: 3 }), el({ chain: 'near', kind: 'near_tx', shown: 1, approved: 0, auto: 1 })]],
      ['an element gone', [el({ shown: 9 })]],
      ['out of shape', [el({ shown: 9, address: 'x' }), el({ chain: 'near', kind: 'near_tx', shown: 1, approved: 0, auto: 1 })]],
    ] as const) {
      expect(await update(els as unknown as El[]), why).toBe(false);
    }
    expect(await stored()).toEqual([el({ shown: 4 }), el({ chain: 'near', kind: 'near_tx', shown: 1, approved: 0, auto: 1 })]);
    for (const set of ["app_id = 'app_a2'", "org_id = 'org_b'", "period = '2026-12-09'"]) {
      expect(await accepted(`UPDATE app_activity_days SET ${set} WHERE app_id = 'app_a1' AND period = '2026-12-01'`), set).toBe(false);
    }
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
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    expect(await schema()).toEqual(now);
    expect((await db.prepare('SELECT * FROM app_activity_days ORDER BY rowid').all()).results).toEqual(kept);
  });
});
