// Migration 0045 (D995, the Tech Lead's "Staff switch for 3"): `env_settings` and `env_setting_changes` allow
// `late_match`. Applied to a database holding the earlier switches (the early close's included) and audit lines: every
// row kept exactly; the new name is accepted in both tables and every other name still refused; the audit stays
// append-only; the only schema change is the two tables' CHECKs; applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0045_late_match_switch.sql';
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
const SETTINGS = [
  { name: 'early_close', value: 0, changed_at: 12, changed_by: 'staff:c' },
  { name: 'instant_signin', value: 1, changed_at: 10, changed_by: 'staff:a' },
  { name: 'member_pin_rule', value: 0, changed_at: 11, changed_by: 'staff:b' },
];
const CHANGES = [
  { seq: 1, at: 10, name: 'instant_signin', value: 1, actor: 'staff:a', reason: 'on for the test', request_id: 'rq_1' },
  { seq: 2, at: 11, name: 'withdrawal_hold', value: 1, actor: 'api', reason: 'scope s_a: held', request_id: 'rq_2' },
  { seq: 5, at: 12, name: 'member_pin_rule', value: 0, actor: 'staff:b', reason: 'off', request_id: 'rq_5' },
  { seq: 6, at: 13, name: 'early_close', value: 0, actor: 'staff:c', reason: 'the window stays for a test', request_id: 'rq_6' },
];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // 0046 (D1008, an app's session length up to 7 days less 10 minutes) follows it; the API's deploy requires the last
  // one's name (package.json `deploy`).
  await applyD1Migrations(db, migrations.slice(0, at));
  // Before it, the name is refused (why this migration exists).
  expect(await accepted("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('late_match', 0, 1, 'x')")).toBe(false);
  expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (1, 'late_match', 0, 'x', 'x', 'rq_x')")).toBe(false);
  await db.batch([
    ...SETTINGS.map((r) => db.prepare('INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES (?1, ?2, ?3, ?4)').bind(r.name, r.value, r.changed_at, r.changed_by)),
    ...CHANGES.map((r) => db.prepare('INSERT INTO env_setting_changes (seq, at, name, value, actor, reason, request_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(r.seq, r.at, r.name, r.value, r.actor, r.reason, r.request_id)),
  ]);
  before = await schema();
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0045_late_match_switch', () => {
  it('keeps every switch and audit line exactly; the only schema change is the two tables’ allowed names', async () => {
    expect((await db.prepare('SELECT name, value, changed_at, changed_by FROM env_settings ORDER BY name').all()).results).toEqual(SETTINGS);
    expect((await db.prepare('SELECT seq, at, name, value, actor, reason, request_id FROM env_setting_changes ORDER BY seq').all()).results).toEqual(CHANGES);
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, o] of after) if (name !== 'env_settings' && name !== 'env_setting_changes') expect(o, name).toEqual(before.get(name));
    expect(after.get('env_settings')!.sql).toContain("CHECK (name IN ('instant_signin', 'member_pin_rule', 'early_close', 'late_match'))");
    expect(after.get('env_setting_changes')!.sql).toContain("'replay_withdrawal', 'early_close', 'late_match')");
    expect(after.has('ledger_copy_check')).toBe(false);
    // The append-only triggers were dropped with the old audit table and are back.
    expect(after.get('env_setting_changes_no_update')?.type).toBe('trigger');
    expect(after.get('env_setting_changes_no_delete')?.type).toBe('trigger');
  });

  it('takes `late_match` in both tables (0 or 1), and still refuses any other name', async () => {
    expect(await accepted("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('late_match', 0, 20, 'staff:a')")).toBe(true);
    expect(await accepted("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('other', 0, 20, 'staff:a')")).toBe(false);
    expect(await accepted("UPDATE env_settings SET value = 2 WHERE name = 'late_match'")).toBe(false);
    expect(await accepted("UPDATE env_settings SET value = 1 WHERE name = 'late_match'")).toBe(true);
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (20, 'late_match', 0, 'staff:a', 'off for a test', 'rq_20')")).toBe(true);
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (21, 'other', 0, 'staff:a', 'x', 'rq_21')")).toBe(false);
    // The earlier names are still taken.
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (22, 'early_close', 1, 'staff:a', 'on again', 'rq_22')")).toBe(true);
    // The next audit line follows the kept ones.
    expect(await db.prepare("SELECT seq FROM env_setting_changes WHERE request_id = 'rq_20'").first()).toEqual({ seq: 7 });
  });

  it('the audit stays append-only', async () => {
    expect(await accepted("UPDATE env_setting_changes SET reason = 'changed' WHERE seq = 1")).toBe(false);
    expect(await accepted('DELETE FROM env_setting_changes WHERE seq = 1')).toBe(false);
  });

  it('applying the migrations again changes nothing', async () => {
    const s = await schema();
    // Up to this file again: a later migration (0046, an app's session length) is not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(s);
  });
});
