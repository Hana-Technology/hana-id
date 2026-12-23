// Migration 0040 (D982 piece 3): instant sign-in's tables, `apps.early_addresses`, and `security_events` rebuilt with
// five more kinds. Applied to a database holding a row of every earlier kind and an app: every row is kept, unchanged;
// the table's SQL is the old one with exactly the new kinds added; its index is back; the only other changes to the
// schema are the new tables, triggers and indexes and the one column (asked of `sqlite_schema`); the copy check leaves
// no table behind. Then each table's own rules, the record states' triggers among them. Applying it again changes
// nothing.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { SECURITY_EVENT_KINDS } from '@hana-id/console-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedApp } from './helpers.ts';

const db = env.FRESH_DB;
const FILE = '0040_instant_signin.sql';
const NEW_KINDS: readonly string[] = ['fingerprint_mismatch', 'fingerprint_conflict', 'fingerprint_withdrawals_held', 'lookup_budget_exhausted', 'early_addresses_discarded'];
const NEW_OBJECTS = [
  'env_setting_changes',
  'env_setting_changes_no_delete',
  'env_setting_changes_no_update',
  'env_settings',
  'fingerprint_holds',
  'fingerprint_withdrawals',
  'fingerprint_withdrawals_at',
  'fingerprint_withdrawals_scope',
  'wallet_fingerprints',
  'wallet_fingerprints_fixed',
  'wallet_fingerprints_no_delete',
  'wallet_fingerprints_no_replace',
  'wallet_fingerprints_states',
  'wallet_fingerprints_withdrawn',
  'wallet_lookups',
  'wallet_lookups_at',
  'wallet_lookups_scope',
  'wallet_lookups_session',
];
// Kinds a later migration adds (0041, the alerts piece): not in 0040's CHECK.
const LATER_KINDS: readonly string[] = ['fingerprint_record_unverified', 'fingerprint_write_volume', 'passkey_removal_burst', 'sessions_floor_raised', 'usage_rollup_stale', 'one_wallet'];
const KINDS_AT_0040 = SECURITY_EVENT_KINDS.filter((k) => !LATER_KINDS.includes(k));
const OLD_KINDS = KINDS_AT_0040.filter((k) => !NEW_KINDS.includes(k));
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
const PK = new Uint8Array(32).fill(1);
const SALT = new Uint8Array(32).fill(2);

let before: Map<string, Obj>;
let beforeRows: unknown[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // 0041 (the alerts piece's) and every later one come after it.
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

describe('migration 0040_instant_signin', () => {
  it('keeps every security event unchanged; the table is the old one with exactly the new kinds; apps gains one column; the rest is new objects', async () => {
    expect(await rows()).toEqual(beforeRows);
    const after = await schema();
    const was = before.get('security_events')!.sql!;
    expect(was).toContain("'passkey_verifier_mismatch')");
    expect(after.get('security_events')!.sql).toBe(was.replace("'passkey_verifier_mismatch')", `'passkey_verifier_mismatch', ${NEW_KINDS.map((k) => `'${k}'`).join(', ')})`));
    expect(after.get('security_events_unnotified')).toEqual(before.get('security_events_unnotified'));
    expect(after.has('ledger_copy_check')).toBe(false);
    expect(after.has('security_events_new')).toBe(false);
    const appsWas = before.get('apps')!.sql!;
    expect(after.get('apps')!.sql).toBe(`${appsWas.slice(0, -1)}, early_addresses INTEGER NOT NULL DEFAULT 0 CHECK (early_addresses IN (0, 1)))`);
    for (const [name, o] of before) if (name !== 'security_events' && name !== 'apps') expect(after.get(name), name).toEqual(o);
    expect([...after.keys()].filter((k) => !before.has(k)).sort()).toEqual(NEW_OBJECTS);
  });

  it('the CHECK list is console-core’s SECURITY_EVENT_KINDS as they stood at 0040; the new kinds are taken, an unknown one refused', async () => {
    const sql = (await schema()).get('security_events')!.sql!;
    const kinds = [.../kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/u.exec(sql)![1]!.matchAll(/'([^']*)'/gu)].map((m) => m[1]);
    expect([...kinds].sort()).toEqual([...KINDS_AT_0040].sort());
    for (const k of NEW_KINDS) expect(await accepted(`INSERT INTO security_events (id, detected_at, kind, app_id, detail_json) VALUES ('se_new_${k}', 1, ?1, 'app_t', '{}')`, k)).toBe(true);
    expect(await accepted("INSERT INTO security_events (id, detected_at, kind, detail_json) VALUES ('se_x', 1, 'fingerprint_other', '{}')")).toBe(false);
    await db.prepare("DELETE FROM security_events WHERE id LIKE 'se_new_%'").run();
  });

  it('wallet_fingerprints: key index 0, a known chain and state, a 32-byte salt, one row per wallet, chain, generation and version', async () => {
    const put = (o: Record<string, unknown> = {}) => {
      const r = { user_id: 'hu_a', key_index: 0, generation: 1, derivation_version: 1, chain: 'evm', address: '0xA', salt: SALT, state: 'pending', created_at: 1, ...o };
      return accepted(
        'INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at, writer_session_pk, on_chain_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)',
        r.user_id,
        r.key_index,
        r.generation,
        r.derivation_version,
        r.chain,
        r.address,
        r.salt,
        r.state,
        r.created_at,
        (o.writer_session_pk as Uint8Array | undefined) ?? null,
        (o.on_chain_at as number | undefined) ?? null,
      );
    };
    expect(await put()).toBe(true);
    expect(await put()).toBe(false);
    expect(await put({ chain: 'near' })).toBe(true);
    expect(await put({ generation: 2 })).toBe(true);
    expect(await put({ user_id: 'hu_b', key_index: 1 })).toBe(false);
    expect(await put({ user_id: 'hu_b', chain: 'btc' })).toBe(false);
    expect(await put({ user_id: 'hu_b', salt: new Uint8Array(31) })).toBe(false);
    expect(await put({ user_id: 'hu_b', salt: 'x'.repeat(32) })).toBe(false);
    expect(await put({ user_id: 'hu_b', state: 'other' })).toBe(false);
    // on_chain needs its time and its writer; disputed needs its prior state.
    expect(await put({ user_id: 'hu_b', state: 'on_chain' })).toBe(false);
    expect(await put({ user_id: 'hu_b', state: 'on_chain', on_chain_at: 5, writer_session_pk: PK })).toBe(true);
    expect(await put({ user_id: 'hu_c', state: 'disputed' })).toBe(false);
    // Rows that were on chain can't be deleted (the next test's own trigger checks); the pending ones can.
    await db.prepare("DELETE FROM wallet_fingerprints WHERE state = 'pending'").run();
  });

  it('the states move only as the spec\'s table says; salt, key and time never change; the address only while pending', async () => {
    // Each reset makes a fresh wallet's row (rows that were on chain can't be deleted), and moves act on it alone.
    let cur = '';
    let n = 0;
    const reset = async (state: string) => {
      cur = `hu_s${++n}`;
      await db
        .prepare(`INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at) VALUES (?2, 0, 1, 1, 'evm', '0xA', ?1, ?3, 1)`)
        .bind(SALT, cur, state === 'refused' ? 'refused' : 'pending')
        .run();
      if (state === 'pending' || state === 'refused') return;
      await db.prepare("UPDATE wallet_fingerprints SET state = 'on_chain', on_chain_at = 2, writer_session_pk = ?1 WHERE user_id = ?2").bind(PK, cur).run();
      if (state === 'confirmed') await db.prepare("UPDATE wallet_fingerprints SET state = 'confirmed', confirmed_at = 3, confirmed_by_pk = ?1 WHERE user_id = ?2").bind(PK, cur).run();
      if (state === 'withdrawn') await db.prepare("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = 4 WHERE user_id = ?1").bind(cur).run();
      if (state.startsWith('disputed')) await db.prepare("UPDATE wallet_fingerprints SET state = 'disputed', prior_state = 'on_chain', disputed_at = 4 WHERE user_id = ?1").bind(cur).run();
    };
    const move = async (set: string, ...binds: unknown[]) => {
      const before = await db.prepare('SELECT * FROM wallet_fingerprints WHERE user_id = ?1').bind(cur).first();
      const ok = await accepted(`UPDATE wallet_fingerprints SET ${set} WHERE user_id = '${cur}'`, ...binds);
      // An accepted update that changed nothing would hide a refusal: every accepted move here changes the row.
      if (ok) expect(await db.prepare('SELECT * FROM wallet_fingerprints WHERE user_id = ?1').bind(cur).first()).not.toEqual(before);
      return ok;
    };

    await reset('pending');
    expect(await move("address = '0xB'")).toBe(true);
    expect(await move("state = 'refused'")).toBe(true);
    expect(await move("state = 'pending'")).toBe(false);
    await reset('pending');
    expect(await move("state = 'confirmed', confirmed_at = 3, confirmed_by_pk = ?1, on_chain_at = 2, writer_session_pk = ?1", PK)).toBe(false);
    expect(await move("state = 'withdrawn', withdrawn_at = 3")).toBe(true);
    expect(await move("state = 'on_chain', on_chain_at = 2, writer_session_pk = ?1", PK)).toBe(false);

    await reset('on_chain');
    expect(await move("address = '0xB'")).toBe(false);
    expect(await move('writer_session_pk = ?1', new Uint8Array(32).fill(9))).toBe(false);
    expect(await move('salt = ?1', new Uint8Array(32).fill(9))).toBe(false);
    expect(await move('created_at = 9')).toBe(false);
    expect(await move("state = 'pending'")).toBe(false);
    expect(await move("state = 'refused'")).toBe(false);
    // Into disputed only keeping the state it left.
    expect(await move("state = 'disputed', prior_state = 'confirmed', disputed_at = 5")).toBe(false);
    expect(await move("state = 'disputed', prior_state = 'on_chain', disputed_at = 5")).toBe(true);
    // A disputed row goes back only to its own prior state, or to withdrawn.
    expect(await move("state = 'confirmed', prior_state = NULL, confirmed_at = 3, confirmed_by_pk = ?1", PK)).toBe(false);
    expect(await move("state = 'on_chain', prior_state = NULL")).toBe(true);
    expect(await move("state = 'disputed', prior_state = 'confirmed', disputed_at = 5")).toBe(false);

    await reset('confirmed');
    expect(await move("state = 'on_chain', confirmed_at = NULL, confirmed_by_pk = NULL")).toBe(true);
    await reset('confirmed');
    expect(await move("state = 'disputed', prior_state = 'confirmed', disputed_at = 5")).toBe(true);
    // The "stop sending addresses" step: a disputed row's prior state from confirmed to on_chain, not the reverse.
    expect(await move("prior_state = 'on_chain'")).toBe(true);
    expect(await move("prior_state = 'confirmed'")).toBe(false);
    expect(await move("state = 'withdrawn', prior_state = NULL, withdrawn_at = 6")).toBe(true);

    for (const final of ['refused', 'withdrawn']) {
      await reset(final);
      for (const s of ['pending', 'on_chain', 'confirmed']) expect(await move(`state = '${s}', on_chain_at = 2, writer_session_pk = ?1, confirmed_at = 3, confirmed_by_pk = ?1, withdrawn_at = 4`, PK), `${final} → ${s}`).toBe(false);
      expect(await move("state = 'disputed', prior_state = 'on_chain', disputed_at = 5")).toBe(false);
    }
  });

  it('only a row never on chain may be deleted, a REPLACE can’t wipe one, and on_chain_at / confirmed_by_pk are fixed once set', async () => {
    const ins = (user: string, state: string, extra = '', ...binds: unknown[]) =>
      accepted(
        `INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at${extra ? ', writer_session_pk, on_chain_at' : ''}) VALUES (?1, 0, 1, 1, 'evm', '0xA', ?2, ?3, 1${extra})`,
        user,
        SALT,
        state,
        ...binds,
      );
    const del = (user: string) => accepted('DELETE FROM wallet_fingerprints WHERE user_id = ?1', user);
    const count = async (user: string) => (await db.prepare('SELECT COUNT(*) AS n FROM wallet_fingerprints WHERE user_id = ?1').bind(user).first<{ n: number }>())!.n;
    // pending: deletable.
    expect(await ins('hu_d1', 'pending')).toBe(true);
    expect(await del('hu_d1')).toBe(true);
    expect(await count('hu_d1')).toBe(0);
    // disputed from pending: deletable.
    expect(await ins('hu_d2', 'pending')).toBe(true);
    await db.prepare("UPDATE wallet_fingerprints SET state = 'disputed', prior_state = 'pending', disputed_at = 2 WHERE user_id = 'hu_d2'").run();
    expect(await del('hu_d2')).toBe(true);
    // on chain (and every state after it), refused: never.
    expect(await ins('hu_d3', 'on_chain', ', ?4, 2', PK)).toBe(true);
    expect(await del('hu_d3')).toBe(false);
    await db.prepare("UPDATE wallet_fingerprints SET state = 'withdrawn', withdrawn_at = 3 WHERE user_id = 'hu_d3'").run();
    expect(await del('hu_d3')).toBe(false);
    expect(await ins('hu_d4', 'refused')).toBe(true);
    expect(await del('hu_d4')).toBe(false);
    // INSERT OR REPLACE over a row that may not be deleted is skipped (the row stays as it was).
    expect(await accepted("INSERT OR REPLACE INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at) VALUES ('hu_d3', 0, 1, 1, 'evm', '0xB', ?1, 'pending', 9)", SALT)).toBe(true);
    expect(await db.prepare("SELECT state, address FROM wallet_fingerprints WHERE user_id = 'hu_d3'").first()).toEqual({ state: 'withdrawn', address: '0xA' });
    // ... but a pending row may be replaced, and the record's upsert still works on it.
    expect(await ins('hu_d5', 'pending')).toBe(true);
    expect(await accepted("INSERT OR REPLACE INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, created_at) VALUES ('hu_d5', 0, 1, 1, 'evm', '0xB', ?1, 'pending', 1)", SALT)).toBe(true);
    expect(await db.prepare("SELECT address FROM wallet_fingerprints WHERE user_id = 'hu_d5'").first()).toEqual({ address: '0xB' });
    // on_chain_at never changes once set; confirmed_by_pk only back to NULL as the row stops being confirmed.
    expect(await ins('hu_d6', 'on_chain', ', ?4, 2', PK)).toBe(true);
    expect(await accepted("UPDATE wallet_fingerprints SET on_chain_at = 3 WHERE user_id = 'hu_d6'")).toBe(false);
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'confirmed', confirmed_at = 4, confirmed_by_pk = ?1 WHERE user_id = 'hu_d6'", PK)).toBe(true);
    expect(await accepted("UPDATE wallet_fingerprints SET confirmed_by_pk = ?1 WHERE user_id = 'hu_d6'", new Uint8Array(32).fill(7))).toBe(false);
    expect(await accepted("UPDATE wallet_fingerprints SET confirmed_by_pk = NULL WHERE user_id = 'hu_d6'")).toBe(false);
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'on_chain', confirmed_at = NULL, confirmed_by_pk = NULL WHERE user_id = 'hu_d6'")).toBe(true);
    expect(await accepted("UPDATE wallet_fingerprints SET state = 'confirmed', confirmed_at = 5, confirmed_by_pk = ?1 WHERE user_id = 'hu_d6'", new Uint8Array(32).fill(7))).toBe(true);
  });

  it('wallet_lookups, fingerprint_withdrawals and the env settings keep to their shapes; the settings’ audit is append-only', async () => {
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (1, 'app_a', 's_a', ?1, 'hu_a', 'stellar,evm')", PK)).toBe(true);
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk) VALUES (1, 'app_a', 's_a', ?1)", PK)).toBe(true);
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, session_pk) VALUES (1, 'app_a', ?1)", PK)).toBe(false);
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains) VALUES (1, 'app_a', 's_a', ?1, 'hu_a', 'evm,stellar')", PK)).toBe(false);
    // `confirmed`: the chains the answer had confirmed, in the same fixed order.
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) VALUES (1, 'app_a', 's_a', ?1, 'hu_a', 'stellar,evm', 'evm')", PK)).toBe(true);
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, user_id, chains, confirmed) VALUES (1, 'app_a', 's_a', ?1, 'hu_a', 'stellar,evm', 'evm,stellar')", PK)).toBe(false);
    for (const name of ['resolve_disputed', 'stop_sending', 'replay_withdrawal']) {
      expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (1, ?1, 1, 'cli:x', 'why', ?2)", name, `req_${name}`), name).toBe(true);
    }
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (1, 'other', 1, 'cli:x', 'why', 'req_other')")).toBe(false);
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk, chains) VALUES (1, 'app_a', 's_a', ?1, 'evm')", PK)).toBe(false);
    expect(await accepted("INSERT INTO wallet_lookups (at, app_id, scope_id, session_pk) VALUES (1, 'app_a', 's_a', ?1)", new Uint8Array(31))).toBe(false);
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (1, 0, 'vault', 's_a', 'hu_a', 1)")).toBe(true);
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (1, 2, 'vault', 's_a', 'hu_a', 1)")).toBe(false);
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (1, 0, 'other', 's_a', 'hu_a', 1)")).toBe(false);
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, scope_id, user_id, counted) VALUES (1, 0, 'vault', 's_a', 'hu_a', 2)")).toBe(false);
    expect(await accepted("INSERT INTO fingerprint_withdrawals (at, held, source, user_id, counted) VALUES (1, 0, 'vault', 'hu_a', 1)")).toBe(false);
    expect(await accepted("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('*', 1, 'r1')")).toBe(true);
    expect(await accepted("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('s_a', 1, 'r2')")).toBe(true);
    expect(await accepted("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('s_a', 2, 'r3')")).toBe(false);
    expect(await accepted("INSERT INTO fingerprint_holds (scope_id, held_at, request_id) VALUES ('', 1, 'r4')")).toBe(false);
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (1, 'withdrawal_hold', 1, 'api', 'scope s_a: test', 'rh')")).toBe(true);
    expect(await accepted("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', 1, 1, 'cli:x')")).toBe(true);
    expect(await accepted("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('member_pin_rule', 2, 1, 'cli:x')")).toBe(false);
    expect(await accepted("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('other', 1, 1, 'cli:x')")).toBe(false);
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (1, 'instant_signin', 1, 'cli:x', 'on for the demo', 'r1')")).toBe(true);
    expect(await accepted("INSERT INTO env_setting_changes (at, name, value, actor, reason, request_id) VALUES (1, 'instant_signin', 1, 'cli:x', '', 'r2')")).toBe(false);
    expect(await accepted("UPDATE env_setting_changes SET value = 0")).toBe(false);
    expect(await accepted('DELETE FROM env_setting_changes')).toBe(false);
  });

  it('apps.early_addresses: 0 for every app until staff set it, 0 or 1 only', async () => {
    const main = env.DB;
    const app = await seedApp();
    expect(await main.prepare('SELECT early_addresses FROM apps WHERE id = ?1').bind(app.id).first()).toEqual({ early_addresses: 0 });
    const set = (v: number) =>
      main
        .prepare('UPDATE apps SET early_addresses = ?2 WHERE id = ?1')
        .bind(app.id, v)
        .run()
        .then(
          () => true,
          () => false,
        );
    expect(await set(2)).toBe(false);
    expect(await set(1)).toBe(true);
  });

  it('applying the migrations again changes nothing', async () => {
    const now = await schema();
    const kept = await rows();
    // Up to this file again: a later migration (0041 rebuilds security_events and adds an index) is not this test's subject.
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect(await schema()).toEqual(now);
    expect(await rows()).toEqual(kept);
  });
});
