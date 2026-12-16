// Passport Home's address mismatch report (D967, migration 0037): POST /v1/home/address-mismatch. Only a Home identity
// with an active directory row in the scope can report; the body is exactly five small fields of fixed shapes (no
// address, nothing of a key); one security event per identity, wallet, UTC day and outcome, whatever the repeats; before
// migration 0037 the write is refused and answered 503; the Support ID
// comes from the directory, never from the request; the limits per IP and per Home key hold; nothing personal is logged.
import { formatSupportId } from '@hana-id/console-core';
import { HOME_EMAIL_AUDIENCE, encodeHomeIdentity, homeMessage, homeNonce } from '@hana-id/core/home';
import { KeyPair } from '@near-js/crypto';
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_MISMATCH_ENDPOINT, HOME_MISMATCH_PER_KEY_MINUTE, parseMismatchReport } from '../src/home/mismatch.ts';
import { clearIdentitySignerCache } from '../src/identity/signer.ts';
import { clearViewCaches } from '../src/views.ts';
import { GOOGLE_ISS, call, chain, google, startOfMinuteClock } from './helpers.ts';
import { emailEnv, emailToken, ikSync, withEmail } from './email-helpers.ts';
import type { Chain } from './helpers.ts';

const AUTH = env.AUTH_ORIGIN!;
const SHARED = 'shared-client.apps.googleusercontent.com';

let near: Chain;
let counter = 0;
beforeEach(() => {
  clearViewCaches();
  near = chain({}, { shared: [SHARED] });
  near.exit = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  clearIdentitySignerCache();
});

interface Identity {
  sub: string;
  send(body: unknown, init?: { ip?: string; origin?: string | null; raw?: string; method?: string; env?: Partial<typeof env> }): Promise<Response>;
}

/** A Home identity (as home-profile.test.ts): a fresh Home key, a Google (or email) token naming it, one signature a request. */
async function home(sub = `${Date.now()}${Math.floor(Math.random() * 1e6)}`, o: { email?: boolean } = {}): Promise<Identity> {
  if (o.email) {
    withEmail(near, []);
    near.exit = [['email', HOME_EMAIL_AUDIENCE]];
    clearViewCaches();
  }
  const kp = KeyPair.fromRandom('ed25519');
  const pub = Uint8Array.from(kp.getPublicKey().data);
  const expiresAtMs = Date.now() + 15 * 60_000;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const nonce = homeNonce({ signer: env.SIGNER_ACCOUNT, homePublicKey: pub, expiresAtMs, salt });
  const jwt = o.email ? await emailToken({ aud: HOME_EMAIL_AUDIENCE, sub, nonce }) : await google.sign({ iss: GOOGLE_ISS, aud: SHARED, sub, nonce, exp: Math.floor(Date.now() / 1000) + 3600 });
  return {
    sub,
    async send(body, init = {}) {
      const method = init.method ?? 'POST';
      const text = init.raw ?? (body === undefined ? '' : JSON.stringify(body));
      const bytes = new TextEncoder().encode(text);
      const c = ++counter;
      const sig = kp.sign(homeMessage({ signer: env.SIGNER_ACCOUNT, counter: c, method, path: HOME_MISMATCH_ENDPOINT, body: bytes })).signature;
      const headers: Record<string, string> = {
        'x-hana-home': encodeHomeIdentity({ jwt, key: pub, expiresAtMs, salt, counter: c, sig: Uint8Array.from(sig) }),
        'cf-connecting-ip': init.ip ?? `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
        ...(text === '' ? {} : { 'content-type': 'application/json' }),
      };
      const origin = init.origin === undefined ? AUTH : init.origin;
      if (origin !== null) headers.origin = origin;
      return call(HOME_MISMATCH_ENDPOINT, { method, headers, ...(text === '' ? {} : { rawBody: text }), ...(o.email || init.env ? { env: { ...(o.email ? emailEnv() : {}), ...(init.env ?? {}) } } : {}) });
    },
  };
}

const b36 = (n: number): string => Array.from({ length: n }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
const newScope = (): string => `s${b36(12)}`;

/** The directory's rows for `sub` in `scope`, with the real identity key; returns the stored support code. */
async function holds(scope: string, sub: string, o: { provider?: string; status?: string; db?: D1Database } = {}): Promise<string> {
  const db = o.db ?? env.DB;
  const now = Date.now();
  const userId = `hu_${b36(26)}`;
  const code = Array.from({ length: 8 }, () => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[Math.floor(Math.random() * 32)]).join('');
  await db.prepare('INSERT INTO end_users (user_id, token_sub, support_code, scope_id, created_at, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)').bind(userId, `u1_${b36(22)}`, code, scope, now).run();
  await db.prepare("INSERT INTO end_user_identities (scope_id, identity_key, user_id, provider, sub, role, status, effective_at, first_seen_at, observed_at) VALUES (?1, ?2, ?3, ?4, ?5, 'root', ?6, NULL, ?7, ?7)")
    .bind(scope, ikSync(scope, o.provider ?? 'google', sub), userId, o.provider ?? 'google', sub, o.status ?? 'active', now)
    .run();
  return code;
}

const report = (scopeId: string, extra: Record<string, unknown> = {}) => ({ scopeId, chains: ['stellar'], outcome: 'shown', path: 'own', source: 'api', ...extra });
const events = (scope: string) =>
  env.DB.prepare("SELECT id, kind, org_id, app_id, scope_id, detail_json, notified_at FROM security_events WHERE kind = 'home_address_mismatch' AND scope_id = ?1").bind(scope).all<Record<string, unknown>>().then((r) => r.results);

async function expectCode(res: Response, status: number, code: string): Promise<void> {
  const body = (await res.json()) as Record<string, unknown>;
  expect({ status: res.status, code: body.code }).toEqual({ status, code });
}

describe('POST /v1/home/address-mismatch (D967)', () => {
  it('a Home identity with a wallet in the scope reports once: one event with the Support ID from the directory, the chains and how it went; no address', async () => {
    await startOfMinuteClock(); // the report's UTC day, read back after it: never a day's last minute (helpers.ts)
    const scope = newScope();
    const me = await home();
    const code = await holds(scope, me.sub);
    const res = await me.send(report(scope, { chains: ['near', 'stellar'], outcome: 'stopped', path: 'root', source: 'near' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(AUTH);
    const { requestId, ...body } = (await res.json()) as Record<string, unknown>;
    expect(typeof requestId).toBe('string');
    expect(body).toEqual({ reported: true });
    const rows = await events(scope);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'home_address_mismatch', org_id: null, app_id: null, scope_id: scope, notified_at: null });
    const detail = JSON.parse(rows[0]!.detail_json as string) as Record<string, unknown>;
    // The chains in a fixed order; the day of the report; nothing else.
    expect(detail).toEqual({ supportId: expect.any(String), day: new Date(Date.now()).toISOString().slice(0, 10), chains: ['stellar', 'near'], outcome: 'stopped', path: 'root', source: 'near' });
    expect(detail.supportId).toBe(formatSupportId(code));
    expect(rows[0]!.detail_json).not.toContain(me.sub);
  });

  it('at most one event per identity, wallet, day and outcome: repeats answer 200 and write nothing; a “stopped” after a “shown” is kept; another wallet or person is its own', async () => {
    await startOfMinuteClock(); // one UTC day for the repeats (never the last minute of an hour, helpers.ts)
    const scope = newScope();
    const other = newScope();
    const me = await home();
    await holds(scope, me.sub);
    await holds(other, me.sub);
    for (const outcome of ['shown', 'shown', 'stopped', 'stopped']) expect((await me.send(report(scope, { outcome }))).status).toBe(200);
    const mine = await events(scope);
    expect(mine.map((r) => (JSON.parse(r.detail_json as string) as { outcome: string }).outcome).sort()).toEqual(['shown', 'stopped']);
    expect((await me.send(report(other))).status).toBe(200);
    expect(await events(other)).toHaveLength(1);
    const you = await home();
    await holds(scope, you.sub);
    expect((await you.send(report(scope))).status).toBe(200);
    expect(await events(scope)).toHaveLength(3);
  });

  it('an email Home identity reports too', async () => {
    const scope = newScope();
    const me = await home(`e${b36(10)}`, { email: true });
    await holds(scope, me.sub, { provider: 'email' });
    expect((await me.send(report(scope))).status).toBe(200);
    expect(await events(scope)).toHaveLength(1);
  });

  it('no wallet of the identity in the scope (none, another person’s, or not active): 404, nothing written', async () => {
    const scope = newScope();
    const me = await home();
    await expectCode(await me.send(report(scope)), 404, 'unknown_wallet');
    const someone = await home();
    await holds(scope, someone.sub);
    await expectCode(await me.send(report(scope)), 404, 'unknown_wallet');
    const gone = newScope();
    await holds(gone, me.sub, { status: 'unlinked' });
    await expectCode(await me.send(report(gone)), 404, 'unknown_wallet');
    expect(await events(scope)).toEqual([]);
    expect(await events(gone)).toEqual([]);
  });

  it('authentication: another origin, no Home header, or a bad signature is refused before anything is read', async () => {
    const scope = newScope();
    const me = await home();
    await holds(scope, me.sub);
    expect((await me.send(report(scope), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await me.send(report(scope), { origin: null })).status).toBe(403);
    const bare = await call(HOME_MISMATCH_ENDPOINT, { method: 'POST', headers: { origin: AUTH, 'content-type': 'application/json' }, rawBody: JSON.stringify(report(scope)) });
    expect(bare.status).toBe(401);
    // The signature covers the body: a body changed after signing fails.
    const signedFor = JSON.stringify(report(scope));
    const kp = KeyPair.fromRandom('ed25519');
    const pub = Uint8Array.from(kp.getPublicKey().data);
    const expiresAtMs = Date.now() + 15 * 60_000;
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const nonce = homeNonce({ signer: env.SIGNER_ACCOUNT, homePublicKey: pub, expiresAtMs, salt });
    const jwt = await google.sign({ iss: GOOGLE_ISS, aud: SHARED, sub: me.sub, nonce, exp: Math.floor(Date.now() / 1000) + 3600 });
    const c = ++counter;
    const sig = kp.sign(homeMessage({ signer: env.SIGNER_ACCOUNT, counter: c, method: 'POST', path: HOME_MISMATCH_ENDPOINT, body: new TextEncoder().encode(signedFor) })).signature;
    const tampered = await call(HOME_MISMATCH_ENDPOINT, {
      method: 'POST',
      headers: { origin: AUTH, 'content-type': 'application/json', 'cf-connecting-ip': '10.9.9.9', 'x-hana-home': encodeHomeIdentity({ jwt, key: pub, expiresAtMs, salt, counter: c, sig: Uint8Array.from(sig) }) },
      rawBody: JSON.stringify(report(scope, { chains: ['evm'] })),
    });
    await expectCode(tampered, 401, 'invalid_signature');
    expect(await events(scope)).toEqual([]);
    // Only POST (and the preflight).
    expect((await me.send(undefined, { method: 'GET' })).status).toBe(405);
  });

  it('validation: exactly the five fields, each of its own shape; an address or anything extra is refused', async () => {
    const scope = newScope();
    const me = await home();
    await holds(scope, me.sub);
    const G = `G${'A'.repeat(55)}`;
    const bad: unknown[] = [
      {},
      { ...report(scope), address: G },
      { ...report(scope), recorded: G },
      (({ source: _s, ...rest }) => rest)(report(scope)),
      report(scope, { scopeId: 'S-UPPER' }),
      report(scope, { scopeId: 'a'.repeat(65) }),
      report(scope, { scopeId: 7 }),
      report(scope, { chains: [] }),
      report(scope, { chains: ['stellar', 'stellar'] }),
      report(scope, { chains: ['stellar', 'evm', 'near', 'near'] }),
      report(scope, { chains: ['stellar', 'evm', 'near', 'solana', 'solana'] }),
      report(scope, { chains: ['aptos'] }),
      report(scope, { chains: ['stellar', 'evm', 'near', 'solana', 'sui', 'sui'] }),
      report(scope, { chains: ['bitcoin'] }),
      report(scope, { chains: [G] }),
      report(scope, { chains: 'stellar' }),
      report(scope, { outcome: 'ok' }),
      report(scope, { path: 'other' }),
      report(scope, { source: 'mpc' }),
      [report(scope)],
      'mismatch',
    ];
    // Each from a Home key of its own (same person), so the per-key limit isn't what answers.
    for (const b of bad) await expectCode(await (await home(me.sub)).send(b), 400, 'bad_request');
    await expectCode(await (await home(me.sub)).send(undefined, { raw: '{"scopeId":' }), 400, 'bad_request');
    // A long body is refused whatever it holds.
    await expectCode(await (await home(me.sub)).send(undefined, { raw: JSON.stringify({ ...report(scope), pad: 'x'.repeat(600) }) }), 400, 'bad_request');
    expect(await events(scope)).toEqual([]);
    // The parser alone: the same rules.
    expect(parseMismatchReport(new TextEncoder().encode(JSON.stringify(report(scope, { chains: ['evm', 'stellar'] }))))).toEqual({ scopeId: scope, chains: ['stellar', 'evm'], outcome: 'shown', path: 'own', source: 'api' });
    expect(parseMismatchReport(new TextEncoder().encode(' '.repeat(513)))).toBeNull();
    // D1099: Solana among the four, in the fixed order.
    expect(parseMismatchReport(new TextEncoder().encode(JSON.stringify(report(scope, { chains: ['solana', 'near', 'evm', 'stellar'] }))))?.chains).toEqual(['stellar', 'evm', 'near', 'solana']);
    // Sui last, alone or among all five.
    expect(parseMismatchReport(new TextEncoder().encode(JSON.stringify(report(scope, { chains: ['sui', 'solana', 'near', 'evm', 'stellar'] }))))?.chains).toEqual(['stellar', 'evm', 'near', 'solana', 'sui']);
    expect(parseMismatchReport(new TextEncoder().encode(JSON.stringify(report(scope, { chains: ['sui'] }))))?.chains).toEqual(['sui']);
  });

  it(`the per Home key limit: past ${HOME_MISMATCH_PER_KEY_MINUTE} a minute, 429 with a retry time`, async () => {
    await startOfMinuteClock(); // a fixed minute window: start a second into one (helpers.ts)
    const scope = newScope();
    const me = await home();
    await holds(scope, me.sub);
    for (let i = 0; i < HOME_MISMATCH_PER_KEY_MINUTE; i++) expect((await me.send(report(scope))).status).toBe(200);
    const res = await me.send(report(scope));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await events(scope)).toHaveLength(1);
  });

  it('before migration 0037 (an API deployed ahead of it): the write is refused, answered 503 home_directory_unavailable, nothing written', async () => {
    const db = env.FRESH_DB;
    const migrations = env.TEST_MIGRATIONS;
    const at = migrations.findIndex((m) => m.name === '0037_home_address_mismatch.sql');
    expect(at).toBeGreaterThan(0);
    await applyD1Migrations(db, migrations.slice(0, at));
    const sql = (await db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'security_events'").first<{ sql: string }>())?.sql ?? '';
    expect(sql).toContain('shared_scope_unmarked');
    expect(sql).not.toContain('home_address_mismatch');
    const scope = newScope();
    const me = await home();
    await holds(scope, me.sub, { db });
    await expectCode(await me.send(report(scope), { env: { DB: db } }), 503, 'home_directory_unavailable');
    expect((await db.prepare('SELECT COUNT(*) AS n FROM security_events').first<{ n: number }>())?.n).toBe(0);
    // The same request against a database at 0037 is taken.
    await holds(scope, me.sub);
    expect((await me.send(report(scope))).status).toBe(200);
  });

  it('nothing personal in a log line: no sub, Support ID, identity key or scope-and-sub pair', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)));
    vi.spyOn(console, 'error').mockImplementation((l: unknown) => void lines.push(String(l)));
    vi.spyOn(console, 'warn').mockImplementation((l: unknown) => void lines.push(String(l)));
    const scope = newScope();
    const me = await home();
    const code = await holds(scope, me.sub);
    expect((await me.send(report(scope))).status).toBe(200);
    await me.send(report(scope, { chains: ['x'] }));
    const all = lines.join('\n');
    expect(all).toContain(HOME_MISMATCH_ENDPOINT);
    for (const secret of [me.sub, code, ikSync(scope, 'google', me.sub)]) expect(all).not.toContain(secret);
  });
});
