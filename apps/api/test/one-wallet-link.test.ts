// One wallet per person when a sign-in is added to a wallet (POST /v1/link, src/links.ts): the check of
// src/one-wallet.ts runs last, for the added sign-in and the account it joins; an account without a wallet takes none;
// every refusal leaves the request free to be sent again. The issuer is a stand-in (one-wallet-helpers.ts); what it
// decides is tested in apps/email-issuer (one-wallet-check.test.ts).
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex } from '../src/bytes.ts';
import { LINK_ADDS_PER_ROOT_MINUTE, linkRootWindow, toLinkBody } from '../src/links.ts';
import { limiter } from '../src/handlers.ts';
import { jobHourOf } from '../src/one-wallet.ts';
import { clearLinkViewCaches } from '../src/link-views.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import type { PoolRelayResult } from '../src/relayer-pool.ts';
import { linkAccountNonce, linkNewNonce } from '../src/session-crypto.ts';
import { clearViewCaches } from '../src/views.ts';
import { type EmailChain, emailAud, emailEnv, emailToken, ikSync, setLoginMethods, withEmail } from './email-helpers.ts';
import { GOOGLE_ISS, MINUTE_WAIT_LIMIT_MS, bytes, call, chain, google, minuteHeadroom, seedApp, uid } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { panic } from './near-mock.ts';
import { FakeIssuer, counted, dbWith, emailSubOf, listed, setSwitch } from './one-wallet-helpers.ts';

type Json = Record<string, unknown>;
type Method = 'google' | 'email';
const DAY = 86_400_000;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;
const answered = async (res: Response): Promise<[number, unknown]> => [res.status, (await json(res)).code];
const uniqueEmail = (): string => emailSubOf(uid().replace(/[^A-Za-z0-9]/gu, '').slice(0, 20));

beforeEach(async () => {
  clearViewCaches();
  clearLinkViewCaches();
  clearPanicCache();
  await setSwitch('on');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await setSwitch('off');
});

/** A wallet opened with the other method, and the sign-in `adds` to be added to it. Google's address is known to the issuer. */
async function setup(adds: Method, o: { opened?: boolean; methods?: string } = {}) {
  const app = await seedApp();
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = withEmail(chain({ [aud]: app.scope }), [app.scope]);
  near.contract.link_identity = () => Date.now() + DAY;
  await setLoginMethods(app.id, o.methods ?? 'google,email');
  return wallet({ app, aud, near, issuer: new FakeIssuer() }, adds, o.opened);
}

/** Another wallet of the same app, and a sign-in to add to it. */
function wallet<T extends { near: EmailChain; issuer: FakeIssuer }>(shared: T, adds: Method, opened = true) {
  const { near, issuer } = shared;
  const root = adds === 'email' ? { provider: 'google', sub: `g${uid()}` } : { provider: 'email', sub: uniqueEmail() };
  const added = adds === 'email' ? { provider: 'email', sub: uniqueEmail() } : { provider: 'google', sub: `g${uid()}` };
  // The added sign-in's address is its own, not the wallet's.
  issuer.addresses.set(adds === 'google' ? added.sub : root.sub, uniqueEmail());
  near.identities.set(`${root.provider}#${root.sub}`, { status: 'own', opened });
  return { ...shared, root, added };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const END = 600;
async function token(s: Setup, who: { provider: string; sub: string }, nonce: string): Promise<string> {
  if (who.provider === 'email') return emailToken({ aud: emailAud(s.app.scope), sub: who.sub, nonce });
  return google.sign({ iss: GOOGLE_ISS, aud: s.aud, sub: who.sub, nonce, exp: Math.floor(Date.now() / 1000) + END });
}
/**
 * The two proofs of one add. A new salt makes new ones: 16 random bytes, never one of a few, since the same salt in the
 * same second makes the very same tokens, and the API takes those for the first request sent again (`link_in_flight`).
 */
async function request(s: Setup, extra: Json = {}): Promise<Json> {
  const salt = [...crypto.getRandomValues(new Uint8Array(16))];
  const ik = (x: { provider: string; sub: string }): Uint8Array => fromHex(ikSync(s.app.scope, x.provider, x.sub));
  const [accountNonce, newNonce] = await Promise.all([
    linkAccountNonce(env.SIGNER_ACCOUNT, s.app.scope, ik(s.root), ik(s.added), 0, Uint8Array.from(salt)),
    linkNewNonce(env.SIGNER_ACCOUNT, s.app.scope, ik(s.root), s.added.provider, 0, Uint8Array.from(salt)),
  ]);
  return { accountJwt: await token(s, s.root, accountNonce), newJwt: await token(s, s.added, newNonce), epoch: 0, salt, ...extra };
}
const link = (s: Setup, body: unknown, bindings: Partial<typeof env> = {}): Promise<Response> => call('/v1/link', { headers: hanaHeaders(s.app), body, env: { ...emailEnv(), ...s.issuer.bindings, ...bindings } });
const signIn = (x: { provider: string; sub: string }): string => `${x.provider}:${x.sub}`;

describe('while the check decides', () => {
  it.each(['email', 'google'] as const)('adding %s: asked once, last, with the added sign-in and the wallet it joins; the mark stays and no wallet is reported, since the link waits', async (adds) => {
    const s = await setup(adds);
    const body = await request(s);
    const res = await link(s, body);
    expect([res.status, Object.keys(await json(res)).sort()]).toEqual([200, ['nearTx', 'requestId', 'result']]);
    expect(s.near.sent.map((t) => t.args)).toEqual([{ scope_id: s.app.scope, account_jwt: body.accountJwt, new_jwt: body.newJwt, epoch: 0, salt: body.salt }]);
    expect(s.issuer.checks).toEqual([expect.objectContaining({ mode: 'on', scopeId: s.app.scope, marks: [{ ...s.added, tokenEndMs: expect.any(Number) as number }], joins: s.root, unread: false, noGoogleHere: false })]);
    expect(s.issuer.results).toEqual([]);
    expect(s.issuer.marks).toEqual([expect.objectContaining({ signIn: signIn(s.added), hasWallet: false })]);
  });

  it('every refusal has the code a login has, nothing is sent, and the very same request passes afterwards', async () => {
    const cases = [
      [{ reason: 'has_wallet', method: 'google' }, 409, { code: 'other_sign_in_has_wallet', method: 'google' }],
      [{ reason: 'has_wallet', method: 'google', root: 'passkey' }, 409, { code: 'other_sign_in_has_wallet', method: 'google', root: 'passkey' }],
      [{ reason: 'in_use', method: 'google' }, 409, { code: 'other_sign_in_in_use', method: 'google' }],
      [{ reason: 'no_address' }, 409, { code: 'google_address_needed' }],
      [{ reason: 'google_unknown' }, 409, { code: 'google_wallet_unknown' }],
      [{ reason: 'link_pending' }, 409, { code: 'link_pending' }],
      [{ reason: 'unavailable' }, 503, { code: 'wallet_check_unavailable' }],
    ] as const;
    for (const [refused, status, expected] of cases) {
      const s = await setup('email');
      const body = await request(s);
      s.issuer.onCheck = () => ({ v: 1, result: 'refused', ...refused });
      const res = await link(s, body);
      expect([res.status, await json(res)], refused.reason).toEqual([status, expect.objectContaining(expected)]);
      if (status === 503) expect(res.headers.get('retry-after')).toBe('2');
      expect([s.near.sent, s.issuer.results.map((r) => r.outcome)], refused.reason).toEqual([[], ['not_sent']]);
      s.issuer.onCheck = null;
      expect((await link(s, body)).status, `${refused.reason}, again`).toBe(200);
    }
  });

  it('adding Google needs its address: `google_address_needed`, then the same request once it is known', async () => {
    const s = await setup('google');
    const address = s.issuer.addresses.get(s.added.sub)!;
    s.issuer.addresses.clear();
    const body = await request(s);
    expect(await answered(await link(s, body))).toEqual([409, 'google_address_needed']);
    s.issuer.addresses.set(s.added.sub, address);
    expect((await link(s, body)).status).toBe(200);
  });

  it.each(['email', 'google'] as const)('adding %s whose address already has the other method’s wallet is refused; a sign-in with a wallet of its own as before', async (adds) => {
    const s = await setup(adds);
    const theirs = adds === 'google' ? `email:${s.issuer.addresses.get(s.added.sub)}` : 'google:g1';
    if (adds === 'email') s.issuer.addresses.set('g1', s.added.sub);
    s.issuer.marks.push({ scopeId: s.app.scope, signIn: theirs, markId: 'w'.repeat(22), hasWallet: true });
    const res = await link(s, await request(s));
    expect([res.status, await json(res)]).toEqual([409, expect.objectContaining({ code: 'other_sign_in_has_wallet', method: adds === 'google' ? 'email' : 'google' })]);

    const own = await setup(adds);
    own.near.identities.set(`${own.added.provider}#${own.added.sub}`, { status: 'own', opened: true });
    const mine = await link(own, await request(own));
    expect([mine.status, await json(mine)]).toEqual([422, expect.objectContaining({ code: 'link_refused', reason: 'has_wallet' })]);
    expect([own.issuer.checks, own.near.sent, s.near.sent]).toEqual([[], [], []]);
  });

  it('the address of the wallet’s own root doesn’t stand in the way: adding the other method at the same address goes', async () => {
    const s = await setup('email');
    s.issuer.addresses.set(s.root.sub, s.added.sub);
    s.issuer.marks.push({ scopeId: s.app.scope, signIn: signIn(s.root), markId: 'w'.repeat(22), hasWallet: true });
    expect((await link(s, await request(s))).status).toBe(200);
  });

  it('`noGoogleHere` goes with an added email only, is true or absent, reaches the issuer and is never relayed', async () => {
    const s = await setup('email');
    s.issuer.onCheck = (b) => (b.noGoogleHere ? { v: 1, result: 'open', marked: true, how: 'first' } : { v: 1, result: 'refused', reason: 'google_unknown' });
    const body = await request(s);
    expect(await answered(await link(s, body))).toEqual([409, 'google_wallet_unknown']);
    expect(await answered(await link(s, { ...body, noGoogleHere: false }))).toEqual([400, 'bad_request']);
    expect((await link(s, { ...body, noGoogleHere: true })).status).toBe(200);
    expect(Object.keys(s.near.sent[0]!.args).sort()).toEqual(['account_jwt', 'epoch', 'new_jwt', 'salt', 'scope_id']);
    // Google added to an email wallet: the email token is the account's side, which nobody is asked about.
    const g = await setup('google');
    expect(await answered(await link(g, { ...(await request(g)), noGoogleHere: true }))).toEqual([400, 'bad_request']);
    expect([g.issuer.checks, g.near.sent]).toEqual([[], []]);
    expect(toLinkBody('/v1/link/cancel', { jwt: 'a.b.c', memberKey: 'a'.repeat(64), epoch: 0, salt: bytes(16, 1), noGoogleHere: true })).toHaveProperty('error');
  });

  it('nothing is added without a certain answer: no binding, an error, no switch', async () => {
    const s = await setup('email');
    const body = await request(s);
    expect(await answered(await link(s, body, { EMAIL_ISSUER: undefined as unknown as Fetcher }))).toEqual([503, 'wallet_check_unavailable']);
    s.issuer.onCheck = () => new Response(null, { status: 500 });
    expect(await answered(await link(s, body))).toEqual([503, 'wallet_check_unavailable']);
    // Three an account and minute, refused ones included.
    const t = await setup('email');
    const DB = dbWith((sql) => (sql.includes('FROM one_wallet WHERE id = 1') ? new Error('D1 down') : undefined));
    expect(await answered(await link(t, await request(t), { DB }))).toEqual([503, 'wallet_check_unavailable']);
    expect([s.near.sent, t.near.sent, t.issuer.checks]).toEqual([[], [], []]);
  });

  it('an app without Google takes no Google sign-in to add, and asks nobody', async () => {
    const s = await setup('google', { methods: 'email' });
    expect(await answered(await link(s, await request(s)))).toEqual([403, 'login_method_disabled']);
    expect([s.issuer.checks, s.near.sent]).toEqual([[], []]);
  });
});

describe('an account without a wallet', () => {
  const two = { NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/b`]) } as Partial<typeof env>;
  /** The second NEAR provider says something else about this sign-in, or nothing. */
  function secondSays(s: Setup, who: { sub: string }, change: Json | null): { asked: unknown[] } {
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    const asked: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await real(input, init);
      const params = typeof init?.body === 'string' ? ((JSON.parse(init.body) as Json).params as Json | undefined) : undefined;
      if (String(input) !== `${env.NEAR_RPC}/b` || params?.method_name !== 'get_identity') return res;
      const args = JSON.parse(atob(params.args_base64 as string)) as Json;
      if (args.sub !== who.sub) return res;
      asked.push(params.finality);
      if (!change) return new Response('down', { status: 503 });
      const body = (await res.json()) as { result: { result: number[] } };
      const view = JSON.parse(new TextDecoder().decode(new Uint8Array(body.result.result))) as Json;
      body.result.result = [...new TextEncoder().encode(JSON.stringify({ ...view, ...change }))];
      return Response.json(body);
    });
    return { asked };
  }

  it.each(['email', 'google'] as const)('takes no %s: `wallet_not_open`, nobody asked, nothing sent or counted, and the request is free again once it has one', async (adds) => {
    const s = await setup(adds, { opened: false });
    // A mark saying otherwise doesn't help: only NEAR's word counts.
    s.issuer.marks.push({ scopeId: s.app.scope, signIn: signIn(s.root), markId: 'w'.repeat(22), hasWallet: true });
    const body = await request(s);
    expect(await answered(await link(s, body))).toEqual([409, 'wallet_not_open']);
    expect([s.issuer.checks, s.near.sent, await counted(s.app.id)]).toEqual([[], [], {}]);
    s.near.identities.set(`${s.root.provider}#${s.root.sub}`, { status: 'own', opened: true });
    expect((await link(s, body)).status).toBe(200);
  });

  it('is read at the final block on both providers; one that differs, answers about another sign-in or is down is no answer', async () => {
    const s = await setup('email');
    const body = await request(s);
    for (const change of [{ opened: false }, { key: 'b'.repeat(64) }, null]) {
      const second = secondSays(s, s.root, change);
      expect(await answered(await link(s, body, two)), JSON.stringify(change)).toEqual([502, 'near_unavailable']);
      expect(second.asked).toEqual(['final']);
      vi.restoreAllMocks();
      s.near.install();
    }
    expect([s.issuer.checks, s.near.sent]).toEqual([[], []]);
    expect((await link(s, body, two)).status).toBe(200);
    // Both say there is none: a certain no.
    s.near.identities.set(`google#${s.root.sub}`, { status: 'own', opened: false });
    expect(await answered(await link(s, await request(s), two))).toEqual([409, 'wallet_not_open']);
  });

  it('the contract’s own refusals keep their answers first', async () => {
    const s = await setup('email', { opened: false });
    expect(await answered(await link(s, { ...(await request(s)), epoch: 1 }))).toEqual([422, 'link_refused']);
  });

  it.each(['off', 'report'] as const)('%s: added as today, and the account’s own sign-in is known to the check too, so it never looks unused later', async (state) => {
    await setSwitch(state);
    for (const adds of ['email', 'google'] as const) {
      const s = await setup(adds, { opened: false });
      expect((await link(s, await request(s))).status).toBe(200);
      const known = state === 'off' ? (await listed(s.app.scope)).map(signIn) : s.issuer.marks.map((m) => m.signIn);
      expect(known.sort()).toEqual([signIn(s.root), signIn(s.added)].sort());
    }
  });
});

describe('while the check doesn’t decide', () => {
  /** What is asked of NEAR for one add, in order, and what is sent and answered. */
  async function run(state: 'off' | 'report' | 'on') {
    await setSwitch(state);
    clearViewCaches();
    clearLinkViewCaches();
    const s = await setup('email');
    const res = await link(s, await request(s));
    const body = await json(res);
    return { s, status: res.status, body: { ...body, requestId: '-', nearTx: '-', result: { effectiveAtMs: typeof (body.result as Json).effectiveAtMs } }, views: s.near.viewCalls.map((v) => v.method), sent: s.near.sent.map((t) => [t.method, Object.keys(t.args), t.gas]) };
  }

  it('off: listed before it is sent, the issuer not asked; report: marked, never refused. Same answer, same reads of NEAR, same transaction', async () => {
    const off = await run('off');
    expect(off.s.issuer.checks).toEqual([]);
    expect(await listed(off.s.app.scope)).toEqual([expect.objectContaining({ ...off.s.added, copied_at: null })]);
    expect(await counted(off.s.app.id)).toEqual({ listed: 1, link: 1 });
    const report = await run('report');
    expect(report.s.issuer.checks).toEqual([expect.objectContaining({ mode: 'report', joins: report.s.root })]);
    for (const x of [off, report]) {
      expect(x.status).toBe(200);
      expect(x.body).toEqual({ result: { effectiveAtMs: 'number' }, nearTx: '-', requestId: '-' });
      // Each side is read once, as ever (the last one is the wallet directory's, after the answer).
      expect(x.views.filter((v) => v === 'get_identity' || v === 'get_account')).toEqual(['get_identity', 'get_account', 'get_identity', 'get_account', 'get_account']);
    }
    expect(report.sent).toEqual(off.sent);
    expect((await run('on')).views.filter((v) => v === 'get_identity')).toHaveLength(3);
  });

  it('report: what the check would have refused is counted and sent all the same; without an answer it goes on the list', async () => {
    await setSwitch('report');
    const s = await setup('google');
    s.issuer.onCheck = () => ({ v: 1, result: 'open', marked: true, how: 'first', would: 'has_wallet' });
    expect((await link(s, await request(s))).status).toBe(200);
    expect(await counted(s.app.id)).toEqual({ link: 1, 'would:has_wallet': 1 });
    const t = await setup('google');
    t.issuer.onCheck = () => new Response(null, { status: 500 });
    expect((await link(t, await request(t))).status).toBe(200);
    expect(await listed(t.app.scope)).toHaveLength(1);
    expect(await counted(t.app.id)).toEqual({ link: 1, listed: 1, 'would:unavailable': 1 });
  });

  it('closing: refused for the moment, as a new wallet is', async () => {
    await setSwitch('closing');
    const s = await setup('email');
    const body = await request(s);
    expect(await answered(await link(s, body))).toEqual([503, 'wallet_check_unavailable']);
    expect([s.issuer.checks, s.near.sent]).toEqual([[], []]);
    await setSwitch('off');
    expect((await link(s, body)).status).toBe(200);
  });

  it('cancel and unlink are never checked: a waiting link can be cancelled whatever the switch says', async () => {
    await setSwitch('closing');
    const s = await setup('email');
    const readsSwitch = vi.fn();
    const DB = dbWith((sql) => (sql.includes('one_wallet') ? (readsSwitch(), new Error('not asked')) : undefined));
    for (const path of ['cancel', 'unlink']) {
      const body = { jwt: await token(s, s.root, 'n'.repeat(43)), memberKey: 'a'.repeat(64), epoch: 0, salt: bytes(16, 1) };
      const res = await call(`/v1/link/${path}`, { headers: hanaHeaders(s.app), body, env: { ...emailEnv(), ...s.issuer.bindings, DB } });
      expect([res.status, await json(res)]).toEqual([422, expect.objectContaining({ reason: 'no_such_member' })]);
    }
    expect(readsSwitch).not.toHaveBeenCalled();
  });
});

describe('how an attempt ends', () => {
  const gone: PoolRelayResult = { ok: false, status: 504, code: 'near_unavailable', error: 'x', notSent: true } as PoolRelayResult;
  const lost: PoolRelayResult = { ok: false, status: 504, code: 'timeout', error: 'x', nearTx: 'tx' } as PoolRelayResult;
  const relayers = (a: PoolRelayResult | Error): Partial<typeof env> => ({
    RELAYER_KEY: { idFromName: (x: string) => x, get: () => ({ relay: async () => (a instanceof Error ? Promise.reject(a) : a) }) } as unknown as typeof env.RELAYER_KEY,
  });

  it.each([
    ['nothing was sent', gone, 0],
    ['nobody knows', lost, 1],
    ['the relay object broke off', new Error('Network connection lost.'), 1],
  ] as [string, PoolRelayResult | Error, number][])('%s', async (_name, end, marks) => {
    const s = await setup('email');
    expect((await link(s, await request(s), relayers(end))).status).toBeGreaterThanOrEqual(500);
    expect([s.issuer.marks.length, s.issuer.results.map((r) => r.outcome)]).toEqual([marks, marks ? [] : ['not_sent']]);
  });

  it('the contract refused it: the mark stays until the token ends', async () => {
    const s = await setup('email');
    s.near.contract.link_identity = () => panic('Wrong epoch');
    expect((await link(s, await request(s))).status).toBeGreaterThanOrEqual(400);
    expect([s.issuer.marks.length, s.issuer.results]).toEqual([1, []]);
  });

  it('the account’s limit: refused with 429 whatever the check says, the mark taken back and the request free again', { timeout: MINUTE_WAIT_LIMIT_MS }, async () => {
    await minuteHeadroom(15_000);
    const s = await setup('email');
    const w = linkRootWindow(s.app.scope, ikSync(s.app.scope, s.root.provider, s.root.sub), true);
    for (let i = 0; i < LINK_ADDS_PER_ROOT_MINUTE; i++) await limiter(env, w.subject).hit(w.limits, Date.now());
    const body = await request(s);
    expect(await answered(await link(s, body))).toEqual([429, 'rate_limited']);
    expect([s.issuer.checks.length, s.issuer.results.map((r) => r.outcome), s.issuer.marks, s.near.sent]).toEqual([1, ['not_sent'], [], []]);
    await limiter(env, w.subject).unhit(w.limits, Date.now());
    expect((await link(s, body)).status).toBe(200);
  });
});

describe('what a refused add costs, and what is counted', () => {
  /** Whether at least `max` places of a day window are taken. */
  const used = async (subject: string, max: number): Promise<boolean> => {
    const [day, now] = [[{ name: 'day', windowMs: DAY, max }], Date.now()];
    if (!(await limiter(env, subject).hit(day, now)).ok) return true;
    await limiter(env, subject).unhit(day, now);
    return false;
  };

  it('the check says no: the places of the app and of everybody are given back, the account’s own stays taken', { timeout: MINUTE_WAIT_LIMIT_MS }, async () => {
    await minuteHeadroom(15_000);
    const s = await setup('google');
    const address = s.issuer.addresses.get(s.added.sub)!;
    s.issuer.addresses.clear();
    const body = await request(s);
    const app = `app:${s.app.id}:link-adds`;
    const everybody = async (): Promise<number> => {
      let n = 0;
      while (await used('link-global', n + 1)) n++;
      return n;
    };
    const before = await everybody();
    for (let i = 0; i < 2; i++) expect(await answered(await link(s, body))).toEqual([409, 'google_address_needed']);
    expect([await used(app, 1), await everybody()]).toEqual([false, before]);
    s.issuer.addresses.set(s.added.sub, address);
    expect((await link(s, body)).status).toBe(200);
    expect([await used(app, 1), await used(app, 2), await everybody()]).toEqual([true, false, before + 1]);
    // Its three of this minute are gone, refused ones included.
    expect(await answered(await link(s, await request(s)))).toEqual([429, 'rate_limited']);
  });

  it('a link is counted as one, and as waiting in its scope; one that nobody knows the end of isn’t waiting', async () => {
    const s = await setup('email');
    expect((await link(s, await request(s))).status).toBe(200);
    expect([await counted(s.app.id), await counted(s.app.scope)]).toEqual([{ link: 1 }, { link_waits: 1 }]);
    const lost = await setup('email');
    lost.near.contract.link_identity = () => panic('Wrong epoch');
    await link(lost, await request(lost));
    expect([await counted(lost.app.id), await counted(lost.app.scope)]).toEqual([{ link: 1 }, {}]);
    // Only marks are taken off the hourly count: a listed one isn't in it.
    await setSwitch('off');
    const off = await setup('email');
    await link(off, await request(off));
    expect(await counted(off.app.scope)).toEqual({});
    // In report an account's side without a wallet is marked too: two marks wait.
    await setSwitch('report');
    const both = await setup('email', { opened: false });
    await link(both, await request(both));
    expect(await counted(both.app.scope)).toEqual({ link_waits: 2 });
    expect((await env.DB.prepare("SELECT hour_ms FROM one_wallet_hours WHERE who = ?1").bind(both.app.scope).first<{ hour_ms: number }>())!.hour_ms).toBe(jobHourOf(Date.now()));
  });
});

describe('at the same moment', { retry: 0 }, () => {
  it('one request twice: relayed once, and the copy that sent nothing leaves the other’s mark', async () => {
    const s = await setup('email');
    const body = await request(s);
    const codes = await Promise.all([link(s, body), link(s, body)].map(async (r) => answered(await r)));
    expect(codes.sort()).toEqual([[200, undefined], [409, 'link_in_flight']]);
    expect([s.near.sent.length, s.issuer.marks.length]).toEqual([1, 1]);
  });

  it('two wallets add the two methods of one address: one is refused', async () => {
    const a = await setup('email');
    const b = wallet(a, 'google');
    a.issuer.addresses.set(b.added.sub, a.added.sub);
    const ends = await Promise.all([link(a, await request(a)), link(b, await request(b))].map(async (r) => answered(await r)));
    expect(ends.map((e) => e[0]).sort()).toEqual([200, 409]);
    expect(ends).toContainEqual([409, 'other_sign_in_in_use']);
    expect([a.near.sent.length, a.issuer.marks.length]).toEqual([1, 1]);
  });
});

describe('logs', () => {
  it('say how the check ended, and never whose sign-in it was', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')));
    const s = await setup('google');
    s.issuer.onCheck = () => ({ v: 1, result: 'refused', reason: 'in_use', method: 'email' });
    const body = await request(s);
    await link(s, body);
    const none = await setup('email', { opened: false });
    const second = await request(none);
    await link(none, second);
    const text = lines.join('\n');
    expect(text).toMatch(/"walletCheck":"in_use"/u);
    expect(text).toContain('wallet_not_open');
    for (const secret of [s.root.sub, s.added.sub, none.root.sub, none.added.sub, body.newJwt as string, body.accountJwt as string, second.accountJwt as string, s.issuer.checks[0]!.markId]) expect(text).not.toContain(secret);
  });
});
