// Migration 0049 (D1060): `security_events` rebuilt with one more kind, `passkey_removal_burst`. Applied to a database
// holding a row of every kind before it, emailed or not, with and without an org, app and scope: every row is kept,
// unchanged; the table's SQL is the old one with exactly the new kind added; both its indexes are back as they were;
// nothing else in the schema changes (asked of `sqlite_schema`); the new kind is taken and an unknown one still
// refused; the copy check leaves no table behind. Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0049_removal_burst_alarm.sql';
const NEW_KIND = 'passkey_removal_burst';
// D1077's 0050 adds one more kind after it.
const LATER_KINDS: readonly string[] = ['sessions_floor_raised', 'usage_rollup_stale', 'one_wallet'];
const OLD_KINDS = SECURITY_EVENT_KINDS.filter((k) => k !== NEW_KIND && !LATER_KINDS.includes(k));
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
  // Followed by 0050 (D1077), 0051 (D1097), 0052 (D1099), 0053 (Sui) 0054 (D1132) and 0055 (its index), the last migration, which the API's deploy now requires (package.json `deploy`).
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
  beforeRows = await rows();
  expect(beforeRows).toHaveLength(OLD_KINDS.length);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0049_removal_burst_alarm', () => {
  it('keeps every row unchanged; the table is the old one with exactly the new kind; both indexes are back; nothing else in the schema changes', async () => {
    expect(await rows()).toEqual(beforeRows);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'fingerprint_write_volume')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'fingerprint_write_volume')", `'fingerprint_write_volume', '${NEW_KIND}')`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.get('security_events_kind_scope')).toEqual(before.get('security_events_kind_scope'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    for (const [name, o] of before) if (name !== 'security_events') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS; the new kind is taken, an unknown one refused, and so is a detail that is not JSON', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual(SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k)).sort());
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_new', 1, ?1, '{}')", NEW_KIND)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'passkey_other', '{}')")).toBe(false);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_y', 1, ?1, 'not json')", NEW_KIND)).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id = 'se_new'").run();
  });

  it('the per-scope alert caps’ count still reads the kind/scope index', async () => {
    const plan = (await db.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM security_events WHERE kind = 'fingerprint_mismatch' AND scope_id = ?1 AND detected_at >= ?2").bind('s', 0).all<{ detail: string }>()).results;
    expect(plan.map((r) => r.detail).join('\n')).toContain('security_events_kind_scope');
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = await rows();
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows()).toEqual(kept);
  });
});
