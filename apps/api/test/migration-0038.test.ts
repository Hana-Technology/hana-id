// Migration 0038 (D971): schema only, two nullable columns on `vault_shares` (`last_opened_at`, `last_approved_at`).
// Applied to a database that holds shares in every state (live, used, revoked, with and without a consent, under two
// apps) and rows in the tables around them: every share keeps every value it had and reads NULL in both new columns;
// no other schema object and no row of any other table changes; the table's indexes still serve. Then what the code
// does with a share from before the migration (NULL in both): the person check falls back to the sign-in, the next
// page load's unlock, touch and Allow write their time, and a wake writes none. Times are relative to the test's own
// clock.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { consentStatus, personRecent } from '../src/vault/consent-store.ts';
import { advanceShare, insertShare } from '../src/vault/shares.ts';

const db = env.FRESH_DB;
const FILE = '0038_share_last_use.sql';
const HOUR = 3_600_000;
const MIN = 60_000;
const DAY = 23 * HOUR + 50 * MIN;
const NOW = Date.now();
type Obj = { type: string; name: string; tbl_name: string; sql: string | null };
const schema = async (): Promise<Map<string, Obj>> =>
  new Map((await db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<Obj>()).results.map((r) => [r.name, r]));
const run = (sql: string, ...binds: unknown[]) => db.prepare(sql).bind(...binds).run();
const rowsOf = async (t: string) => (await db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all<Record<string, unknown>>()).results;
const shareId = (n: number) => new Uint8Array(16).fill(n);
const consentId = (n: number) => new Uint8Array(16).fill(100 + n);
const share = (n: number) => db.prepare('SELECT * FROM vault_shares WHERE share_id = ?1').bind(shareId(n)).first<Record<string, number | null>>();
const times = async (n: number) => {
  const r = (await share(n))!;
  return { opened: r.last_opened_at, approved: r.last_approved_at, idle: r.idle_until, counter: r.counter };
};

/** Tables the migration must leave exactly as they were. */
const UNTOUCHED = ['scopes', 'apps', 'app_keys', 'app_origins', 'app_changes', 'guarded_changes', 'security_events', 'vault_consents', 'org_security_contacts'];
/** A share signed in 3 hours ago, opened 20 minutes ago; one signed in 5 hours ago and never used; a revoked one. */
const USED = { created: NOW - 3 * HOUR, idle: NOW - 20 * MIN + DAY };
const QUIET = { created: NOW - 5 * HOUR };

let before: Map<string, Obj>;
let beforeRows: Record<string, unknown[]>;
let beforeShares: Record<string, unknown>[];

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name === FILE);
  expect(at).toBeGreaterThan(0);
  // Everything before it, 0036 and 0037 included (they are applied in the same step, in name order).
  await applyD1Migrations(db, migrations.slice(0, at));
  await run("INSERT INTO scopes (scope_id, org_id, environment, first_session_at, created_at, assigned_at, app_user_ids) VALUES ('st', 'org_a', 'test', 1, 1, 1, 0)");
  await run(
    `INSERT INTO apps (id, name, scope_id, org_id, publishable_key, created_at, created_by_kind, user_ids, session_ttl_ms, idle_ttl_ms) VALUES
       ('app_day', 'Day', 'st', 'org_a', 'pk_test_Dddddddddddddddddddddd', 10, 'hana', 'scope', ?1, ?1),
       ('app_short', 'Short', 'st', 'org_a', 'pk_test_Ssssssssssssssssssssss', 11, 'hana', 'scope', ?2, ?3)`,
    DAY,
    12 * HOUR,
    HOUR,
  );
  const insert =
    'INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, counter, created_at, idle_until, abs_expires_at, revoked_at, device_label) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?10, ?11, ?12)';
  const pk = (n: number) => new Uint8Array(32).fill(n);
  const path = new Uint8Array(32).fill(9);
  const enc = new Uint8Array(60).fill(7);
  await run(insert, shareId(1), 'app_day', pk(1), path, 'https://partner.example', enc, 4, USED.created, USED.idle, USED.created + DAY, null, 'Chrome on macOS');
  await run(insert, shareId(2), 'app_day', pk(2), path, 'https://partner.example', enc, 0, QUIET.created, QUIET.created + DAY, QUIET.created + DAY, null, null);
  await run(insert, shareId(3), 'app_day', pk(3), path, 'https://partner.example', enc, 2, NOW - HOUR, NOW + DAY, NOW + DAY, NOW - 30 * MIN, 'Safari on iOS');
  await run(insert, shareId(4), 'app_short', pk(4), path, 'https://other.example', enc, 1, NOW - 10 * MIN, NOW + 50 * MIN, NOW + 11 * HOUR, null, null);
  // A consent under the quiet share and one under the used share.
  const consent = 'INSERT INTO vault_consents (consent_id, app_id, share_id, session_pk, path_hash, partner_origin, policy_id, label, granted_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)';
  await run(consent, consentId(1), 'app_day', shareId(1), pk(1), path, 'https://partner.example', new Uint8Array(32).fill(5), 'Swaps', USED.created, NOW + 6 * HOUR);
  await run(consent, consentId(2), 'app_day', shareId(2), pk(2), path, 'https://partner.example', new Uint8Array(32).fill(5), 'Swaps', QUIET.created, NOW + 6 * HOUR);
  before = await schema();
  beforeRows = Object.fromEntries(await Promise.all(UNTOUCHED.map(async (t) => [t, await rowsOf(t)])));
  beforeShares = await rowsOf('vault_shares');
  await applyD1Migrations(db, migrations.slice(0, at + 1));
});

describe('migration 0038_share_last_use', () => {
  it('its statements add two columns to vault_shares and do nothing else', () => {
    const sql = env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries.join('\n').replace(/--[^\n]*/gu, '');
    expect(sql.match(/\bALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\s+(\w+)/giu)).toEqual(['ALTER TABLE vault_shares ADD COLUMN last_opened_at INTEGER', 'ALTER TABLE vault_shares ADD COLUMN last_approved_at INTEGER']);
    expect(sql).not.toMatch(/\b(CREATE|DROP|DELETE|INSERT|REPLACE|UPDATE|DEFAULT|NOT\s+NULL)\b/iu);
  });

  it('every share keeps every value it had, and reads NULL in both new columns', async () => {
    const after = await rowsOf('vault_shares');
    expect(after).toHaveLength(4);
    expect(after.map(({ last_opened_at: _o, last_approved_at: _a, ...rest }) => rest)).toEqual(beforeShares);
    for (const r of after) expect([r.last_opened_at, r.last_approved_at]).toEqual([null, null]);
    expect(Object.keys(after[0]!).slice(-2)).toEqual(['last_opened_at', 'last_approved_at']);
  });

  it('only the table’s own definition changes: no other schema object, no index, and no row of any other table', async () => {
    const after = await schema();
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, obj] of after) {
      if (name === 'vault_shares') continue;
      expect(obj, name).toEqual(before.get(name));
    }
    const was = before.get('vault_shares')!.sql!;
    const is = after.get('vault_shares')!.sql!;
    expect(is.startsWith(was.slice(0, was.lastIndexOf(')')))).toBe(true);
    expect(is.slice(was.lastIndexOf(')'))).toMatch(/^, last_opened_at INTEGER, last_approved_at INTEGER\)$/u);
    for (const t of UNTOUCHED) expect(await rowsOf(t), t).toEqual(beforeRows[t]);
    // The indexes still answer (the unique session key included).
    const indexes = (await db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'vault_shares' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<{ name: string }>()).results.map((r) => r.name);
    expect(indexes).toEqual(['vault_shares_abs_expires_at', 'vault_shares_app_path', 'vault_shares_kek_id', 'vault_shares_path_hash']);
    expect(await db.prepare('PRAGMA quick_check').all()).toMatchObject({ results: [{ quick_check: 'ok' }] });
    expect(await db.prepare('PRAGMA foreign_key_check').all()).toMatchObject({ results: [] });
  });

  it('a share from before it is judged from its sign-in until its next use: the person check has passed for one signed in over 2 hours ago, whatever was opened since', async () => {
    expect(personRecent({ last_approved_at: null, created_at: NOW - 2 * HOUR + MIN }, DAY, NOW)).toBe(true);
    expect(personRecent({ last_approved_at: null, created_at: NOW - 2 * HOUR }, DAY, NOW)).toBe(false);
    const allowed = () => true;
    // This build's status read (D1077's 0050 adds what it reads): the later migrations first.
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    expect(await consentStatus(db, 'app_day', consentId(1), NOW, allowed, env.SIGNER_ACCOUNT)).toBe('idle');
    expect(await consentStatus(db, 'app_day', consentId(2), NOW, allowed, env.SIGNER_ACCOUNT)).toBe('idle');
  });

  it('its next uses write their times: a wake none, a page load’s unlock the opening, a touch the approval; then the consent is active again', async () => {
    // The API's own statements, on this build's schema (D1077's 0050 adds the column they read): the later migrations first.
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const id = shareId(1);
    expect(await advanceShare(db, 'app_day', id, 5, NOW, { kind: 'wake' }, env.SIGNER_ACCOUNT)).toEqual({ counter: 5, idleUntil: USED.idle, absExpiresAt: USED.created + DAY });
    expect(await times(1)).toEqual({ opened: null, approved: null, idle: USED.idle, counter: 5 });
    expect(await advanceShare(db, 'app_day', id, 6, NOW + 1, { kind: 'slide', use: 'opened' }, env.SIGNER_ACCOUNT)).toMatchObject({ counter: 6 });
    expect(await times(1)).toMatchObject({ opened: NOW + 1, approved: null });
    expect(await consentStatus(db, 'app_day', consentId(1), NOW + 2, () => true, env.SIGNER_ACCOUNT)).toBe('idle');
    expect(await advanceShare(db, 'app_day', id, 7, NOW + 3, { kind: 'slide', use: 'approved' }, env.SIGNER_ACCOUNT)).toMatchObject({ counter: 7 });
    expect(await times(1)).toMatchObject({ opened: NOW + 1, approved: NOW + 3 });
    expect(await consentStatus(db, 'app_day', consentId(1), NOW + 4, () => true, env.SIGNER_ACCOUNT)).toBe('active');
    // The share nobody used is untouched by all of that.
    expect(await times(2)).toEqual({ opened: null, approved: null, idle: QUIET.created + DAY, counter: 0 });
  });

  it('a new share starts both times at its creation, and the unique session key still refuses a second one', async () => {
    // The API's own insert, on this build's schema: the later migrations first.
    await applyD1Migrations(db, env.TEST_MIGRATIONS);
    const s = {
      shareId: shareId(9),
      appId: 'app_day',
      sessionPk: new Uint8Array(32).fill(90),
      pathHash: new Uint8Array(32).fill(9),
      partnerOrigin: 'https://partner.example',
      shareEnc: new Uint8Array(60).fill(7),
      kekId: 1,
      createdAt: NOW + 10,
      idleUntil: NOW + 10 + DAY,
      absExpiresAt: NOW + 10 + DAY,
      deviceLabel: null,
      sessionOpenedAt: null,
      signer: env.SIGNER_ACCOUNT,
    };
    expect(await insertShare(db, s)).toBe('created');
    expect(await share(9)).toMatchObject({ created_at: NOW + 10, last_opened_at: NOW + 10, last_approved_at: NOW + 10, counter: 0 });
    expect(await insertShare(db, { ...s, shareId: shareId(10) })).toBe('exists');
  });

  it('the migrations applied again change nothing', async () => {
    const shares = await rowsOf('vault_shares');
    const names = (await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name);
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, env.TEST_MIGRATIONS.findIndex((m) => m.name === FILE) + 1));
    expect((await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>()).results.map((r) => r.name)).toEqual(names);
    expect(await rowsOf('vault_shares')).toEqual(shares);
    // Its statements a second time are refused, not repeated.
    await expect(db.prepare(env.TEST_MIGRATIONS.find((m) => m.name === FILE)!.queries[0]!).run()).rejects.toThrow(/duplicate column name/u);
  });
});
