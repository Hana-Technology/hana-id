// Migration 0061 (M3b, the Solana and Sui mainnet demo sends): `user_events` rebuilt so a `mainnet_signature` row may
// name 'solana' or 'sui', its address checked by chain (Solana 32 to 44 characters, Sui exactly 66, the others 42 to 56
// as before). Applied to a database at the migration before it holding real-shaped rows of every kind and chain: every
// row keeps every column and its id, the three indexes and every other schema object are unchanged, and only the two
// CHECKs differ. NEAR stays refused on a signature (D726). Applying the migrations again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0061_solana_sui_mainnet_signatures.sql';
const U = `hu_${'a'.repeat(26)}`;
const V = `hu_${'v'.repeat(26)}`;
const G = `GCFX7TQ2M4LJZ5W3R6N8K1B9H0V2D4S6A8E3Y5U7I9O1P3Q5R7T9V2X4`;
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';
// Solana: the base58 of 32 bytes, 32 to 44 characters (a key with leading zero bytes is shorter).
const SOL44 = '6iEafX7KU6j48kRGchA5AqvbFNHstqHfniMLCFnbkCFa';
const SOL32 = '11111111111111111111111111111111';
// Sui: "0x" and 64 lowercase hex.
const SUI = `0x${'5e'.repeat(32)}`;

type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Obj[]> =>
  (await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results;
const rows = async () => (await db.prepare('SELECT * FROM user_events ORDER BY id').all()).results;
const accepted = (sql: string, ...binds: unknown[]): Promise<boolean> =>
  db
    .prepare(sql)
    .bind(...binds)
    .run()
    .then(
      () => true,
      () => false,
    );
const signature = (chain: string | null, address: string | null, o: { network?: string | null; user?: string | null; app?: string | null } = {}) =>
  accepted(
    "INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', ?1, 's1', ?2, ?3, ?4, ?5, 1200, 'rm', 9)",
    o.app === undefined ? 'app_1' : o.app,
    o.user === undefined ? U : o.user,
    chain,
    o.network === undefined ? 'mainnet' : o.network,
    address,
  );
const exported = (chain: string | null, address: string | null = null) =>
  accepted("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, address, request_id, at) VALUES ('key_exported', 'app_1', 's1', ?1, ?2, ?3, 'rx', 9)", U, chain, address);

let schemaBefore: Obj[];
let eventsBefore: unknown[];
let upTo: typeof env.TEST_MIGRATIONS;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  upTo = migrations.slice(0, at + 1);
  await applyD1Migrations(db, migrations.slice(0, at));
  schemaBefore = await schema();
  // Rows as a deployed env has them: key exports of every chain, one with no chain (an older export window) and a
  // Hana Home derive (no app); demo signatures on Base, Arbitrum and Stellar's public network; ids with gaps (the
  // 24-month purge deletes old rows).
  await db
    .prepare(
      `INSERT INTO user_events (id, kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES
        (3, 'key_exported', 'app_1', 's1', ?1, 'stellar', NULL, NULL, NULL, 'r3', 1),
        (5, 'key_exported', 'app_1', 's1', ?1, 'evm', NULL, NULL, NULL, 'r5', 2),
        (6, 'key_exported', NULL, 's1', ?1, NULL, NULL, NULL, NULL, 'r6', 3),
        (7, 'key_exported', 'app_1', 's1', ?1, 'near', NULL, NULL, NULL, 'r7', 4),
        (9, 'key_exported', 'app_1', 's1', ?1, 'solana', NULL, NULL, NULL, 'r9', 5),
        (10, 'key_exported', 'app_2', 's2', ?2, 'sui', NULL, NULL, NULL, 'r10', 6),
        (11, 'key_exported', 'app_1', 's1', ?1, NULL, NULL, NULL, NULL, 'r11', 7),
        (12, 'mainnet_signature', 'app_1', 's1', ?1, 'evm', '8453', ?3, 8000001, 'r12', 8),
        (14, 'mainnet_signature', 'app_1', 's1', ?1, 'evm', '42161', ?3, 0, 'r14', 9),
        (15, 'mainnet_signature', 'app_2', 's2', ?2, 'stellar', 'pubnet', ?4, 9990000, 'r15', 10)`,
    )
    .bind(U, V, EVM, G)
    .run();
  // Before 0061: a Solana or Sui signature is refused, as an API ahead of the migration finds it.
  expect(await signature('solana', SOL44)).toBe(false);
  expect(await signature('sui', SUI)).toBe(false);
  eventsBefore = await rows();
  await applyD1Migrations(db, upTo);
});

describe('migration 0061_solana_sui_mainnet_signatures', () => {
  it('keeps every row as it was, ids included', async () => {
    expect(eventsBefore).toHaveLength(10);
    expect(await rows()).toEqual(eventsBefore);
  });

  it('takes a Solana signature of 32 to 44 characters and a Sui one of exactly 66; refuses NEAR, a Sui of 65, a Solana of 45', async () => {
    expect(await signature('solana', SOL44)).toBe(true);
    expect(await signature('solana', SOL32)).toBe(true);
    expect(await signature('sui', SUI)).toBe(true);
    expect(await signature('sui', SUI.slice(0, 65))).toBe(false);
    expect(await signature('sui', `${SUI}0`)).toBe(false);
    expect(await signature('sui', EVM)).toBe(false);
    expect(await signature('solana', 'x'.repeat(45))).toBe(false);
    expect(await signature('solana', SOL32.slice(1))).toBe(false);
    // NEAR is never a demo signature (D726), at any length.
    expect(await signature('near', 'ab'.repeat(32))).toBe(false);
    expect(await signature('near', EVM)).toBe(false);
    expect(await signature('aptos', SUI)).toBe(false);
    // The other chains as before: 42 to 56.
    expect(await signature('evm', EVM, { network: '8453' })).toBe(true);
    expect(await signature('stellar', G, { network: 'pubnet' })).toBe(true);
    expect(await signature('evm', EVM.slice(0, 41), { network: '8453' })).toBe(false);
    expect(await signature('stellar', `${G}A`, { network: 'pubnet' })).toBe(false);
    // A signature still needs its user, address, chain, network and app; a network still 1 to 16 characters.
    expect(await signature('solana', SOL44, { user: null })).toBe(false);
    expect(await signature('solana', null)).toBe(false);
    expect(await signature(null, SOL44)).toBe(false);
    expect(await signature('sui', SUI, { network: null })).toBe(false);
    expect(await signature('sui', SUI, { network: '' })).toBe(false);
    expect(await signature('sui', SUI, { network: 'x'.repeat(17) })).toBe(false);
    expect(await signature('sui', SUI, { app: null })).toBe(false);
    await db.prepare("DELETE FROM user_events WHERE request_id = 'rm'").run();
  });

  it('a key export still takes every chain or none, and no address of the wrong length', async () => {
    for (const chain of ['stellar', 'evm', 'near', 'solana', 'sui', null]) expect(await exported(chain), String(chain)).toBe(true);
    expect(await exported('aptos')).toBe(false);
    expect(await exported('sui', 'x'.repeat(65))).toBe(false);
    expect(await accepted("INSERT INTO user_events (kind, app_id, scope_id, user_id, request_id, at) VALUES ('key_exported', 'app_1', 's1', NULL, 'rx', 9)")).toBe(false);
    expect(await accepted("INSERT INTO user_events (kind, app_id, scope_id, user_id, request_id, at) VALUES ('other', 'app_1', 's1', ?1, 'rx', 9)", U)).toBe(false);
    await db.prepare("DELETE FROM user_events WHERE request_id = 'rx'").run();
  });

  it('keeps every column and the three indexes; changes only the two CHECKs; nothing else in the schema changes', async () => {
    const after = await schema();
    const names = (s: Obj[]) => s.map((o) => o.name);
    expect(names(after)).toEqual(names(schemaBefore));
    const others = (s: Obj[]) => s.filter((o) => o.name !== 'user_events');
    expect(others(after)).toEqual(others(schemaBefore));
    expect(after.filter((o) => o.tbl_name === 'user_events').map((o) => o.name)).toEqual(['user_events', 'user_events_address', 'user_events_app', 'user_events_user']);
    // No trigger or view on the table, before or after.
    expect(after.filter((o) => o.type === 'trigger' || o.type === 'view').filter((o) => o.tbl_name === 'user_events' || o.sql?.includes('user_events'))).toEqual([]);
    const cols = async () => (await db.prepare('PRAGMA table_info(user_events)').all<{ name: string; type: string; notnull: number; pk: number }>()).results.map((c) => [c.name, c.type, c.notnull, c.pk]);
    expect(await cols()).toEqual([
      ['id', 'INTEGER', 0, 1],
      ['kind', 'TEXT', 1, 0],
      ['app_id', 'TEXT', 0, 0],
      ['scope_id', 'TEXT', 1, 0],
      ['user_id', 'TEXT', 0, 0],
      ['chain', 'TEXT', 0, 0],
      ['network', 'TEXT', 0, 0],
      ['address', 'TEXT', 0, 0],
      ['usd_micros', 'INTEGER', 0, 0],
      ['request_id', 'TEXT', 1, 0],
      ['at', 'INTEGER', 1, 0],
    ]);
    const tableSql = (s: Obj[]) => s.find((o) => o.name === 'user_events')!.sql!.replace(/\s+/gu, ' ');
    const before = tableSql(schemaBefore);
    const now = tableSql(after);
    const changed: [string, string][] = [
      ['CHECK (address IS NULL OR (length(address) BETWEEN 42 AND 56))', "CHECK (address IS NULL OR CASE chain WHEN 'solana' THEN length(address) BETWEEN 32 AND 44 WHEN 'sui' THEN length(address) = 66 ELSE length(address) BETWEEN 42 AND 56 END)"],
      ["CHECK (kind <> 'mainnet_signature' OR chain NOT IN ('near', 'solana', 'sui'))", "CHECK (kind <> 'mainnet_signature' OR chain <> 'near')"],
    ];
    // The whole table definition is the old one with exactly these two CHECKs replaced (the rename spells both
    // `CREATE TABLE "user_events"`).
    let expected = before;
    for (const [was, is] of changed) {
      expect(before, was).toContain(was);
      expected = expected.replace(was, is);
    }
    expect(now).toBe(expected);
    // No copy-check table is left behind.
    expect(names(after).some((n) => n.includes('copy_check') || n.endsWith('_new'))).toBe(false);
  });

  it('a copy short by one row aborts before the DROP: the whole file rolls back and the old table is intact', async () => {
    // Another database at the migration before 0061, holding the same rows.
    const other = env.SNAPSHOT_DB;
    const at = env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE);
    await applyD1Migrations(other, env.TEST_MIGRATIONS.slice(0, at));
    const insert = (eventsBefore as Record<string, unknown>[]).map((r) =>
      other
        .prepare('INSERT INTO user_events (id, kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)')
        .bind(r.id, r.kind, r.app_id, r.scope_id, r.user_id, r.chain, r.network, r.address, r.usd_micros, r.request_id, r.at),
    );
    await other.batch(insert);
    const objects = async () => (await other.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results;
    const before = await objects();
    const otherRows = async () => (await other.prepare('SELECT * FROM user_events ORDER BY id').all()).results;
    expect(await otherRows()).toEqual(eventsBefore);
    // 0061's own statements, its copy made to miss the last row, run as D1 runs a migration file: one transaction.
    const queries = env.TEST_MIGRATIONS[at]!.queries;
    const copy = queries.findIndex((q) => q.includes('INSERT INTO user_events_new'));
    expect(copy).toBeGreaterThan(0);
    const whole = /FROM user_events;?\s*$/u;
    expect(queries[copy]).toMatch(whole);
    const short = queries.map((q, i) => (i === copy ? q.replace(whole, 'FROM user_events WHERE id < 15') : q));
    // The copy check refuses its 0 (the CHECK on `ok = 1`), before either DROP.
    await expect(other.batch(short.map((q) => other.prepare(q)))).rejects.toThrow(/CHECK constraint failed: ok = 1/u);
    // Nothing of the run is left: no new table, no check table, the old CHECKs, every row.
    expect(await objects()).toEqual(before);
    expect(await otherRows()).toEqual(eventsBefore);
    const solanaSignature = other
      .prepare("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', 'app_1', 's1', ?1, 'solana', 'mainnet', ?2, 1, 'rm', 9)")
      .bind(U, SOL44)
      .run();
    await expect(solanaSignature).rejects.toThrow(/CHECK/u);
    // The unchanged file then applies on the same database.
    await other.batch(queries.map((q) => other.prepare(q)));
    expect(await otherRows()).toEqual(eventsBefore);
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const e = await rows();
    await applyD1Migrations(db, upTo);
    expect(await schema()).toEqual(now);
    expect(await rows()).toEqual(e);
  });
});
