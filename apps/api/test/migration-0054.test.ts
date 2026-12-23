// Migration 0054 (D1132): the per-app usage roll-up's table, its state row and the stale notice's kind. Applied to a
// database at 0053 holding a security event of every kind before it: `security_events` is the old table with exactly
// `usage_rollup_stale` added, every row kept and both indexes back; `app_usage_days` and `usage_rollup_state` are new
// and empty; nothing else in the schema changes. The new table's CHECKs refuse every malformed period, count, failures
// object and id; its triggers keep a final row and the keys fixed, refuse a replace over a final row, and refuse a
// delete before 25 months or 30 days after the app's deletion, by the database's clock. Applying it again changes
// nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0054_app_usage_days.sql';
const NEW_KIND = 'usage_rollup_stale';
/** Kinds later migrations added. */
const LATER_KINDS: readonly string[] = ['one_wallet'];
const OLD_KINDS = SECURITY_EVENT_KINDS.filter((k) => k !== NEW_KIND && !LATER_KINDS.includes(k));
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
const rows = async (table: string) => (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
const sqliteDay = async (modifier: string): Promise<string> => (await db.prepare('SELECT date(?1, ?2) AS d').bind('now', modifier).first<{ d: string }>())!.d;

const COLS = 'app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final';
interface Row {
  app_id: unknown;
  period: unknown;
  org_id: unknown;
  scope_id: unknown;
  sign_ins: unknown;
  wallet_opens: unknown;
  unlocks: unknown;
  sign_outs: unknown;
  new_users: unknown;
  active_users: unknown;
  identity_tokens: unknown;
  rejected: unknown;
  errors: unknown;
  failures_json: unknown;
  computed_at: unknown;
  final: unknown;
}
const row = (o: Partial<Row> = {}): Row => ({
  app_id: 'app_u1',
  period: '2026-12-01',
  org_id: 'org_u',
  scope_id: 's_u',
  sign_ins: 3,
  wallet_opens: 2,
  unlocks: 1,
  sign_outs: 0,
  new_users: 1,
  active_users: 2,
  identity_tokens: 4,
  rejected: 1,
  errors: 0,
  failures_json: '{"rate_limited":1}',
  computed_at: 1,
  final: 0,
  ...o,
});
const insert = (r: Row, verb = 'INSERT') => accepted(`${verb} INTO app_usage_days (${COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`, ...Object.values(r));

let before: Map<string, Obj>;
let eventsBefore: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Followed by 0055 (the report's index) and 0056 (D1141), the last migration, which the API's deploy now requires (package.json `deploy`).
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  const now = Date.now();
  await db.batch(
    OLD_KINDS.map((k, i) =>
      db
        .prepare('INSERT INTO security_events (id, detected_at, kind, org_id, app_id, scope_id, detail_json, notified_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
        .bind(`se_${k}`, now - i, k, i % 2 ? 'org_a' : null, i % 3 ? 'app_t' : null, i % 4 ? 's_t' : null, JSON.stringify({ i, what: `${k} “x”` }), i % 2 ? now : null),
    ),
  );
  expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_before', 1, ?1, '{}')", NEW_KIND)).toBe(false);
  before = await schema();
  eventsBefore = await rows('security_events');
  expect(eventsBefore).toHaveLength(OLD_KINDS.length);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
  // Two apps: one live, one deleted 31 days ago, one deleted 29 days ago (the retention triggers' cases).
  await db.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s_u', 'org_u', 'test', NULL, 1, 1)").run();
  for (const [id, deleted] of [
    ['app_u1', null],
    ['app_gone31', now - 31 * DAY],
    ['app_gone29', now - 29 * DAY],
  ] as const) {
    await db
      .prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan, org_id, created_by_kind, deleted_at) VALUES (?1, ?1, 's_u', ?2, 'active', 'free', 'org_u', 'platform', ?3)")
      .bind(id, `pk_test_${id.padEnd(32, 'x')}`, deleted)
      .run();
  }
});

describe('migration 0054_app_usage_days', () => {
  it('security_events: every row kept unchanged; the old table with exactly the new kind; both indexes back; only the two new tables added', async () => {
    expect(await rows('security_events')).toEqual(eventsBefore);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'sessions_floor_raised')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'sessions_floor_raised')", `'sessions_floor_raised', '${NEW_KIND}')`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.get('security_events_kind_scope')).toEqual(before.get('security_events_kind_scope'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    for (const [name, o] of before) if (name !== 'security_events') expect(after.get(name), name).toEqual(o);
    const added = ['app_usage_days', 'app_usage_days_period', 'app_usage_days_final_kept', 'app_usage_days_keys_fixed', 'app_usage_days_no_replace', 'app_usage_days_no_early_delete', 'usage_rollup_state'];
    expect([...after.keys()].sort()).toEqual([...before.keys(), ...added].sort());
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS; the new kind is taken, an unknown one refused', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual(SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k)).sort());
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_new', 1, ?1, '{}')", NEW_KIND)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'usage_rollup_other', '{}')")).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id = 'se_new'").run();
  });

  it('app_usage_days takes a day row and a month row, and refuses every malformed field', async () => {
    expect(await insert(row())).toBe(true);
    expect(await insert(row({ period: '2026-12' }))).toBe(true);
    const bad: [string, Partial<Row>][] = [
      ['an impossible day', { period: '2026-02-30' }],
      ['a month 13', { period: '2026-13' }],
      ['a short day', { period: '2026-1-01' }],
      ['slashes', { period: '2026/12/02' }],
      ['a year', { period: '2026' }],
      ['an app id without app_', { app_id: 'u1', period: '2026-12-03' }],
      ['an org id without org_', { org_id: 'legacy', period: '2026-12-03' }],
      ['an empty scope', { scope_id: '', period: '2026-12-03' }],
      ['a negative count', { sign_ins: -1, period: '2026-12-03' }],
      ['a fractional count', { active_users: 1.5, period: '2026-12-03' }],
      ['a count as text', { new_users: 'three', period: '2026-12-03' }],
      ['a count over 10^12', { errors: 1_000_000_000_001, period: '2026-12-03' }],
      ['no count', { identity_tokens: null, period: '2026-12-03' }],
      ['failures not JSON', { failures_json: 'rate_limited=1', period: '2026-12-03' }],
      ['failures an array', { failures_json: '[1]', period: '2026-12-03' }],
      ['failures over 2 KiB', { failures_json: JSON.stringify({ x: 'y'.repeat(2050) }), period: '2026-12-03' }],
      ['final 2', { final: 2, period: '2026-12-03' }],
      ['no computed_at', { computed_at: 0, period: '2026-12-03' }],
    ];
    for (const [why, o] of bad) expect(await insert(row(o)), why).toBe(false);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM app_usage_days').first<{ n: number }>()).toEqual({ n: 2 });
  });

  it('an open row may be updated; a final row never; app_id, org_id and period never; a replace over a final row is refused', async () => {
    expect(await accepted("UPDATE app_usage_days SET sign_ins = 9 WHERE app_id = 'app_u1' AND period = '2026-12-01'")).toBe(true);
    for (const set of ["app_id = 'app_u2'", "org_id = 'org_v'", "period = '2026-12-04'"]) {
      expect(await accepted(`UPDATE app_usage_days SET ${set} WHERE app_id = 'app_u1' AND period = '2026-12-01'`), set).toBe(false);
    }
    expect(await accepted("UPDATE app_usage_days SET final = 1 WHERE app_id = 'app_u1' AND period = '2026-12-01'")).toBe(true);
    expect(await accepted("UPDATE app_usage_days SET sign_ins = 10 WHERE app_id = 'app_u1' AND period = '2026-12-01'")).toBe(false);
    expect(await accepted("UPDATE app_usage_days SET final = 0 WHERE app_id = 'app_u1' AND period = '2026-12-01'")).toBe(false);
    expect(await insert(row({ sign_ins: 0 }), 'INSERT OR REPLACE')).toBe(false);
    // An open row (the month) may still be replaced: the roll-up never does, but only a final row is held.
    expect(await insert(row({ period: '2026-12', sign_ins: 4 }), 'INSERT OR REPLACE')).toBe(true);
    expect(await db.prepare("SELECT sign_ins, final FROM app_usage_days WHERE app_id = 'app_u1' AND period = '2026-12-01'").first()).toEqual({ sign_ins: 9, final: 1 });
  });

  it('a delete is refused before 25 months, and allowed past them or 30 days after the app’s deletion, by the database’s clock', async () => {
    const oldest = await sqliteDay('-25 months');
    const older = (await db.prepare("SELECT date('now', '-25 months', '-1 day') AS d").first<{ d: string }>())!.d;
    const oldMonth = (await db.prepare("SELECT strftime('%Y-%m', 'now', '-26 months') AS m").first<{ m: string }>())!.m;
    const keptMonth = (await db.prepare("SELECT strftime('%Y-%m', 'now', '-25 months') AS m").first<{ m: string }>())!.m;
    for (const period of [oldest, older, oldMonth, keptMonth]) expect(await insert(row({ period, final: 1 })), period).toBe(true);
    for (const app of ['app_gone31', 'app_gone29']) expect(await insert(row({ app_id: app, period: '2026-12-05' })), app).toBe(true);
    const del = (app: string, period: string) => accepted('DELETE FROM app_usage_days WHERE app_id = ?1 AND period = ?2', app, period);
    expect(await del('app_u1', oldest)).toBe(false);
    expect(await del('app_u1', keptMonth)).toBe(false);
    expect(await del('app_u1', '2026-12-01')).toBe(false);
    expect(await del('app_gone29', '2026-12-05')).toBe(false);
    expect(await del('app_u1', older)).toBe(true);
    expect(await del('app_u1', oldMonth)).toBe(true);
    expect(await del('app_gone31', '2026-12-05')).toBe(true);
  });

  it('usage_rollup_state holds one row, inserted by the migration (the stretch before a first good run starts there), of times and a lower-case code', async () => {
    const row = await db.prepare('SELECT * FROM usage_rollup_state').all<Record<string, number | null>>();
    expect(row.results).toHaveLength(1);
    expect(row.results[0]).toMatchObject({ id: 1, ok_at: null, failing_since: null, last_code: null });
    expect(Math.abs(Number(row.results[0]!.created_at) - Date.now())).toBeLessThan(10 * 60_000);
    expect(row.results[0]!.updated_at).toBe(row.results[0]!.created_at);
    expect(await accepted("INSERT INTO usage_rollup_state (id, ok_at, failing_since, last_code, created_at, updated_at) VALUES (2, 5, NULL, NULL, 5, 5)")).toBe(false);
    for (const code of ['pg_42883', 'pg_57p01', 'pg_xx000', 'connection', 'd1_unavailable']) expect(await accepted('UPDATE usage_rollup_state SET last_code = ?1', code), code).toBe(true);
    for (const code of ['', 'pg_57P01', 'Connection refused at 10.0.0.1', 'x'.repeat(65)]) expect(await accepted('UPDATE usage_rollup_state SET last_code = ?1', code), code).toBe(false);
    expect(await accepted('UPDATE usage_rollup_state SET created_at = 0')).toBe(false);
    await db.prepare('UPDATE usage_rollup_state SET last_code = NULL').run();
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = await rows('security_events');
    // Up to this one (0055 after it adds its own index; its own test checks that).
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows('security_events')).toEqual(kept);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });
});
