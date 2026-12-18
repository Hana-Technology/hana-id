// Migration 0051 (D1097, D972 T8): the late-outcome queue of passkey relays, `passkey_late_outcomes`. Applied to a
// database at 0050: the table and its index are new and empty, nothing else in the schema or in any row changes, the
// CHECKs refuse what the API never writes (an unknown state, a ticket that is not JSON or is over 2,048 characters, a
// nonce that is not decimal, a negative attempt count), and a row as the relayer writes it is taken. It is the last
// migration (the API's deploy requires its name). Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0051_passkey_late_outcomes.sql';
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
const insert = (o: { tx?: string; pk?: string | null; nonce?: string | null; answered?: string; ticket?: string | null; state?: string; attempts?: number } = {}) =>
  accepted(
    'INSERT INTO passkey_late_outcomes (near_tx, queued_at, relayer_pk, relayer_nonce, answered, ticket, state, attempts) VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7)',
    o.tx ?? `tx_${Math.random()}`,
    o.pk === undefined ? 'ed25519:abc' : o.pk,
    o.nonce === undefined ? '1000001' : o.nonce,
    o.answered ?? 'contract_rejected',
    o.ticket === undefined ? '{"v":1}' : o.ticket,
    o.state ?? 'pending',
    o.attempts ?? 0,
  );

let before: Map<string, Obj>;
let eventsBefore: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Followed by 0052 (D1099), 0053 (Sui) 0054 (D1132) and 0055 (its index), the last migration, which the API's deploy now requires (package.json `deploy`).
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  await db.prepare("INSERT INTO security_events (id, detected_at, kind, app_id, detail_json) VALUES ('se_1', 1, 'passkey_verifier_mismatch', 'app_a', '{\"nearTx\":\"t\"}')").run();
  before = await schema();
  eventsBefore = await rows('security_events');
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0051_passkey_late_outcomes', () => {
  it('creates the table and its index, empty; nothing else in the schema or in security_events changes', async () => {
    const after = await schema();
    expect(before.has('passkey_late_outcomes')).toBe(false);
    expect([...after.keys()].sort()).toEqual([...before.keys(), 'passkey_late_outcomes', 'passkey_late_outcomes_pending', 'passkey_late_outcomes_queued'].sort());
    for (const [name, o] of before) expect(after.get(name), name).toEqual(o);
    expect(await rows('passkey_late_outcomes')).toEqual([]);
    expect(await rows('security_events')).toEqual(eventsBefore);
  });

  it('takes a row as the relayer writes it (state pending by default, 0 attempts) and as the on-time claim writes it (no key, no ticket)', async () => {
    expect(await accepted("INSERT INTO passkey_late_outcomes (near_tx, queued_at, relayer_pk, relayer_nonce, answered, ticket) VALUES ('tx_a', 5, 'ed25519:k', '42', 'timeout', '{\"v\":1}')")).toBe(true);
    expect(await accepted("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, state, settled_at) VALUES ('tx_b', 5, 'contract_rejected', 'on_time', 5)")).toBe(true);
    expect(await rows('passkey_late_outcomes')).toEqual([
      { near_tx: 'tx_a', queued_at: 5, relayer_pk: 'ed25519:k', relayer_nonce: '42', answered: 'timeout', ticket: '{"v":1}', state: 'pending', attempts: 0, dropped_seen: 0, judge_next: 0, settled_at: null },
      { near_tx: 'tx_b', queued_at: 5, relayer_pk: null, relayer_nonce: null, answered: 'contract_rejected', ticket: null, state: 'on_time', attempts: 0, dropped_seen: 0, judge_next: 0, settled_at: 5 },
    ]);
    // One row per transaction.
    expect(await insert({ tx: 'tx_a' })).toBe(false);
    await db.prepare('DELETE FROM passkey_late_outcomes').run();
  });

  it('every state the API writes is taken; anything else, a bad ticket, nonce or count, is refused', async () => {
    for (const state of ['pending', 'on_time', 'recorded', 'no_verdict', 'gave_up', 'unreadable']) expect(await insert({ state }), state).toBe(true);
    expect(await insert({ state: 'done' })).toBe(false);
    expect(await insert({ ticket: 'not json' })).toBe(false);
    expect(await insert({ ticket: JSON.stringify({ pad: 'x'.repeat(2048) }) })).toBe(false);
    expect(await insert({ ticket: null })).toBe(true);
    expect(await insert({ nonce: '12a' })).toBe(false);
    expect(await insert({ nonce: '' })).toBe(false);
    expect(await insert({ attempts: -1 })).toBe(false);
    expect(await accepted("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, dropped_seen) VALUES ('tx_neg', 1, 'timeout', -1)")).toBe(false);
    expect(await accepted("INSERT INTO passkey_late_outcomes (near_tx, queued_at, answered, judge_next) VALUES ('tx_j2', 1, 'timeout', 2)")).toBe(false);
    expect(await insert({ tx: '' })).toBe(false);
    expect(await insert({ tx: 'x'.repeat(65) })).toBe(false);
    expect(await insert({ answered: '' })).toBe(false);
    await db.prepare('DELETE FROM passkey_late_outcomes').run();
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    // Up to this file: 0052 (D1099), after it, changes the schema on purpose (migration-0052.test.ts).
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
  });
});
