// DirectoryRpc (src/directory-rpc.ts, D275 as confirmed 2026-11-05; spec "Users and Support ID"): the staff check on
// every call (the admin application's Access JWT, verified by the issuer itself), the audit row in the same batch as
// the read (a failed audit write returns nothing), the ticket rule (required to open one identity, optional to search),
// the searches and their order (verified rows first on an address search), the keyed hash in place of the address,
// and the per-staff read limit and daily alert (D951). The entrypoint runs on the Worker's real D1 and RateLimiter objects; only the Access
// certs fetch is stubbed.
import { createExecutionContext, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { DIRECTORY_CALL_LIMIT, DIRECTORY_WIDE_SEARCH_LIMIT, DIRECTORY_DAILY_ALERT_AFTER, DIRECTORY_READ_LIMIT, DIRECTORY_READ_WINDOW_MS, UNVERIFIED_CLAIM_WARNING } from '@hana-id/console-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_APPS_MAX, DirectoryRpc, limiterObjectName, resetDirectoryAccess, termHash, USER_EMAILS_INDEX } from '../src/directory-rpc.ts';
import { directoryAlertMail } from '../src/directory-alert.ts';
import { DIRECTORY_ALERT_DELIVERY, DIRECTORY_READ_POLICY } from '../src/limits.ts';
import { type DirAlertState, type DirectoryAlertOutlet, RateLimiter } from '../src/rate-limiter.ts';
import type { EmailSender, MailMessage } from '../src/sender.ts';
import { AHEAD } from './helpers.ts';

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
const CALLS = DIRECTORY_CALL_LIMIT;
const WIDE = DIRECTORY_WIDE_SEARCH_LIMIT;
// The read-limit tests run the limiter at simulated times (the tests' env honours a caller's time,
// `LIMITER_TRUST_CALLER_CLOCK`) from helpers.ts AHEAD, a UTC midnight a year ahead of the real clock. Never a fixed date:
// a read sets its object's alarm a day after the read's simulated time, the runtime rings at once an alarm whose time the
// real clock has passed, and the alarm sweeps the stored day by the real clock (two days after it, everything goes).
// Fixed 2026-12-02 times lost their counts that way on 2026-12-04; ahead of the real clock, the alarm never rings during
// a run.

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
// Each test starts with STAFF's limiter empty (its object outlives a test, and its wide-search limit, 5 in 5 minutes,
// would otherwise carry one test's searches into the next): the limits themselves are tested on their own objects.
beforeEach(async () => {
  await runInDurableObject(limiter(STAFF), async (_o, state) => {
    for (const [k] of state.storage.kv.list()) state.storage.kv.delete(k);
    await state.storage.deleteAlarm();
  });
});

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
/**
 * Counts an object's storage writes (KV puts and deletes, alarm sets) from now on, across RPC calls (the instance
 * stays): what the Workers Free plan bills as Durable Object rows written. `stop` puts the storage back.
 */
async function countWrites(stub: DurableObjectStub<RateLimiter>) {
  const n = { puts: 0, deletes: 0, alarms: 0 };
  await runInDurableObject(stub, (_o, state) => {
    const kv = state.storage.kv;
    const setAlarm = state.storage.setAlarm.bind(state.storage);
    const counted = { get: kv.get.bind(kv), list: kv.list.bind(kv), put: (k: string, v: unknown) => (n.puts++, kv.put(k, v)), delete: (k: string) => (n.deletes++, kv.delete(k)) };
    Object.defineProperty(state.storage, 'kv', { value: counted, configurable: true });
    Object.defineProperty(state.storage, 'setAlarm', { value: (t: number) => (n.alarms++, setAlarm(t)), configurable: true });
  });
  return {
    take: () => {
      const v = { ...n };
      n.puts = n.deletes = n.alarms = 0;
      return v;
    },
    stop: () =>
      runInDurableObject(stub, (_o, state) => {
        delete (state.storage as unknown as Record<string, unknown>).kv;
        delete (state.storage as unknown as Record<string, unknown>).setAlarm;
      }),
  };
}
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
    // Each by a staff member of its own: all seven are wide searches (D951, option a: 5 in 5 minutes), and the filters,
    // not that limit, are what this test is about.
    const byOwn = async (extra: Record<string, unknown>) => {
      const { email, env: e } = newStaff();
      return rpc(e).search(await call(extra, await accessJwt({ email })));
    };
    const subs = async (extra: Record<string, unknown>) => {
      const r = await byOwn(extra);
      if (!r.ok) throw new Error(r.code);
      return r.users.map((u) => u.sub).sort();
    };
    expect(await subs({ provider: 'google' })).toEqual(['2001', '2002']);
    expect(await subs({ sub: '2001', ticket: 'T-1' })).toEqual(['2001']);
    expect(await subs({ appId: 'app_one' })).toEqual(['2001', 'e1.f1']);
    expect(await subs({ appId: 'app_two' })).toEqual(['2001']);
    expect(await subs({ unverifiedOnly: true })).toEqual(['2002']);
    expect(await subs({ q: 'x.example', provider: 'email' })).toEqual(['e1.f1']);
    const r = await byOwn({ sub: '2001', ticket: 'T-1' });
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
    expect(DIRECTORY_READ_POLICY).toEqual({ limit: 300, calls: 30, wide: 5, windowMs: 5 * MIN, alertAfter: 2000 });
    // The alert's delivery: tried at once, then after 1, 2, 4 … minutes, hourly, 30 tries (about a day).
    expect(DIRECTORY_ALERT_DELIVERY).toEqual({ firstRetryMs: MIN, maxRetryMs: HOUR, attempts: 30, stuckAfter: 6, checkAfterMs: MIN, keepMs: 3 * DAY });
    expect(Object.isFrozen(DIRECTORY_ALERT_DELIVERY)).toBe(true);
    expect(Object.isFrozen(DIRECTORY_READ_POLICY)).toBe(true);
  });

  it('exactly at the limit passes, one over is refused with when to try again; a page past what is left is cut to it', async () => {
    const lim = limiter('edge@hana.example');
    const t = AHEAD + 10 * HOUR;
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 299, t)).toEqual({ ok: true, granted: 299, at: t });
    // 25 asked, 1 left: the grant is cut to it (the read's audit says budgetCut).
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t + 1000)).toEqual({ ok: true, granted: 1, at: t + 1000 });
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 1000)).recent).toEqual({ count: LIMIT, limit: LIMIT, windowMs: WINDOW, retryAfterMs: WINDOW - 1000 });
    // One over: refused until the oldest reads leave the window (the 299 at t), exactly 5 minutes after them.
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 2000)).toEqual({ ok: false, kind: 'records', limit: LIMIT, windowMs: WINDOW, retryAfterMs: WINDOW - 2000 });
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + WINDOW - 1)).toEqual({ ok: false, kind: 'records', limit: LIMIT, windowMs: WINDOW, retryAfterMs: 1 });
    expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t + WINDOW)).toEqual({ ok: true, granted: 25, at: t + WINDOW });
    // Refusals cost nothing: the day holds the rows granted only.
    expect((await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + WINDOW)).today.count).toBe(325);
  });

  it('the window slides: reads leave it 5 minutes after they happened, oldest first, never all at once', async () => {
    const lim = limiter('slide@hana.example');
    const t = AHEAD + 11 * HOUR;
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
    const t = AHEAD + 12 * HOUR;
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t);
    if (!g.ok) throw new Error('refused');
    expect(await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, 3, t + 10)).toEqual({ claimed: null });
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

  it('two tabs at once can’t pass the limit by racing: concurrent takes are granted 300 in all, exactly', { retry: 0 }, async () => {
    const lim = limiter('race@hana.example');
    const t = AHEAD + 13 * HOUR;
    const all = await Promise.all(Array.from({ length: 20 }, () => lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t)));
    expect(all.reduce((n, g) => n + (g.ok ? g.granted : 0), 0)).toBe(LIMIT);
    expect(all.filter((g) => !g.ok)).toHaveLength(8);
  });

  it('through the RPC: parallel searches return at most 300 rows in all; the refusals write no audit row and cost nothing', { retry: 0 }, async () => {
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
      expect(r).toMatchObject({ ok: false, code: 'rate_limited', rate: { kind: 'records', limit: LIMIT, windowMs: WINDOW } });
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

  it('counts only rows returned: an empty answer, a not-found lookup and a failed read cost no records (each is still a call); a short page costs its rows', async () => {
    const now = Date.now();
    await seed(...Array.from({ length: 7 }, (_, k) => ({ email: `s${k}@short.example`, seen: now - k })));
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    expect(await rpc(e).search(await call({ q: 'nobody-here' }, as))).toMatchObject({ ok: true, users: [] });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.nobody', ticket: 'T-1' }, as))).toMatchObject({ ok: false, code: 'not_found' });
    expect(await counts(staff)).toMatchObject({ recent: { count: 0 }, calls: { count: 2 }, today: { count: 0 } });
    const r = await rpc(e).search(await call({ q: 'short.example', limit: 25 }, as));
    expect(r.ok && r.users.length).toBe(7);
    expect(await counts(staff)).toMatchObject({ recent: { count: 7 }, calls: { count: 3 }, today: { count: 7 } });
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

  it('the sweep keeps the state until two days after its UTC day, then the object holds nothing; a deploy keeps the day’s count of the key before D951', async () => {
    const lim = limiter(`sweep-${crypto.randomUUID().slice(0, 8)}@hana.example`);
    const now = Date.now();
    await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 3, now - 3 * DAY);
    await runInDurableObject(lim, async (o, state) => {
      expect([...state.storage.kv.list()].map(([k]) => k)).toEqual(['directory:state']);
      await o.alarm();
      expect([...state.storage.kv.list()]).toEqual([]);
    });
    await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 3, now);
    await runInDurableObject(lim, async (o, state) => {
      await o.alarm();
      expect([...state.storage.kv.list()].map(([k]) => k)).toEqual(['directory:state']);
      expect(await state.storage.getAlarm()).not.toBeNull();
    });
    // An object an issuer before D951 counted today (`directory:rows:1d@<day>`, D275's key): the count carries over.
    const old = limiter(`legacy-${crypto.randomUUID().slice(0, 8)}@hana.example`);
    const day = Math.floor(now / DAY) * DAY;
    await runInDurableObject(old, (_o, state) => state.storage.kv.put(`directory:rows:1d@${day}`, 1500));
    await old.takeDirectoryRows(DIRECTORY_READ_POLICY, 10, now);
    expect((await old.directoryReadCount(DIRECTORY_READ_POLICY, now)).today.count).toBe(1510);
  });
});

describe('the call limit (D951 after PR 183’s review, the Tech Lead 2026-12-02: 30 calls in any 5 minutes per staff email)', () => {
  const uniqStaff = (tag: string) => `${tag}-${crypto.randomUUID().slice(0, 8)}@hana.example`;
  /** A call as DirectoryRpc makes it: take, then settle with what the read returned. */
  const callAt = async (staff: string, want: number, returned: number, t: number) => {
    const lim = limiter(staff);
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, want, t, staff);
    if (g.ok) await lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, returned, t, staff);
    return g;
  };

  it('exactly 30 calls pass in any 5 minutes and the 31st is refused with when to try again; calls that found nothing count, and are never given back', async () => {
    const staff = uniqStaff('calls');
    const t = AHEAD + DAY + 10 * HOUR;
    for (let k = 0; k < CALLS; k++) expect(await callAt(staff, 25, 0, t + k * 1000)).toMatchObject({ ok: true });
    // Every call returned nothing: no records counted, every call counted.
    const c = await limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, t + 30_000);
    expect(c.recent).toEqual({ count: 0, limit: LIMIT, windowMs: WINDOW, retryAfterMs: null });
    expect(c.calls).toEqual({ count: CALLS, limit: CALLS, windowMs: WINDOW, retryAfterMs: WINDOW - 30_000 });
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 30_000, staff)).toEqual({ ok: false, kind: 'calls', limit: CALLS, windowMs: WINDOW, retryAfterMs: WINDOW - 30_000 });
    // The first call leaves the window 5 minutes after it: one call fits, then none until the second leaves.
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + WINDOW - 1, staff)).toMatchObject({ ok: false, kind: 'calls', retryAfterMs: 1 });
    expect(await callAt(staff, 1, 1, t + WINDOW)).toMatchObject({ ok: true });
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + WINDOW, staff)).toMatchObject({ ok: false, kind: 'calls', retryAfterMs: 1000 });
  });

  it('concurrent calls can’t pass 30 by racing: 45 at once, 30 granted', { retry: 0 }, async () => {
    const lim = limiter(uniqStaff('callrace'));
    const t = AHEAD + DAY + 11 * HOUR;
    const all = await Promise.all(Array.from({ length: 45 }, () => lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t)));
    expect(all.filter((g) => g.ok)).toHaveLength(CALLS);
    expect(all.filter((g) => !g.ok).every((g) => !g.ok && g.kind === 'calls')).toBe(true);
  });

  it('both limits full: the refusal names the one that frees up later, and its time (a call needs room in both)', async () => {
    const staff = uniqStaff('both');
    const t = AHEAD + DAY + 12 * HOUR;
    // t: a call that found nothing; t+1m: 28 more that found nothing; t+2m: a call of 299 records.
    await callAt(staff, 5, 0, t);
    for (let k = 0; k < 28; k++) await callAt(staff, 1, 0, t + MIN);
    await callAt(staff, 299, 299, t + 2 * MIN);
    const c = await limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, t + 3 * MIN);
    expect([c.recent.count, c.calls!.count]).toEqual([299, CALLS]);
    // Calls full (the call at t leaves at t+5m); records not: refused by calls.
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 3 * MIN, staff)).toEqual({ ok: false, kind: 'calls', limit: CALLS, windowMs: WINDOW, retryAfterMs: 2 * MIN });
    // At t+5m that call leaves: one more call, of the last record, fills both.
    expect(await callAt(staff, 1, 1, t + WINDOW)).toMatchObject({ ok: true, granted: 1 });
    // Calls free again at t+6m (the 28 of t+1m leave); records not before t+7m (the 299 of t+2m): records win.
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + WINDOW + 1000, staff)).toEqual({ ok: false, kind: 'records', limit: LIMIT, windowMs: WINDOW, retryAfterMs: 2 * MIN - 1000 });
    const d = await limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, t + WINDOW + 1000);
    expect([d.recent.retryAfterMs, d.calls!.retryAfterMs]).toEqual([2 * MIN - 1000, MIN - 1000]);
  });

  it('what a call writes (the Workers Free plan’s Durable Object rows): a refused call nothing; a granted one a single row and no alarm; a short page one more', async () => {
    const staff = uniqStaff('cost');
    const lim = limiter(staff);
    const t = AHEAD + DAY + 13 * HOUR;
    // The first call of an object also stores who it counts for and sets the alarm once.
    await callAt(staff, 1, 1, t);
    const w = await countWrites(lim);
    try {
      await callAt(staff, 1, 1, t + 1000);
      expect(w.take()).toEqual({ puts: 1, deletes: 0, alarms: 0 });
      await callAt(staff, 25, 3, t + 2000);
      expect(w.take()).toEqual({ puts: 2, deletes: 0, alarms: 0 });
      await callAt(staff, 25, 0, t + 3000);
      expect(w.take()).toEqual({ puts: 2, deletes: 0, alarms: 0 });
      for (let k = 4; k < CALLS + 1; k++) await callAt(staff, 1, 1, t + k * 1000);
      w.take();
      // Refused (calls full): nothing written, however often it is asked.
      for (let k = 0; k < 50; k++) expect(await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, t + 40_000 + k, staff)).toMatchObject({ ok: false, kind: 'calls' });
      expect(w.take()).toEqual({ puts: 0, deletes: 0, alarms: 0 });
      // Reading one's own counts writes nothing either.
      await lim.directoryReadCount(DIRECTORY_READ_POLICY, t + 41_000);
      expect(w.take()).toEqual({ puts: 0, deletes: 0, alarms: 0 });
    } finally {
      await w.stop();
    }
  });

  it('through the RPC: every call counts (the list on opening, a search that finds nothing, an opened user, a missing one, a Support ID lookup’s read), reading one’s own counts doesn’t; past 30 a call is refused in its own words and audits nothing', async () => {
    await seed({ provider: 'email', sub: 'e1.callsrpc', email: 'callsrpc@example.com' });
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    expect(await rpc(e).search(await call({}, as))).toMatchObject({ ok: true });
    expect(await rpc(e).search(await call({ q: 'nobody-at-all' }, as))).toMatchObject({ ok: true, users: [] });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.callsrpc', ticket: 'T-1' }, as))).toMatchObject({ ok: true });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.missing', ticket: 'T-1' }, as))).toMatchObject({ ok: false, code: 'not_found' });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.callsrpc', ticket: 'T-1', purpose: 'support_lookup' }, as))).toMatchObject({ ok: true });
    expect(await rpc(e).readCount(await call({}, as))).toMatchObject({ ok: true, calls: { count: 5, limit: CALLS } });
    expect(await rpc(e).readCount(await call({}, as))).toMatchObject({ ok: true, calls: { count: 5 } });
    const audited = (await auditRows()).length;
    // 25 more calls (on the object's own clock, as the RPC's), then the 31st through the RPC.
    for (let k = 0; k < CALLS - 5; k++) expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 1, undefined, staff)).toMatchObject({ ok: true });
    const r = await rpc(e).search(await call({}, as));
    expect(r).toMatchObject({ ok: false, code: 'rate_limited', rate: { kind: 'calls', limit: CALLS, windowMs: WINDOW } });
    if (!r.ok) expect(r.error).toMatch(/^Look-up limit reached: 30 user look-ups in 5 minutes\. Try again in [1-5] min\.$/u);
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.callsrpc', ticket: 'T-1' }, as))).toMatchObject({ ok: false, code: 'rate_limited', rate: { kind: 'calls' } });
    expect((await auditRows()).length).toBe(audited);
  });

  it('the window runs on the object’s own clock: outside the tests’ env a caller’s time is ignored, so a stale one can’t date a read in the past', async () => {
    const stale = Date.now() - WINDOW - MIN;
    const strict = limiter(uniqStaff('ownclock'));
    await runInDurableObject(strict, (o: RateLimiter) => {
      const self = o as unknown as { env: typeof env };
      self.env = { ...self.env, LIMITER_TRUST_CALLER_CLOCK: undefined };
    });
    try {
      expect(await strict.takeDirectoryRows(DIRECTORY_READ_POLICY, LIMIT, stale)).toMatchObject({ ok: true, granted: LIMIT });
      // Counted now, not 6 minutes ago: still in the window.
      expect(await strict.takeDirectoryRows(DIRECTORY_READ_POLICY, 1, stale)).toMatchObject({ ok: false, kind: 'records' });
      expect(await strict.takeDirectoryRows(DIRECTORY_READ_POLICY, 1)).toMatchObject({ ok: false, kind: 'records' });
    } finally {
      await runInDurableObject(strict, (o: RateLimiter) => {
        const self = o as unknown as { env: typeof env };
        self.env = env;
      });
    }
    // The flag counts only in the tests' env name: with another name the caller's time is ignored too.
    const named = limiter(uniqStaff('ownclock2'));
    await runInDurableObject(named, (o: RateLimiter) => {
      const self = o as unknown as { env: typeof env };
      self.env = { ...self.env, ENV_NAME: 'sandbox-dev' };
    });
    try {
      await named.takeDirectoryRows(DIRECTORY_READ_POLICY, LIMIT, stale);
      expect(await named.takeDirectoryRows(DIRECTORY_READ_POLICY, 1)).toMatchObject({ ok: false });
    } finally {
      await runInDurableObject(named, (o: RateLimiter) => {
        const self = o as unknown as { env: typeof env };
        self.env = env;
      });
    }
    // The tests' env (as every other test here): the simulated time is the read's.
    const sim = limiter(uniqStaff('simclock'));
    await sim.takeDirectoryRows(DIRECTORY_READ_POLICY, LIMIT, stale);
    expect(await sim.takeDirectoryRows(DIRECTORY_READ_POLICY, 1)).toMatchObject({ ok: true });
  });
});

describe('the wide-search limit (D951 option a, the Tech Lead 2026-12-03: 5 searches no index narrows in any 5 minutes)', () => {
  const uniqStaff = (tag: string) => `${tag}-${crypto.randomUUID().slice(0, 8)}@hana.example`;
  const take = (staff: string, t: number, wide: boolean, want = 1) => limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, want, t, staff, wide);
  /** A D1 binding that counts the queries prepared and the rows each batch read (meta.rows_read), over the real one. */
  /** D1 as the RPC sees it, counting statements prepared, each batch's rows read, and the last batch's SQL and binds. */
  const meteredDb = () => {
    const m = { prepared: 0, batches: [] as number[], last: [] as { sql: string; binds: unknown[] }[] };
    const db = env.DB;
    const sqlOf = new WeakMap<D1PreparedStatement, { sql: string; binds: unknown[] }>();
    const proxy = {
      prepare: (q: string) => {
        m.prepared++;
        const st = db.prepare(q);
        return { bind: (...a: unknown[]) => { const b = st.bind(...a); sqlOf.set(b, { sql: q, binds: a }); return b; } };
      },
      batch: async (st: D1PreparedStatement[]) => {
        const r = await db.batch(st);
        m.batches.push(r.reduce((t, x) => t + (x.meta.rows_read ?? 0), 0));
        m.last = st.map((x) => sqlOf.get(x)!);
        return r;
      },
    } as unknown as D1Database;
    return { m, db: proxy };
  };
  /** SQLite's plan for each statement of a batch, one line per step (`detail` of EXPLAIN QUERY PLAN). */
  const plansOf = async (batch: { sql: string; binds: unknown[] }[]) =>
    Promise.all(batch.map(async ({ sql, binds }) => (await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>()).results.map((r) => r.detail)));

  it('exactly 5 wide searches pass in any 5 minutes, the 6th is refused with when to try again; narrow look-ups still pass; a wide search is never given back', async () => {
    const staff = uniqStaff('wide');
    const t = AHEAD + DAY + 10 * HOUR;
    for (let k = 0; k < WIDE; k++) expect(await take(staff, t + k * 1000, true, 25)).toMatchObject({ ok: true });
    expect(await take(staff, t + 10_000, true)).toEqual({ ok: false, kind: 'wide', limit: WIDE, windowMs: WINDOW, retryAfterMs: WINDOW - 10_000 });
    // A narrow look-up (a full address, an opened user, the list) still passes, and isn't a wide search.
    expect(await take(staff, t + 11_000, false)).toMatchObject({ ok: true });
    // Settled with nothing found: the rows go back, the wide search doesn't.
    const c = await limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, t + 12_000);
    expect(c.wide).toEqual({ count: WIDE, limit: WIDE, windowMs: WINDOW, retryAfterMs: WINDOW - 12_000 });
    expect(c.calls!.count).toBe(WIDE + 1);
    await limiter(staff).settleDirectoryRows(DIRECTORY_READ_POLICY, { at: t, granted: 25 }, 0, t + 12_000, staff);
    expect((await limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, t + 12_000)).wide!.count).toBe(WIDE);
    // The first leaves the window 5 minutes after it: one more fits, then none until the second leaves.
    expect(await take(staff, t + WINDOW - 1, true)).toMatchObject({ ok: false, kind: 'wide', retryAfterMs: 1 });
    expect(await take(staff, t + WINDOW, true)).toMatchObject({ ok: true });
    expect(await take(staff, t + WINDOW, true)).toMatchObject({ ok: false, kind: 'wide', retryAfterMs: 1000 });
  });

  it('concurrent wide searches can’t pass 5 by racing: 12 at once, 5 granted, while narrow ones pass beside them', { retry: 0 }, async () => {
    const staff = uniqStaff('widerace');
    const t = AHEAD + DAY + 11 * HOUR;
    const all = await Promise.all([...Array.from({ length: 12 }, () => take(staff, t, true)), ...Array.from({ length: 4 }, () => take(staff, t, false))]);
    expect(all.slice(0, 12).filter((g) => g.ok)).toHaveLength(WIDE);
    expect(all.slice(0, 12).filter((g) => !g.ok).every((g) => !g.ok && g.kind === 'wide')).toBe(true);
    expect(all.slice(12).every((g) => g.ok)).toBe(true);
  });

  it('the three limits together: the refusal is in time for all of them (the latest wins), and names the wide one only while a narrow look-up would pass', async () => {
    const staff = uniqStaff('three');
    const t = AHEAD + DAY + 12 * HOUR;
    // t: 25 narrow calls; t+1m: 5 wide searches. Calls (30) and wide searches (5) both full.
    for (let k = 0; k < CALLS - WIDE; k++) await take(staff, t, false);
    for (let k = 0; k < WIDE; k++) await take(staff, t + MIN, true);
    // A wide search at t+2m: calls free at t+5m, wide at t+6m. Named by calls (a narrow one wouldn't pass either), at the later time.
    expect(await take(staff, t + 2 * MIN, true)).toEqual({ ok: false, kind: 'calls', limit: CALLS, windowMs: WINDOW, retryAfterMs: 4 * MIN });
    // A narrow one at t+2m: only calls apply.
    expect(await take(staff, t + 2 * MIN, false)).toEqual({ ok: false, kind: 'calls', limit: CALLS, windowMs: WINDOW, retryAfterMs: 3 * MIN });
    // At t+5m the 25 leave: calls have room, wide doesn't. Named by the wide limit, a narrow one passes.
    expect(await take(staff, t + WINDOW, true)).toEqual({ ok: false, kind: 'wide', limit: WIDE, windowMs: WINDOW, retryAfterMs: MIN });
    expect(await take(staff, t + WINDOW, false)).toMatchObject({ ok: true });
    // Records full (295 at t, 5 with the wide searches at t+1m) and wide full: named by records, at the later time
    // (records free at t+5m, wide searches at t+6m).
    const r = uniqStaff('three-rec');
    await take(r, t, false, LIMIT - WIDE);
    for (let k = 0; k < WIDE; k++) await take(r, t + MIN, true);
    expect(await take(r, t + 3 * MIN, true)).toEqual({ ok: false, kind: 'records', limit: LIMIT, windowMs: WINDOW, retryAfterMs: 3 * MIN });
    expect(await take(r, t + 3 * MIN, false)).toEqual({ ok: false, kind: 'records', limit: LIMIT, windowMs: WINDOW, retryAfterMs: 2 * MIN });
    // At t+5m the 295 leave: records have room, wide searches not until t+6m.
    expect(await take(r, t + WINDOW, true)).toEqual({ ok: false, kind: 'wide', limit: WIDE, windowMs: WINDOW, retryAfterMs: MIN });
    expect(await take(r, t + WINDOW, false)).toMatchObject({ ok: true });
    expect(await take(r, t + 6 * MIN, true)).toMatchObject({ ok: true });
  });

  it('a refused wide search writes nothing (no object row, no alarm)', async () => {
    const staff = uniqStaff('widecost');
    const t = AHEAD + DAY + 13 * HOUR;
    for (let k = 0; k < WIDE; k++) await take(staff, t, true);
    const w = await countWrites(limiter(staff));
    try {
      for (let k = 0; k < 20; k++) expect(await take(staff, t + 1000 + k, true)).toMatchObject({ ok: false, kind: 'wide' });
      expect(w.take()).toEqual({ puts: 0, deletes: 0, alarms: 0 });
    } finally {
      await w.stop();
    }
  });

  it('through the RPC: the wide searches count (a part of an address, a sub alone, a provider, app or unverified filter), the narrow calls don’t; past 5 a wide search is refused in its own words before any D1 query, and a full address still works', async () => {
    await seed({ provider: 'email', sub: 'e1.wrpc', email: 'wrpc@example.com', apps: [{ appId: 'app_w', scopeId: 's_w' }] }, { provider: 'google', sub: '7701', email: 'wrpc.g@example.com' });
    const { email: staff, env: e } = newStaff();
    const as = await accessJwt({ email: staff });
    const wideCount = async () => (await counts(staff)).wide!.count;
    // Narrow: the list (its first page and a later one), a full address, a sub with its provider, opening a user, a Support ID lookup's read.
    const list = await rpc(e).search(await call({ limit: 1 }, as));
    expect(list).toMatchObject({ ok: true, next: expect.any(String) });
    expect(await rpc(e).search(await call({ limit: 1, cursor: list.ok ? list.next : '' }, as))).toMatchObject({ ok: true, users: [{}] });
    expect(await rpc(e).search(await call({ q: 'wrpc@example.com', ticket: 'T-1' }, as))).toMatchObject({ ok: true, users: [{ sub: 'e1.wrpc' }] });
    expect(await rpc(e).search(await call({ q: 'wrpc@example.com', ticket: 'T-1', provider: 'email', appId: 'app_w', unverifiedOnly: false }, as))).toMatchObject({ ok: true });
    expect(await rpc(e).search(await call({ sub: '7701', provider: 'google', ticket: 'T-1' }, as))).toMatchObject({ ok: true, users: [{ sub: '7701' }] });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.wrpc', ticket: 'T-1' }, as))).toMatchObject({ ok: true });
    expect(await rpc(e).get(await call({ provider: 'email', sub: 'e1.wrpc', ticket: 'T-1', purpose: 'support_lookup' }, as))).toMatchObject({ ok: true });
    expect(await wideCount()).toBe(0);
    // Wide: each one counts.
    const wide: Record<string, unknown>[] = [{ q: 'wrpc' }, { sub: '7701', ticket: 'T-1' }, { provider: 'google' }, { appId: 'app_w' }, { unverifiedOnly: true }];
    for (const [k, w] of wide.entries()) {
      expect(await rpc(e).search(await call(w, as)), JSON.stringify(w)).toMatchObject({ ok: true });
      expect(await wideCount()).toBe(k + 1);
    }
    expect((await counts(staff)).calls!.count).toBe(7 + WIDE);
    // The 6th: refused in its own words, before any D1 query, no audit row; a full address still works.
    const audited = (await auditRows()).length;
    const metered = meteredDb();
    const r = await rpc({ ...e, DB: metered.db }).search(await call({ q: 'example' }, as));
    expect(r).toMatchObject({ ok: false, code: 'rate_limited', rate: { kind: 'wide', limit: WIDE, windowMs: WINDOW } });
    if (!r.ok) expect(r.error).toMatch(/^Broad search limit reached: 5 searches by part of an email or with a filter in 5 minutes\. A full email address can still be searched\. Try again in [1-5] min\.$/u);
    expect(metered.m).toEqual({ prepared: 0, batches: [], last: [] });
    expect((await auditRows()).length).toBe(audited);
    expect(await rpc(e).search(await call({ q: 'wrpc.g@example.com', ticket: 'T-1' }, as))).toMatchObject({ ok: true, users: [{ sub: '7701' }] });
    expect(await wideCount()).toBe(WIDE);
  });

  it('what each kind of search reads from D1 (the Workers Free plan’s 5 million rows a day), with 1 000 identities: narrow ones a page’s worth, wide ones the whole table', async () => {
    const T = 1000;
    const base = Date.now() - T * 1000;
    await seed(...Array.from({ length: T }, (_, k) => ({ provider: k % 2 ? ('email' as const) : ('google' as const), sub: `${k % 2 ? 'e1.' : ''}cost${k}`, email: `cost${k}@cost.example`, seen: base + k * 1000, apps: [{ appId: `app_c${k % 10}`, scopeId: 's_c' }] })));
    // A dotted Gmail address in both forms: as Google gives it (a Google row) and normalized (an email row), so a full
    // address search looks up two candidates (the review of 8959e05b: with a provider filter the planner took the
    // primary key's `provider = ?` over the `email` index, every Google row, twice).
    await seed({ provider: 'google', sub: 'cost-gmail', email: 'first.last@gmail.com', verified: false, seen: base }, { provider: 'email', sub: 'e1.cost-gmail', email: 'firstlast@gmail.com', seen: base });
    const metered = meteredDb();
    const plans: [shape: string, read: string, steps: string[][]][] = [];
    const read = async (extra: Record<string, unknown>, get = false, plan?: string) => {
      const { email, env: e } = newStaff();
      const as = await accessJwt({ email });
      const before = metered.m.batches.length;
      const r = get ? await rpc({ ...e, DB: metered.db }).get(await call(extra, as)) : await rpc({ ...e, DB: metered.db }).search(await call(extra, as));
      expect(r, JSON.stringify(extra)).toMatchObject({ ok: true });
      expect(metered.m.batches.length).toBe(before + 1);
      if (plan) plans.push([plan, JSON.stringify(extra), await plansOf(metered.m.last)]);
      return { rows: metered.m.batches.at(-1)!, next: 'next' in r ? r.next : undefined, r };
    };
    const first = await read({ limit: 25 }, false, 'list');
    const gmail = await read({ q: 'first.last@gmail.com', provider: 'google', ticket: 'T-1' }, false, 'address');
    expect((gmail.r as { users: { sub: string }[] }).users.map((u) => u.sub)).toEqual(['cost-gmail']);
    const narrow: [string, number][] = [
      ['the list', first.rows],
      ['the list, a later page', (await read({ limit: 25, cursor: first.next }, false, 'list')).rows],
      ['a full address', (await read({ q: 'cost7@cost.example', ticket: 'T-1' }, false, 'address')).rows],
      ['a full Gmail address (two forms), Google only', gmail.rows],
      ['a full Gmail address (two forms), unverified only', (await read({ q: 'first.last@gmail.com', unverifiedOnly: true, ticket: 'T-1' }, false, 'address')).rows],
      ['a full address, an app', (await read({ q: 'cost7@cost.example', appId: 'app_c7', ticket: 'T-1' }, false, 'address')).rows],
      ['a sub with its provider', (await read({ sub: 'e1.cost7', provider: 'email', ticket: 'T-1' }, false, 'identity')).rows],
      ['an opened user', (await read({ provider: 'email', sub: 'e1.cost7', ticket: 'T-1' }, true, 'identity')).rows],
    ];
    // Each narrow read goes through its pinned index (USER_EMAILS_INDEX), never a scan of the table: SQLite's own plan
    // for every statement of the batch (the audit row's count, the page, an opened user's apps).
    expect(plans).toHaveLength(8); // every narrow read above
    for (const [shape, , batch] of plans) {
      const index = USER_EMAILS_INDEX[shape as keyof typeof USER_EMAILS_INDEX];
      for (const steps of batch) {
        for (const step of steps.filter((d) => /\b(ue|user_emails|user_email_apps)\b/u.test(d))) {
          expect([shape, step]).toEqual([shape, expect.stringMatching(shape === 'list' ? new RegExp(`^(SEARCH|SCAN) (ue|user_emails) USING (COVERING )?INDEX ${index}\\b`, 'u') : new RegExp(`^SEARCH (ue|user_emails|user_email_apps) USING (COVERING )?INDEX (${index}|sqlite_autoindex_user_email_apps_1) \\(`, 'u'))]);
        }
      }
    }
    // eslint-disable-next-line no-console
    console.log(`directory plans: ${JSON.stringify(plans)}`);
    const wide: [string, number][] = [
      ['a part of an address, found', (await read({ q: 'cost7' })).rows],
      ['a part of an address, not found', (await read({ q: 'nobody' })).rows],
      ['a sub alone', (await read({ sub: 'e1.cost7', ticket: 'T-1' })).rows],
      ['a provider', (await read({ provider: 'email' })).rows],
      ['an app nobody used', (await read({ appId: 'app_none' })).rows],
      ['unverified only', (await read({ unverifiedOnly: true })).rows],
    ];
    // Narrow: at most about two pages of rows, whatever the directory's size; wide: at least the table once.
    for (const [name, rows] of narrow) expect([name, rows <= 200]).toEqual([name, true]);
    for (const [name, rows] of wide) expect([name, rows >= T]).toEqual([name, true]);
    // The arithmetic in D951 and docs/operations.md: a wide search reads at most about twice the table, plus a page.
    // The arithmetic in D951 and docs/operations.md: a wide search reads at most about twice the table plus 60 (measured
    // 2 053 at most here), a narrow one at most about 130.
    for (const [name, rows] of wide) expect([name, rows <= 2 * T + 60]).toEqual([name, true]);
    for (const [name, rows] of narrow) expect([name, rows <= 135]).toEqual([name, true]);
    // eslint-disable-next-line no-console
    console.log(`directory cost, ${T} identities: ${JSON.stringify(Object.fromEntries([...narrow, ...wide]))}`);
  });

  it('a state stored by the build before the wide-search limit (entries without it) reads as no wide searches, and keeps its calls and records', async () => {
    const staff = uniqStaff('olderstate');
    const t = AHEAD + DAY + 14 * HOUR;
    const day = AHEAD + DAY;
    await runInDurableObject(limiter(staff), (_o, state) => state.storage.kv.put('directory:state', { recent: [[t, 40, 3]], day, rows: 40 }));
    const c = await limiter(staff).directoryReadCount(DIRECTORY_READ_POLICY, t + 1000);
    expect([c.recent.count, c.calls!.count, c.wide!.count, c.today.count]).toEqual([40, 3, 0, 40]);
    for (let k = 0; k < WIDE; k++) expect(await take(staff, t + 2000, true)).toMatchObject({ ok: true });
    expect(await take(staff, t + 3000, true)).toMatchObject({ ok: false, kind: 'wide' });
  });
});

describe('the daily alert (D951: past 2 000 records in a UTC day the security contact is emailed, reads go on)', () => {
  // Days far ahead of the real clock (AHEAD, never a fixed date): the alarms these tests set never ring by themselves
  // while they run (each test runs the delivery itself, or the alarm through runDurableObjectAlarm).
  const DAY0 = AHEAD;
  /** DAY0's UTC day and the next, as the mail and the counts write them. */
  const DAY0_ISO = new Date(DAY0).toISOString().slice(0, 10);
  const DAY1_ISO = new Date(DAY0 + DAY).toISOString().slice(0, 10);
  const ALIAS = 'security@hana.example';
  const uniq = (tag: string) => `${tag}-${crypto.randomUUID().slice(0, 8)}@hana.example`;
  /** A sender that refuses its first `failures` sends (Infinity: every one), keeping each message it accepts. */
  const fakeSender = (failures = 0, delayMs = 0) => {
    const sent: MailMessage[] = [];
    let tries = 0;
    const sender: EmailSender = {
      name: 'fake',
      send: async (m) => {
        tries++;
        if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
        if (tries <= failures) return { ok: false, reason: 'unavailable', providerStatus: 503 };
        sent.push(m);
        return { ok: true };
      },
    };
    return { sent, sender, tries: () => tries };
  };
  /** Points an object's alert at `sender` and the alias (the test env has no SECURITY_ALIAS). */
  const outletOn = (o: RateLimiter, sender: EmailSender, to: string | undefined = ALIAS) => {
    (o as unknown as { alertOutlet: () => DirectoryAlertOutlet }).alertOutlet = () => ({ sender, to, envName: 'local-test' });
  };
  /** Runs the object's delivery at `now` with `sender`, as its alarm does. */
  const deliver = (staff: string, now: number, sender: EmailSender, to?: string) =>
    runInDurableObject(limiter(staff), async (o: RateLimiter) => {
      outletOn(o, sender, to ?? ALIAS);
      await o.directoryAlerts(now);
    });
  const alertOf = (staff: string, day: number) => runInDurableObject(limiter(staff), (_o, st) => st.storage.kv.get<DirAlertState>(`directory:alert@${day}`));
  const alarmOf = (staff: string) => runInDurableObject(limiter(staff), (_o, st) => st.storage.getAlarm());
  /** Reads `n` rows at `t` as DirectoryRpc does (a grant taken and settled in full, naming the staff member). */
  const read = async (staff: string, n: number, t: number) => {
    const lim = limiter(staff);
    const g = await lim.takeDirectoryRows(DIRECTORY_READ_POLICY, n, t, staff);
    if (!g.ok) throw new Error(`refused at ${t}`);
    return lim.settleDirectoryRows(DIRECTORY_READ_POLICY, g, n, t, staff);
  };
  /** 2 000 records in the UTC day starting `day`, 300 every 5 minutes from an hour in; answers the next free instant. */
  const upTo2000 = async (staff: string, day: number) => {
    let t = day + HOUR;
    for (let k = 0; k < 6; k++, t += WINDOW) expect(await read(staff, 300, t)).toEqual({ claimed: null });
    expect(await read(staff, 200, t)).toEqual({ claimed: null });
    return t + WINDOW;
  };

  it('the read that passes 2 000 claims it (never refuses, sends nothing itself); the object sends it with no further read; once a day, and again the next day', async () => {
    const staff = uniq('daily');
    const t = await upTo2000(staff, DAY0);
    expect(await read(staff, 1, t)).toEqual({ claimed: { day: DAY0_ISO, count: 2001 } });
    // Claimed in the object's storage, first try due now, the alarm set for it: no email was sent by the read.
    expect(await alertOf(staff, DAY0)).toEqual({ staff, count: 2001, alertAfter: ALERT_AFTER, limit: LIMIT, calls: CALLS, windowMs: WINDOW, claimedAt: t, attempts: 0, nextAt: t });
    // The settle's own alarm call brings the alarm to the claim (no separate call: PR 183's review, item 7).
    expect(await alarmOf(staff)).toBeLessThanOrEqual(t);
    expect((await counts(staff, t)).today.alerted).toBe(false);
    // No read ever comes again: the object's delivery sends it.
    const f = fakeSender();
    await deliver(staff, t + 1, f.sender);
    expect(f.sent).toHaveLength(1);
    const m = f.sent[0]!;
    expect([m.to, m.kind, m.subject]).toEqual([ALIAS, 'alert', `[Journear Passport local-test] ${staff} has read over 2 000 user records today`]);
    expect(m.text).toContain(`${staff} has read 2 001 user records today (${DAY0_ISO}, UTC) in the admin console: more than 2 000, the number that sends this email. Their reads were not stopped. This email is a heads-up, not a block.`);
    expect(m.text).toMatch(/Still allowed: +up to 300 records and 30 look-ups every 5 minutes/u);
    expect(m.text).toContain('stop their access now: follow “Stopping a staff member’s access at once” in docs/operations.md.');
    expect(m.html).toContain('Their reads were not stopped.');
    expect(await alertOf(staff, DAY0)).toMatchObject({ attempts: 1, nextAt: null, sentAt: expect.any(Number) });
    expect((await counts(staff, t + 1)).today.alerted).toBe(true);
    // Never twice: later deliveries and reads that day send and claim nothing.
    await deliver(staff, t + DAY / 2, f.sender);
    for (let k = 1; k <= 4; k++) expect(await read(staff, 300, t + k * WINDOW)).toEqual({ claimed: null });
    expect(f.tries()).toBe(1);
    // The next UTC day starts at zero and alerts again past 2 000.
    const next = DAY0 + DAY;
    expect((await counts(staff, next)).today).toEqual({ day: DAY1_ISO, count: 0, alertAfter: ALERT_AFTER, alerted: false });
    const t2 = await upTo2000(staff, next);
    expect(await read(staff, 201, t2)).toEqual({ claimed: { day: DAY1_ISO, count: 2201 } });
    await deliver(staff, t2 + 1, f.sender);
    expect(f.sent.map((x) => x.text.match(/\((\d{4}-\d{2}-\d{2}), UTC\)/u)?.[1])).toEqual([DAY0_ISO, DAY1_ISO]);
  });

  it('the mail: its words pinned, a one-line subject, numbers grouped, an alert kind (it bypasses suppression lists), no user data', () => {
    const m = directoryAlertMail({ staff: 'a@b.example\nBcc: x@y.example', day: '2030-01-15', count: 12345, alertAfter: 2000, limit: 300, calls: 30, windowMinutes: 5, at: Date.UTC(2030, 0, 15, 14, 7) }, 'sandbox-dev', ALIAS);
    expect(m.subject).toBe('[Journear Passport sandbox-dev] a@b.example Bcc: x@y.example has read over 2 000 user records today');
    expect([m.to, m.kind]).toEqual([ALIAS, 'alert']);
    expect(m.text).toBe(
      [
        'WARNING: a@b.example Bcc: x@y.example has read 12 345 user records today (2030-01-15, UTC) in the admin console: more than 2 000, the number that sends this email. Their reads were not stopped. This email is a heads-up, not a block.',
        '',
        'Staff member:             a@b.example Bcc: x@y.example',
        'Records read today:       12 345 so far (when this email was sent)',
        'This email is sent after: 2 000 records in one UTC day, once a day per staff member',
        'Still allowed:            up to 300 records and 30 look-ups every 5 minutes',
        'Environment:              sandbox-dev',
        'Sent at:                  2030-01-15T14:07:00Z',
        '',
        'What to do: ask them, not by email, whether this was their own support work. Reading this many records in a day is unusual.',
        '',
        'If it wasn’t them, or you can’t reach them soon, stop their access now: follow “Stopping a staff member’s access at once” in docs/operations.md. Removing them from the Access policy alone doesn’t end a sign-in they already have. Until their access is stopped, they can keep reading, up to 300 records and 30 look-ups every 5 minutes.',
      ].join('\n'),
    );
    expect(m.html).not.toMatch(/<script|<a /u);
    expect(m.html).toContain('<p>If it wasn’t them, or you can’t reach them soon, stop their access now: follow “Stopping a staff member’s access at once” in docs/operations.md.');
    expect(directoryAlertMail({ staff: '<b>s</b>@x', day: '2030-01-15', count: 1, alertAfter: 2000, limit: 300, calls: 30, windowMinutes: 5, at: 0 }, 'e', ALIAS).html).toContain('&#60;b&#62;s&#60;/b&#62;@x');
  });

  it('through the real alarm: it rings for the claim and sends the alert, then keeps only the sweep', async () => {
    const staff = uniq('alarm');
    const t = await upTo2000(staff, DAY0);
    await read(staff, 5, t);
    const f = fakeSender();
    await runInDurableObject(limiter(staff), (o: RateLimiter) => outletOn(o, f.sender));
    clockAt(t + 1000);
    expect(await runDurableObjectAlarm(limiter(staff))).toBe(true);
    expect(f.sent).toHaveLength(1);
    expect(await alertOf(staff, DAY0)).toMatchObject({ sentAt: t + 1000, nextAt: null });
    // The next alarm is the sweep's, after the day (nothing is due any more).
    expect(await alarmOf(staff)).toBeGreaterThan(t + HOUR);
  });

  it('a failed send is retried by the alarm with a growing wait and sent exactly once; the alarm follows the next try', async () => {
    const staff = uniq('retry');
    const t = await upTo2000(staff, DAY0);
    await read(staff, 1, t);
    const f = fakeSender(3);
    const warns: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void warns.push(a.map(String).join(' ')));
    await deliver(staff, t, f.sender);
    expect(await alertOf(staff, DAY0)).toMatchObject({ attempts: 1, nextAt: t + MIN, lastError: 'unavailable' });
    expect(warns.some((l) => l.includes('directory_alert_retry'))).toBe(true);
    // Not due yet: nothing is tried.
    await deliver(staff, t + MIN - 1, f.sender);
    expect(f.tries()).toBe(1);
    // The alarm is set for the next try, never past it (a read's sweep doesn't move it later).
    await runInDurableObject(limiter(staff), async (o: RateLimiter) => {
      outletOn(o, f.sender);
      clockAt(t + 10);
      await o.alarm();
    });
    expect(await alarmOf(staff)).toBe(t + MIN);
    await read(staff, 1, t + 20);
    expect(await alarmOf(staff)).toBe(t + MIN);
    await deliver(staff, t + MIN, f.sender);
    expect(await alertOf(staff, DAY0)).toMatchObject({ attempts: 2, nextAt: t + 3 * MIN });
    await deliver(staff, t + 3 * MIN, f.sender);
    expect(await alertOf(staff, DAY0)).toMatchObject({ attempts: 3, nextAt: t + 7 * MIN });
    await deliver(staff, t + 7 * MIN, f.sender);
    expect(f.sent).toHaveLength(1);
    expect(await alertOf(staff, DAY0)).toMatchObject({ attempts: 4, nextAt: null, sentAt: expect.any(Number) });
    // The count in the mail is the day's when it was sent (2 002), never fewer than at the claim.
    expect(f.sent[0]!.text).toContain('2 002 user records today');
    await deliver(staff, t + DAY / 2, f.sender);
    expect(f.tries()).toBe(4);
  });

  it('a delivery overlapping another (as a read arriving while the alarm awaits the provider) sends it once: the try is recorded before the send', { retry: 0 }, async () => {
    const staff = uniq('race');
    const t = await upTo2000(staff, DAY0);
    // Five reads at once pass 2 000: one claim.
    const settles = await Promise.all(Array.from({ length: 5 }, () => read(staff, 1, t)));
    expect(settles.filter((x) => x.claimed)).toHaveLength(1);
    const f = fakeSender(0, 30);
    await Promise.all([deliver(staff, t, f.sender), deliver(staff, t, f.sender)]);
    expect(f.tries()).toBe(1);
    expect(f.sent).toHaveLength(1);
  });

  it('a send that never works ends not sent after the last try: an error line, and the Email issuer page’s count', async () => {
    const staff = uniq('never');
    // A day of its own: the Email issuer page's counts below are this test's only.
    const day = DAY0 + 40 * DAY;
    const t = await upTo2000(staff, day);
    await read(staff, 1, t);
    const f = fakeSender(Infinity);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let now = t;
    for (let k = 0; k < DIRECTORY_ALERT_DELIVERY.attempts + 5; k++) {
      await deliver(staff, now, f.sender);
      const st = await alertOf(staff, day);
      if (st?.nextAt === null) break;
      now = st!.nextAt!;
    }
    expect(f.tries()).toBe(30);
    expect(await alertOf(staff, day)).toMatchObject({ attempts: 30, nextAt: null, failedAt: expect.any(Number), lastError: 'unavailable' });
    expect((await counts(staff, now)).today.alerted).toBe(false);
    // About a day of tries: 1, 2, 4, 8, 16, 32 minutes, then hourly.
    expect(now - t).toBe((1 + 2 + 4 + 8 + 16 + 32) * MIN + 23 * HOUR);
    // Stuck from the 6th failed try, each an error; then not sent.
    expect(errors.filter((l) => l.includes('directory_alert_stuck'))).toHaveLength(30 - 6);
    expect(errors.filter((l) => l.includes('directory_alert_not_sent'))).toHaveLength(1);
    expect(errors.every((l) => !l.includes(staff))).toBe(true);
    // The Email issuer page's alert counts: the alert, and that it was never sent.
    const rows = (await env.DB.prepare("SELECT metric, SUM(count) AS n FROM email_daily WHERE metric LIKE 'alert:directory_daily%' AND day >= ?1 GROUP BY metric ORDER BY metric").bind(new Date(day).toISOString().slice(0, 10)).all<{ metric: string; n: number }>()).results;
    expect(rows).toEqual([
      { metric: 'alert:directory_daily', n: 1 },
      { metric: 'alert:directory_daily:not_sent', n: 1 },
    ]);
    // Nothing more is tried.
    await deliver(staff, now + DAY, f.sender);
    expect(f.tries()).toBe(30);
  });

  it('with no security alias configured it is not lost silently: each try fails as misconfigured and is retried', async () => {
    const staff = uniq('noalias');
    const t = await upTo2000(staff, DAY0);
    await read(staff, 1, t);
    const f = fakeSender();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await runInDurableObject(limiter(staff), async (o: RateLimiter) => {
      // No alias (as an env whose manifest has none).
      (o as unknown as { alertOutlet: () => DirectoryAlertOutlet }).alertOutlet = () => ({ sender: f.sender, to: undefined, envName: 'local-test' });
      await o.directoryAlerts(t);
    });
    expect(f.tries()).toBe(0);
    expect(await alertOf(staff, DAY0)).toMatchObject({ attempts: 1, nextAt: t + MIN, lastError: 'misconfigured' });
    // Configured again: the next try sends it.
    await deliver(staff, t + MIN, f.sender);
    expect(f.sent).toHaveLength(1);
  });

  /** The Email issuer page's directory alert counts of the UTC day starting `day`. */
  const pageCounts = async (day: number) =>
    (await env.DB.prepare("SELECT metric, count FROM email_daily WHERE metric LIKE 'alert:directory_daily%' AND day = ?1 ORDER BY metric").bind(new Date(day).toISOString().slice(0, 10)).all<{ metric: string; count: number }>()).results;

  it('a failing alert shows on the Email issuer page within about half an hour (“still trying”, from the 6th try) and comes off once it is sent', async () => {
    const staff = uniq('showing');
    const day = DAY0 + 50 * DAY;
    const t = await upTo2000(staff, day);
    await read(staff, 1, t);
    const f = fakeSender(7);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')));
    let now = t;
    for (let k = 1; k <= 5; k++) {
      await deliver(staff, now, f.sender);
      now = (await alertOf(staff, day))!.nextAt!;
    }
    // Five failures (1 + 2 + 4 + 8 + 16 = 31 minutes): retried quietly, nothing shown yet.
    expect(await pageCounts(day)).toEqual([{ metric: 'alert:directory_daily', count: 1 }]);
    expect(now - t).toBe(31 * MIN);
    await deliver(staff, now, f.sender);
    expect(await pageCounts(day)).toEqual([
      { metric: 'alert:directory_daily', count: 1 },
      { metric: 'alert:directory_daily:retrying', count: 1 },
    ]);
    expect(await alertOf(staff, day)).toMatchObject({ attempts: 6, shownDay: new Date(day).toISOString().slice(0, 10) });
    // Shown once, however many more failures.
    now = (await alertOf(staff, day))!.nextAt!;
    await deliver(staff, now, f.sender);
    expect((await pageCounts(day)).find((r) => r.metric.endsWith(':retrying'))).toEqual({ metric: 'alert:directory_daily:retrying', count: 1 });
    // The 8th try is accepted: sent, and the "still trying" row comes off the page.
    now = (await alertOf(staff, day))!.nextAt!;
    await deliver(staff, now, f.sender);
    expect(f.sent).toHaveLength(1);
    expect(await pageCounts(day)).toEqual([{ metric: 'alert:directory_daily', count: 1 }]);
    expect(await alertOf(staff, day)).not.toHaveProperty('shownDay');
    expect(errors.filter((l) => l.includes('directory_alert_stuck'))).toHaveLength(2);
  });

  it('a sender that can’t work at all (no alias, no key, SendGrid 401 or 403: misconfigured) shows at once, as an error, and keeps being retried', async () => {
    const staff = uniq('misconf');
    const day = DAY0 + 60 * DAY;
    const t = await upTo2000(staff, day);
    await read(staff, 1, t);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')));
    const refused: EmailSender = { name: 'refusing', send: async () => ({ ok: false, reason: 'misconfigured', providerStatus: 401 }) };
    await deliver(staff, t, refused);
    expect(await pageCounts(day)).toEqual([
      { metric: 'alert:directory_daily', count: 1 },
      { metric: 'alert:directory_daily:retrying', count: 1 },
    ]);
    expect(errors.filter((l) => l.includes('directory_alert_stuck') && l.includes('misconfigured') && l.includes('401'))).toHaveLength(1);
    expect(await alertOf(staff, day)).toMatchObject({ attempts: 1, nextAt: t + MIN });
    // Fixed: the next try sends it and the row comes off.
    const f = fakeSender();
    await deliver(staff, t + MIN, f.sender);
    expect(f.sent).toHaveLength(1);
    expect(await pageCounts(day)).toEqual([{ metric: 'alert:directory_daily', count: 1 }]);
  });

  it('the staff address is kept only while the object needs it: gone three days after its last read day (the alert’s state the longest)', async () => {
    const staff = uniq('forget');
    const day = DAY0 + 70 * DAY;
    const t = await upTo2000(staff, day);
    await read(staff, 1, t);
    await deliver(staff, t, fakeSender().sender);
    const keys = () => runInDurableObject(limiter(staff), (_o, st) => [...st.storage.kv.list()].map(([k]) => k).sort());
    const ring = async (at: number) => {
      clockAt(at);
      await runInDurableObject(limiter(staff), (o: RateLimiter) => o.alarm());
    };
    expect(await keys()).toEqual(['directory:alert@' + day, 'directory:state', 'directory:who']);
    // Two days after its day the read state goes; the alert's state (and so who it was for) stays a day more.
    await ring(day + 2 * DAY + MIN);
    expect(await keys()).toEqual(['directory:alert@' + day, 'directory:who']);
    await ring(day + 3 * DAY + MIN);
    expect(await keys()).toEqual([]);
    // A staff member with no alert: the address goes with the read state, two days after the day.
    const quiet = uniq('quiet');
    await read(quiet, 3, day + HOUR);
    clockAt(day + 2 * DAY + MIN);
    await runInDurableObject(limiter(quiet), (o: RateLimiter) => o.alarm());
    expect(await runInDurableObject(limiter(quiet), (_o, st) => [...st.storage.kv.list()])).toEqual([]);
  });

  it('the claim survives the object restarting: a new instance over the same storage sends it from the alarm', async () => {
    const staff = uniq('restart');
    const t = await upTo2000(staff, DAY0);
    await read(staff, 3, t);
    expect(await alarmOf(staff)).toBeLessThanOrEqual(t);
    const f = fakeSender();
    await runInDurableObject(limiter(staff), async (_o, state) => {
      // A fresh object, as after an eviction: nothing in memory, only the storage and its alarm.
      const fresh = new RateLimiter(state, env);
      outletOn(fresh, f.sender);
      clockAt(t + 5000);
      await fresh.alarm();
    });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]!.text).toContain('2 003 user records today');
    expect(await alertOf(staff, DAY0)).toMatchObject({ sentAt: t + 5000 });
  });

  it('a read whose settle never arrives: the alarm checks the day by itself a minute later and sends it', async () => {
    const staff = uniq('nosettle');
    const t = await upTo2000(staff, DAY0);
    // Taken (and counted) past 2 000, then the caller dies before settling.
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t, staff)).toMatchObject({ ok: true, granted: 25 });
    expect(await alertOf(staff, DAY0)).toBeUndefined();
    expect(await alarmOf(staff)).toBe(t + DIRECTORY_ALERT_DELIVERY.checkAfterMs);
    const f = fakeSender();
    await deliver(staff, t + MIN, f.sender);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]!.text).toContain('2 025 user records today');
  });

  it('counts only rows returned: a grant that takes the day past 2 000 but returns nothing doesn’t alert, even at the check', async () => {
    const staff = uniq('returned');
    const t = await upTo2000(staff, DAY0);
    const g = await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 25, t, staff);
    if (!g.ok) throw new Error('refused');
    expect(await limiter(staff).settleDirectoryRows(DIRECTORY_READ_POLICY, g, 0, t, staff)).toEqual({ claimed: null });
    expect((await counts(staff, t)).today.count).toBe(ALERT_AFTER);
    const f = fakeSender();
    await deliver(staff, t + MIN, f.sender);
    expect(f.tries()).toBe(0);
    expect(await alertOf(staff, DAY0)).toBeUndefined();
  });

  it('UTC midnight: the day restarts at zero, the 5-minute window doesn’t; a read settled after midnight counts on its own day', async () => {
    const staff = uniq('midnight');
    const midnight = DAY0 + DAY;
    await upTo2000(staff, DAY0);
    // 250 a second before midnight: the old day passes 2 000 (taken before midnight, settled after: still that day's).
    const g = await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 250, midnight - 1000, staff);
    if (!g.ok) throw new Error('refused');
    expect(await limiter(staff).settleDirectoryRows(DIRECTORY_READ_POLICY, g, 250, midnight + 1000, staff)).toEqual({ claimed: { day: DAY0_ISO, count: 2250 } });
    // After midnight: the window still holds the 250, so 50 are left; the new day counts only its own.
    expect(await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, 100, midnight + 2000, staff)).toMatchObject({ ok: true, granted: 50 });
    expect(await counts(staff, midnight + 2000)).toMatchObject({ recent: { count: LIMIT }, today: { day: DAY1_ISO, count: 50, alerted: false } });
    // The old day's alert is still sent after midnight.
    const f = fakeSender();
    await deliver(staff, midnight + 3000, f.sender);
    expect(f.sent.map((m) => m.subject)).toHaveLength(1);
    expect(f.sent[0]!.text).toContain(`(${DAY0_ISO}, UTC)`);
  });

  it('through the RPC: the read that passes 2 000 answers as usual (nothing about the alert, no email in the read); the object sends it', async () => {
    const { email: staff, env: e } = newStaff();
    // The day so far: 2 000 read (straight into the object, at the day's start).
    for (let k = 0; k < 7; k++) {
      const g = await limiter(staff).takeDirectoryRows(DIRECTORY_READ_POLICY, k < 6 ? 300 : 200, DAY0 + k * WINDOW, staff);
      if (!g.ok) throw new Error('refused');
      await limiter(staff).settleDirectoryRows(DIRECTORY_READ_POLICY, g, g.granted, DAY0 + k * WINDOW, staff);
    }
    const t = DAY0 + 7 * WINDOW + 1000;
    clockAt(t);
    await seed({ email: 'over@alert.example' }, { email: 'over2@alert.example' });
    const lines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')));
    const r = await rpc(e).search(await call({ q: 'alert.example' }, await accessJwt({ email: staff })));
    expect(r.ok && r.users.length).toBe(2);
    expect(Object.keys(r).sort()).toEqual(['ok', 'users']);
    expect(lines.some((l) => l.includes('directory_daily_alert') && l.includes('claimed') && !l.includes(staff))).toBe(true);
    expect(await alertOf(staff, DAY0)).toMatchObject({ staff, count: 2002, attempts: 0, nextAt: t });
    const f = fakeSender();
    await deliver(staff, t + 1, f.sender);
    expect(f.sent).toHaveLength(1);
    expect((await rpc(e).readCount(await call({}, await accessJwt({ email: staff })))).ok).toBe(true);
    expect(await counts(staff, t + 1)).toMatchObject({ today: { count: 2002, alerted: true } });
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
