// Migration 0053 (Sui phase 1): `end_user_wallets` and `user_events` rebuilt with wider CHECKs (Sui), as 0052 did
// for Solana. Applied to a database at the migration before it holding wallets of every chain and events of every kind:
// every row keeps every column, the keys, the foreign key, its cascade and the indexes; `sui` is accepted where it
// should be and nowhere else (Solana as 0052 left it); at most one Sui address per user and key index. It is the last
// migration (the API's deploy requires its name). Applying it again changes nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

const db = env.FRESH_DB;
const FILE = '0053_sui_wallets.sql';
const U = `hu_${'a'.repeat(26)}`;
const V = `hu_${'v'.repeat(26)}`;
const G = `G${'A'.repeat(55)}`;
const EVM = '0x52908400098527886E0F7030069857D2E4169EE7';
const NEAR = 'ab'.repeat(32);
// Solana addresses are 32 to 44 characters: the base58 of 32 bytes (a key with leading zero bytes is shorter).
const SOL = '8gc3JG9t28mPSKuWpMWDZAbAevWtp2ukVQ5ZheDtXap';
const SOL2 = '6iEafX7KU6j48kRGchA5AqvbFNHstqHfniMLCFnbkCFa';
const SOL_SHORT = '11111111111111111111111111111111';
// Sui addresses are exactly 66 characters: "0x" and 64 lowercase hex.
const SUI = `0x${'5e'.repeat(32)}`;
const SUI2 = `0x${'6f'.repeat(32)}`;

const accepted = async (sql: string, ...binds: unknown[]): Promise<boolean> =>
  db
    .prepare(sql)
    .bind(...binds)
    .run()
    .then(
      () => true,
      () => false,
    );
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const addWallet = (user: string, chain: string, address: string, keyIndex = 0) => accepted('INSERT INTO end_user_wallets (user_id, chain, address, key_index, first_seen_at, last_used_at) VALUES (?1, ?2, ?3, ?4, 1, 2)', user, chain, address, keyIndex);
const addExport = (chain: string | null, id: string) => accepted("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, request_id, at) VALUES ('key_exported', 'app_1', 's1', ?1, ?2, ?3, 9)", U, chain, id);
const tableSql = async (t: string) => (await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1").bind(t).first<{ sql: string }>())!.sql.replace(/\s+/gu, ' ');
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async () => (await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results;

let walletsBefore: unknown[];
let eventsBefore: unknown[];
let schemaBefore: Obj[];
let upTo: typeof env.TEST_MIGRATIONS;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Followed by 0054 (D1132) and 0055 (its index), the last migration, which the API's deploy now requires (package.json `deploy`).
  // By name, not by count from the end, so later migrations on other branches merge in any order.
  expect(at).toBe(migrations.filter((m) => m.name < FILE).length);
  upTo = migrations.slice(0, at + 1);
  await applyD1Migrations(db, migrations.slice(0, at));
  schemaBefore = await schema();
  await db.prepare("INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, 'ABCDEFGH', 's1', 1, 2), (?3, ?4, 'ABCDEFGJ', 's1', 1, 2)").bind(U, `u1_${'A'.repeat(22)}`, V, `u1_${'B'.repeat(21)}A`).run();
  await db
    .prepare("INSERT INTO end_user_wallets (user_id, chain, address, key_index, first_seen_at, last_used_at) VALUES (?1, 'stellar', ?2, 0, 1, 2), (?1, 'evm', ?3, 0, 3, 4), (?1, 'near', ?4, 0, 5, 6), (?1, 'stellar', ?5, 1, 7, 8), (?1, 'solana', ?6, 0, 9, 10)")
    .bind(U, G, EVM, NEAR, `G${'D'.repeat(55)}`, SOL)
    .run();
  await db
    .prepare(
      "INSERT INTO user_events (id, kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES (5, 'key_exported', 'app_1', 's1', ?1, 'evm', NULL, NULL, NULL, 'r5', 3), (6, 'key_exported', NULL, 's1', ?1, NULL, NULL, NULL, NULL, 'r6', 4), (7, 'key_exported', 'app_1', 's1', ?1, 'near', NULL, NULL, NULL, 'r7', 5), (9, 'key_exported', 'app_1', 's1', ?1, 'solana', NULL, NULL, NULL, 'r9', 7), (8, 'mainnet_signature', 'app_1', 's1', ?1, 'stellar', 'mainnet', ?2, 1200, 'r8', 6)",
    )
    .bind(U, G)
    .run();
  // Before 0053: Sui is refused, as an API ahead of the migration finds it.
  expect(await addWallet(U, 'sui', SUI)).toBe(false);
  expect(await addExport('sui', 'rx')).toBe(false);
  walletsBefore = await rows('SELECT * FROM end_user_wallets ORDER BY rowid');
  eventsBefore = await rows('SELECT * FROM user_events ORDER BY id');
  await applyD1Migrations(db, upTo);
});

describe('migration 0053_sui_wallets', () => {
  it('keeps every wallet and event row as it was', async () => {
    expect(await rows('SELECT * FROM end_user_wallets ORDER BY rowid')).toEqual(walletsBefore);
    expect(walletsBefore).toHaveLength(5);
    expect(await rows('SELECT * FROM user_events ORDER BY id')).toEqual(eventsBefore);
    expect(eventsBefore).toHaveLength(5);
  });

  it('takes a Sui wallet (66 characters) and a Sui export; refuses a Sui mainnet signature and an address of another length', async () => {
    expect(await addWallet(V, 'sui', SUI)).toBe(true);
    expect(await addWallet(V, 'sui', SUI.slice(0, 65), 1)).toBe(false);
    expect(await addWallet(V, 'sui', `${SUI}0`, 2)).toBe(false);
    // Solana's lengths as 0052 left them, and the other chains' as before; an unknown chain still refused.
    expect(await addWallet(V, 'solana', SOL_SHORT)).toBe(true);
    expect(await addWallet(V, 'solana', 'x'.repeat(45), 3)).toBe(false);
    expect(await addWallet(V, 'aptos', SUI)).toBe(false);
    expect(await addWallet(V, 'stellar', 'G'.repeat(41))).toBe(false);
    expect(await addWallet(V, 'near', 'ab'.repeat(32) + 'a')).toBe(false);
    expect(await addWallet(V, 'evm', SUI, 4)).toBe(false);
    expect(await addExport('sui', 'rs')).toBe(true);
    expect(await addExport('aptos', 'ru')).toBe(false);
    for (const chain of ['sui', 'solana', 'near']) {
      expect(await accepted("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', 'app_1', 's1', ?1, ?2, 'mainnet', ?3, 1, 'rm', 6)", U, chain, G), chain).toBe(false);
    }
    expect(await accepted("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('mainnet_signature', 'app_1', 's1', ?1, 'evm', 'mainnet', ?2, 1, 'rm', 6)", U, EVM)).toBe(true);
    await db.prepare("DELETE FROM user_events WHERE request_id IN ('rs', 'rm')").run();
    await db.prepare('DELETE FROM end_user_wallets WHERE user_id = ?1').bind(V).run();
  });

  it('at most one Sui address per user and key index; another key index, another user, or the other chains are not limited by it', async () => {
    expect(await addWallet(V, 'sui', SUI)).toBe(true);
    expect(await addWallet(V, 'sui', SUI2)).toBe(false);
    expect(await addWallet(V, 'sui', SUI2, 1)).toBe(true);
    expect(await addWallet(U, 'sui', SUI)).toBe(true);
    // NEAR's (D762) and Solana's own indexes are kept.
    expect(await addWallet(U, 'near', 'cd'.repeat(32))).toBe(false);
    expect(await addWallet(U, 'solana', SOL2)).toBe(false);
    expect(await addWallet(V, 'stellar', `G${'B'.repeat(55)}`)).toBe(true);
    expect(await addWallet(V, 'stellar', `G${'C'.repeat(55)}`)).toBe(true);
    await db.prepare('DELETE FROM end_user_wallets WHERE user_id = ?1').bind(V).run();
    await db.prepare("DELETE FROM end_user_wallets WHERE chain = 'sui'").run();
  });

  it('keeps every column, key, foreign key, its cascade and index; adds exactly the Sui index; nothing else changes', async () => {
    const after = await schema();
    const names = (s: Obj[]) => s.map((o) => o.name);
    expect(names(after)).toEqual([...names(schemaBefore), 'end_user_wallets_one_sui'].sort());
    const same = (s: Obj[]) => s.filter((o) => o.tbl_name !== 'end_user_wallets' && o.tbl_name !== 'user_events');
    expect(same(after)).toEqual(same(schemaBefore));
    const sqlOf = (s: Obj[], name: string) => s.find((o) => o.name === name)?.sql?.replace(/\s+/gu, ' ');
    for (const index of ['end_user_wallets_address', 'end_user_wallets_one_near', 'end_user_wallets_one_solana', 'user_events_user', 'user_events_address', 'user_events_app']) expect(sqlOf(after, index), index).toBe(sqlOf(schemaBefore, index));
    expect(sqlOf(after, 'end_user_wallets_one_sui')).toBe("CREATE UNIQUE INDEX end_user_wallets_one_sui ON end_user_wallets (user_id, key_index) WHERE chain = 'sui'");
    const cols = async (t: string) => (await db.prepare(`PRAGMA table_info(${t})`).all()).results;
    expect(await cols('end_user_wallets')).toHaveLength(6);
    expect(await cols('user_events')).toHaveLength(11);
    const fks = (await db.prepare('PRAGMA foreign_key_list(end_user_wallets)').all<{ table: string; from: string; to: string; on_delete: string }>()).results.map((f) => [f.table, f.from, f.to, f.on_delete]);
    expect(fks).toEqual([['end_users', 'user_id', 'user_id', 'CASCADE']]);
    const wallets = await tableSql('end_user_wallets');
    for (const check of [
      "CHECK (chain IN ('stellar', 'evm', 'near', 'solana', 'sui'))",
      "CHECK (CASE chain WHEN 'solana' THEN length(address) BETWEEN 32 AND 44 WHEN 'sui' THEN length(address) = 66 ELSE length(address) BETWEEN 42 AND 64 END)",
      'CHECK (key_index >= 0 AND key_index < 2147483648)',
      'CHECK (last_used_at >= first_seen_at)',
      'PRIMARY KEY (user_id, chain, address)',
    ]) expect(wallets, check).toContain(check);
    const events = await tableSql('user_events');
    for (const check of [
      "CHECK (chain IS NULL OR chain IN ('stellar', 'evm', 'near', 'solana', 'sui'))",
      'CHECK (address IS NULL OR (length(address) BETWEEN 42 AND 56))',
      "CHECK (kind <> 'mainnet_signature' OR chain NOT IN ('near', 'solana', 'sui'))",
      "CHECK (app_id IS NOT NULL OR kind = 'key_exported')",
    ]) expect(events, check).toContain(check);
    // No copy-check table is left behind.
    expect(names(after).some((n) => n.includes('copy_check'))).toBe(false);
  });

  it('the cascade still holds: a wallet of no user is refused, deleting the user deletes its wallets (Sui included)', async () => {
    expect(await addWallet(`hu_${'b'.repeat(26)}`, 'sui', SUI)).toBe(false);
    expect(await addWallet(U, 'sui', SUI)).toBe(true);
    await db.prepare('DELETE FROM end_users WHERE user_id = ?1').bind(U).run();
    expect(await db.prepare('SELECT COUNT(*) AS n FROM end_user_wallets WHERE user_id = ?1').bind(U).first()).toEqual({ n: 0 });
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const w = await rows('SELECT * FROM end_user_wallets ORDER BY rowid');
    const e = await rows('SELECT * FROM user_events ORDER BY id');
    await applyD1Migrations(db, upTo);
    expect(await schema()).toEqual(now);
    expect(await rows('SELECT * FROM end_user_wallets ORDER BY rowid')).toEqual(w);
    expect(await rows('SELECT * FROM user_events ORDER BY id')).toEqual(e);
  });
});
