// uid-erase (lib/uid-erase.ts; batch C13, D361) and admin retention:issuer (lib/admin-retention.ts, D365) against the
// real migrations of all three stores: the usage ledger on PGlite as usage_admin (apps/api/migrations-usage), the
// API's D1 (node:sqlite, apps/api/migrations: the wallet directory of 0011, the email consents of 0014) and the issuer's
// D1 (node:sqlite, apps/email-issuer/migrations). The chain is a fake view of get_identity / get_account. An erasure
// covers the account (root and members) in one scope across the three stores, leaves other users and other scopes
// alone, is dry run by default, re-countable to zero, recorded in ops.erasures without whom, and never touches what
// derivation reads. The wallet directory's D1 also holds user_events (0013): erased by the users' internal ids and
// their wallet addresses.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PGlite, PGliteInterface } from '@electric-sql/pglite';
import { internalIdOf, uid } from '@hana-id/console-core';
import { identitySub } from '@hana-id/core/identity';
import { type Manifest, loadEnv, repoRoot } from '@hana-id/env';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { retentionIssuer } from '../lib/admin-retention.ts';
import { supportDirectory, supportLedger } from '../lib/admin-support.ts';
import { parseCli } from '../lib/cli.ts';
import { CONSENT_TABLE_SQL, type LedgerConn, type UidEraseDeps, checkTicket, uidErase } from '../lib/uid-erase.ts';
import { newHotDb } from './hot-db.ts';
import { PGLITE, PGLITE_HOOK_MS, migratedLedger } from './pglite.ts';

const KEY = new Uint8Array(32).fill(9);
/** IDENTITY_SUB_KEY: the email consents' User IDs (D411). */
const SUB_KEY = new Uint8Array(32).fill(7);
const SCOPE = 's7';
const GOOGLE = { provider: 'google', sub: '110000000000000000001' };
const EMAIL = { provider: 'email', sub: 'e1.alice' };
const OTHER = { provider: 'google', sub: '220000000000000000002' };
const K_G = 'a'.repeat(64);
const K_E = 'b'.repeat(64);
const K_O = 'c'.repeat(64);
const DAY = 86_400_000;
/** Alice's wallets (the directory's A and B) and an address only her own demo signature names (E). */
const ALICE_A = `G${'A'.repeat(55)}`;
const ALICE_B = `G${'B'.repeat(55)}`;
const ALICE_E = `G${'E'.repeat(55)}`;

const BASE = loadEnv('sandbox-dev');
const M = { ...BASE, name: 'sandbox-dev' } as Manifest;

function issuerDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const dir = join(repoRoot, 'apps', 'email-issuer', 'migrations');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) db.exec(readFileSync(join(dir, f), 'utf8'));
  return db;
}

/** D1 as the private executor answers: every statement's rows, concatenated (RETURNING included). */
const d1 = (db: DatabaseSync) => async (statement: string) => statement.split(';\n').flatMap((s) => db.prepare(s).all() as Record<string, unknown>[]);

const asAdmin = (db: PGliteInterface): LedgerConn => ({
  async query<T>(sql: string, params: unknown[] = []) {
    await db.exec('SET ROLE usage_admin');
    try {
      return (await db.query<T>(sql, params)).rows;
    } finally {
      await db.exec('RESET ROLE');
    }
  },
  close: async () => undefined,
});

const uidHex = async (i: { provider: string; sub: string }) => Buffer.from(await uid(KEY, { scopeId: SCOPE, ...i })).toString('hex');
const userOf = async (i: { provider: string; sub: string }) => internalIdOf(await uid(KEY, { scopeId: SCOPE, ...i }));
/** The identity token's `sub` (the User ID) of an account root in a scope. */
const userSub = (i: { provider: string; sub: string }, scope = SCOPE) => identitySub(SUB_KEY, scope, i);
/** The wallet directory's `token_sub` of the n-th seeded user (any well-formed User ID, as seed() writes it). */
const tokenSub = (n: number) => `u1_${String(n).padStart(21, 'A')}A`;

let api: DatabaseSync;
let issuer: DatabaseSync;
/** The migrated ledger, built once (./pglite.ts); each test gets a clone. */
let template: PGlite;
let ledger: PGliteInterface;
let lines: string[];
let views: string[];

/** The chain: Alice's account in s7 is rooted at her Google identity with her email linked; Olivia is on her own. */
async function view(_m: Manifest, method: string, args: Record<string, string>): Promise<unknown> {
  views.push(`${method}:${args.provider}:${args.sub}`);
  if (args.scope_id !== SCOPE) throw new Error('unexpected scope');
  if (method === 'get_identity') {
    if (args.provider === EMAIL.provider && args.sub === EMAIL.sub) return { key: K_E, status: 'member', opened: true, root: GOOGLE, effective_at_ms: 1, account_epoch: 1 };
    if (args.provider === GOOGLE.provider && args.sub === GOOGLE.sub) return { key: K_G, status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 1 };
    return { key: K_O, status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 0 };
  }
  if (args.provider === GOOGLE.provider && args.sub === GOOGLE.sub) return { root: GOOGLE, members: [{ key: K_E, provider: 'email', effective_at_ms: 1, active: true, auto: false }], epoch: 1, unlinked: [] };
  return null;
}

function deps(over: Partial<UidEraseDeps> = {}): UidEraseDeps {
  return {
    loadManifest: () => M,
    view,
    userIdKey: () => new Uint8Array(KEY),
    identitySubKey: () => new Uint8Array(SUB_KEY),
    ledger: async () => asAdmin(ledger),
    apiD1: (_m, s) => d1(api)(s),
    issuerD1: (_m, s) => d1(issuer)(s),
    readLine: async () => EMAIL.sub,
    operator: 'cli:ops',
    log: (l) => void lines.push(l),
    ...over,
  };
}

/** `consents: false` for an API D1 before migration 0014 (and so before 0021's names); `ledger: false` to seed only the two D1s. */
async function seed(opts: { consents?: boolean; ledger?: boolean } = {}): Promise<void> {
  const root = await userOf(GOOGLE);
  const emailOwn = await userOf(EMAIL); // the email identity's own account, from before it was linked
  const other = await userOf(OTHER);
  let n = 0;
  // The User ID (`token_sub`, D346) is the identity token's sub: any well-formed one here.
  const u = { run: (id: string, code: string, scope: string) => api.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 2)').run(id, `u1_${String(++n).padStart(21, 'A')}A`, code, scope) };
  const w = api.prepare("INSERT INTO end_user_wallets (user_id, chain, address, key_index, first_seen_at, last_used_at) VALUES (?, 'stellar', ?, 0, 1, 2)");
  const i = api.prepare("INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, first_seen_at, observed_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 1, 2)");
  for (const [id, scope] of [[root, SCOPE], [emailOwn, SCOPE], [other, SCOPE], [`hu_${'1'.repeat(26)}`, 's8']] as const) u.run(id, id.slice(3, 11).toUpperCase(), scope);
  // Email consents (D411), keyed by the User ID: Alice's account's (granted with the copy, and declined) and her
  // email identity's own from before the link; one by the root row's token_sub only (the belt-and-braces match); then
  // what stays: Olivia's, and Alice's in s8 (another scope's User ID, and a row of s8 under the s7 one).
  if (opts.consents !== false) {
    const c = api.prepare('INSERT INTO email_consents (app_id, user_sub, email_mac, state, email, scope_id, decided_at) VALUES (?, ?, ?, ?, ?, ?, 5)');
    const mac = (b: number) => new Uint8Array(32).fill(b);
    c.run('app_a', userSub(GOOGLE), mac(1), 'granted', 'alice@gmail.com', SCOPE);
    c.run('app_a2', userSub(GOOGLE), mac(1), 'declined', null, SCOPE);
    c.run('app_a', userSub(EMAIL), mac(2), 'granted', 'alice@example.com', SCOPE);
    c.run('app_a3', tokenSub(1), mac(1), 'granted', 'alice@gmail.com', SCOPE);
    c.run('app_a', userSub(OTHER), mac(3), 'granted', 'olivia@example.com', SCOPE);
    c.run('app_b', userSub(GOOGLE, 's8'), mac(1), 'granted', 'alice@gmail.com', 's8');
    c.run('app_b2', userSub(GOOGLE), mac(1), 'granted', 'alice@gmail.com', 's8');
  }
  // Names (migration 0021, D714): Alice's Google name (she is also in s8: it stays), her email identity's (seen only in
  // s7: it goes, with its share in s8), Olivia's (not this account's: stays). Shares: Alice's account's with an s7 app
  // (goes), Olivia's (stays), Alice's in s8 by her Google name (stays) and by her email identity's name (goes).
  if (opts.consents !== false) {
    for (const sc of [SCOPE, 's8']) api.prepare("INSERT OR IGNORE INTO scopes (scope_id, org_id, environment, created_at, assigned_at) VALUES (?, 'org_legacy', 'test', 0, 0)").run(sc);
    const app = api.prepare("INSERT INTO apps (id, name, scope_id, publishable_key, created_at) VALUES (?, 'n', ?, ?, 1)");
    app.run('app_n1', SCOPE, 'pk_test_n1');
    app.run('app_n2', 's8', 'pk_test_n2');
    const p = api.prepare('INSERT INTO home_profiles (provider, sub, given_name, family_name, updated_at) VALUES (?, ?, ?, ?, 1)');
    p.run(GOOGLE.provider, GOOGLE.sub, 'Alice', 'Liddell');
    p.run(EMAIL.provider, EMAIL.sub, 'Ali', null);
    p.run(OTHER.provider, OTHER.sub, 'Olivia', null);
    const ns = api.prepare('INSERT INTO name_shares (app_id, user_sub, provider, sub, via, shared_at) VALUES (?, ?, ?, ?, ?, 5)');
    ns.run('app_n1', userSub(GOOGLE), GOOGLE.provider, GOOGLE.sub, 'own');
    ns.run('app_n1', userSub(OTHER), OTHER.provider, OTHER.sub, 'own');
    ns.run('app_n2', userSub(GOOGLE, 's8'), GOOGLE.provider, GOOGLE.sub, 'own');
    ns.run('app_n2', tokenSub(9), EMAIL.provider, EMAIL.sub, 'member');
  }
  w.run(root, ALICE_A);
  w.run(root, ALICE_B);
  w.run(emailOwn, `G${'C'.repeat(55)}`);
  w.run(other, `G${'D'.repeat(55)}`);
  i.run(SCOPE, K_G, root, GOOGLE.provider, GOOGLE.sub, 'root');
  i.run(SCOPE, K_E, root, EMAIL.provider, EMAIL.sub, 'member');
  i.run(SCOPE, K_O, other, OTHER.provider, OTHER.sub, 'root');
  // The same Google account is also a user of another scope: not this erasure's.
  i.run('s8', 'd'.repeat(64), `hu_${'1'.repeat(26)}`, GOOGLE.provider, GOOGLE.sub, 'root');

  // user_events (migration 0013): Alice's export and demo signatures (one from an address no wallet row has), her email
  // identity's own export; rows of other users carrying her addresses (a reused key, in another scope); Olivia's rows
  // and the s8 user's export, which stay.
  const ev = api.prepare("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES (?, ?, ?, ?, 'stellar', ?, ?, ?, ?, 1)");
  let r = 0;
  const event = (kind: string, scope: string, user: string, address: string | null) => ev.run(kind, 'app_a', scope, user, address ? 'pubnet' : null, address, address ? 1 : null, `rq_ev_${++r}`);
  event('key_exported', SCOPE, root, null);
  event('mainnet_signature', SCOPE, root, ALICE_A);
  event('mainnet_signature', SCOPE, root, ALICE_E);
  event('key_exported', SCOPE, emailOwn, null);
  event('mainnet_signature', 's8', `hu_${'9'.repeat(26)}`, ALICE_B);
  event('mainnet_signature', 's8', `hu_${'9'.repeat(26)}`, ALICE_E);
  event('key_exported', SCOPE, other, null);
  event('mainnet_signature', SCOPE, other, `G${'D'.repeat(55)}`);
  event('key_exported', 's8', `hu_${'1'.repeat(26)}`, null);

  const e = issuer.prepare('INSERT INTO user_emails (provider, sub, email, email_verified, hosted, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, 1, NULL, 1, 2)');
  const a = issuer.prepare('INSERT INTO user_email_apps (provider, sub, app_id, scope_id, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, ?, 1, 2)');
  e.run(GOOGLE.provider, GOOGLE.sub, 'alice@gmail.com');
  e.run(EMAIL.provider, EMAIL.sub, 'alice@example.com');
  e.run(OTHER.provider, OTHER.sub, 'olivia@example.com');
  a.run(GOOGLE.provider, GOOGLE.sub, 'app_a', SCOPE);
  a.run(GOOGLE.provider, GOOGLE.sub, 'app_b', 's8');
  a.run(EMAIL.provider, EMAIL.sub, 'app_a', SCOPE);
  a.run(OTHER.provider, OTHER.sub, 'app_a', SCOPE);

  if (opts.ledger === false) return;
  n = 0;
  for (const [who, app] of [[GOOGLE, 'app_a'], [GOOGLE, 'app_a2'], [EMAIL, 'app_a'], [OTHER, 'app_a']] as const) {
    const h = await uidHex(who);
    await ledger.query(
      `INSERT INTO usage.events (request_id, at, org_id, app_id, scope_id, endpoint, outcome, status, latency_ms, relayed, uid) VALUES ($1, now(), 'org_a', $2, $3, 'login', 'ok', 200, 5, false, decode($4, 'hex'))`,
      [`erase-${++n}-xxxxxxxx`, app, SCOPE, h],
    );
    await ledger.query("INSERT INTO usage.app_users (app_id, uid, first_seen, last_seen) VALUES ($1, decode($2, 'hex'), now()::date, now()::date) ON CONFLICT DO NOTHING", [app, h]);
  }
}

const ledgerCount = async (who: { provider: string; sub: string }) => {
  const h = await uidHex(who);
  const [r] = (await ledger.query<{ e: number; u: number }>("SELECT (SELECT count(*)::int FROM usage.events WHERE uid = decode($1, 'hex')) AS e, (SELECT count(*)::int FROM usage.app_users WHERE uid = decode($1, 'hex')) AS u", [h])).rows;
  return r!;
};
const one = (db: DatabaseSync, s: string, ...p: (string | number)[]) => Number((db.prepare(s).get(...p) as { n: number }).n);

beforeAll(async () => {
  template = await migratedLedger();
}, PGLITE_HOOK_MS);
afterAll(async () => {
  await template.close();
}, PGLITE_HOOK_MS);
beforeEach(async () => {
  api = newHotDb();
  issuer = issuerDb();
  ledger = await template.clone();
  lines = [];
  views = [];
  await seed();
}, PGLITE_HOOK_MS);
afterEach(async () => {
  await ledger.close();
}, PGLITE_HOOK_MS);

const ARGV = ['sandbox-dev', '--scope', SCOPE, '--provider', EMAIL.provider, '--sub', EMAIL.sub, '--ticket', 'SUP-123'];

describe('uid-erase: the plan (dry run)', PGLITE, () => {
  it('reads the account from the chain and counts every store; changes nothing', async () => {
    const out = await uidErase(ARGV, deps());
    expect(views).toEqual([`get_identity:${EMAIL.provider}:${EMAIL.sub}`, `get_identity:${GOOGLE.provider}:${GOOGLE.sub}`, `get_account:${GOOGLE.provider}:${GOOGLE.sub}`]);
    const plan = out!.plan;
    expect(plan.account).toMatchObject({ root: { ...GOOGLE, key: K_G }, named: { ...EMAIL, key: K_E, status: 'member' } });
    expect(plan.account.keys.sort()).toEqual([K_G, K_E].sort());
    // The root's uid (the account's user id) and the member's own (from before the link).
    expect(plan.uids).toEqual([await uidHex(GOOGLE), await uidHex(EMAIL)]);
    expect(plan.ledger).toEqual({ events: 3, appUsers: 3 });
    expect(plan.directory).toEqual({ users: 2, wallets: 3, identities: 2 });
    // The account's consents of s7: its User ID's two, the email identity's own, and the one by the root row's token_sub.
    expect(plan.consents).toBe(4);
    // D714: the account's share with the s7 app and every share of the email identity's name; that name only (her
    // Google one is used in s8, Olivia's isn't this account's).
    expect(plan.names).toEqual({ shares: 2, profiles: 1 });
    expect(lines.join('\n')).toMatch(/names {5}2 name share\(s\) deleted, 1 Hana Home name\(s\) deleted/u);
    expect(lines.join('\n')).not.toMatch(/Alice|Liddell|Olivia/u);
    expect(plan.userSubs.sort()).toEqual([userSub(GOOGLE), userSub(EMAIL), tokenSub(1), tokenSub(2)].sort());
    expect(lines.join('\n')).toMatch(/consents {2}4 email consent row\(s\) of the scope deleted/u);
    // No consent key in the output: the computed User IDs never appear (only the directory rows' own, as before).
    for (const s of [userSub(GOOGLE), userSub(EMAIL)]) expect(lines.join('\n')).not.toContain(s);
    // user_events: Alice's 3 and her email identity's export by internal id, and the 2 other rows carrying her addresses.
    expect(plan.events).toBe(6);
    expect(plan.addresses).toEqual([ALICE_A, ALICE_B, `G${'C'.repeat(55)}`, ALICE_E]);
    expect(lines.join('\n')).toMatch(/events {4}6 key export \/ mainnet demo signature row\(s\) deleted, by these users and their 4 wallet address\(es\)/u);
    // Alice's two app rows of s7; her email address row goes (no app row elsewhere), her Google one stays (s8).
    expect(plan.issuer).toEqual({ apps: 2, emails: 1 });
    expect(lines.filter((l) => l.startsWith('  matches '))).toEqual(["  matches   NOT erased: the person's match records (email_hints in the issuer's D1) stay"]);
    expect(plan.otherScopes).toEqual(['s8']);
    expect(lines.join('\n')).toMatch(/Dry run: nothing changed/u);
    expect(lines.join('\n')).toMatch(/also seen in scope\(s\) s8/u);
    // The plan names each internal id with the User ID and Support ID partners and support see, when it has a row.
    expect(lines.join('\n')).toMatch(/hu_[0-9a-z]{26} \(User ID u1_A+1A, HANA-/u);
    // No address and no key in the output.
    expect(lines.join('\n')).not.toMatch(/@|alice@|olivia/u);
    for (const a of plan.addresses) expect(lines.join('\n')).not.toContain(a);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_users')).toBe(4);
    expect(one(api, 'SELECT COUNT(*) AS n FROM email_consents')).toBe(7);
    expect((await ledgerCount(GOOGLE)).e).toBe(2);
  });
});

describe('uid-erase --yes: across the three stores', PGLITE, () => {
  it('erases the account’s rows in the ledger, the wallet directory and the issuer, records it, and leaves everyone else alone', async () => {
    const out = await uidErase([...ARGV, '--yes'], deps());
    expect(out!.erased).toEqual({ ledgerEvents: 3, ledgerAppUsers: 3, directoryWallets: 3, directoryIdentities: 2, emailConsents: 4, nameShares: 2, homeNames: 1, directoryUsers: 2, userApps: 0, userEvents: 6, evmSponsorSends: 0, issuerApps: 2, issuerEmails: 1 });
    // D714: the names that stay, and the shares that stay.
    expect(api.prepare('SELECT provider, sub FROM home_profiles ORDER BY provider, sub').all().map((r) => `${r.provider}:${r.sub}`)).toEqual([`google:${GOOGLE.sub}`, `google:${OTHER.sub}`]);
    expect(api.prepare('SELECT app_id, sub FROM name_shares ORDER BY app_id, sub').all().map((r) => `${r.app_id}:${r.sub}`)).toEqual([`app_n1:${OTHER.sub}`, `app_n2:${GOOGLE.sub}`]);
    // user_events: Alice's rows by internal id and every row carrying one of her addresses; Olivia's and the s8 user's
    // export stay.
    const events = (api.prepare('SELECT user_id, scope_id, address FROM user_events ORDER BY id').all() as { user_id: string; scope_id: string; address: string | null }[]).map((x) => [x.user_id, x.scope_id, x.address]);
    expect(events).toEqual([
      [await userOf(OTHER), SCOPE, null],
      [await userOf(OTHER), SCOPE, `G${'D'.repeat(55)}`],
      [`hu_${'1'.repeat(26)}`, 's8', null],
    ]);
    // Ledger: the uids are gone, the rows stay (billing and counts unchanged).
    expect(await ledgerCount(GOOGLE)).toEqual({ e: 0, u: 0 });
    expect(await ledgerCount(EMAIL)).toEqual({ e: 0, u: 0 });
    expect(await ledgerCount(OTHER)).toEqual({ e: 1, u: 1 });
    expect(Number((await ledger.query<{ n: number }>('SELECT count(*)::int AS n FROM usage.events')).rows[0]!.n)).toBe(4);
    // Wallet directory: Alice's users in s7 with their wallets and identities; Olivia and s8 untouched.
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_users WHERE user_id IN (?, ?)', await userOf(GOOGLE), await userOf(EMAIL))).toBe(0);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_user_identities WHERE scope_id = ? AND identity_key IN (?, ?)', SCOPE, K_G, K_E)).toBe(0);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_users')).toBe(2);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_user_wallets')).toBe(1);
    expect(one(api, "SELECT COUNT(*) AS n FROM end_user_identities WHERE scope_id = 's8'")).toBe(1);
    // Email consents: the account's of s7 are gone with their copies; Olivia's and every s8 row stay.
    expect((api.prepare('SELECT app_id, scope_id FROM email_consents ORDER BY app_id').all() as { app_id: string; scope_id: string }[]).map((r) => `${r.app_id}:${r.scope_id}`)).toEqual(['app_a:s7', 'app_b:s8', 'app_b2:s8']);
    expect(one(api, 'SELECT COUNT(*) AS n FROM email_consents WHERE user_sub = ?', userSub(OTHER))).toBe(1);
    expect(one(api, "SELECT COUNT(*) AS n FROM email_consents WHERE email LIKE 'alice@%' AND scope_id = ?", SCOPE)).toBe(0);
    // Issuer: s7's app rows of both identities; the email address row; the Google row stays for s8.
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM user_email_apps WHERE scope_id = ? AND provider IN (?, ?) AND sub IN (?, ?)', SCOPE, GOOGLE.provider, EMAIL.provider, GOOGLE.sub, EMAIL.sub)).toBe(0);
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM user_emails WHERE provider = ? AND sub = ?', EMAIL.provider, EMAIL.sub)).toBe(0);
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM user_emails WHERE provider = ? AND sub = ?', GOOGLE.provider, GOOGLE.sub)).toBe(1);
    expect(one(issuer, "SELECT COUNT(*) AS n FROM user_email_apps WHERE scope_id = 's8'")).toBe(1);
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM user_emails WHERE provider = ? AND sub = ?', OTHER.provider, OTHER.sub)).toBe(1);
    // The record: ticket, operator, scope, counts; never a uid, a sub or an address.
    const rec = (await ledger.query<{ ticket: string; operator: string; scope_id: string; rows: Record<string, number> }>('SELECT ticket, operator, scope_id, rows FROM ops.erasures')).rows;
    expect(rec).toEqual([{ ticket: 'SUP-123', operator: 'cli:ops', scope_id: SCOPE, rows: out!.erased }]);
    expect(JSON.stringify(rec)).not.toMatch(new RegExp(`${EMAIL.sub}|${GOOGLE.sub}|${await uidHex(GOOGLE)}|@`, 'u'));
    expect(lines.join('\n')).toMatch(/Still to do: scope\(s\) s8/u);
  });

  it('leaves the match records, as its plan says', async () => {
    issuer.prepare('INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?, ?, ?, 0, 1)').run(SCOPE, EMAIL.sub, GOOGLE.sub);
    await uidErase([...ARGV, '--yes'], deps());
    expect(lines.join('\n')).toMatch(/matches {3}NOT erased/u);
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM email_hints')).toBe(1);
  });

  it('leaves the Support ID lookup (C15) nothing to show for the account: no directory match, no ledger events by its uids', async () => {
    const root = await userOf(GOOGLE);
    const other = await userOf(OTHER);
    const lookup = async (internalId: string) => {
      const sources = { apiD1: d1(api), issuerD1: d1(issuer) };
      const byCode = await supportDirectory({ kind: 'supportId', code: internalId.slice(3, 11).toUpperCase() }, 30, sources);
      const byId = await supportDirectory({ kind: 'internalId', internalId }, 30, sources);
      return { byCode, byId };
    };
    const before = await lookup(root);
    expect([before.byCode.matches.length, before.byId.matches.length]).toEqual([1, 1]);
    const ledgerPart = await supportLedger(before.byId, 30, [], { ledger: async () => asAdmin(ledger), ledgerFile: 'x' });
    expect(ledgerPart.activity[0]).toHaveLength(2);
    await uidErase([...ARGV, '--yes'], deps());
    const after = await lookup(root);
    expect([after.byCode.matches, after.byId.matches]).toEqual([[], []]);
    // The ledger part is by the directory's internal ids, and the uids are NULLed besides: a lookup by the old uid finds nothing.
    const stale = await supportLedger({ ...before.byId }, 30, [], { ledger: async () => asAdmin(ledger), ledgerFile: 'x' });
    expect(stale.activity).toEqual([[]]);
    // The request IDs' events stay (billing), but carry no uid: none is this user's any more.
    const req = await supportLedger({ ...before.byId }, 30, ['erase-1-xxxxxxxx'], { ledger: async () => asAdmin(ledger), ledgerFile: 'x' });
    expect(req.requests!.map((r) => r.byMatch)).toEqual([false]);
    // Everyone else is still found.
    expect((await lookup(other)).byId.matches).toHaveLength(1);
  });

  it('leaves the per-app usage roll-up as it was (D1132): counts only, no person in it, so an erased person stays in past totals', async () => {
    api
      .prepare(
        `INSERT INTO app_usage_days (app_id, period, org_id, scope_id, sign_ins, wallet_opens, unlocks, sign_outs, new_users, active_users, identity_tokens, rejected, errors, failures_json, computed_at, final)
         VALUES ('app_a', '2026-11-01', 'org_legacy', ?, 3, 2, 1, 0, 2, 2, 1, 0, 0, '{}', 1, 1)`,
      )
      .run(SCOPE);
    const before = api.prepare('SELECT * FROM app_usage_days').all();
    const statements: string[] = [];
    await uidErase([...ARGV, '--yes'], deps({ apiD1: (_m, s) => (statements.push(s), d1(api)(s)) }));
    expect(api.prepare('SELECT * FROM app_usage_days').all()).toEqual(before);
    expect(statements.some((s) => s.includes('app_usage_days'))).toBe(false);
  });

  it('is re-runnable: a second run finds nothing and still answers', async () => {
    await uidErase([...ARGV, '--yes'], deps());
    const again = await uidErase([...ARGV, '--yes'], deps());
    expect(again!.erased).toEqual({ ledgerEvents: 0, ledgerAppUsers: 0, directoryWallets: 0, directoryIdentities: 0, emailConsents: 0, nameShares: 0, homeNames: 0, directoryUsers: 0, userApps: 0, userEvents: 0, evmSponsorSends: 0, issuerApps: 0, issuerEmails: 0 });
  });

  it('works from the root identity too, with the sub on stdin', async () => {
    const out = await uidErase(['sandbox-dev', '--scope', SCOPE, '--provider', GOOGLE.provider, '--sub', '-', '--ticket', 'SUP-124', '--yes'], deps({ readLine: async () => GOOGLE.sub }));
    expect(out!.plan.account.named.status).toBe('own');
    expect(out!.erased).toMatchObject({ ledgerEvents: 3, directoryUsers: 2, issuerApps: 2, emailConsents: 4 });
  });

  it('an env without an issuer erases the ledger and the wallet directory; --no-ledger skips the ledger and records nothing', async () => {
    const noIssuer = { ...M, emailIssuer: undefined } as Manifest;
    const out = await uidErase([...ARGV, '--yes', '--no-ledger'], deps({ loadManifest: () => noIssuer, issuerD1: async () => Promise.reject(new Error('no issuer')) }));
    expect(out!.erased).toEqual({ directoryWallets: 3, directoryIdentities: 2, emailConsents: 4, nameShares: 2, homeNames: 1, directoryUsers: 2, userApps: 0, userEvents: 6, evmSponsorSends: 0 });
    expect((await ledgerCount(GOOGLE)).e).toBe(2);
    expect((await ledger.query('SELECT 1 FROM ops.erasures')).rows).toEqual([]);
    expect(lines.join('\n')).toMatch(/record the ticket and these counts in the support log by hand/u);
    // No issuer, so no match records to speak of.
    expect(lines.join('\n')).not.toContain('match records');
  });
});

describe('uid-erase by a User ID or Support ID, and the apps signed in on (D919)', PGLITE, () => {
  /** An app's own User ID and Support code for Alice (any well-formed values: the script resolves, it doesn't derive). */
  const OWN_SUB = `u1_${'O'.repeat(21)}w`;
  const OWN_CODE = 'XWNC0DE1';
  /** s7 marked as shared, an app of its own on it, and the rows Alice's and Olivia's sign-ins left (end_user_apps). */
  async function sharedRows(): Promise<{ root: string; other: string }> {
    const root = await userOf(GOOGLE);
    const other = await userOf(OTHER);
    api.prepare('UPDATE scopes SET app_user_ids = 1 WHERE scope_id = ?').run(SCOPE);
    api.prepare("INSERT INTO apps (id, name, scope_id, publishable_key, created_at, user_ids) VALUES ('app_own', 'own', ?, 'pk_test_own', 1, 'app')").run(SCOPE);
    const row = api.prepare('INSERT INTO end_user_apps (user_id, app_id, app_sub, support_code, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 2)');
    row.run(root, 'app_n1', tokenSub(1), root.slice(3, 11).toUpperCase());
    row.run(root, 'app_own', OWN_SUB, OWN_CODE);
    row.run(other, 'app_own', `u1_${'P'.repeat(21)}w`, 'PPPPPPPP');
    return { root, other };
  }
  const by = (...flag: string[]) => ['sandbox-dev', '--scope', SCOPE, ...flag, '--ticket', 'SUP-919'];

  it("--user-id with an app's own User ID: the same person and account as by their sub, and their app rows go; Olivia's stay", async () => {
    const { root, other } = await sharedRows();
    const out = await uidErase([...by('--user-id', OWN_SUB), '--yes'], deps());
    expect(out!.plan.account.root).toMatchObject(GOOGLE);
    expect(out!.plan.userApps).toBe(2);
    expect(out!.erased).toMatchObject({ directoryUsers: 2, userApps: 2, emailConsents: 4, issuerApps: 2 });
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_user_apps WHERE user_id = ?', root)).toBe(0);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_user_apps WHERE user_id = ?', other)).toBe(1);
    expect(lines.join('\n')).toMatch(/app ids {3}2 row\(s\) of the apps of a shared scope they signed in on/u);
    // The resolved sign-in is never printed, nor the app's own User ID the operator gave.
    expect(lines.join('\n')).not.toContain(GOOGLE.sub);
    expect(lines.join('\n')).not.toContain(OWN_SUB);
  });

  it("--support-id with an app's own Support ID, and the scope's User ID and Support ID: each resolves to the same plan as the sub", async () => {
    await sharedRows();
    const bySub = (await uidErase(['sandbox-dev', '--scope', SCOPE, '--provider', GOOGLE.provider, '--sub', GOOGLE.sub, '--ticket', 'SUP-919'], deps()))!.plan;
    const root = await userOf(GOOGLE);
    for (const flag of [['--support-id', `HANA-${OWN_CODE.slice(0, 4)}-${OWN_CODE.slice(4)}`], ['--support-id', `hana-${OWN_CODE.slice(0, 4).toLowerCase()}-${OWN_CODE.slice(4)}`], ['--support-id', 'xwnc ODEI'], ['--support-id', 'XWNC-0DEl'], ['--user-id', tokenSub(1)], ['--support-id', `HANA-${root.slice(3, 7).toUpperCase()}-${root.slice(7, 11).toUpperCase()}`]]) {
      const plan = (await uidErase(by(...flag), deps()))!.plan;
      expect({ ...plan, account: plan.account.root }, flag.join(' ')).toEqual({ ...bySub, account: bySub.account.root });
    }
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_user_apps')).toBe(3);
  });

  it('--user-id - reads it from stdin', async () => {
    await sharedRows();
    const out = await uidErase(by('--user-id', '-'), deps({ readLine: async () => `${OWN_SUB}\n` }));
    expect(out!.plan.account.root).toMatchObject(GOOGLE);
  });

  it('refuses a Support ID several people share, an unknown or malformed ID, two ways at once, or a person with no known sign-in, changing nothing', async () => {
    const { other } = await sharedRows();
    api.prepare("UPDATE end_user_apps SET support_code = ? WHERE user_id = ?").run(OWN_CODE, other);
    const fail = (argv: string[]) => uidErase([...argv, '--yes'], deps()).then(() => 'ran', (e: Error) => e.message);
    expect(await fail(by('--support-id', `HANA-${OWN_CODE.slice(0, 4)}-${OWN_CODE.slice(4)}`))).toMatch(/2 people in scope s7 share this Support ID/u);
    expect(await fail(by('--user-id', `u1_${'Z'.repeat(21)}A`))).toMatch(/No person with this User ID in scope s7/u);
    expect(await fail(by('--user-id', 'u1_short'))).toMatch(/--user-id takes a User ID/u);
    expect(await fail(by('--support-id', 'HANA-UUUU-0000'))).toMatch(/--support-id takes a Support ID/u);
    expect(await fail(by('--support-id', 'HANA-12'))).toMatch(/--support-id takes a Support ID/u);
    expect(await fail(by('--user-id', OWN_SUB, '--provider', 'google', '--sub', GOOGLE.sub))).toMatch(/Name the person one way/u);
    expect(await fail(by('--user-id', OWN_SUB, '--support-id', 'HANA-0000-0000'))).toMatch(/Name the person one way/u);
    // A person whose root has no sign-in in the directory (its sub unknown): named by sub instead.
    api.prepare('UPDATE end_user_identities SET sub = NULL WHERE user_id = ? AND role = ?').run(other, 'root');
    expect(await fail(by('--user-id', `u1_${'P'.repeat(21)}w`))).toMatch(/no sign-in for this person's account/u);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_user_apps')).toBe(3);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_users')).toBe(4);
  });

  it("before migration 0030: no app rows to erase, and an app's own IDs can't be resolved (the scope's still can)", async () => {
    api.exec('DROP TABLE end_user_apps');
    const out = await uidErase([...ARGV, '--yes'], deps());
    expect(out!.plan.userApps).toBeNull();
    expect(out!.erased).not.toHaveProperty('userApps');
    expect(lines.join('\n')).toMatch(/app ids {3}none: the API's D1 has no end_user_apps table \(migration 0030 not applied\)/u);
    const fail = await uidErase(by('--user-id', OWN_SUB), deps()).then(() => 'ran', (e: Error) => e.message);
    expect(fail).toMatch(/no end_user_apps yet/u);
  });
});

describe('uid-erase and the sponsored EVM sends (D848)', PGLITE, () => {
  it('deletes the users’ evm_sponsor_sends rows by internal id and by their addresses; other users’ stay; none without migration 0022', async () => {
    const root = await userOf(GOOGLE);
    const evm = `0x${'a1'.repeat(20)}`;
    const olivia = `0x${'d4'.repeat(20)}`;
    api.prepare("INSERT INTO end_user_wallets (user_id, chain, address, key_index, first_seen_at, last_used_at) VALUES (?, 'evm', ?, 0, 1, 2)").run(root, evm);
    const row = api.prepare("INSERT INTO evm_sponsor_sends (id, app_id, chain_id, account, user_id, digest, execute_nonce, reserved_wei, deadline, gas_limit, fee_cap_wei, l1_bound_wei, op_bound_wei, call_count, targets_json, with_setup, status, request_id, created_at, updated_at) VALUES (?, 'app_a', 84532, ?, ?, ?, '0', '1', 100, '1', '1', '0', '0', 1, '[]', 0, 'executed', 'rq', 1, 2)");
    let k = 0;
    const id = () => `es_${String(++k).padStart(32, '0')}`;
    const digest = `0x${'ee'.repeat(32)}`;
    row.run(id(), evm, root, digest);
    // Written without a directory user (requireKnownAccount off), and an address the user's is reused under elsewhere.
    row.run(id(), evm, null, digest);
    row.run(id(), olivia, await userOf(OTHER), digest);
    // The billing record of the user's transaction (D852): no personal data, kept through the erasure on purpose.
    api.prepare("INSERT INTO evm_sponsor_billing (chain_id, record_key, send_id, org_id, app_id, environment, tx_hash, outcome, settled_wei, call_count, targets_json, with_setup, created_at, settled_at) VALUES (84532, ?, 'es_00000000000000000000000000000001', 'org_a', 'app_a', 'sandbox-dev', ?, 'executed', '5', 1, '[]', 0, 1, 2)").run(`0x${'ab'.repeat(32)}`, `0x${'ab'.repeat(32)}`);
    api.prepare("INSERT INTO near_relay_billing (network, tx_hash, org_id, app_id, environment, kind, relay_code, outcome, attached_yocto, receiver, methods_json, created_at, next_try_at) VALUES ('testnet', ?, 'org_a', 'app_a', 'sandbox-dev', 'delegate', 'ok', 'executed', '0', 'stamps.test.near', '[]', 1, 1)").run('1'.repeat(44));
    const out = await uidErase([...ARGV, '--yes'], deps());
    expect(out!.plan.sponsorSends).toBe(2);
    expect(one(api, 'SELECT COUNT(*) AS n FROM evm_sponsor_billing')).toBe(1);
    // The NEAR relay's billing records (D863) too: kept through the erasure.
    expect(one(api, 'SELECT COUNT(*) AS n FROM near_relay_billing')).toBe(1);
    expect(lines.join('\n')).toMatch(/sponsored 2 sponsored EVM send audit row\(s\) deleted/u);
    expect(lines.join('\n')).not.toContain(evm);
    expect(out!.erased).toMatchObject({ evmSponsorSends: 2 });
    expect((api.prepare('SELECT account FROM evm_sponsor_sends').all() as { account: string }[]).map((r) => r.account)).toEqual([olivia]);
    api.exec('DROP TABLE evm_sponsor_sends');
    const again = await uidErase([...ARGV, '--yes'], deps());
    expect(again!.plan.sponsorSends).toBeNull();
    expect(again!.erased).not.toHaveProperty('evmSponsorSends');
    expect(lines.join('\n')).toMatch(/sponsored none: the API's D1 has no evm_sponsor_sends \(migration 0022 not applied\)/u);
  });
});

describe('uid-erase and user_events (readiness 7.17)', PGLITE, () => {
  it('re-run after an erasure made before user_events was covered (wallets gone, events left): her own rows and their addresses go', async () => {
    // The older script deleted the wallets and left the events (this one deletes the events first, in the same request):
    // the addresses then come from Alice's own events only.
    api.exec(`DELETE FROM end_user_wallets WHERE user_id = '${await userOf(GOOGLE)}'`);
    const out = await uidErase([...ARGV, '--yes'], deps());
    expect(out!.plan.addresses).toEqual([ALICE_A, `G${'C'.repeat(55)}`, ALICE_E]);
    // The s8 row with ALICE_B is no longer reachable (no row of Alice names it any more); the one with ALICE_E is.
    expect(out!.erased).toMatchObject({ userEvents: 5 });
    expect(one(api, 'SELECT COUNT(*) AS n FROM user_events WHERE address = ?', ALICE_E)).toBe(0);
  });

  it('an env whose D1 has no user_events (migration 0013 not applied) erases the rest and says so', async () => {
    api.exec('DROP TABLE user_events');
    const out = await uidErase([...ARGV, '--yes'], deps());
    expect(out!.plan.events).toBeNull();
    expect(out!.erased).toEqual({ ledgerEvents: 3, ledgerAppUsers: 3, directoryWallets: 3, directoryIdentities: 2, emailConsents: 4, nameShares: 2, homeNames: 1, directoryUsers: 2, userApps: 0, evmSponsorSends: 0, issuerApps: 2, issuerEmails: 1 });
    expect(lines.join('\n')).toMatch(/events {4}none \(the API's D1 has no user_events: migration 0013 not applied\)/u);
  });
});

describe('uid-erase and a Hana Home derive with no directory row (D527, D543)', PGLITE, () => {
  const homeRow = async (scopeId: string, i: { provider: string; sub: string }) =>
    api.prepare("INSERT INTO user_events (kind, app_id, scope_id, user_id, chain, network, address, usd_micros, request_id, at) VALUES ('key_exported', NULL, ?, ?, NULL, NULL, NULL, NULL, 'r', 1)").run(scopeId, internalIdOf(await uid(KEY, { scopeId, ...i })));
  const own = async (_m: Manifest, method: string) =>
    method === 'get_identity' ? { key: 'f'.repeat(64), status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 0 } : null;

  it('names the scope where the user has only a Home derive, and not one where somebody else does', async () => {
    await homeRow('s9', GOOGLE);
    await homeRow('s10', { provider: 'google', sub: 'somebody-else' });
    await uidErase(ARGV, deps());
    expect(lines.join('\n')).toMatch(/also seen in scope\(s\) s8, s9 /u);
  });

  it('reads in batches inside D1’s statement size, and still finds a late scope', async () => {
    for (let i = 0; i < 1500; i++) await homeRow(`b${i}`, { provider: 'google', sub: 'somebody-else' });
    await homeRow('zz9', GOOGLE);
    const statements: string[] = [];
    await uidErase(ARGV, deps({ apiD1: (_m, s) => (statements.push(s), d1(api)(s)) }));
    const reads = statements.filter((s) => s.includes('user_id IN') && s.includes('app_id IS NULL'));
    expect(reads.length).toBeGreaterThan(1);
    for (const s of reads) expect(s.length).toBeLessThan(100_000);
    expect(lines.join('\n')).toMatch(/also seen in scope\(s\) [^\n]*zz9/u);
  });

  it('deletes that row when run for its scope', async () => {
    await homeRow('s9', GOOGLE);
    await uidErase(['sandbox-dev', '--scope', 's9', '--provider', GOOGLE.provider, '--sub', GOOGLE.sub, '--ticket', 'SUP-125', '--yes', '--no-ledger'], deps({ view: own as UidEraseDeps['view'] }));
    expect(one(api, "SELECT COUNT(*) AS n FROM user_events WHERE scope_id = 's9'")).toBe(0);
  });
});

describe('uid-erase refusals', PGLITE, () => {
  it('needs a ticket without an address, a scope, a provider and a sub; testnet only; the ledger’s file unless --no-ledger', async () => {
    await expect(uidErase(ARGV.filter((a) => a !== '--ticket' && a !== 'SUP-123'), deps())).rejects.toThrow(/--ticket is required/u);
    expect(() => checkTicket('alice@example.com')).toThrow(/email address/u);
    expect(() => checkTicket('x'.repeat(129))).toThrow();
    await expect(uidErase(['sandbox-dev', '--scope', 'bad', '--provider', 'email', '--sub', 'x', '--ticket', 'T'], deps())).rejects.toThrow(/--scope/u);
    await expect(uidErase(['sandbox-dev', '--scope', SCOPE, '--provider', 'email', '--sub', 'a b', '--ticket', 'T'], deps())).rejects.toThrow(/Not a sub/u);
    await expect(uidErase(ARGV, deps({ loadManifest: () => ({ ...M, network: 'mainnet' }) as unknown as Manifest }))).rejects.toThrow(/not a testnet env/u);
    await expect(uidErase(ARGV, deps({ ledger: async () => null }))).rejects.toThrow(/neon-usage-admin\.url/u);
  });

  it('a chain read that fails stops before anything changes (the root is never guessed)', async () => {
    await expect(uidErase([...ARGV, '--yes'], deps({ view: async () => Promise.reject(new Error('RPC down')) }))).rejects.toThrow(/RPC down/u);
    await expect(uidErase([...ARGV, '--yes'], deps({ view: async () => ({ key: 'nope', status: 'own' }) }))).rejects.toThrow(/unexpected answer/u);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_users')).toBe(4);
    expect((await ledgerCount(GOOGLE)).e).toBe(2);
  });

  it('zeroes its copy of USER_ID_KEY after computing the uids, and of IDENTITY_SUB_KEY after the User IDs', async () => {
    const copy = new Uint8Array(KEY);
    const subCopy = new Uint8Array(SUB_KEY);
    await uidErase(ARGV, deps({ userIdKey: () => copy, identitySubKey: () => subCopy }));
    expect([...copy].every((b) => b === 0)).toBe(true);
    expect([...subCopy].every((b) => b === 0)).toBe(true);
  });

  it('without IDENTITY_SUB_KEY (no .secrets/<env>/identity-sub-key) it stops before anything changes, dry run or not', async () => {
    const missing = () => {
      throw new Error('No .secrets/sandbox-dev/identity-sub-key: the User IDs the email consents are keyed by can’t be computed');
    };
    await expect(uidErase([...ARGV, '--yes'], deps({ identitySubKey: missing }))).rejects.toThrow(/identity-sub-key/u);
    await expect(uidErase(ARGV, deps({ identitySubKey: missing }))).rejects.toThrow(/identity-sub-key/u);
    expect(one(api, 'SELECT COUNT(*) AS n FROM end_users')).toBe(4);
    expect(one(api, 'SELECT COUNT(*) AS n FROM email_consents')).toBe(7);
    expect((await ledgerCount(GOOGLE)).e).toBe(2);
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM user_emails')).toBe(3);
  });

  it('an API D1 before migration 0014 (no email_consents): the plan says so and the rest is erased', async () => {
    api = newHotDb({ before: '0014' });
    issuer = issuerDb();
    await seed({ consents: false, ledger: false });
    expect(await d1(api)(CONSENT_TABLE_SQL)).toEqual([{ n: 0 }]);
    const out = await uidErase([...ARGV, '--yes'], deps());
    expect(out!.plan.consents).toBeNull();
    expect(lines.join('\n')).toMatch(/consents {2}none: the API's D1 has no email_consents table \(migration 0014 not applied\)/u);
    expect(out!.erased).not.toHaveProperty('emailConsents');
    expect(out!.erased).not.toHaveProperty('nameShares');
    expect(out!.plan.names).toBeNull();
    expect(lines.join('\n')).toMatch(/names {5}none: the API's D1 has no name tables/u);
    expect(out!.erased).toMatchObject({ directoryUsers: 2, issuerApps: 2 });
  });
});

describe('admin retention:issuer (the issuer’s part of the monthly job)', PGLITE, () => {
  it('deletes the user_email_apps rows of apps deleted 30 days ago and staff audit older than 60 months; dry run by default', async () => {
    const now = Date.UTC(2031, 0, 15);
    api.exec("INSERT INTO scopes (scope_id, org_id, environment, created_at, assigned_at) VALUES ('s9', 'org_legacy', 'test', 0, 0)");
    for (const [id, deleted] of [['app_old', now - 31 * DAY], ['app_new', now - 10 * DAY], ['app_live', null]] as const) {
      api.prepare("INSERT INTO apps (id, name, scope_id, publishable_key, created_at) VALUES (?, 'x', 's9', ?, 1)").run(id, `pk_test_${id}`);
      if (deleted !== null) api.prepare('UPDATE apps SET deleted_at = ? WHERE id = ?').run(deleted, id);
    }
    const a = issuer.prepare("INSERT INTO user_email_apps (provider, sub, app_id, scope_id, first_seen_ms, last_seen_ms) VALUES ('email', ?, ?, 's9', 1, 2)");
    a.run('e1.u1', 'app_old');
    a.run('e1.u2', 'app_old');
    a.run('e1.u1', 'app_new');
    a.run('e1.u1', 'app_live');
    const audit = issuer.prepare("INSERT INTO email_admin_audit (at_ms, staff, action, ticket) VALUES (?, 'staff@hana.example', 'unlock', 'T-1')");
    audit.run(Date.UTC(2025, 11, 1)); // more than 60 months before 2031-01-15
    audit.run(Date.UTC(2026, 1, 1));
    const run = (argv: string[]) =>
      retentionIssuer(parseCli(argv, { booleans: ['yes'] }), { api: 'local D1 api', issuer: 'local D1 issuer' }, { apiD1: (s) => api.prepare(s).all() as Record<string, unknown>[], issuerD1: d1(issuer), now: () => now, log: (l) => void lines.push(l) });
    expect(await run([])).toEqual({ apps: 1, appRows: 2, auditRows: 1 });
    expect(one(issuer, "SELECT COUNT(*) AS n FROM user_email_apps WHERE scope_id = 's9'")).toBe(4);
    expect(await run(['--yes'])).toEqual({ apps: 1, appRows: 2, auditRows: 1 });
    expect((issuer.prepare("SELECT app_id FROM user_email_apps WHERE scope_id = 's9' ORDER BY app_id").all() as { app_id: string }[]).map((r) => r.app_id)).toEqual(['app_live', 'app_new']);
    expect(one(issuer, 'SELECT COUNT(*) AS n FROM email_admin_audit')).toBe(1);
    // The identities' address rows stay (D269); only an erasure request removes them.
    expect(await run(['--yes'])).toEqual({ apps: 1, appRows: 0, auditRows: 0 });
    // The daily counters past 24 months go too (D446); recent ones stay.
    issuer.prepare("INSERT INTO email_daily (day, app_id, metric, count) VALUES ('2020-01-01', 'app_old', 'sent', 3), ('2030-12-01', 'app_old', 'sent', 4)").run();
    await run(['--yes']);
    expect(one(issuer, "SELECT COUNT(*) AS n FROM email_daily WHERE day = '2020-01-01'")).toBe(0);
    expect(one(issuer, "SELECT COUNT(*) AS n FROM email_daily WHERE app_id = 'app_old'")).toBe(1);
    // The webhook's dedupe keys past a week go too; recent ones stay (D446 as amended).
    issuer.prepare('INSERT INTO email_webhook_events (event_key, at_ms) VALUES (?, ?), (?, ?)').run('a'.repeat(64), now - 8 * DAY, 'b'.repeat(64), now - DAY);
    await run(['--yes']);
    expect((issuer.prepare('SELECT event_key FROM email_webhook_events').all() as { event_key: string }[]).map((r) => r.event_key)).toEqual(['b'.repeat(64)]);
  });
});
