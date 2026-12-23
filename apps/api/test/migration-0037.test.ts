// Migration 0037 (D967): `security_events` rebuilt with one more kind, `home_address_mismatch`. Applied to a database
// holding a row of every kind before it, emailed or not, with and without an org, app and scope: every row is kept,
// unchanged; the table's SQL is the old one with exactly the new kind added; its index is back; nothing else in the
// schema changes (asked of `sqlite_schema`); the new kind is taken and an unknown one still refused; the copy check
// leaves no table behind. Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0037_home_address_mismatch.sql';
const NEW_KIND = 'home_address_mismatch';
/** Kinds later migrations add (0039, D972): not in 0037's list. */
const LATER_KINDS: readonly string[] = ['passkey_first_time_high', 'passkey_verifier_mismatch', 'fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded', 'fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale', 'one_wallet'];
const KINDS_AT_0037 = SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k));
const OLD_KINDS = KINDS_AT_0037.filter((k) => k !== NEW_KIND);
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

let before: Map<string, Obj>;
let beforeRows: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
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
  beforeRows = await rows();
  expect(beforeRows).toHaveLength(OLD_KINDS.length);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0037_home_address_mismatch', () => {
  it('keeps every row unchanged; the table is the old one with exactly the new kind; nothing else in the schema changes', async () => {
    expect(await rows()).toEqual(beforeRows);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'shared_scope_unmarked')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'shared_scope_unmarked')", `'shared_scope_unmarked', '${NEW_KIND}')`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    for (const [name, o] of before) if (name !== 'security_events') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS as they stood at 0037; the new kind is taken, an unknown one refused', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual([...KINDS_AT_0037].sort());
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, scope_id, detail_json) VALUES ('se_new', 1, ?1, 's_t', '{}')", NEW_KIND)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'home_other', '{}')")).toBe(false);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_y', 1, ?1, 'not json')", NEW_KIND)).toBe(false);
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = await rows();
    // Up to this file again: a later migration (0038 adds columns to vault_shares) is not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows()).toEqual(kept);
  });
});
