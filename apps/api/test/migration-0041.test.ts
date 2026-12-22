// Migration 0041 (D982, the alerts piece): `security_events` rebuilt with two more kinds, and an index on
// `wallet_fingerprints.on_chain_at` for the hourly count; from the whole-feature review, the state trigger re-created
// without `pending → withdrawn` (L1), the releases table (M1), the withdrawn pending records (L3) and an index for the
// per-scope alert caps. Applied to a database holding a row of every earlier kind and
// an on-chain record: every row is kept, unchanged; the table's SQL is the old one with exactly the new kinds added; its
// index is back; the only other change to the schema is the new index (asked of `sqlite_schema`); the copy check leaves
// no table behind; the hourly count's query uses the index. Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0041_instant_signin_alerts.sql';
const NEW_KINDS: readonly string[] = ['fingerprint_record_unverified', 'fingerprint_write_volume'];
// Kinds of later migrations (D1060's 0049): not in the table at 0041.
const LATER_KINDS: readonly string[] = ['passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale', 'one_wallet'];
const OLD_KINDS = SECURITY_EVENT_KINDS.filter((k) => !NEW_KINDS.includes(k) && !LATER_KINDS.includes(k));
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
const records = async () => (await db.prepare('SELECT * FROM wallet_fingerprints ORDER BY user_id').all()).results;

let before: Map<string, Obj>;
let beforeRows: unknown[];
let beforeRecords: unknown[];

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
  await db
    .prepare(
      "INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, created_at, on_chain_at) VALUES ('hu_a', 0, 1, 1, 'evm', '0xA', ?1, 'on_chain', ?2, 1, 2)",
    )
    .bind(new Uint8Array(32).fill(2), new Uint8Array(32).fill(1))
    .run();
  for (const k of NEW_KINDS) expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_before', 1, ?1, '{}')", k)).toBe(false);
  before = await schema();
  beforeRows = await rows();
  beforeRecords = await records();
  expect(beforeRows).toHaveLength(OLD_KINDS.length);
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0041_instant_signin_alerts', () => {
  it('keeps every security event and record unchanged; the table is the old one with exactly the new kinds; the only other change is the new index', async () => {
    expect(await rows()).toEqual(beforeRows);
    expect(await records()).toEqual(beforeRecords);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'early_addresses_discarded')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'early_addresses_discarded')", `'early_addresses_discarded', ${NEW_KINDS.map((k) => `'${k}'`).join(', ')})`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    for (const [name, o] of before) if (name !== 'security_events' && name !== 'wallet_fingerprints_states') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].filter((k) => !before.has(k)).sort()).toEqual(['fingerprint_hold_releases', 'fingerprint_pending_withdrawn', 'security_events_kind_scope', 'wallet_fingerprints_on_chain_at']);
    // The trigger: the same but for the two moves into `withdrawn` from a pending record.
    const trig = before.get('wallet_fingerprints_states')!.sql!;
    expect(after.get('wallet_fingerprints_states')!.sql).toBe(
      trig
        .replace("NEW.state IN ('pending', 'on_chain', 'refused', 'withdrawn')", "NEW.state IN ('pending', 'on_chain', 'refused')")
        .replace("(OLD.state = 'disputed' AND (NEW.state = 'withdrawn' OR NEW.state = OLD.prior_state OR (NEW.state = 'disputed' AND NEW.prior_state IS OLD.prior_state)", "(OLD.state = 'disputed' AND ((NEW.state = 'withdrawn' AND OLD.prior_state <> 'pending') OR NEW.state = OLD.prior_state\n      OR (NEW.state = 'disputed' AND NEW.prior_state IS OLD.prior_state)"),
    );
    expect(after.get('wallet_fingerprints_on_chain_at')).toMatchObject({ type: 'index', tbl_name: 'wallet_fingerprints' });
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS; the new kinds are taken, an unknown one refused', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual(SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k)).sort());
    for (const k of NEW_KINDS) expect(await accepted(`INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_new_${k}', 1, ?1, '{}')`, k)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'fingerprint_other', '{}')")).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id LIKE 'se_new_%'").run();
  });

  it('L1: a pending record (or one disputed from pending) can’t become withdrawn; every other move into withdrawn still can', async () => {
    const SALT = new Uint8Array(32).fill(3);
    const PK = new Uint8Array(32).fill(4);
    const put = (user: string, state: 'pending' | 'on_chain') =>
      db
        .prepare(`INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at${state === 'on_chain' ? ', writer_session_pk, on_chain_at' : ''}) VALUES (?1, 0, 1, 1, 'evm', '0xB', ?2, ?3, 1${state === 'on_chain' ? ', ?4, 2' : ''})`)
        .bind(user, SALT, state, ...(state === 'on_chain' ? [PK] : []))
        .run();
    await put('hu_l1a', 'pending');
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = 3 WHERE user_id = 'hu_l1a'")).toBe(false);
    await db.prepare("UPDATE wallet_fingerprints SET state = 'disputed', prior_state = 'pending', disputed_at = 3 WHERE user_id = 'hu_l1a'").run();
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'withdrawn', prior_state = NULL, withdrawn_at = 4 WHERE user_id = 'hu_l1a'")).toBe(false);
    expect(await accepted("DELETE FROM wallet_fingerprints WHERE user_id = 'hu_l1a'")).toBe(true);
    await put('hu_l1b', 'on_chain');
    await db.prepare("UPDATE wallet_fingerprints SET state = 'disputed', prior_state = 'on_chain', disputed_at = 3 WHERE user_id = 'hu_l1b'").run();
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'withdrawn', prior_state = NULL, withdrawn_at = 4 WHERE user_id = 'hu_l1b'")).toBe(true);
    await put('hu_l1c', 'on_chain');
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = 4 WHERE user_id = 'hu_l1c'")).toBe(true);
    await put('hu_l1d', 'pending');
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'refused' WHERE user_id = 'hu_l1d'")).toBe(true);
  });

  it('the per-scope alert caps’ count reads the new security_events index', async () => {
    const plan = (await db.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM security_events WHERE kind = 'fingerprint_mismatch' AND scope_id = ?1 AND detected_at >= ?2").bind('s', 0).all<{ detail: string }>()).results;
    expect(plan.map((r) => r.detail).join('\n')).toContain('security_events_kind_scope');
  });

  it('the hourly count (fingerprints/volume.ts) reads the new index', async () => {
    const plan = (await db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE on_chain_at >= ?1 AND on_chain_at < ?2').bind(0, 1).all<{ detail: string }>()).results;
    expect(plan.map((r) => r.detail).join('\n')).toContain('wallet_fingerprints_on_chain_at');
  });

  it('applying the migrations again changes nothing', async () => {
    await db.prepare("DELETE FROM wallet_fingerprints WHERE user_id LIKE 'hu_l1%' AND state IN ('pending')").run();
    const now = await schema();
    const kept = await rows();
    // Up to this file again: a later migration (0042 adds a column to fingerprint_withdrawals) is not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows()).toEqual(kept);
  });
});
