// DirectoryRpc (src/directory-rpc.ts, D275 as confirmed 2026-11-05; spec "Users and Support ID"): the staff check on
// every call (the admin application's Access JWT, verified by the issuer itself), the audit row in the same batch as
// the read (a failed audit write returns nothing), the ticket rule (required to open one identity, optional to search),
// the searches and their order (verified rows first on an address search), the keyed hash in place of the address,
// and the per-staff read limit and daily alert (D951). The entrypoint runs on the Worker's real D1 and RateLimiter objects; only the Access
// certs fetch is stubbed.
import { createExecutionContext, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { DIRECTORY_ALERT_RETRY_MS, DIRECTORY_DAILY_ALERT_AFTER, DIRECTORY_READ_LIMIT, DIRECTORY_READ_WINDOW_MS, UNVERIFIED_CLAIM_WARNING } from '@hana-id/console-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_APPS_MAX, DirectoryRpc, limiterObjectName, resetDirectoryAccess, termHash } from '../src/directory-rpc.ts';
import { DIRECTORY_READ_POLICY } from '../src/limits.ts';

const TEAM = 'hana-admin-test.cloudflareaccess.com';
const AUD = 'cd'.repeat(32);
const CERTS = `https://${TEAM}/cdn-cgi/access/certs`;
const STAFF = 'staff@hana.example';
const HOUR = 3_600_000;
const MIN = 60_000;
const DAY = 86_400_000;
const WINDOW = DIRECTORY_READ_WINDOW_MS;
const LIMIT = DIRECTORY_READ_LIMIT;
const ALERT_AFTER = DIRECTORY_DAILY_ALERT_AFTER;

const b64url = (data: string | Uint8Array): string => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
};

let pair: CryptoKeyPair;
let pub: JsonWebKey;
let certsDown = false;
let certFetches = 0;

async function accessJwt(over: Record<string, unknown> = {}, kid = 'admin-kid'): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = { aud: [AUD], email: STAFF, exp: now + 3600, iat: now, nbf: now, iss: `https://${TEAM}`, type: 'app', sub: 'staff-sub-1', ...over };
  const input = `${b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(input)));
  return `${input}.${b64url(sig)}`;
}

beforeEach(async () => {
  pair ??= (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  pub ??= (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  certsDown = false;
  certFetches = 0;
  resetDirectoryAccess();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== CERTS) throw new Error(`Unexpected fetch to ${url}`);
    certFetches++;
    if (certsDown) throw new TypeError('Network connection lost.');
    return Response.json({ keys: [{ kty: 'RSA', n: pub.n, e: pub.e, kid: 'admin-kid', alg: 'RS256', use: 'sig' }] }, { headers: { 'cache-control': 'max-age=300' } });
  });
});
afterEach(() => vi.restoreAllMocks());

const rpc = (e: Partial<typeof env> = {}) => new DirectoryRpc(createExecutionContext(), { ...env, ...e } as typeof env);
let seq = 0;
const requestId = () => `req_${Date.now().toString(36)}${(++seq).toString(36)}aaaa`;
const call = async (extra: Record<string, unknown> = {}, jwt?: string) => ({ requestId: requestId(), accessJwt: jwt ?? (await accessJwt()), ...extra });

interface Seed {
  provider?: 'email' | 'google';
  sub?: string;
  email: string;
  verified?: boolean;
  hosted?: boolean | null;
  seen?: number;
  apps?: { appId: string; scopeId: string; seen?: number }[];
}
async function seed(...rows: Seed[]): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  for (const r of rows) {
    const provider = r.provider ?? 'email';
    const sub = r.sub ?? `${provider === 'email' ? 'e1.' : ''}${crypto.randomUUID().replaceAll('-', '')}`;
    const seen = r.seen ?? Date.now();
    stmts.push(
      env.DB.prepare('INSERT INTO user_emails (provider, sub, email, email_verified, hosted, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        provider,
        sub,
        r.email,
        r.verified === false ? 0 : 1,
        r.hosted === undefined ? (provider === 'google' ? 0 : null) : r.hosted === null ? null : r.hosted ? 1 : 0,
        seen - 1000,
        seen,
      ),
    );
    for (const a of r.apps ?? []) {
      stmts.push(env.DB.prepare('INSERT INTO user_email_apps (provider, sub, app_id, scope_id, first_seen_ms, last_seen_ms) VALUES (?, ?, ?, ?, ?, ?)').bind(provider, sub, a.appId, a.scopeId, (a.seen ?? seen) - 500, a.seen ?? seen));
    }
  }
  await env.DB.batch(stmts);
}
/** A staff member's limiter object, as the issuer names it. */
const limiter = (staff: string) => env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(limiterObjectName(env.ENV_NAME, staff)));
/** The staff member's counts as the Your account page reads them. */
const counts = (staff: string, now = Date.now()) => limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, now);
/** Fixes this isolate's clock (the Worker and its objects share it with the test) at `t`; undone by vi.restoreAllMocks(). */
const clockAt = (t: number) => vi.spyOn(Date, 'now').mockImplementation(() => t);
/**
 * A staff member of their own (limiter objects outlive a test, D1 rows don't): an address on the staff list of the
 * `env` it comes with, beside STAFF.
 */
const newStaff = () => {
  const email = `s-${crypto.randomUUID().slice(0, 8)}@hana.example`;
  return { email, env: { ADMIN_STAFF_EMAILS: JSON.stringify([STAFF, email]) } };
};
const auditRows = async () => (await env.DB.prepare('SELECT staff, action, ticket, detail FROM email_admin_audit ORDER BY id').all<{ staff: string; action: string; ticket: string | null; detail: string | null }>()).results;

describe('the staff check (the issuer verifies the admin application’s Access JWT itself)', () => {
  it('refuses a missing, forged, misdirected, expired or non-app token, and anyone off the staff list; writes nothing', async () => {
    await seed({ email: 'a@example.com' });
    const other = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const forged = (await accessJwt()).split('.');
    const forgedSig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', other.privateKey, new TextEncoder().encode(`${forged[0]}.${forged[1]}`)));
    const cases: [string, string][] = [
      ['garbage', 'not.a.jwt-but-long-enough'],
      ['forged', `${forged[0]}.${forged[1]}.${b64url(forgedSig)}`],
      // The issuer's own Access application (its staff routes) is another AUD: its tokens don't open the directory.
      ['other aud', await accessJwt({ aud: ['ab'.repeat(32)] })],
      ['other team', await accessJwt({ iss: 'https://other.cloudflareaccess.com' })],
      ['expired', await accessJwt({ exp: Math.floor(Date.now() / 1000) - 600 })],
      ['service token', await accessJwt({ type: 'service', sub: '' })],
      ['no sub', await accessJwt({ sub: '' })],
      ['unknown kid', await accessJwt({}, 'other-kid')],
    ];
    for (const [name, jwt] of cases) {
      const r = await rpc().search(await call({}, jwt));
      expect(r, name).toMatchObject({ ok: false, code: 'unauthenticated' });
    }
    expect(await rpc().search(await call({}, await accessJwt({ email: 'intruder@hana.example' })))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await rpc().get(await call({ provider: 'email', sub: 'e1.x', ticket: 'T-1' }, await accessJwt({ email: 'intruder@hana.example' })))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await rpc().auditSince(await call({ id: 0, limit: 10 }, await accessJwt({ email: 'intruder@hana.example' })))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await auditRows()).toEqual([]);
  });

  it('the staff email is compared lowercased; it is the audit row’s actor', async () => {
    await seed({ email: 'a@example.com' });
    expect(await rpc().search(await call({}, await accessJwt({ email: 'Staff@Hana.Example' })))).toMatchObject({ ok: true });
    expect((await auditRows())[0]!.staff).toBe(STAFF);
  });

  it('fails closed without the admin Access config or the certs: access_unavailable', async () => {
    for (const e of [{ ADMIN_ACCESS_AUD: undefined }, { ADMIN_ACCESS_AUD: 'UNSET' }, { ADMIN_ACCESS_TEAM_DOMAIN: undefined }, { ADMIN_STAFF_EMAILS: '[]' }, { ADMIN_STAFF_EMAILS: 'not json' }, { ADMIN_STAFF_EMAILS: '["Upper@Hana.Example"]' }]) {
      resetDirectoryAccess();
      expect(await rpc(e).search(await call()), JSON.stringify(e)).toMatchObject({ ok: false, code: 'access_unavailable' });
    }
    resetDirectoryAccess();
    certsDown = true;
    expect(await rpc().search(await call())).toMatchObject({ ok: false, code: 'access_unavailable' });
    expect(await auditRows()).toEqual([]);
  });

  it('a malformed call is bad_request before the token is read (no certs fetch)', async () => {
    for (const c of [{}, { requestId: 'x', accessJwt: 'y' }, { ...(await call()), limit: 101 }, { ...(await call()), provider: 'apple' }, { ...(await call()), extra: 1 }, { ...(await call()), ticket: 'has@sign' }]) {
      expect(await rpc().search(c)).toMatchObject({ ok: false, code: 'bad_request' });
    }
    expect(certFetches).toBe(0);
  });
});

describe('search', () => {
  it('a full address matches exactly (email rows normalized, Google rows as typed); unverified claims come last, flagged', async () => {
    const now = Date.now();
    await seed(
      { provider: 'email', sub: 'e1.alice', email: 'alice@gmail.com', seen: now - 5000 },
      { provider: 'google', sub: '1001', email: 'a.lice@gmail.com', verified: true, hosted: true, seen: now - 9000 },
      // Newer, but an unverified claim: listed after the verified rows.
      { provider: 'google', sub: '1002', email: 'a.lice@gmail.com', verified: false, seen: now },
      { provider: 'email', email: 'bob@example.com' },
    );
    const r = await rpc().search(await call({ q: '  A.Lice@GoogleMail.com ', ticket: 'T-1' }));
    // Normalized, `a.lice@googlemail.com` is the email row's `alice@gmail.com`; as typed (lowercased) it isn't the
    // Google rows' `a.lice@gmail.com`: Google's own address is matched as Google gave it.
    expect(r.ok && r.users.map((u) => u.sub)).toEqual(['e1.alice']);
    const g = await rpc().search(await call({ q: 'A.Lice@Gmail.com', ticket: 'T-1' }));
    expect(g.ok && g.users.map((u) => [u.sub, u.unverifiedClaim])).toEqual([
      ['e1.alice', false],
      ['1001', false],
      ['1002', true],
    ]);
    if (!g.ok) throw new Error('search failed');
    expect(g.users[1]).toMatchObject({ provider: 'google', email: 'a.lice@gmail.com', emailVerified: true, hosted: true, appCount: 0 });
    expect(g.users[0]).toMatchObject({ provider: 'email', emailVerified: true, hosted: null });
    expect(UNVERIFIED_CLAIM_WARNING).toMatch(/^UNVERIFIED: this Google account claims the address/u);
  });

  it('a part of an address (≥ 3 characters) is a case-insensitive substring; shorter is refused, unaudited', async () => {
    await seed({ email: 'carol@corp.example' }, { email: 'dave@corp.example' }, { email: 'erin@other.example' });
    const r = await rpc().search(await call({ q: 'CORP.EX' }));
    expect(r.ok && r.users.map((u) => u.email).sort()).toEqual(['carol@corp.example', 'dave@corp.example']);
    expect(await rpc().search(await call({ q: 'co' }))).toMatchObject({ ok: false, code: 'bad_request' });
    expect((await auditRows()).length).toBe(1);
  });

  it('filters: provider, sub, app, unverified only; combined with an address', async () => {
    await seed(
      { provider: 'email', sub: 'e1.f1', email: 'f1@x.example', apps: [{ appId: 'app_one', scopeId: 's1' }] },
      { provider: 'google', sub: '2001', email: 'f2@x.example', apps: [{ appId: 'app_one', scopeId: 's1' }, { appId: 'app_two', scopeId: 's2' }] },
      { provider: 'google', sub: '2002', email: 'f3@x.example', verified: false },
    );
    const subs = async (extra: Record<string, unknown>) => {
      const r = await rpc().search(await call(extra));
      if (!r.ok) throw new Error(r.code);
      return r.users.map((u) => u.sub).sort();
    };
    expect(await subs({ provider: 'google' })).toEqual(['2001', '2002']);
    expect(await subs({ sub: '2001', ticket: 'T-1' })).toEqual(['2001']);
    expect(await subs({ appId: 'app_one' })).toEqual(['2001', 'e1.f1']);
    expect(await subs({ appId: 'app_two' })).toEqual(['2001']);
    expect(await subs({ unverifiedOnly: true })).toEqual(['2002']);
    expect(await subs({ q: 'x.example', provider: 'email' })).toEqual(['e1.f1']);
    const r = await rpc().search(await call({ sub: '2001', ticket: 'T-1' }));
    expect(r.ok && r.users[0]!.appCount).toBe(2);
  });

  it('a search naming one identity (a sub, a full address) without a ticket is refused before the token or a row is read (D410)', async () => {
    await seed({ provider: 'google', sub: '2101', email: 'g1@x.example' });
    for (const extra of [{ sub: '2101' }, { sub: '2101', provider: 'google' }, { q: 'g1@x.example' }, { q: 'x.example', sub: '2101' }]) {
      const r = await rpc().search(await call(extra));
      expect(r, JSON.stringify(extra)).toEqual({ ok: false, code: 'bad_request', error: 'A support reference (ticket) is required to search by sub or by a full address' });
    }
    expect(await auditRows()).toEqual([]);
    // Browsing stays ticketless; with the ticket the named search reads and records it.
    expect(await rpc().search(await call({ q: 'x.example' }))).toMatchObject({ ok: true, users: [{ sub: '2101' }] });
    expect(await rpc().search(await call({ sub: '2101', ticket: 'ZD-21' }))).toMatchObject({ ok: true, users: [{ sub: '2101', email: 'g1@x.example' }] });
    expect((await auditRows()).map((a) => (a as { ticket: string | null }).ticket)).toEqual([null, 'ZD-21']);
  });

  it('pages newest first by last seen, without repeats or gaps, the cursor holding no address', async () => {
    const now = Date.now();
    await seed(...Array.from({ length: 7 }, (_, k) => ({ email: `p${k}@page.example`, seen: now - k * 1000 })), { email: 'tie-a@page.example', seen: now - 3000 }, { email: 'tie-b@page.example', seen: now - 3000 });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const r = await rpc().search(await call({ q: 'page.example', limit: 3, ...(cursor ? { cursor } : {}) }));
      if (!r.ok) throw new Error(r.code);
      seen.push(...r.users.map((u) => u.email));
      if (r.next) expect(r.next).not.toMatch(/@/u);
      // A login writing a newer row mid-walk doesn't shift the pages (it sorts before the cursor).
      if (pages === 0) await seed({ email: 'new@page.example', seen: now + 5000 });
      cursor = r.next;
      if (!cursor) break;
    }
    expect(seen).not.toContain('new@page.example');
    expect(seen).toHaveLength(9);
    expect(new Set(seen).size).toBe(9);
    expect(seen.slice(0, 3)).toEqual(['p0@page.example', 'p1@page.example', 'p2@page.example']);
    // A list without an address term walks the same way (no claim ordering).
    const all = await rpc().search(await call({ limit: 100 }));
    expect(all.ok && all.users.length).toBe(10);
  });

  it('every search writes one audit row first: the filters, the term as a 12-character keyed hash, the row count; never the address', async () => {
    await seed({ email: 'secret.person@private.example', apps: [{ appId: 'app_x', scopeId: 's9' }] }, { email: 'secret.other@private.example' });
    await rpc().search(await call({ q: 'Secret.Person@Private.example', ticket: 'SUP-42' }));
    await rpc().search(await call({ q: 'secret', provider: 'email', appId: 'app_x', unverifiedOnly: false, limit: 5 }));
    const rows = await auditRows();
    expect(rows.map((r) => [r.staff, r.action, r.ticket])).toEqual([
      [STAFF, 'user_search', 'SUP-42'],
      [STAFF, 'user_search', null],
    ]);
    const d0 = JSON.parse(rows[0]!.detail!) as { q: { match: string; hash: string }; rows: number; filters: unknown; page: string };
    const d1 = JSON.parse(rows[1]!.detail!) as { q: { match: string; hash: string }; rows: number; filters: unknown };
    expect(d0).toMatchObject({ q: { match: 'exact' }, rows: 1, filters: {}, page: 'first' });
    expect(d1).toMatchObject({ q: { match: 'substring' }, rows: 1, filters: { provider: 'email', appId: 'app_x' } });
    expect(d0.q.hash).toMatch(/^[A-Za-z0-9_-]{12}$/u);
    for (const r of rows) expect(r.detail!.toLowerCase()).not.toMatch(/secret|private|person|@/u);
    // The exact term's hash is its mailbox's, the form unlock subjects take; a +tag doesn't change it.
    expect(d0.q.hash).toBe(await termHash(env.EMAIL_RL_KEY, 'secret.person+news@private.example'));
    expect(d1.q.hash).not.toBe(d0.q.hash);
  });

  it('no log line of a search or a view carries the address, the sub, the ticket, the staff email or the JWT', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    await seed({ provider: 'google', sub: '55501', email: 'logged.person@private.example' });
    const jwt = await accessJwt();
    await rpc().search({ requestId: requestId(), accessJwt: jwt, q: 'logged.person@private.example', ticket: 'TCK-LOG-1' });
    await rpc().search({ requestId: requestId(), accessJwt: jwt, q: 'logged' });
    await rpc().get({ requestId: requestId(), accessJwt: jwt, provider: 'google', sub: '55501', ticket: 'TCK-LOG-2' });
    await rpc().get({ requestId: requestId(), accessJwt: jwt, provider: 'google', sub: '55501' });
    await rpc().search({ requestId: requestId(), accessJwt: await accessJwt({ email: 'intruder@hana.example' }) });
    expect(lines.length).toBeGreaterThan(3);
    for (const l of lines) expect(l).not.toMatch(/logged|private\.example|55501|TCK-LOG|hana\.example|eyJ/u);
  });

  it('a failed audit write returns no rows (one D1 batch) and gives the rows back to the read limit', async () => {
    await seed({ email: 'atomic@example.com' });
    await env.DB.prepare("CREATE TRIGGER audit_down BEFORE INSERT ON email_admin_audit BEGIN SELECT RAISE(ABORT, 'audit down'); END").run();
    try {
      const { email: staff, env: e } = newStaff();
      const r = await rpc(e).search(await call({ q: 'atomic@example.com', ticket: 'T-1' }, await accessJwt({ email: staff })));
      expect(r).toEqual({ ok: false, code: 'internal', error: 'The directory read or its audit row failed' });
      expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.none', ticket: 'T-1' }, await accessJwt({ email: staff })))).toMatchObject({ ok: false, code: 'internal' });
      // Nothing was counted against the staff member, in the window or the day.
      expect(await counts(staff)).toMatchObject({ recent: { count: 0 }, today: { count: 0 } });
    } finally {
      await env.DB.prepare('DROP TRIGGER audit_down').run();
    }
    expect(await auditRows()).toEqual([]);
  });

  it('refuses an address search when the issuer has no EMAIL_RL_KEY (the term could not be recorded)', async () => {
    expect(await rpc({ EMAIL_RL_KEY: undefined }).search(await call({ q: 'x@example.com', ticket: 'T-1' }))).toMatchObject({ ok: false, code: 'internal' });
    expect(await auditRows()).toEqual([]);
  });
});

describe('get', () => {
  it('needs a support reference; answers the row and its apps; audits {provider, sub} with the ticket', async () => {
    await seed({ provider: 'google', sub: '3001', email: 'g@example.com', verified: true, hosted: false, apps: [{ appId: 'app_a', scopeId: 's1', seen: 2000 }, { appId: 'app_b', scopeId: 's2', seen: 3000 }] });
    expect(await rpc().get(await call({ provider: 'google', sub: '3001' }))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await rpc().get(await call({ provider: 'google', sub: '3001', ticket: '' }))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await rpc().get(await call({ provider: 'google', sub: '3001', ticket: 'x'.repeat(65) }))).toMatchObject({ ok: false, code: 'bad_request' });
    const r = await rpc().get(await call({ provider: 'google', sub: '3001', ticket: 'ZD-1001' }));
    expect(r).toMatchObject({ ok: true, user: { provider: 'google', sub: '3001', email: 'g@example.com', emailVerified: true, hosted: false, unverifiedClaim: false, appCount: 2 } });
    expect(r.ok && r.apps.map((a) => a.appId)).toEqual(['app_b', 'app_a']);
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ staff: STAFF, action: 'user_view', ticket: 'ZD-1001' });
    expect(JSON.parse(rows[0]!.detail!)).toEqual({ provider: 'google', sub: '3001', found: 1 });
  });

  it('an unknown identity is not_found, still audited (found: 0), and costs no row', async () => {
    const { email: staff, env: e } = newStaff();
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.nobody', ticket: 'T-9' }, await accessJwt({ email: staff })))).toMatchObject({ ok: false, code: 'not_found' });
    expect(JSON.parse((await auditRows())[0]!.detail!)).toEqual({ provider: 'email', sub: 'e1.nobody', found: 0 });
    expect(await counts(staff)).toMatchObject({ recent: { count: 0 }, today: { count: 0 } });
  });

  it('a Support ID lookup’s email join is audited as support_lookup, naming the admin request (D399); another purpose is refused', async () => {
    await seed({ provider: 'google', sub: '3002', email: 'sl@example.com', verified: true, hosted: false });
    const c = await call({ provider: 'google', sub: '3002', ticket: 'ZD-1002', purpose: 'support_lookup' });
    expect(await rpc().get(c)).toMatchObject({ ok: true, user: { email: 'sl@example.com' } });
    expect(await rpc().get(await call({ provider: 'email', sub: 'e1.nobody', ticket: 'ZD-1002', purpose: 'support_lookup' }))).toMatchObject({ ok: false, code: 'not_found' });
    for (const purpose of ['user_search', 'unlock', '', 1]) expect(await rpc().get(await call({ provider: 'google', sub: '3002', ticket: 'T', purpose }))).toMatchObject({ ok: false, code: 'bad_request' });
    const rows = await auditRows();
    expect(rows.map((r) => [r.action, r.ticket])).toEqual([
      ['support_lookup', 'ZD-1002'],
      ['support_lookup', 'ZD-1002'],
    ]);
    expect(JSON.parse(rows[0]!.detail!)).toEqual({ provider: 'google', sub: '3002', lookup: c.requestId, found: 1 });
    expect(JSON.parse(rows[1]!.detail!)).toMatchObject({ provider: 'email', sub: 'e1.nobody', found: 0 });
    // The default stays the Users detail's.
    await rpc().get(await call({ provider: 'google', sub: '3002', ticket: 'T-3', purpose: 'user_view' }));
    expect((await auditRows()).at(-1)).toMatchObject({ action: 'user_view', ticket: 'T-3' });
  });

  it('lists at most DIRECTORY_APPS_MAX apps, flagged when cut', async () => {
    await seed({ provider: 'email', sub: 'e1.many', email: 'many@example.com', apps: Array.from({ length: DIRECTORY_APPS_MAX + 2 }, (_, k) => ({ appId: `app_${k}`, scopeId: 's1', seen: 1000 + k })) });
    const r = await rpc().get(await call({ provider: 'email', sub: 'e1.many', ticket: 'T-2' }));
    expect(r.ok && r.apps.length).toBe(DIRECTORY_APPS_MAX);
    expect(r.ok && r.appsTruncated).toBe(true);
  });
});

describe('the read limit (D951: 300 records in any 5 minutes per staff email, refused past it)', () => {
  it('the Tech Lead’s numbers, the same in every env', () => {
    expect(DIRECTORY_READ_POLICY).toEqual({ limit: 300, windowMs: 5 * MIN, alertAfter: 2000, alertRetryMs: 10 * MIN });
    expect(Object.isFrozen(DIRECTORY_READ_POLICY)).toBe(true);
  });

  it('exactly at the limit passes, one over is refused with when to try again; a page past what is left is cut to it', async () => {
    const lim = limiter('edge@hana.example');
    const t = Date.UTC(2026, 11, 2, 10, 0, 0);
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 299, t)).toEqual({ ok: true, granted: 299, at: t });
    // 25 asked, 1 left: the grant is cut to it (the read's audit says budgetCut).
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t + 1000)).toEqual({ ok: true, granted: 1, at: t + 1000 });
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 1000)).recent).toEqual({ count: LIMIT, limit: LIMIT, windowMs: WINDOW, retryAfterMs: WINDOW - 1000 });
    // One over: refused until the oldest reads leave the window (the 299 at t), exactly 5 minutes after them.
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 2000)).toEqual({ ok: false, limit: LIMIT, windowMs: WINDOW, retryAfterMs: WINDOW - 2000 });
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + WINDOW - 1)).toEqual({ ok: false, limit: LIMIT, windowMs: WINDOW, retryAfterMs: 1 });
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t + WINDOW)).toEqual({ ok: true, granted: 25, at: t + WINDOW });
    // Refusals cost nothing: the day holds the rows granted only.
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + WINDOW)).today.count).toBe(325);
  });

  it('the window slides: reads leave it 5 minutes after they happened, oldest first, never all at once', async () => {
    const lim = limiter('slide@hana.example');
    const t = Date.UTC(2026, 11, 2, 11, 0, 0);
    for (const k of [0, 1, 2]) expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 100, t + k * 2 * MIN)).toMatchObject({ ok: true, granted: 100 });
    // Full at t+4m: the first 100 leave at t+5m.
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 4 * MIN + 30_000)).toMatchObject({ ok: false, retryAfterMs: 30_000 });
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 100, t + 5 * MIN)).toMatchObject({ ok: true, granted: 100 });
    // Full again: the next to leave are the reads of t+2m, at t+7m.
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 5 * MIN)).toMatchObject({ ok: false, retryAfterMs: 2 * MIN });
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 6 * MIN)).recent).toMatchObject({ count: LIMIT, retryAfterMs: MIN });
    // At t+7m 100 have left; at t+11m all have.
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 7 * MIN)).recent).toMatchObject({ count: 200, retryAfterMs: null });
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 10 * MIN)).recent.count).toBe(0);
    // Out-of-order instants (two isolates' clocks) are kept in order: the older leaves first.
    const o = limiter('order@hana.example');
    await o.takeDirectoryRows(DIRECTORY_READ_POLICY, 200, t + 1000);
    await o.takeDirectoryRows(DIRECTORY_READ_POLICY, 100, t);
    expect(await o.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 2000)).toMatchObject({ ok: false, retryAfterMs: WINDOW - 2000 });
  });

  it('settling counts only what the read returned: the rest goes back to the window and the day', async () => {
    const lim = limiter('settle@hana.example');
    const t = Date.UTC(2026, 11, 2, 12, 0, 0);
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t);
    if (!g.ok) throw new Error('refused');
    expect(await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, 3, t + 10)).toEqual({ alert: null });
    expect(await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 10)).toMatchObject({ recent: { count: 3 }, today: { count: 3 } });
    // Two grants at one instant share an entry: each gives back its own unused rows.
    const a = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 10, t + 20);
    const b = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 10, t + 20);
    if (!a.ok || !b.ok) throw new Error('refused');
    await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, a, 0, t + 30);
    await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, b, 4, t + 30);
    expect(await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 30)).toMatchObject({ recent: { count: 7 }, today: { count: 7 } });
    // A returned count past the grant (or not a whole number) gives back nothing, never below zero.
    const c = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 5, t + 40);
    if (!c.ok) throw new Error('refused');
    await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, c, 9, t + 50);
    await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, c, Number.NaN, t + 50);
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 50)).recent.count).toBe(7);
  });

  it('two tabs at once can’t pass the limit by racing: concurrent takes are granted 300 in all, exactly', async () => {
    const lim = limiter('race@hana.example');
    const t = Date.UTC(2026, 11, 2, 13, 0, 0);
    const all = await Promise.all(Array.from({ length: 20 }, () => lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t)));
    expect(all.reduce((n, g) => n + (g.ok ? g.granted : 0), 0)).toBe(LIMIT);
    expect(all.filter((g) => !g.ok)).toHaveLength(8);
  });

  it('through the RPC: parallel searches return at most 300 rows in all; the refusals write no audit row and cost nothing', async () => {
    const now = Date.now();
    await seed(...Array.from({ length: 100 }, (_, k) => ({ email: `r${k}@race.example`, seen: now - k })));
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    const answers = await Promise.all(Array.from({ length: 6 }, async () => rpc(e).search(await call({ limit: 100 }, as))));
    const returned = answers.reduce((n, r) => n + (r.ok ? r.users.length : 0), 0);
    expect(returned).toBe(LIMIT);
    const refused = answers.filter((r) => !r.ok);
    expect(refused.length).toBeGreaterThan(0);
    for (const r of refused) {
      expect(r).toMatchObject({ ok: false, code: 'rate_limited', rate: { limit: LIMIT, windowMs: WINDOW } });
      if (!r.ok) {
        expect(r.rate!.retryAfterMs).toBeGreaterThan(0);
        expect(r.rate!.retryAfterMs).toBeLessThanOrEqual(WINDOW);
        // An admin Worker from before D951 shows the issuer's own words.
        expect(r.error).toMatch(/^Read limit reached: 300 user records in 5 minutes\. Try again in [1-5] min\.$/u);
      }
    }
    // One audit row per read that returned rows; none for a refusal.
    expect((await auditRows()).length).toBe(answers.length - refused.length);
    expect(await counts(staff)).toMatchObject({ recent: { count: LIMIT }, today: { count: LIMIT } });
    // A single lookup is refused too, until the window frees; another staff member has a limit of their own.
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.x', ticket: 'T-1' }, as))).toMatchObject({ ok: false, code: 'rate_limited' });
    const other = newStaff();
    expect(await rpc(other.env).search(await call({ limit: 100 }, await accessJwt({ email: other.email })))).toMatchObject({ ok: true });
  });

  it('counts only rows returned: an empty answer, a not-found lookup and a failed read cost nothing; a short page costs its rows', async () => {
    const now = Date.now();
    await seed(...Array.from({ length: 7 }, (_, k) => ({ email: `s${k}@short.example`, seen: now - k })));
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    expect(await rpc(e).search(await call({ q: 'nobody-here' }, as))).toMatchObject({ ok: true, users: [] });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.nobody', ticket: 'T-1' }, as))).toMatchObject({ ok: false, code: 'not_found' });
    expect(await counts(staff)).toMatchObject({ recent: { count: 0 }, today: { count: 0 } });
    const r = await rpc(e).search(await call({ q: 'short.example', limit: 25 }, as));
    expect(r.ok && r.users.length).toBe(7);
    expect(await counts(staff)).toMatchObject({ recent: { count: 7 }, today: { count: 7 } });
  });

  it('a limiter that doesn’t answer fails closed (as before D951): the call throws, nothing is read or audited', async () => {
    await seed({ email: 'closed@example.com' });
    const down = { idFromName: (n: string) => env.RATE_LIMITER.idFromName(n), get: () => ({ takeDirectoryRows: () => Promise.reject(new Error('limiter down')) }) } as unknown as typeof env.RATE_LIMITER;
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    await expect(rpc({ RATE_LIMITER: down }).search(await call({ limit: 5 }))).rejects.toThrow(/limiter down/u);
    await expect(rpc({ RATE_LIMITER: down }).get(await call({ provider: 'email', sub: 'e1.x', ticket: 'T-1' }))).rejects.toThrow(/limiter down/u);
    expect(await auditRows()).toEqual([]);
    expect(lines.some((l) => l.includes('directory_unavailable') && l.includes('rate_limiter'))).toBe(true);
    // A settle that fails after the read leaves the rows counted and the answer whole.
    const flaky = {
      idFromName: (n: string) => env.RATE_LIMITER.idFromName(n),
      get: (id: DurableObjectId) => {
        const real = env.RATE_LIMITER.get(id);
        return { takeDirectoryRows: (...a: Parameters<typeof real.takeDirectoryRows>) => real.takeDirectoryRows(...a), settleDirectoryRows: () => Promise.reject(new Error('settle down')) };
      },
    } as unknown as typeof env.RATE_LIMITER;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { email: staff, env: e } = newStaff();
    const r = await rpc({ RATE_LIMITER: flaky, ...e }).search(await call({ limit: 5 }, await accessJwt({ email: staff })));
    expect(r.ok && r.users.length).toBe(1);
    expect((await counts(staff)).recent.count).toBe(5);
  });

  it('a staff member removed is refused before anything is counted; re-added, the same counts stand (no reset)', async () => {
    await seed(...Array.from({ length: 100 }, (_, k) => ({ email: `m${k}@moved.example`, seen: Date.now() - k })));
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    for (let k = 0; k < 3; k++) expect(await rpc(e).search(await call({ limit: 100 }, as))).toMatchObject({ ok: true });
    const removed = { ADMIN_STAFF_EMAILS: JSON.stringify([STAFF]) };
    expect(await rpc(removed).search(await call({ limit: 100 }, as))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await rpc(removed).get(await call({ provider: 'email', sub: 'e1.x', ticket: 'T-1' }, as))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await rpc(removed).readCount(await call({}, as))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await counts(staff)).toMatchObject({ recent: { count: LIMIT }, today: { count: LIMIT } });
    // Re-added: removal didn't reset the window.
    expect(await rpc(e).search(await call({ limit: 1 }, as))).toMatchObject({ ok: false, code: 'rate_limited' });
    expect(await rpc(e).readCount(await call({}, as))).toMatchObject({ ok: true, recent: { count: LIMIT }, today: { count: LIMIT } });
  });

  it('the limiter object is named by a hash of the staff email, never the address', () => {
    const name = limiterObjectName('local-test', 'Someone@hana.example');
    expect(name).toMatch(/^local-test:staff-dir:[0-9a-f]{64}$/u);
    expect(name).not.toMatch(/someone|hana/iu);
  });

  it('the sweep keeps the window a day past its newest read and deletes the ended days; a rollback’s keys stay readable', async () => {
    const lim = limiter('sweep@hana.example');
    const now = Date.now();
    await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 3, now - 2 * DAY);
    await runInDurableObject(lim, async (o, state) => {
      expect([...state.storage.kv.list()].map(([k]) => k.split('@')[0]).sort()).toEqual(['directory:recent', 'directory:rows:1d']);
      await o.alarm();
      expect([...state.storage.kv.list()]).toEqual([]);
    });
    await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 3, now);
    await runInDurableObject(lim, async (o, state) => {
      await o.alarm();
      expect([...state.storage.kv.list()].map(([k]) => k.split('@')[0]).sort()).toEqual(['directory:recent', 'directory:rows:1d']);
      expect(await state.storage.getAlarm()).not.toBeNull();
    });
  });
});

describe('the daily alert (D951: past 2 000 records in a UTC day the security contact is emailed, reads go on)', () => {
  /** Reads `n` rows at `t` (a grant settled in full). */
  const read = async (lim: ReturnType<typeof limiter>, n: number, t: number) => {
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, n, t);
    if (!g.ok) throw new Error(`refused at ${t}`);
    return lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, n, t);
  };

  it('fires once on the read that passes 2 000, never refuses, and fires again the next UTC day', async () => {
    const lim = limiter('daily@hana.example');
    const day = Date.UTC(2026, 11, 2);
    // 2 000 exactly, 300 per 5 minutes: no alert.
    let t = day + HOUR;
    for (let k = 0; k < 6; k++, t += WINDOW) expect(await read(lim, 300, t)).toEqual({ alert: null });
    expect(await read(lim, 200, t)).toEqual({ alert: null });
    t += WINDOW;
    // The 2 001st record: the alert, with the day and the count.
    expect(await read(lim, 1, t)).toEqual({ alert: { day: '2026-12-02', count: 2001, alertAfter: ALERT_AFTER } });
    expect(await lim.directoryReadCount(DIRECTORY_READ_POLICY, t)).toMatchObject({ today: { day: '2026-12-02', count: 2001, alertAfter: ALERT_AFTER, alerted: false } });
    await lim.directoryAlertSent(day, t + 1);
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 1)).today.alerted).toBe(true);
    // Reads go on; no second alert that day, even after the retry time.
    for (let k = 0; k < 4; k++) expect(await read(lim, 300, t + (k + 1) * WINDOW)).toEqual({ alert: null });
    expect(await read(lim, 1, t + 2 * HOUR)).toEqual({ alert: null });
    // The next UTC day starts at zero and alerts again past 2 000.
    const next = day + DAY;
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, next)).today).toEqual({ day: '2026-12-03', count: 0, alertAfter: ALERT_AFTER, alerted: false });
    t = next + HOUR;
    for (let k = 0; k < 6; k++, t += WINDOW) await read(lim, 300, t);
    expect(await read(lim, 201, t)).toEqual({ alert: { day: '2026-12-03', count: 2001, alertAfter: ALERT_AFTER } });
  });

  it('an alert not confirmed sent is handed out again after 10 minutes, to one read only; concurrent reads get it once', async () => {
    const lim = limiter('retry@hana.example');
    const day = Date.UTC(2026, 11, 2);
    let t = day + HOUR;
    for (let k = 0; k < 7; k++, t += WINDOW) await read(lim, 300, t);
    // 2 100 read, the alert went to the 7th read.
    const settles = await Promise.all(Array.from({ length: 5 }, () => read(lim, 1, t)));
    expect(settles.filter((s) => s.alert)).toHaveLength(0);
    expect(await read(lim, 1, t + DIRECTORY_ALERT_RETRY_MS - WINDOW - 1)).toEqual({ alert: null });
    const again = await Promise.all(Array.from({ length: 5 }, () => read(lim, 1, t + DIRECTORY_ALERT_RETRY_MS)));
    expect(again.filter((s) => s.alert)).toHaveLength(1);
  });

  it('counts only rows returned: a grant that takes the day past 2 000 but returns nothing doesn’t alert', async () => {
    const lim = limiter('returned@hana.example');
    const day = Date.UTC(2026, 11, 2);
    let t = day + HOUR;
    for (let k = 0; k < 6; k++, t += WINDOW) await read(lim, 300, t);
    await read(lim, 200, t);
    t += WINDOW;
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t);
    if (!g.ok) throw new Error('refused');
    expect(await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, 0, t)).toEqual({ alert: null });
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t)).today.count).toBe(ALERT_AFTER);
  });

  it('UTC midnight: the day restarts at zero, the 5-minute window doesn’t; a read settled after midnight counts on its own day', async () => {
    const lim = limiter('midnight@hana.example');
    const midnight = Date.UTC(2026, 11, 3);
    let t = midnight - DAY + HOUR;
    for (let k = 0; k < 6; k++, t += WINDOW) await read(lim, 300, t);
    await read(lim, 200, t);
    // 250 a second before midnight: the old day passes 2 000 (taken before midnight, settled after: still that day's).
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 250, midnight - 1000);
    if (!g.ok) throw new Error('refused');
    expect(await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, 250, midnight + 1000)).toEqual({ alert: { day: '2026-12-02', count: 2250, alertAfter: ALERT_AFTER } });
    // After midnight: the window still holds the 250, so 50 are left; the new day counts only its own.
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 100, midnight + 2000)).toMatchObject({ ok: true, granted: 50 });
    expect(await lim.directoryReadCount(DIRECTORY_READ_POLICY, midnight + 2000)).toMatchObject({ recent: { count: LIMIT }, today: { day: '2026-12-03', count: 50, alerted: false } });
  });

  it('through the RPC: the read that passes 2 000 answers dailyAlert; dailyAlertSent stops it for the day', async () => {
    const { email: staff, env: e } = newStaff();
    const day = Math.floor(Date.now() / DAY) * DAY;
    // The day so far: 2 000 read (straight into the object, at the day's start).
    const lim = limiter(staff);
    for (let k = 0; k < 7; k++) {
      const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, k < 6 ? 300 : 200, day + k * WINDOW);
      if (!g.ok) throw new Error('refused');
      await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, g.granted, day + k * WINDOW);
    }
    clockAt(day + 7 * WINDOW + 1000);
    await seed({ email: 'over@alert.example' }, { email: 'over2@alert.example' });
    const as = await accessJwt({ email: staff });
    const r = await rpc(e).search(await call({ q: 'alert.example' }, as));
    const today = new Date(day).toISOString().slice(0, 10);
    expect(r).toMatchObject({ ok: true, dailyAlert: { day: today, count: 2002, alertAfter: ALERT_AFTER } });
    // Not confirmed yet: no second one within the retry time.
    expect(await rpc(e).search(await call({ q: 'alert.example' }, as))).not.toHaveProperty('dailyAlert');
    expect(await rpc(e).dailyAlertSent(await call({ day: today }, as))).toEqual({ ok: true });
    clockAt(day + 7 * WINDOW + 1000 + DIRECTORY_ALERT_RETRY_MS + 1);
    const later = await rpc(e).search(await call({ q: 'alert.example' }, await accessJwt({ email: staff })));
    expect(later.ok && later.users.length).toBe(2);
    expect(later).not.toHaveProperty('dailyAlert');
    expect((await rpc(e).readCount(await call({}, await accessJwt({ email: staff })))).ok).toBe(true);
    expect(await counts(staff)).toMatchObject({ today: { count: 2006, alerted: true } });
    // The confirmation is checked like every call; it touches only the caller's own object.
    expect(await rpc(e).dailyAlertSent(await call({ day: '2026-13-45' }, as))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await rpc(e).dailyAlertSent(await call({ day: today, staff: 'x@hana.example' }, as))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await rpc(e).dailyAlertSent(await call({ day: today }, await accessJwt({ email: 'intruder@hana.example' })))).toMatchObject({ ok: false, code: 'not_staff' });
  });
});

describe('readCount (the admin console’s Your account page, D951)', () => {
  it('answers the caller’s own counts only, costs nothing and writes no audit row', async () => {
    await seed({ email: 'c1@count.example' }, { email: 'c2@count.example' });
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    await rpc(e).search(await call({ q: 'count.example' }, as));
    const before = (await auditRows()).length;
    const mine = await rpc(e).readCount(await call({}, as));
    expect(mine).toMatchObject({ ok: true, recent: { count: 2, limit: LIMIT, windowMs: WINDOW, retryAfterMs: null }, today: { count: 2, alertAfter: ALERT_AFTER, alerted: false } });
    // Reading it again costs nothing.
    expect((await rpc(e).readCount(await call({}, as))).ok && (await counts(staff)).recent.count).toBe(2);
    expect((await auditRows()).length).toBe(before);
    // Another staff member sees their own counts; no parameter names anyone else.
    const other = newStaff();
    expect(await rpc(other.env).readCount(await call({}, await accessJwt({ email: other.email })))).toMatchObject({ ok: true, recent: { count: 0 }, today: { count: 0 } });
    expect(await rpc(e).readCount(await call({ staff: STAFF }, as))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await rpc(e).readCount(await call({}, await accessJwt({ email: 'intruder@hana.example' })))).toMatchObject({ ok: false, code: 'not_staff' });
  });

  it('when blocked, says when a read fits again', async () => {
    const t = Date.now();
    const { email: staff, env: e } = newStaff();
    await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, LIMIT, t - MIN);
    const r = await rpc(e).readCount(await call({}, await accessJwt({ email: staff })));
    expect(r.ok && r.recent.count).toBe(LIMIT);
    expect(r.ok && r.recent.retryAfterMs).toBeGreaterThan(3 * MIN);
    expect(r.ok && r.recent.retryAfterMs).toBeLessThanOrEqual(4 * MIN);
  });
});

describe('auditSince', () => {
  it('walks the issuer’s staff audit after an id or before one, by staff and action; no row of its own', async () => {
    await env.DB.prepare("INSERT INTO email_admin_audit (at_ms, staff, action, ticket, subject) VALUES (1, 'staff@hana.example', 'unlock', 'T-1', 'abcdefabcdef')").run();
    await seed({ email: 'w@example.com' });
    await rpc().search(await call({ q: 'w@example.com', ticket: 'T-2' }));
    await rpc().search(await call({}, await accessJwt({ email: 'other-staff@hana.example' })));
    const after = await rpc().auditSince(await call({ id: 0, limit: 10 }));
    if (!after.ok) throw new Error(after.code);
    expect(after.rows.map((r) => r.action)).toEqual(['unlock', 'user_search', 'user_search']);
    expect(after.rows[0]).toMatchObject({ staff: STAFF, ticket: 'T-1', subject: 'abcdefabcdef', detail: null });
    expect(after.rows[1]!.detail).toMatchObject({ q: { match: 'exact' }, rows: 1 });
    const newest = await rpc().auditSince(await call({ before: Number.MAX_SAFE_INTEGER, limit: 2 }));
    expect(newest.ok && newest.rows.map((r) => r.staff)).toEqual(['other-staff@hana.example', STAFF]);
    const byStaff = await rpc().auditSince(await call({ id: 0, limit: 10, staff: 'other-staff@hana.example' }));
    expect(byStaff.ok && byStaff.rows.length).toBe(1);
    const byAction = await rpc().auditSince(await call({ id: 0, limit: 10, action: 'unlock' }));
    expect(byAction.ok && byAction.rows.length).toBe(1);
    expect(await rpc().auditSince(await call({ id: 0, before: 9, limit: 10 }))).toMatchObject({ ok: false, code: 'bad_request' });
    expect((await auditRows()).length).toBe(3);
  });
});

describe('health (the admin console’s System status page, D425)', () => {
  it('answers the build and a timed D1 probe after the staff check, with no audit row written', async () => {
    const before = (await auditRows()).length;
    const r = await rpc({ HANA_BUILD: '0485faa1c2d3' }).health(await call());
    expect(r).toMatchObject({ ok: true, build: '0485faa1c2d3', db: { ok: true } });
    if (r.ok) expect(r.db.latencyMs).toBeGreaterThanOrEqual(0);
    expect((await auditRows()).length).toBe(before);
    // Unstamped or malformed: null, never the raw var.
    expect(await rpc({ HANA_BUILD: 'x<y' }).health(await call())).toMatchObject({ ok: true, build: null });
  });

  it('refuses a call without a staff identity before reading anything', async () => {
    expect(await rpc().health(await call({}, await accessJwt({ email: 'intruder@hana.example' })))).toMatchObject({ ok: false, code: 'not_staff' });
    expect(await rpc().health(await call({}, await accessJwt({ aud: ['ef'.repeat(32)] })))).toMatchObject({ ok: false, code: 'unauthenticated' });
    expect(await rpc().health({ requestId: requestId() })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await rpc().health({ ...(await call()), extra: 1 })).toMatchObject({ ok: false, code: 'bad_request' });
  });

  it('a failed D1 is db.ok false, not a thrown call', async () => {
    const broken = { prepare: () => ({ first: () => Promise.reject(new Error('D1 down')) }) } as unknown as D1Database;
    expect(await rpc({ DB: broken }).health(await call())).toMatchObject({ ok: true, db: { ok: false } });
  });
});
