// Migration 0050 (D1077): the owner's "end every session" floor for the vault. Applied to a database at 0049 holding a
// security event of every kind before it and shares of every state: `vault_shares` gains `session_opened_at`, NULL for
// every row that was there (no backfill: the column is the chain's time, never the API's), and nothing else of the
// table or its rows changes; `sessions_floor` is created empty, its values refused below 0; `security_events` is the
// old table with exactly `sessions_floor_raised` added, every row kept and both indexes back; nothing else in the
// schema changes. Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0050_sessions_floor.sql';
const NEW_KIND = 'sessions_floor_raised';
// D1132's 0054 adds one more kind after it.
const LATER_KINDS: readonly string[] = ['usage_rollup_stale', 'one_wallet'];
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
const rows = async (table: string) => (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
const shareId = (n: number) => new Uint8Array(16).fill(n);

let before: Map<string, Obj>;
let eventsBefore: unknown[];
let sharesBefore: Record<string, unknown>[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Followed by 0051 (D1097), 0052 (D1099), 0053 (Sui) 0054 (D1132) and 0055 (its index), the last migration, which the API's deploy now requires (package.json `deploy`).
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
  // Shares as the API before this build writes them: live, revoked and blanked, expired.
  await db.prepare("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at) VALUES ('s1', 'org_legacy', 'test', 1, 1, 1)").run();
  await db.prepare("INSERT INTO apps (id, name, scope_id, publishable_key, status, plan) VALUES ('app_a', 'A', 's1', 'pk_test_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'active', 'free')").run();
  for (const [n, revoked, enc] of [
    [1, null, new Uint8Array(60).fill(7)],
    [2, now - 1000, new Uint8Array(0)],
    [3, null, new Uint8Array(60).fill(8)],
  ] as const) {
    await db
      .prepare(
        `INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_at, last_opened_at, last_approved_at)
         VALUES (?1, 'app_a', ?2, ?3, 'https://partner.example', ?4, 1, ?5, ?6, ?7, ?8, ?9, ?6, ?6)`,
      )
      .bind(shareId(n), new Uint8Array(32).fill(n), new Uint8Array(32).fill(9), enc, n, now - n * 3_600_000, now + 3_600_000, n === 3 ? now - 1 : now + 7_200_000, revoked)
      .run();
  }
  before = await schema();
  eventsBefore = await rows('security_events');
  sharesBefore = (await rows('vault_shares')) as Record<string, unknown>[];
  expect(eventsBefore).toHaveLength(OLD_KINDS.length);
  expect(sharesBefore).toHaveLength(3);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0050_sessions_floor', () => {
  it('vault_shares gains session_opened_at, NULL on every row that was there; every other value of every row is unchanged', async () => {
    const after = (await rows('vault_shares')) as Record<string, unknown>[];
    expect(after).toEqual(sharesBefore.map((r) => ({ ...r, session_opened_at: null })));
    const was = before.get('vault_shares')!.sql!;
    const is = (await schema()).get('vault_shares')!.sql!;
    expect(is.startsWith(was.slice(0, was.lastIndexOf(')')))).toBe(true);
    expect(is.slice(was.lastIndexOf(')'))).toMatch(/^, session_opened_at INTEGER\)$/u);
  });

  it('sessions_floor is new and empty, keyed by signer; a floor or a sweep below 0 is refused, a missing swept_ms is 0', async () => {
    expect(before.has('sessions_floor')).toBe(false);
    expect(await rows('sessions_floor')).toEqual([]);
    expect(await accepted("INSERT INTO sessions_floor (signer, floor_ms, checked_at) VALUES ('a.testnet', -1, 1)")).toBe(false);
    expect(await accepted("INSERT INTO sessions_floor (signer, floor_ms, checked_at, swept_ms) VALUES ('a.testnet', 1, 1, -1)")).toBe(false);
    expect(await accepted("INSERT INTO sessions_floor (signer, floor_ms, checked_at) VALUES ('a.testnet', 5, 1)")).toBe(true);
    expect(await accepted("INSERT INTO sessions_floor (signer, floor_ms, checked_at) VALUES ('a.testnet', 6, 1)")).toBe(false);
    expect(await rows('sessions_floor')).toEqual([{ signer: 'a.testnet', floor_ms: 5, checked_at: 1, swept_ms: 0 }]);
    await db.prepare('DELETE FROM sessions_floor').run();
  });

  it('security_events keeps every row unchanged; its table is the old one with exactly the new kind; both indexes are back; nothing else in the schema changes', async () => {
    expect(await rows('security_events')).toEqual(eventsBefore);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'passkey_removal_burst')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'passkey_removal_burst')", `'passkey_removal_burst', '${NEW_KIND}')`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.get('security_events_kind_scope')).toEqual(before.get('security_events_kind_scope'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    for (const [name, o] of before) if (name !== 'security_events' && name !== 'vault_shares') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].sort()).toEqual([...before.keys(), 'sessions_floor'].sort());
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS as they stood at 0050; the new kind is taken, an unknown one refused', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual(SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k)).sort());
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_new', 1, ?1, '{}')", NEW_KIND)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'sessions_floor_other', '{}')")).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id = 'se_new'").run();
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
    expect(await db.prepare('PRAGMA foreign_key_check').all()).toMatchObject({ results: [] });
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = await rows('security_events');
    const shares = await rows('vault_shares');
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows('security_events')).toEqual(kept);
    expect(await rows('vault_shares')).toEqual(shares);
  });
});
