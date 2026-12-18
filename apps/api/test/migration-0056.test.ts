// Migration 0056 (D1141 phase 2, PR 507's review): `evm_sponsor_polls`, the EVM reconciler's receipt reads carried
// across cron runs. Applied to a database at 0054 holding a send row: the row is untouched, the new table is empty and
// nothing else in the schema changes; its CHECKs refuse a bad time and a polled list that isn't a JSON array (or is
// too long); a sweep needs its send row and goes with it. Followed by later migrations (0057 on; the API's deploy
// requires the last one's name). Applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0056_evm_sponsor_polls.sql';
const SEND = `es_${'p'.repeat(32)}`;
const OTHER = `es_${'q'.repeat(32)}`;
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Obj[]> =>
  (await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results;
const accepted = (sql: string, ...binds: unknown[]): Promise<boolean> =>
  db
    .prepare(sql)
    .bind(...binds)
    .run()
    .then(
      () => true,
      () => false,
    );
const addSend = (id: string) =>
  db
    .prepare(
      `INSERT INTO evm_sponsor_sends (id, app_id, chain_id, account, digest, execute_nonce, reserved_wei, deadline, gas_limit, fee_cap_wei, l1_bound_wei, op_bound_wei,
         call_count, targets_json, with_setup, status, request_id, created_at, updated_at)
       VALUES (?1, 'app_1', 31337, '0x1111111111111111111111111111111111111111', ?2, '0', '1000', 1900000000, '200000', '1000000000', '0', '0', 1, '[]', 0, 'sent', 'req_0056', 1, 1)`,
    )
    .bind(id, `0x${(id === SEND ? 'a' : 'b').repeat(64)}`)
    .run();
const addSweep = (id: string, startedAt: unknown, polled: unknown) => accepted('INSERT INTO evm_sponsor_polls (send_id, started_at, polled_json) VALUES (?1, ?2, ?3)', id, startedAt, polled);

let schemaBefore: Obj[];
let sendsBefore: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  await addSend(SEND);
  await addSend(OTHER);
  schemaBefore = await schema();
  sendsBefore = (await db.prepare('SELECT * FROM evm_sponsor_sends ORDER BY id').all()).results;
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0056_evm_sponsor_polls', () => {
  it('adds only the empty table; the send rows and the rest of the schema are unchanged', async () => {
    const after = await schema();
    expect(after.filter((o) => o.tbl_name !== 'evm_sponsor_polls')).toEqual(schemaBefore);
    expect(after.filter((o) => o.tbl_name === 'evm_sponsor_polls').map((o) => o.name)).toEqual(['evm_sponsor_polls']);
    expect((await db.prepare('SELECT * FROM evm_sponsor_sends ORDER BY id').all()).results).toEqual(sendsBefore);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM evm_sponsor_polls').first<{ n: number }>())!.n).toBe(0);
  });

  it('takes a sweep of a send row; refuses a bad time, a polled list that is not an array or is too long, and a send that does not exist', async () => {
    expect(await addSweep(SEND, 0, '[]')).toBe(false);
    expect(await addSweep(SEND, 1, '{}')).toBe(false);
    expect(await addSweep(SEND, 1, 'not json')).toBe(false);
    expect(await addSweep(SEND, 1, JSON.stringify(Array.from({ length: 90 }, (_, i) => `0x${String(i).padStart(64, '0')}`)))).toBe(false);
    expect(await addSweep(`es_${'z'.repeat(32)}`, 1, '[]')).toBe(false);
    expect(await addSweep(SEND, 1, JSON.stringify([`0x${'1'.repeat(64)}`]))).toBe(true);
    // One sweep a send.
    expect(await addSweep(SEND, 2, '[]')).toBe(false);
  });

  it('a sweep goes with its send row', async () => {
    expect(await addSweep(OTHER, 5, '[]')).toBe(true);
    await db.prepare('DELETE FROM evm_sponsor_sends WHERE id = ?1').bind(OTHER).run();
    expect(await db.prepare('SELECT send_id FROM evm_sponsor_polls WHERE send_id = ?1').bind(OTHER).first()).toBeNull();
  });

  it('applying the migrations again changes nothing', async () => {
    // Up to this file again (the later files have their own tests).
    const upTo = env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1);
    const before = await schema();
    const kept = (await db.prepare('SELECT * FROM evm_sponsor_polls ORDER BY send_id').all()).results;
// too long); a sweep needs its send row and goes with it. Followed by later migrations (0057 on; the API's deploy
// requires the last one's name). Applying the migrations again changes nothing.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(before);
    expect((await db.prepare('SELECT * FROM evm_sponsor_polls ORDER BY send_id').all()).results).toEqual(kept);
  });
});
