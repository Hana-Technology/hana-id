// admin one-wallet:pairs on real SQLite: the email issuer's and the API's databases with every migration, both switched
// to read only, and a stand-in for the contract's get_identity. What counts as a pair, what NEAR says of it, that a count
// cut short says so, and that nothing personal is printed.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { formatSupportId } from '@hana-id/console-core';
import { repoRoot } from '@hana-id/env';
import { beforeEach, describe, expect, it } from 'vitest';
import { type OneWalletPairsDeps, PAIRS_BATCH, PAIRS_DEAD_BATCHES, PAIRS_PAGE, USED_DAYS, oneWalletPairs } from '../lib/admin-one-wallet-pairs.ts';
import { newHotDb } from './hot-db.ts';

const NOW = Date.UTC(2026, 11, 23, 6, 0);
const DAY = 86_400_000;
const O = { limit: 500, supportIds: false, where: 'local D1' };

let issuer: DatabaseSync;
let api: DatabaseSync;
let chain: Map<string, unknown>;
let asked: string[];
let statements: string[];
let out: string[];
let people: number;

/** The issuer's database; `before`: only the migrations whose name sorts before it. */
function newIssuerDb(before = '~'): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const dir = join(repoRoot, 'apps', 'email-issuer', 'migrations');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql') && n < before).sort()) db.exec(readFileSync(join(dir, f), 'utf8'));
  return db;
}

const own = (opened = true) => ({ status: 'own', opened, root: null });
const into = (provider: string, sub: string, status = 'member') => ({ status, opened: false, root: { provider, sub } });

function signIn(provider: 'google' | 'email', sub: string, email: string, o: { scope?: string; app?: string; verified?: boolean; standing?: unknown } = {}): void {
  const scope = o.scope ?? 's2';
  issuer.prepare('INSERT INTO user_emails (provider, sub, email, email_verified, hosted, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, ?, NULL, 1, 1) ON CONFLICT DO NOTHING').run(provider, sub, email, o.verified === false ? 0 : 1);
  issuer.prepare('INSERT INTO user_email_apps (provider, sub, app_id, scope_id, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, ?, 1, 1)').run(provider, sub, o.app ?? `app_${scope}`, scope);
  if (o.standing !== undefined) chain.set(`${scope}/${provider}/${sub}`, o.standing);
}

/** The wallet directory's person of these sign-ins; the Support ID. */
function person(lastSeen: number, signIns: [provider: string, sub: string][], scope = 's2'): string {
  const n = String(++people);
  const [id, code] = [`hu_${n.padStart(26, '0')}`, n.padStart(8, '0')];
  api.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, 1, ?)').run(id, `u1_${n.padStart(22, '0')}`, code, scope, lastSeen);
  for (const [provider, sub] of signIns) api.prepare("INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, first_seen_at, observed_at) VALUES (?, ?, ?, ?, ?, 'root', 'active', 1, 1)").run(scope, `${n}${provider}${sub}`.padEnd(64, '0').slice(0, 64), id, provider, sub);
  return formatSupportId(code);
}

const read = (db: DatabaseSync) => async (statement: string) => {
  statements.push(statement);
  return db.prepare(statement).all() as Record<string, unknown>[];
};

async function run(o: Partial<typeof O> = {}, d: Partial<OneWalletPairsDeps> = {}): Promise<string> {
  issuer.exec('PRAGMA query_only = ON');
  api.exec('PRAGMA query_only = ON');
  await oneWalletPairs({ name: 'sandbox-test' }, { ...O, ...o }, {
    issuer: read(issuer),
    api: read(api),
    identity: async (scope, provider, sub) => {
      const k = `${scope}/${provider}/${sub}`;
      asked.push(k);
      if (!chain.has(k)) throw new Error(`no answer for ${k}`);
      return chain.get(k);
    },
    now: () => NOW,
    log: (line) => out.push(line),
    ...d,
  });
  return out.join('\n');
}

/** `n` pairs with two wallets each. */
const many = (n: number, scope = 's2'): void => {
  for (let i = 0; i < n; i++) {
    signIn('google', `9${i}`, `p${i}@example.com`, { scope, standing: own() });
    signIn('email', `e1.p${i}`, `p${i}@example.com`, { scope, standing: own() });
  }
};

beforeEach(() => {
  issuer = newIssuerDb();
  api = newHotDb();
  chain = new Map();
  asked = [];
  statements = [];
  out = [];
  people = 0;
});

describe('one-wallet:pairs', () => {
  it('counts each kind of pair as NEAR shows it, per scope and in all', async () => {
    // Two wallets.
    signIn('google', '1001', 'two@example.com', { standing: own() });
    signIn('email', 'e1.two', 'two@example.com', { standing: own() });
    // One wallet: the email added to Google's, Google waiting to join the email's, both added to a passkey's.
    signIn('google', '1002', 'member@example.com', { standing: own() });
    signIn('email', 'e1.member', 'member@example.com', { standing: into('google', '1002') });
    signIn('google', '1003', 'waiting@example.com', { standing: into('email', 'e1.waiting', 'pending') });
    signIn('email', 'e1.waiting', 'waiting@example.com', { standing: own() });
    signIn('google', '1004', 'key@example.com', { standing: into('passkey', 'k1') });
    signIn('email', 'e1.key', 'key@example.com', { standing: into('passkey', 'k1') });
    // Only one opened, and none.
    signIn('google', '1005', 'one@example.com', { standing: own() });
    signIn('email', 'e1.one', 'one@example.com', { standing: own(false) });
    signIn('google', '1006', 'none@example.com', { standing: own(false) });
    signIn('email', 'e1.none', 'none@example.com', { standing: own(false) });
    // Another scope: two wallets there, one of them another sign-in's.
    signIn('google', '1007', 'far@example.com', { scope: 's10', standing: into('passkey', 'k2') });
    signIn('email', 'e1.far', 'far@example.com', { scope: 's10', standing: own() });
    const text = await run();
    expect(out.slice(1, 11)).toEqual([
      '  scope s2: 6 pairs of a Google and an email sign-in at one address',
      '    two wallets: 1 (both used in the last 30 days: 0; not known: 1)',
      '    one shared wallet: 3',
      '    only one wallet, or none: 2',
      "    couldn't be checked: 0",
      '  scope s10: 1 pair of a Google and an email sign-in at one address',
      '    two wallets: 1 (both used in the last 30 days: 0; not known: 1)',
      '    one shared wallet: 0',
      '    only one wallet, or none: 0',
      "    couldn't be checked: 0",
    ]);
    expect(text).toContain('all scopes: 7 pairs');
    expect(text).toContain('Every pair our records know was checked');
    expect(text).not.toMatch(/NOT COMPLETE|at least/u);
  });

  it('one address by the email login’s own rule; not another address, another scope, or one Google hasn’t verified', async () => {
    signIn('google', '1', 'ann.lee@googlemail.com', { standing: own() });
    signIn('email', 'e1.ann', 'annlee@gmail.com', { standing: own() });
    signIn('google', '2', 'ann.lee+tag@gmail.com', { standing: own() });
    signIn('google', '3', 'b.ob@example.com', { standing: own() });
    signIn('email', 'e1.bob', 'bob@example.com', { standing: own() });
    signIn('google', '4', 'bob@example.com', { verified: false, standing: own() });
    signIn('google', '5', 'bob@example.com', { scope: 's3', standing: own() });
    expect(await run()).toContain('all scopes: 1 pair of');
    expect(asked.sort()).toEqual(['s2/email/e1.ann', 's2/google/1']);
  });

  it('two apps of one scope, and a pair both records know, count once', async () => {
    many(1);
    signIn('google', '90', 'p0@example.com', { app: 'app_sister' });
    issuer.exec("INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES ('s2', 'e1.p0', '90', 1, 1)");
    expect(await run()).toContain('all scopes: 1 pair of');
  });

  it('the match records add pairs whose Google address has changed, only with an email sign-in used in the scope', async () => {
    signIn('google', '1', 'new@example.com', { standing: own() });
    signIn('google', '2', 'newer@example.com', { standing: own() });
    signIn('email', 'e1.old', 'old@example.com', { standing: own() });
    const hint = issuer.prepare("INSERT INTO email_hints (scope_id, email_sub, google_sub, hosted, updated_at_ms) VALUES (?, ?, ?, 1, 1)");
    hint.run('s2', 'e1.old', '1');
    hint.run('s2', 'e1.never', '1');
    hint.run('s3', 'e1.old', '1');
    issuer.exec("INSERT INTO google_addresses (google_sub, email_sub, hosted, seen_ms) VALUES ('2', 'e1.old', 1, 1)");
    expect(await run()).toContain('all scopes: 2 pairs of');
    expect(asked.sort()).toEqual(['s2/email/e1.old', 's2/google/1', 's2/google/2']);
  });

  it('works on databases from before one wallet per person', async () => {
    issuer = newIssuerDb('0007');
    api = newHotDb({ before: '0062' });
    many(1);
    expect(await run()).toContain('two wallets: 1');
  });

  it('both used in the last 30 days: by the wallet directory; a sign-in it lacks, or one person for both, is not known', async () => {
    many(4);
    person(NOW - USED_DAYS * DAY, [['google', '90']]);
    person(NOW, [['email', 'e1.p0']]);
    person(NOW, [['google', '91']]);
    person(NOW - USED_DAYS * DAY - 1, [['email', 'e1.p1']]);
    person(NOW, [['google', '92']]);
    person(NOW, [['google', '93'], ['email', 'e1.p3']]);
    expect(await run()).toContain('two wallets: 4 (both used in the last 30 days: 1; not known: 2)');
  });

  it('a count the limit cut short says so first and last, per scope, and asks NEAR no more than that', async () => {
    many(3);
    signIn('google', '71', 'z@example.com', { scope: 's3', standing: own() });
    signIn('email', 'e1.z', 'z@example.com', { scope: 's3', standing: own() });
    const text = await run({ limit: 2 });
    expect(asked).toHaveLength(4);
    const label = 'NOT COMPLETE: --limit 2 left out 2 pairs (--limit 4 takes them all). The real numbers can be higher.';
    expect([out[1], out.at(-1)]).toEqual([label, label]);
    expect(text).toContain("scope s2: 3 pairs of a Google and an email sign-in at one address\n    two wallets: at least 2");
    expect(text).toContain("couldn't be checked: 0; left out by --limit: 1");
    expect(text).toContain("scope s3: 1 pair of a Google and an email sign-in at one address\n    two wallets: at least 0");
    out = [];
    expect(await run({ limit: 4 })).not.toContain('NOT COMPLETE');
  });

  it('a pair NEAR doesn’t answer for, or answers strangely, is counted apart and never guessed', async () => {
    many(4);
    chain.delete('s2/email/e1.p0');
    chain.set('s2/google/91', { status: 'own' });
    chain.set('s2/google/92', { status: 'member', opened: false, root: null });
    const text = await run();
    expect(text).toContain('two wallets: at least 1');
    expect(text).toContain("couldn't be checked: 3");
    expect(out.at(-1)).toBe("NOT COMPLETE: 3 pairs couldn't be read on NEAR (run it again). The real numbers can be higher.");
  });

  it('stops asking once NEAR is silent', async () => {
    many(PAIRS_BATCH * (PAIRS_DEAD_BATCHES + 2));
    chain.clear();
    const text = await run();
    expect(asked).toHaveLength(PAIRS_BATCH * PAIRS_DEAD_BATCHES * 2);
    expect(text).toContain("25 pairs couldn't be read on NEAR, which stopped answering");
  });

  it('reads a directory longer than one page', async () => {
    issuer.exec('BEGIN');
    many(PAIRS_PAGE + 1);
    issuer.exec('COMMIT');
    expect(await run({ limit: 1 })).toContain(`all scopes: ${PAIRS_PAGE + 1} pairs of`);
  });

  it('nobody: says so', async () => {
    expect(await run()).toContain('no scope has a Google and an email sign-in at one address');
  });

  it('prints no address, sign-in id or key; Support IDs only when asked', async () => {
    many(2);
    const [g, e] = [person(NOW, [['google', '90']]), person(NOW, [['email', 'e1.p0']])];
    chain.delete('s2/google/91');
    const text = await run();
    expect(text).not.toMatch(/@|e1\.|\b9[01]\b|HANA-|hu_|u1_/u);
    out = [];
    const asked2 = await run({ supportIds: true });
    expect(out.filter((l) => l.includes('HANA-'))).toEqual([`      ${g} (Google), ${e} (email)`]);
    expect(asked2).not.toMatch(/@|e1\.|\b9[01]\b|hu_|u1_/u);
  });

  it('every statement is one SELECT', async () => {
    many(1);
    await run({ supportIds: true });
    // The databases refuse writes too (query_only), so a statement that wrote would have failed above.
    expect(() => issuer.exec('DELETE FROM email_hints; DELETE FROM user_emails')).toThrow(/readonly/u);
    expect(statements).toHaveLength(5);
    for (const s of statements) {
      expect(s).toMatch(/^SELECT /u);
      expect(s).not.toMatch(/;|\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA|ATTACH)\b/iu);
    }
  });
});
