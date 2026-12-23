// Migration 0039 (D972): the passkey brakes' tables and `security_events` rebuilt with two more kinds,
// `passkey_first_time_high` and `passkey_verifier_mismatch`. Applied to a database holding a row of every kind before
// it: every row is kept, unchanged; the table's SQL is the old one with exactly the new kinds added; its index is
// back; the only other change to the schema is the two new tables (asked of `sqlite_schema`); the new kinds are taken
// and an unknown one still refused; the copy check leaves no table behind. Then the two tables' own rules. Applying it
// again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedApp } from './helpers.ts';

const db = env.FRESH_DB;
const FILE = '0039_passkey_limits.sql';
const NEW_KINDS: readonly string[] = ['passkey_first_time_high', 'passkey_verifier_mismatch'];
const NEW_TABLES = ['passkey_relay_stops', 'passkey_seen'];
// Kinds later migrations add (0040, D982): not in 0039's CHECK.
const LATER_KINDS: readonly string[] = ['fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale', 'one_wallet'];
const KINDS_AT_0039 = SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k));
const OLD_KINDS = KINDS_AT_0039.filter((k) => !NEW_KINDS.includes(k));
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
const rows = async () => (await db.prepare('SELECT * FROM security_events ORDER BY id').all()).results;
const HASH = 'a'.repeat(64);

let before: Map<string, Obj>;
let beforeRows: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // 0040 (D982), 0041 (its alerts piece), 0042 (the spike rule's record age) and later ones follow it; the API's
  // deploy requires the last one's name (package.json `deploy`).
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
  for (const k of NEW_KINDS) expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_before', 1, ?1, '{}')", k)).toBe(false);
  before = await schema();
  beforeRows = await rows();
  expect(beforeRows).toHaveLength(OLD_KINDS.length);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0039_passkey_limits', () => {
  it('keeps every security event unchanged; the table is the old one with exactly the two new kinds; the only other change is the two new tables', async () => {
    expect(await rows()).toEqual(beforeRows);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'home_address_mismatch')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'home_address_mismatch')", `'home_address_mismatch', ${NEW_KINDS.map((k) => `'${k}'`).join(', ')})`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    for (const [name, o] of before) if (name !== 'security_events') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].filter((k) => !before.has(k)).sort()).toEqual(NEW_TABLES);
    for (const t of NEW_TABLES) expect(after.get(t)!.type).toBe('table');
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS as they stood at 0039; the new kinds are taken, an unknown one refused', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual([...KINDS_AT_0039].sort());
    for (const k of NEW_KINDS) expect(await accepted(`INSERT INTO security_events (id, detected_at, kind, app_id, detail_json) VALUES ('se_new_${k}', 1, ?1, 'app_t', '{}')`, k)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'passkey_other', '{}')")).toBe(false);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_y', 1, ?1, 'not json')", NEW_KINDS[0])).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id LIKE 'se_new_%'").run();
  });

  it('passkey_seen and passkey_relay_stops: one row per app and key hash (per app), only for an app that exists; the hash is 64 lowercase hex characters; the day is a date; both go with their app', async () => {
    // The tables' own rules, on the suite's fully migrated database (an app as the API seeds it).
    const main = env.DB;
    const took = (sql: string, ...binds: unknown[]): Promise<boolean> =>
      main
        .prepare(sql)
        .bind(...binds)
        .run()
        .then(
          () => true,
          () => false,
        );
    const app = await seedApp();
    const seen = (appId: string, hash: string, day = '2026-12-07') => took('INSERT INTO passkey_seen (app_id, key_hash, first_ok_at, first_ok_day) VALUES (?1, ?2, 5, ?3)', appId, hash, day);
    expect(await seen(app.id, HASH)).toBe(true);
    expect(await seen(app.id, HASH)).toBe(false);
    expect(await seen(app.id, 'b'.repeat(64))).toBe(true);
    expect(await seen('app_none', HASH)).toBe(false);
    expect(await seen(app.id, 'A'.repeat(64))).toBe(false);
    expect(await seen(app.id, 'c'.repeat(63))).toBe(false);
    expect(await seen(app.id, `${'c'.repeat(63)}g`)).toBe(false);
    expect(await seen(app.id, 'd'.repeat(64), '7 Dec 2026')).toBe(false);
    expect(await main.prepare('SELECT returned_at FROM passkey_seen WHERE app_id = ?1 AND key_hash = ?2').bind(app.id, HASH).first()).toEqual({ returned_at: null });
    const stop = (appId: string, n = 5) => took('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, 9, ?2)', appId, n);
    expect(await stop(app.id)).toBe(true);
    expect(await stop(app.id)).toBe(false);
    expect(await stop('app_none')).toBe(false);
    // A person's stop: no count, no end. An end must be after the start; a count is never negative.
    const second = (await seedApp()).id;
    expect(await took('INSERT INTO passkey_relay_stops (app_id, stopped_at) VALUES (?1, 9)', second)).toBe(true);
    expect(await main.prepare('SELECT mismatches, expires_at FROM passkey_relay_stops WHERE app_id = ?1').bind(second).first()).toEqual({ mismatches: 0, expires_at: null });
    const third = (await seedApp()).id;
    expect(await took('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, 9, 5, 9)', third)).toBe(false);
    expect(await took('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, 9, -1, 10)', third)).toBe(false);
    expect(await took('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, 9, 5, 10)', third)).toBe(true);
    const after = await schema();
    for (const t of NEW_TABLES) expect(after.get(t)!.sql, t).toContain('REFERENCES apps (id) ON DELETE CASCADE');
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = await rows();
    // Up to this file again: a later migration (0040 adds tables and a column to apps) is not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows()).toEqual(kept);
  });
});
