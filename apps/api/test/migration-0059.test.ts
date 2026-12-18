// Migration 0059 (D1162 part A): `passkey_removals`, the due times of the passkey removals this API relayed, for the
// cron's removal cut-off (src/removal-cutoff.ts). Applied to a database at 0056: the table and its two indexes are new
// and empty, nothing else in the schema or in the vault's shares changes, the CHECKs refuse what the API never writes
// (an unknown state, a closed row without its time or a waiting one with one, an ended row without its moment, a root
// key of the wrong length), and a row as the API writes it is taken. It is the last migration (the API's deploy
// requires its name). Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0059_passkey_removals.sql';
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
const IK = 'a'.repeat(64);
let n = 0;
const insert = (o: { ik?: string; state?: string; closedAt?: number | null; inForceAt?: number | null; due?: number } = {}) =>
  accepted(
    'INSERT INTO passkey_removals (scope_id, root_ik, provider, sub, due_at, next_check_at, state, in_force_at, recorded_at, closed_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, 1, ?8)',
    `s${++n}`,
    o.ik ?? IK,
    'passkey',
    'cred-sub',
    o.due ?? 10,
    o.state ?? 'waiting',
    o.inForceAt ?? null,
    o.closedAt ?? null,
  );

let before: Map<string, Obj>;
let sharesBefore: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // By name, not by count from the end, so later migrations on other branches merge in any order (0060 is the last the API requires).
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  await applyD1Migrations(db, migrations.slice(0, at));
  before = await schema();
  sharesBefore = (await db.prepare('SELECT * FROM vault_shares ORDER BY rowid').all()).results;
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0059_passkey_removals', () => {
  it('creates the table and its indexes, empty; nothing else in the schema or in vault_shares changes', async () => {
    const after = await schema();
    expect(before.has('passkey_removals')).toBe(false);
    expect([...after.keys()].sort()).toEqual([...before.keys(), 'passkey_removals', 'passkey_removals_closed', 'passkey_removals_due'].sort());
    for (const [name, o] of before) expect(after.get(name), name).toEqual(o);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM passkey_removals').first<{ n: number }>())!.n).toBe(0);
    expect((await db.prepare('SELECT * FROM vault_shares ORDER BY rowid').all()).results).toEqual(sharesBefore);
  });

  it('takes the rows the API writes, and refuses what it never writes', async () => {
    expect(await insert()).toBe(true);
    expect(await insert({ state: 'ended', inForceAt: 10, closedAt: 20 })).toBe(true);
    expect(await insert({ state: 'cancelled', closedAt: 20 })).toBe(true);
    expect(await insert({ state: 'expired', closedAt: 20 })).toBe(true);
    expect(await insert({ state: 'gone', closedAt: 20 })).toBe(false);
    expect(await insert({ state: 'waiting', closedAt: 20 })).toBe(false);
    expect(await insert({ state: 'cancelled' })).toBe(false);
    expect(await insert({ state: 'ended', closedAt: 20 })).toBe(false);
    expect(await insert({ ik: 'a'.repeat(63) })).toBe(false);
    expect(await insert({ due: -1 })).toBe(false);
    // One row per wallet.
    expect(await accepted("INSERT INTO passkey_removals (scope_id, root_ik, provider, sub, due_at, next_check_at, recorded_at) VALUES ('s1', ?1, 'passkey', 'x', 1, 1, 1)", IK)).toBe(false);
  });

  it('applying it again changes nothing', async () => {
    const was = await schema();
    const rows = (await db.prepare('SELECT * FROM passkey_removals ORDER BY scope_id').all()).results;
    // Up to this file again (later files have their own tests).
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(was);
    expect((await db.prepare('SELECT * FROM passkey_removals ORDER BY scope_id').all()).results).toEqual(rows);
  });
});
