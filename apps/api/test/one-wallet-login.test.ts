// The check before a new Google or email wallet at POST /v1/login (src/one-wallet.ts): when the email issuer is asked,
// what it is asked, what each answer does, how each end is told, and that nobody who has a wallet waits for any of it.
// The issuer here is a stand-in that reads with the shared contract's own parsers (one-wallet-helpers.ts).
import type { WalletCheckRequest } from '@hana-id/console-core';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex, sha256 } from '../src/bytes.ts';
import { type CheckAt, NewWalletAttempt, type NewWalletAsk, SWITCH_MAX_AGE_MS, type SwitchRead } from '../src/one-wallet.ts';
import type { PoolRelayResult } from '../src/relayer-pool.ts';
import { autoLinkNonce, ckdPayload, linkedCkdPayload, sessionNonce, sessionNoncePreimage } from '../src/session-crypto.ts';
import { clearViewCaches } from '../src/views.ts';
import { emailAud, emailEnv, emailToken, ikSync, setLoginMethods, withEmail } from './email-helpers.ts';
import { appHeaders, bytes, call, chain, newSessionKey, seedApp, seedPlan, signSession, uid } from './helpers.ts';
import { appKey, hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';
import { panic } from './near-mock.ts';
import { FakeIssuer, counted, dbWith, emailSubOf, listed, setSwitch } from './one-wallet-helpers.ts';

type Json = Record<string, unknown>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;
const answered = async (res: Response): Promise<[number, unknown]> => [res.status, (await json(res)).code];

beforeEach(async () => {
  clearViewCaches();
  await setSwitch('on');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await setSwitch('off');
});

const uniqueEmail = (): string => emailSubOf(uid().replace(/[^A-Za-z0-9]/gu, '').slice(0, 20));

/** An app with its own Google client and email on, links open on the chain, and an issuer that knows Google's address. */
async function setup(methods = 'google,email', plan?: string) {
  const app = await seedApp(plan ? { plan } : {});
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = withEmail(withCombinedCall(chain({ [aud]: app.scope })), [app.scope]);
  const createGoogle = near.contract.create_session!;
  near.contract.create_session = (a, tx) => {
    const jwt = a.jwt as string;
    if (!jwt.startsWith('{')) return createGoogle(a, tx);
    const { sub } = JSON.parse(atob((JSON.parse(jwt) as { payload: string }).payload.replace(/-/gu, '+').replace(/_/gu, '/'))) as { sub: string };
    return { path: `${a.scope_id}#email#${sub}#${a.key_index}`, scope_id: a.scope_id, expires_at_ms: a.expires_at_ms, max_uses: a.max_uses, used: 0 };
  };
  await setLoginMethods(app.id, methods);
  const issuer = new FakeIssuer();
  const google = `g${uid()}`;
  const email = uniqueEmail();
  issuer.addresses.set(google, email);
  return { app, aud, near, issuer, google, email };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const googleBody = (s: Setup, extra: Json = {}, sub = s.google): Promise<Json> => loginBody(s.app.scope, s.aud, {}, { sub }).then((b) => ({ ...b, ...extra }));

async function emailBody(s: Setup, extra: Json = {}, sub = s.email): Promise<Json> {
  const key = appKey();
  const b = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + 3_600_000, salt: bytes(16, 3), keyIndex: 0, maxUses: 1 };
  const jwt = await emailToken({ aud: emailAud(s.app.scope), sub, nonce: await sessionNonce({ signer: env.SIGNER_ACCOUNT, scopeId: s.app.scope, ...b }) });
  return { ...b, jwt, pk1: key.pk1, pk2: key.pk2, signature: await signSession(b.sessionPublicKey, 1, ckdPayload(key.pk1, key.pk2)), ...extra };
}

/** A Google sign-in that carries the email token which joins it: `join` 1, Google joins the email wallet; 2, the reverse. */
async function linkedBody(s: Setup, join: 1 | 2, immediate = true): Promise<Json> {
  const key = appKey();
  const b = await loginBody(s.app.scope, s.aud, {}, { sub: s.google }, key);
  const input = { signer: env.SIGNER_ACCOUNT, scopeId: s.app.scope, sessionPublicKey: b.sessionPublicKey as number[], expiresAtMs: b.expiresAtMs as number, keyIndex: 0, maxUses: 1, salt: b.salt as number[] };
  const g = fromHex(ikSync(s.app.scope, 'google', s.google));
  const e = fromHex(ikSync(s.app.scope, 'email', s.email));
  const nonce = await autoLinkNonce({ signer: env.SIGNER_ACCOUNT, scopeId: s.app.scope, sessionHash: await sha256(sessionNoncePreimage(input)), sessionIk: g, join, joinerIk: join === 1 ? g : e, targetRootIk: join === 1 ? e : g, targetEpoch: 0, immediate });
  const linkJwt = await emailToken({ aud: emailAud(s.app.scope), sub: s.email, nonce });
  return { ...b, linkJwt, linkImmediate: immediate, signature: await signSession(b.sessionPublicKey as number[], 1, await linkedCkdPayload(key.pk1, key.pk2, linkJwt, immediate)) };
}

const login = (s: Setup, body: unknown, o: { bindings?: Partial<typeof env>; exec?: ExecutionContext } = {}): Promise<Response> =>
  call('/v1/login', { headers: hanaHeaders(s.app), body, env: { ...emailEnv(), ...s.issuer.bindings, ...o.bindings }, ...(o.exec ? { exec: o.exec } : {}) });

/** Relayer key objects that answer `answers` in turn, whatever key is asked. */
function relayers(answers: (PoolRelayResult | Error | Promise<PoolRelayResult>)[]): { bindings: Partial<typeof env>; asked: () => number } {
  let n = 0;
  const stub = {
    warm: async () => undefined,
    relay: async () => {
      const a = answers[Math.min(n++, answers.length - 1)]!;
      if (a instanceof Error) throw a;
      return a;
    },
  };
  return { bindings: { RELAYER_KEY: { idFromName: (x: string) => x, get: () => stub } as unknown as typeof env.RELAYER_KEY }, asked: () => n };
}

describe('while the check decides (`on`)', () => {
  it('a new Google wallet: the issuer is asked once, with the sign-in and its token’s own end; it is sent, and the wallet is reported', async () => {
    const s = await setup();
    const body = await googleBody(s);
    const res = await login(s, body);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const exp = (JSON.parse(atob((body.jwt as string).split('.')[1]!.replace(/-/gu, '+').replace(/_/gu, '/'))) as { exp: number }).exp;
    expect(s.issuer.checks).toEqual([
      { v: 1, mode: 'on', scopeId: s.app.scope, complete: false, markId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u) as string, marks: [{ provider: 'google', sub: s.google, tokenEndMs: exp * 1000 }], joins: null, unread: false, noGoogleHere: false },
    ]);
    expect(s.issuer.results).toEqual([{ v: 1, scopeId: s.app.scope, markId: s.issuer.checks[0]!.markId, outcome: 'has_wallet' }]);
    expect(s.near.sent).toHaveLength(1);
    expect(s.near.sent[0]!.args).not.toHaveProperty('noGoogleHere');
    expect(await listed(s.app.scope)).toEqual([]);
    expect(await counted(s.app.id)).toEqual({ new: 1 });
  });

  it('the person’s other sign-in is refused, first while its end is unknown and then because it has a wallet, both ways round', async () => {
    const s = await setup();
    s.issuer.marks.push({ scopeId: s.app.scope, signIn: `google:${s.google}`, markId: 'a'.repeat(22), hasWallet: false });
    const first = await login(s, await emailBody(s));
    expect([first.status, await json(first)]).toEqual([409, expect.objectContaining({ code: 'other_sign_in_in_use', method: 'google' })]);
    s.issuer.marks[0]!.hasWallet = true;
    const second = await login(s, await emailBody(s));
    expect([second.status, await json(second)]).toEqual([409, expect.objectContaining({ code: 'other_sign_in_has_wallet', method: 'google' })]);
    s.issuer.marks = [{ scopeId: s.app.scope, signIn: `email:${s.email}`, markId: 'b'.repeat(22), hasWallet: true }];
    expect(await json(await login(s, await googleBody(s)))).toMatchObject({ code: 'other_sign_in_has_wallet', method: 'email' });
    expect(s.near.sent).toEqual([]);
    expect(await counted(s.app.id)).toEqual({ 'refused:in_use': 1, 'refused:has_wallet': 2 });
    // The refused attempts left nothing behind, and took nothing of the other sign-in's away.
    expect(s.issuer.marks.map((m) => m.signIn)).toEqual([`email:${s.email}`]);
  });

  it('every refusal has its own code, and what the page needs to go on', async () => {
    const s = await setup();
    const cases: [Json, number, Json][] = [
      [{ reason: 'has_wallet', method: 'email', root: 'passkey' }, 409, { code: 'other_sign_in_has_wallet', method: 'email', root: 'passkey' }],
      [{ reason: 'in_use', method: 'email' }, 409, { code: 'other_sign_in_in_use', method: 'email' }],
      [{ reason: 'no_address' }, 409, { code: 'google_address_needed' }],
      [{ reason: 'google_unknown' }, 409, { code: 'google_wallet_unknown' }],
      [{ reason: 'link_pending' }, 409, { code: 'link_pending' }],
      [{ reason: 'unavailable' }, 503, { code: 'wallet_check_unavailable' }],
    ];
    for (const [reply, status, expected] of cases) {
      s.issuer.onCheck = () => Response.json({ v: 1, result: 'refused', ...reply });
      const res = await login(s, await googleBody(s));
      const { error, requestId: _r, ...rest } = await json(res);
      expect([res.status, rest], String(reply.reason)).toEqual([status, expected]);
      expect(error).toEqual(expect.any(String));
      expect(res.headers.get('retry-after')).toBe(status === 503 ? '2' : null);
    }
    expect(s.near.sent).toEqual([]);
  });

  it('a late address: `google_address_needed`, then the very same body opens the wallet', async () => {
    const s = await setup();
    s.issuer.addresses.delete(s.google);
    const body = await googleBody(s);
    expect(await answered(await login(s, body))).toEqual([409, 'google_address_needed']);
    s.issuer.addresses.set(s.google, s.email);
    expect((await login(s, body)).status).toBe(200);
    expect(s.near.sent).toHaveLength(1);
  });

  it('nothing opens without a certain answer: no binding, an error, a refusal to connect, an answer outside the contract', async () => {
    const s = await setup();
    const unavailable = async (bindings: Partial<typeof env> = {}): Promise<void> => expect(await answered(await login(s, await googleBody(s), { bindings }))).toEqual([503, 'wallet_check_unavailable']);
    await unavailable({ EMAIL_ISSUER: undefined });
    for (const reply of [
      () => new Response('x', { status: 500 }),
      () => new Response(null, { status: 404 }),
      () => new Response('not json', { status: 200 }),
      () => Response.json({ v: 1, result: 'open' }),
      () => Response.json({ v: 1, result: 'open', marked: true, how: 'first', extra: 1 }),
      () => Response.json({ v: 1, result: 'refused', reason: 'has_wallet' }),
      () => Response.json({ v: 1, result: 'open', marked: true, how: 'first' }, { status: 201 }),
      () => Promise.reject(new Error('connection refused')),
    ]) {
      s.issuer.onCheck = reply;
      await unavailable();
    }
    expect(s.near.sent).toEqual([]);
    expect(await counted(s.app.id)).toEqual({ 'refused:unavailable': 9 });
  });

  it('an answer after 2 seconds is too late: refused, and the mark it wrote is taken back only once it is there', async () => {
    const s = await setup();
    const order: string[] = [];
    s.issuer.onCheck = async (body) => {
      await new Promise((r) => setTimeout(r, 2600));
      s.issuer.write(body);
      order.push('marked');
      return { v: 1, result: 'open', marked: true, how: 'first' };
    };
    const started = performance.now();
    const waits: Promise<unknown>[] = [];
    const exec = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException: () => undefined } as unknown as ExecutionContext;
    const res = await login(s, await googleBody(s), { exec });
    expect(await answered(res)).toEqual([503, 'wallet_check_unavailable']);
    expect(performance.now() - started).toBeLessThan(2550);
    expect(order).toEqual([]);
    await Promise.all(waits);
    expect(order).toEqual(['marked']);
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(['not_sent']);
    expect(s.issuer.marks).toEqual([]);
    expect(s.near.sent).toEqual([]);
  });

  it('a caller that goes away: the context is held before the mark is asked for, and the end is told from there', async () => {
    const s = await setup();
    const waits: Promise<unknown>[] = [];
    let heldAtCheck = 0;
    s.issuer.onCheck = (body) => {
      heldAtCheck = waits.length;
      return s.issuer.judge(body);
    };
    const exec = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException: () => undefined } as unknown as ExecutionContext;
    let relayed!: (r: PoolRelayResult) => void;
    const relay = relayers([new Promise<PoolRelayResult>((r) => (relayed = r))]);
    void login(s, await googleBody(s), { exec, bindings: relay.bindings });
    await vi.waitFor(() => expect(relay.asked()).toBe(1), 5000);
    // The relay's own warm-up is one of them; the attempt is the other.
    expect(heldAtCheck).toBeGreaterThanOrEqual(2);
    expect(s.issuer.results).toEqual([]);
    relayed({ ok: true, result: { big_y: 'bls12381g1:Y', big_c: 'bls12381g1:C' }, nearTx: 't' } as PoolRelayResult);
    for (let n = 0; n !== waits.length; ) {
      n = waits.length;
      await Promise.allSettled([...waits]);
    }
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(['has_wallet']);
  });

  it('`noGoogleHere` and `ahead` belong to one kind of sign-in each, are true or absent, and reach the issuer or the switch only', async () => {
    const s = await setup();
    for (const body of [await googleBody(s, { noGoogleHere: true }), await emailBody(s, { noGoogleHere: false }), await emailBody(s, { ahead: true }), await googleBody(s, { ahead: 'yes' })]) {
      expect(await answered(await login(s, body))).toEqual([400, 'bad_request']);
    }
    expect(s.issuer.checks).toEqual([]);
    expect((await login(s, await emailBody(s, { noGoogleHere: true }))).status).toBe(200);
    expect(s.issuer.checks[0]!.noGoogleHere).toBe(true);
    expect(s.near.sent[0]!.args).not.toHaveProperty('noGoogleHere');
  });

  it('`noGoogleHere` goes with an email token in either place: a Google sign-in with its email link gets past `google_unknown` with it', async () => {
    const s = await setup();
    s.near.identities.set(`email#${s.email}`, { status: 'own', opened: true });
    s.issuer.onCheck = (b) => (b.noGoogleHere ? { v: 1, result: 'open', marked: true, how: 'joined' } : { v: 1, result: 'refused', reason: 'google_unknown' });
    const body = await linkedBody(s, 1);
    expect(await answered(await login(s, body))).toEqual([409, 'google_wallet_unknown']);
    expect((await login(s, { ...body, noGoogleHere: true })).status).toBe(200);
    expect(s.near.sent).toHaveLength(1);
    expect(s.near.sent[0]!.args).not.toHaveProperty('noGoogleHere');
  });

  it('the issuer is told each token’s own end, to the second: a mark that ended too early would let the other sign-in in', async () => {
    const s = await setup();
    s.near.identities.set(`email#${s.email}`, { status: 'own', opened: true });
    const body = await linkedBody(s, 1);
    const exp = (payload: string): number => (JSON.parse(atob(payload.replace(/-/gu, '+').replace(/_/gu, '/'))) as { exp: number }).exp;
    const ends = [exp((body.jwt as string).split('.')[1]!) * 1000, exp((JSON.parse(body.linkJwt as string) as { payload: string }).payload) * 1000];
    expect((await login(s, body)).status).toBe(200);
    expect(s.issuer.checks[0]!.marks.map((m) => m.tokenEndMs)).toEqual(ends);
    // The same at off, where the list says it.
    await setSwitch('off');
    const other = await setup();
    const alone = await emailBody(other);
    expect((await login(other, alone)).status).toBe(200);
    expect((await listed(other.app.scope))[0]!.token_end_ms).toBe(exp((JSON.parse(alone.jwt as string) as { payload: string }).payload) * 1000);
  });
});

describe('how an attempt ends (what the issuer is told)', () => {
  const gone = { ok: false, status: 504, code: 'timeout', error: 'x', notSent: true } as const;
  const sentAndLost = { ok: false, status: 504, code: 'timeout', error: 'x', nearTx: 'tx' } as const;

  it.each([
    ['the key step failed after the session opened', 'has_wallet'],
    ['the contract refused it', null],
  ] as const)('%s', async (name, outcome) => {
    const s = await setup();
    if (outcome === null) s.near.contract.create_session_and_derive = () => panic('Token is expired');
    else withCombinedCall(s.near, { ckd: 'fail' });
    const res = await login(s, await googleBody(s));
    expect(res.status).not.toBe(200);
    if (outcome) expect((await json(res)).code).toBe('ckd_failed');
    expect(s.near.sent, name).toHaveLength(1);
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(outcome ? [outcome] : []);
    expect(s.issuer.marks).toHaveLength(1);
  });

  it.each([
    ['neither key sent it', [gone, gone], ['not_sent'], 0],
    ['the first key sent it, the second did not', [{ ...sentAndLost, code: 'relayer_busy', status: 503 } as PoolRelayResult, gone], [], 1],
    ['the first key did not, the second sent it', [{ ...gone, code: 'relayer_busy', status: 503 } as PoolRelayResult, sentAndLost], [], 1],
    ['nobody knows', [sentAndLost], [], 1],
    ['the relay object broke off', [new Error('Network connection lost.')], [], 1],
  ] as [string, (PoolRelayResult | Error)[], string[], number][])('%s', async (_name, answers, results, marks) => {
    const s = await setup();
    const relay = relayers(answers);
    const res = await login(s, await googleBody(s), { bindings: relay.bindings });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(relay.asked()).toBeGreaterThan(0);
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(results);
    expect(s.issuer.marks).toHaveLength(marks);
  });

  it('no relayer key in this env: nothing was sent', async () => {
    const s = await setup();
    const res = await login(s, await googleBody(s), { bindings: { RELAYER_KEYS: undefined as unknown as string } });
    expect(await answered(res)).toEqual([503, 'relayer_unconfigured']);
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(['not_sent']);
    expect(s.issuer.marks).toEqual([]);
  });

  it('the app’s quota refuses, or can’t be read: nothing is sent and the mark is taken back', async () => {
    const plan = `p${uid()}`;
    await seedPlan(plan, 1, 1000, 1000);
    const s = await setup('google,email', plan);
    const owner = `g${uid()}`;
    s.near.identities.set(`google#${owner}`, { status: 'own', opened: true });
    expect((await login(s, await googleBody(s, {}, owner))).status, 'the only place').toBe(200);
    const body = await googleBody(s);
    const over = await login(s, body);
    expect(over.status).toBe(429);
    expect(s.issuer.results.at(-1)!.outcome).toBe('not_sent');
    expect(s.issuer.marks).toEqual([]);

    const t = await setup();
    const broken = { idFromName: (x: string) => x, get: () => ({ hit: () => Promise.reject(new Error('limiter down')), peek: () => Promise.reject(new Error('limiter down')) }) } as unknown as typeof env.RATE_LIMITER;
    const res = await login(t, await googleBody(t), { bindings: { RATE_LIMITER: broken } });
    expect(res.status).toBeGreaterThanOrEqual(500);
    if (t.issuer.checks.length) expect(t.issuer.results.map((r) => r.outcome)).toEqual(['not_sent']);
    expect(t.issuer.marks).toEqual([]);
    expect([...s.near.sent.slice(1), ...t.near.sent]).toEqual([]);
  });

  describe('a sign-in the check refuses gives its place in the app’s quota back', () => {
    /** An app with room for `max` sign-ins a minute, and somebody in it who has a wallet. */
    async function small(max: number, perIp = 1000) {
      const plan = `p${uid()}`;
      await seedPlan(plan, max, max, perIp);
      const s = await setup('google,email', plan);
      const owner = async (): Promise<number> => {
        const sub = `g${uid()}`;
        s.near.identities.set(`google#${sub}`, { status: 'own', opened: true });
        return (await login(s, await googleBody(s, {}, sub))).status;
      };
      return { s, owner };
    }

    it.each([
      ['off', 409, 'match_first'],
      ['report', 409, 'match_first'],
      ['closing', 409, 'match_first'],
      ['on', 409, 'google_address_needed'],
    ] as const)('%s: one token sent again and again uses up nothing the others share', async (state, status, code) => {
      const { s, owner } = await small(3);
      await setSwitch(state);
      const body = state === 'on' ? await googleBody(s, {}, `g${uid()}`) : await googleBody(s, { ahead: true });
      for (let i = 0; i < 6; i++) expect(await answered(await login(s, body)), String(i)).toEqual([status, code]);
      expect(s.near.sent).toEqual([]);
      // Every place is still there, and a sign-in that is sent keeps its own.
      expect([await owner(), await owner(), await owner(), await owner()]).toEqual([200, 200, 200, 429]);
    });

    it('many at once: the same token holds one place at most, and all places are free again afterwards', { retry: 0 }, async () => {
      const { s, owner } = await small(2);
      const one = await googleBody(s, {}, `g${uid()}`);
      const same = await Promise.all(Array.from({ length: 8 }, async () => answered(await login(s, one))));
      expect(same).toEqual(Array(8).fill([409, 'google_address_needed']));
      const many = await Promise.all(Array.from({ length: 8 }, async () => answered(await login(s, await googleBody(s, {}, `g${uid()}`)))));
      // Some may have found no room for a moment; those took no place, and give none back.
      for (const m of many) expect([[409, 'google_address_needed'], [429, 'rate_limited']]).toContainEqual(m);
      expect([await owner(), await owner(), await owner()]).toEqual([200, 200, 429]);
    });

    it('a caller that goes away: the place is given back before the request is let go', async () => {
      const { s, owner } = await small(1);
      let answer!: (a: { v: 1; result: 'refused'; reason: 'no_address' }) => void;
      s.issuer.onCheck = () => new Promise((resolve) => (answer = resolve));
      const waits: Promise<unknown>[] = [];
      const exec = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException: () => undefined } as unknown as ExecutionContext;
      void login(s, await googleBody(s), { exec });
      await vi.waitFor(() => expect(s.issuer.checks).toHaveLength(1), 5000);
      answer({ v: 1, result: 'refused', reason: 'no_address' });
      for (let n = 0; n !== waits.length; ) {
        n = waits.length;
        await Promise.allSettled([...waits]);
      }
      s.issuer.onCheck = null;
      expect(await owner()).toBe(200);
    });

    it('the place is counted at the very time it is given back for, so another minute’s is never touched', async () => {
      const s = await setup();
      const real = env.RATE_LIMITER;
      const at: Record<'hit' | 'unhit', (number | undefined)[]> = { hit: [], unhit: [] };
      const RATE_LIMITER = {
        idFromName: (x: string) => x,
        get: (x: string) => {
          const stub = real.get(real.idFromName(x));
          const noted = x.endsWith(`app:${s.app.id}`);
          return {
            hit: (...a: Parameters<typeof stub.hit>) => (noted && at.hit.push(a[1]), stub.hit(...a)),
            unhit: (...a: Parameters<typeof stub.unhit>) => (noted && at.unhit.push(a[1]), stub.unhit(...a)),
          };
        },
      } as unknown as typeof env.RATE_LIMITER;
      expect(await answered(await login(s, await googleBody(s, {}, `g${uid()}`), { bindings: { RATE_LIMITER } }))).toEqual([409, 'google_address_needed']);
      expect(at.unhit).toEqual([expect.any(Number)]);
      expect(at.hit).toEqual(at.unhit);
    });

    it('refusals still count for the IP address that sends them', async () => {
      const { s } = await small(100, 3);
      const body = await googleBody(s, {}, `g${uid()}`);
      const got: unknown[] = [];
      for (let i = 0; i < 4; i++) got.push(await answered(await call('/v1/login', { headers: { ...hanaHeaders(s.app), 'cf-connecting-ip': '10.77.1.1' }, body, env: { ...emailEnv(), ...s.issuer.bindings } })));
      expect(got).toEqual([...Array<unknown>(3).fill([409, 'google_address_needed']), [429, 'rate_limited']]);
    });

    it('a place that can’t be given back changes nothing in the answer', async () => {
      const s = await setup();
      const real = env.RATE_LIMITER;
      const RATE_LIMITER = {
        idFromName: (x: string) => x,
        get: (x: string) => {
          const stub = real.get(real.idFromName(x));
          return { hit: (...a: Parameters<typeof stub.hit>) => stub.hit(...a), unhit: () => Promise.reject(new Error('limiter down')) };
        },
      } as unknown as typeof env.RATE_LIMITER;
      expect(await answered(await login(s, await googleBody(s, {}, `g${uid()}`), { bindings: { RATE_LIMITER } }))).toEqual([409, 'google_address_needed']);
    });
  });

  it('the result is sent again once after a failure, and never a third time', async () => {
    const s = await setup();
    s.issuer.onResult = () => new Response(null, { status: 500 });
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(['has_wallet', 'has_wallet']);
  });

  it('nothing is told about an attempt that wrote no mark', async () => {
    const s = await setup();
    s.issuer.onCheck = () => ({ v: 1, result: 'open', marked: false, how: 'known' });
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(s.issuer.results).toEqual([]);
  });
});

/** An attempt on its own, without a request around it. */
function attempt(s: Setup, read: Partial<SwitchRead> & Pick<SwitchRead, 'state'>, ask: Partial<NewWalletAsk> = {}, bindings: Partial<typeof env> = {}): NewWalletAttempt {
  const at: CheckAt = { requestId: 'r', endpoint: '/v1/login', appId: s.app.id, scopeId: s.app.scope };
  return new NewWalletAttempt({ ...env, ...s.issuer.bindings, ...bindings }, undefined, at, Promise.resolve({ ok: true, value: { complete: false, readAtMs: Date.now(), ...read } }), {
    signIns: [{ provider: 'google', sub: s.google, tokenEndMs: Date.now() + 600_000 }],
    joins: null,
    unread: false,
    noGoogleHere: false,
    matchFirst: Promise.resolve(false),
    linkWaits: false,
    ...ask,
  });
}

describe('two copies of one request, and a switch that moves', () => {
  it('the copy that sends nothing takes back its own mark only', async () => {
    const s = await setup();
    const [a, b] = [attempt(s, { state: 'on' }), attempt(s, { state: 'on' })];
    expect([await a.verdict, await b.verdict]).toEqual([{ open: true, how: 'open' }, { open: true, how: 'open' }]);
    expect(s.issuer.marks).toHaveLength(2);
    b.abandon();
    await b.settled();
    expect(s.issuer.marks.map((m) => m.markId)).toEqual([s.issuer.checks[0]!.markId]);
    a.sent(Promise.resolve({ ok: true, result: null } as PoolRelayResult), (r) => r.ok);
    // Once it has been handed to the relay, the request's own end changes nothing any more.
    a.abandon();
    await a.settled();
    expect(s.issuer.marks).toEqual([expect.objectContaining({ hasWallet: true })]);
  });

  it('a server that still holds `off` can’t list any more once the switch is closing: it reads again and refuses', async () => {
    const s = await setup();
    await setSwitch('closing');
    const late = attempt(s, { state: 'off' });
    expect(await late.verdict).toEqual({ open: false, reason: 'unavailable' });
    late.abandon();
    await late.settled();
    expect(await listed(s.app.scope)).toEqual([]);
    expect(s.issuer.checks).toEqual([]);
  });

  it('… and follows the switch when it is already on', async () => {
    const s = await setup();
    const late = attempt(s, { state: 'off' });
    expect(await late.verdict).toEqual({ open: true, how: 'open' });
    expect(s.issuer.checks.map((c) => c.mode)).toEqual(['on']);
    late.abandon();
    await late.settled();
  });

  it('a state read more than 20 seconds ago is read again before it is used', async () => {
    const s = await setup();
    await setSwitch('closing');
    const old = attempt(s, { state: 'on', readAtMs: Date.now() - SWITCH_MAX_AGE_MS - 1 });
    expect(await old.verdict).toEqual({ open: false, reason: 'unavailable' });
    old.abandon();
    await old.settled();
    const fresh = attempt(s, { state: 'on', readAtMs: Date.now() - SWITCH_MAX_AGE_MS + 5000 });
    expect(await fresh.verdict).toMatchObject({ open: true });
    fresh.abandon();
    await fresh.settled();
    expect(s.issuer.checks).toHaveLength(1);
  });

  it('both sign-ins of a login are listed, or neither', async () => {
    const s = await setup();
    await setSwitch('off');
    const end = Date.now() + 3_600_000;
    const both = { signIns: [{ provider: 'google', sub: s.google, tokenEndMs: end }, { provider: 'email', sub: s.email, tokenEndMs: end + 1 }] as NewWalletAsk['signIns'] };
    const a = attempt(s, { state: 'off' }, both);
    expect(await a.verdict).toEqual({ open: true, how: 'listed' });
    expect(await listed(s.app.scope)).toEqual([{ provider: 'email', sub: s.email, token_end_ms: end + 1, copied_at: null }, { provider: 'google', sub: s.google, token_end_ms: end, copied_at: null }]);
    a.abandon();
    await a.settled();
    expect(await listed(s.app.scope)).toEqual([]);
  });

  it('an entry the switch has handed over already is not deleted', async () => {
    const s = await setup();
    await setSwitch('off');
    const a = attempt(s, { state: 'off' });
    await a.verdict;
    await env.DB.prepare('UPDATE one_wallet_unchecked SET copied_at = 1 WHERE scope_id = ?1').bind(s.app.scope).run();
    a.abandon();
    await a.settled();
    expect(await listed(s.app.scope)).toHaveLength(1);
  });
});

describe('off, report and closing', () => {
  it('off: listed before it is sent, and the issuer isn’t asked', async () => {
    const s = await setup();
    await setSwitch('off');
    let listedAtSend = -1;
    const create = s.near.contract.create_session_and_derive!;
    const rows = (): Promise<number> => listed(s.app.scope).then((r) => r.length);
    s.near.onSendTx = async () => {
      listedAtSend = await rows();
      return undefined;
    };
    s.near.contract.create_session_and_derive = create;
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(listedAtSend).toBe(1);
    expect(s.issuer.checks).toEqual([]);
    expect(await listed(s.app.scope)).toEqual([expect.objectContaining({ provider: 'google', sub: s.google, copied_at: null })]);
    expect(await counted(s.app.id)).toEqual({ listed: 1, new: 1 });
  });

  it('off: the list can’t be written, or the switch can’t be read: nothing is sent', async () => {
    const s = await setup();
    await setSwitch('off');
    const noList = dbWith((sql) => (sql.startsWith('INSERT INTO one_wallet_unchecked') ? new Error('D1 down') : undefined));
    const noSwitch = dbWith((sql) => (sql.includes('FROM one_wallet WHERE id = 1') ? new Error('no such table: one_wallet') : undefined));
    for (const DB of [noList, noSwitch]) expect(await answered(await login(s, await googleBody(s), { bindings: { DB } }))).toEqual([503, 'wallet_check_unavailable']);
    await env.DB.exec('DROP TRIGGER one_wallet_no_delete');
    await env.DB.exec('DELETE FROM one_wallet');
    try {
      expect(await answered(await login(s, await googleBody(s)))).toEqual([503, 'wallet_check_unavailable']);
    } finally {
      await env.DB.prepare("INSERT INTO one_wallet (id, state, changed_at, changed_by) VALUES (1, 'off', 0, 'test')").run();
    }
    expect(s.near.sent).toEqual([]);
  });

  it('report: never refused; what the check would have said is counted, each of the four reasons', async () => {
    const s = await setup();
    await setSwitch('report');
    for (const would of ['has_wallet', 'in_use', 'no_address', 'google_unknown'] as const) {
      s.issuer.onCheck = (body) => {
        s.issuer.write(body);
        return { v: 1, result: 'open', marked: true, how: 'anyway', would, ...(would === 'in_use' ? { person: true as const } : {}) };
      };
      expect((await login(s, await googleBody(s))).status, would).toBe(200);
    }
    expect(s.issuer.checks.map((c) => c.mode)).toEqual(Array(4).fill('report'));
    expect(await listed(s.app.scope)).toEqual([]);
    expect(await counted(s.app.id)).toEqual({ new: 4, 'would:has_wallet': 1, 'would:in_use': 1, 'would:no_address': 1, 'would:google_unknown': 1, held_people: 1 });
  });

  it('report: without an answer the sign-in goes on the list and is sent; without the list either, it isn’t', async () => {
    const s = await setup();
    await setSwitch('report');
    s.issuer.onCheck = () => new Response(null, { status: 500 });
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(await listed(s.app.scope)).toHaveLength(1);
    // `on` would have refused this person: counted as that, beside the list. Nobody is asked a second time.
    expect(await counted(s.app.id)).toEqual({ new: 1, listed: 1, 'would:unavailable': 1 });
    expect(s.issuer.trials).toEqual([]);
    const DB = dbWith((sql) => (sql.startsWith('INSERT INTO one_wallet_unchecked') ? new Error('D1 down') : undefined));
    expect(await answered(await login(s, await googleBody(s), { bindings: { DB } }))).toEqual([503, 'wallet_check_unavailable']);
    expect(s.near.sent).toHaveLength(1);
  });

  it('report: whether the check would have had an answer is tried beside the sign-in; if not, that is what is counted, once', async () => {
    const s = await setup();
    await setSwitch('report');
    const wouldBe = { v: 1, result: 'open', marked: true, how: 'first', would: 'has_wallet' } as const;
    s.issuer.onCheck = (body) => (s.issuer.write(body), wouldBe);
    const none = { v: 1, result: 'open', marked: false, how: 'first', would: 'unavailable' } as const;
    for (const trial of [() => none, () => new Response(null, { status: 500 }), () => Response.json({ v: 1 }), () => Promise.reject(new Error('gone'))]) {
      s.issuer.onTrial = trial;
      expect((await login(s, await googleBody(s))).status).toBe(200);
    }
    expect(await counted(s.app.id)).toEqual({ new: 4, 'would:unavailable': 4 });
    // The same question as the check's, for the same attempt.
    expect(s.issuer.trials).toEqual(s.issuer.checks.map((c) => ({ ...c, mode: 'trial' })));
    s.issuer.onTrial = null;
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(await counted(s.app.id)).toEqual({ new: 5, 'would:unavailable': 4, 'would:has_wallet': 1 });
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(Array(5).fill('has_wallet'));
  });

  it('report: the sign-in doesn’t wait for the trial, even one that never ends; it is counted after 2 seconds', async () => {
    const s = await setup();
    await setSwitch('report');
    s.issuer.onTrial = () => new Promise(() => undefined);
    const waits: Promise<unknown>[] = [];
    const exec = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException: () => undefined } as unknown as ExecutionContext;
    const started = performance.now();
    expect((await login(s, await googleBody(s), { exec })).status).toBe(200);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(s.issuer.trials).toHaveLength(1);
    await Promise.all(waits);
    expect(performance.now() - started).toBeGreaterThan(1900);
    expect(await counted(s.app.id)).toEqual({ new: 1, 'would:unavailable': 1 });
  });

  it('report: a sign-in that isn’t sent, as the app’s quota refuses it, is tried by nobody', async () => {
    const plan = `p${uid()}`;
    await seedPlan(plan, 1, 1000, 1000);
    const s = await setup('google,email', plan);
    await setSwitch('report');
    expect((await login(s, await googleBody(s))).status).toBe(200);
    s.issuer.onCheck = (body) => (s.issuer.write(body), { v: 1, result: 'open', marked: true, how: 'first', would: 'has_wallet' });
    const body = await googleBody(s);
    for (let i = 0; i < 5; i++) expect((await login(s, body)).status).toBe(429);
    expect([s.issuer.checks.length, s.issuer.trials.length]).toEqual([6, 1]);
    // What the marks alone said is still counted.
    expect(await counted(s.app.id)).toEqual({ new: 1, 'would:has_wallet': 5 });
  });

  it('only report tries: not off, not on', async () => {
    const s = await setup();
    for (const state of ['off', 'on'] as const) {
      await setSwitch(state);
      expect((await login(s, await googleBody(s))).status).toBe(200);
    }
    expect(s.issuer.trials).toEqual([]);
  });

  it('closing: new wallets are refused for the moment, and nobody is asked', async () => {
    const s = await setup();
    await setSwitch('closing');
    for (const body of [await googleBody(s), await emailBody(s)]) {
      const res = await login(s, body);
      expect([res.status, res.headers.get('retry-after')]).toEqual([503, '2']);
      expect((await json(res)).code).toBe('wallet_check_unavailable');
    }
    expect([s.issuer.checks, s.near.sent, await listed(s.app.scope)]).toEqual([[], [], []]);
  });

  it('NEAR can’t say whether this sign-in has a wallet: listed at off, marked at report, and said to the issuer', async () => {
    const s = await setup();
    s.near.views.get_identity = () => {
      throw new Error('unreadable');
    };
    await setSwitch('off');
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(await listed(s.app.scope)).toHaveLength(1);
    await setSwitch('report');
    expect((await login(s, await googleBody(s))).status).toBe(200);
    await setSwitch('on');
    expect((await login(s, await googleBody(s))).status).toBe(200);
    expect(s.issuer.checks.map((c) => [c.mode, c.unread])).toEqual([['report', true], ['on', true]]);
  });
});

describe('a person who has a wallet here', () => {
  it('is never asked about, listed or counted, in any state, and gets the same answer', async () => {
    const s = await setup();
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    s.near.identities.set(`email#${s.email}`, { status: 'member', opened: false, root: { provider: 'google', sub: s.google } });
    const shapes: string[] = [];
    for (const state of ['off', 'report', 'closing', 'on'] as const) {
      await setSwitch(state);
      for (const body of [await googleBody(s), await emailBody(s)]) {
        const res = await login(s, body);
        expect(res.status, state).toBe(200);
        shapes.push(Object.keys(await json(res)).sort().join());
      }
    }
    expect(new Set(shapes).size).toBe(1);
    expect(s.near.sent).toHaveLength(8);
    expect([s.issuer.checks, s.issuer.results, await listed(s.app.scope)]).toEqual([[], [], []]);
    expect(await counted(s.app.id)).toEqual({});
  });

  it('doesn’t wait for the switch: a read that never answers holds nobody up', async () => {
    const s = await setup();
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    const DB = dbWith((sql) => (sql.includes('FROM one_wallet WHERE id = 1') ? 'never' : undefined));
    const exec = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
    expect((await login(s, await googleBody(s), { bindings: { DB }, exec })).status).toBe(200);
  });
});

describe('a sign-in that carries a link', () => {
  it('is checked even for a person with a wallet: both sign-ins are marked, the one that signs in first, with the account they join', async () => {
    const s = await setup();
    s.near.identities.set(`email#${s.email}`, { status: 'own', opened: true });
    s.issuer.marks.push({ scopeId: s.app.scope, signIn: `email:${s.email}`, markId: 'w'.repeat(22), hasWallet: true });
    expect((await login(s, await linkedBody(s, 1))).status).toBe(200);
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    s.near.identities.set(`email#${s.email}`, { status: 'own', opened: false });
    s.issuer.marks = [];
    expect((await login(s, await linkedBody(s, 2))).status).toBe(200);
    expect(s.issuer.checks.map((c: WalletCheckRequest) => [c.marks.map((m) => `${m.provider}:${m.sub}`), c.joins])).toEqual([
      [[`google:${s.google}`, `email:${s.email}`], { provider: 'email', sub: s.email }],
      [[`google:${s.google}`, `email:${s.email}`], { provider: 'google', sub: s.google }],
    ]);
    expect(s.issuer.results.map((r) => r.outcome)).toEqual(['has_wallet', 'has_wallet']);
  });

  it('a link that starts later: the linked sign-in opens no wallet yet, so no wallet is reported for either', async () => {
    const s = await setup();
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    expect((await login(s, await linkedBody(s, 2, false))).status).toBe(200);
    expect(s.issuer.checks).toHaveLength(1);
    expect(s.issuer.results).toEqual([]);
    expect(s.issuer.marks.every((m) => !m.hasWallet)).toBe(true);
  });

  it('refused by the check: nothing is sent', async () => {
    const s = await setup();
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    s.issuer.onCheck = () => ({ v: 1, result: 'refused', reason: 'in_use', method: 'google' });
    expect(await answered(await login(s, await linkedBody(s, 2)))).toEqual([409, 'other_sign_in_in_use']);
    expect(s.near.sent).toEqual([]);
  });

  it('an app with email off takes the email token that joins a Google sign-in, only while the check decides, and never as a sign-in of its own', async () => {
    const s = await setup('google');
    s.near.identities.set(`email#${s.email}`, { status: 'own', opened: true });
    expect((await login(s, await linkedBody(s, 1))).status).toBe(200);
    expect(await answered(await login(s, await emailBody(s)))).toEqual([403, 'login_method_disabled']);
    for (const state of ['off', 'report', 'closing'] as const) {
      await setSwitch(state);
      expect(await answered(await login(s, await linkedBody(s, 1))), state).toEqual([403, 'login_method_disabled']);
    }
    expect(s.near.sent).toHaveLength(1);
  });

  it('… and only to join the wallet the address already has: never to add an email sign-in to a Google wallet', async () => {
    const s = await setup('google');
    // Neither has a wallet: the email sign-in would join the Google one's new wallet.
    expect(await answered(await login(s, await linkedBody(s, 2)))).toEqual([403, 'login_method_disabled']);
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    for (const immediate of [true, false]) expect(await answered(await login(s, await linkedBody(s, 2, immediate)))).toEqual([403, 'login_method_disabled']);
    expect([s.issuer.checks, s.near.sent]).toEqual([[], []]);
    // With email on, the same link is an ordinary one.
    await setLoginMethods(s.app.id, 'google,email');
    expect((await login(s, await linkedBody(s, 2))).status).toBe(200);
  });
});

describe('an app without Google (email only)', () => {
  /** The scope as such an app has it: our email client, no Google client, no shared login. */
  async function emailOnly(): Promise<Setup> {
    const s = await setup('email');
    s.near.views.get_scope = (a) => ({ id: a.scope_id, owners: [], clients: [['email', emailAud(s.app.scope)]], pending: [], action_nonce: 0, allow_shared: false });
    clearViewCaches();
    return s;
  }

  it('a new person opens a wallet with the email sign-in alone: no question about Google, and no mark of a Google sign-in', async () => {
    const s = await emailOnly();
    const res = await login(s, await emailBody(s));
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    // The check did run, and was told of the email sign-in only, with no "I never used Google here" from the person.
    expect(s.issuer.checks).toEqual([expect.objectContaining({ mode: 'on', scopeId: s.app.scope, joins: null, noGoogleHere: false, marks: [{ provider: 'email', sub: s.email, tokenEndMs: expect.any(Number) as number }] })]);
    expect(s.issuer.results).toEqual([expect.objectContaining({ outcome: 'has_wallet' })]);
    expect(s.issuer.marks.map((m) => [m.signIn, m.hasWallet])).toEqual([[`email:${s.email}`, true]]);
    expect(s.near.sent).toHaveLength(1);
    expect(await counted(s.app.id)).toEqual({ new: 1 });
  });

  it('its answers stay an email-only app’s: `google: null`, and a Google sign-in is refused before the check is asked', async () => {
    const s = await emailOnly();
    const config = await call('/v1/app', { headers: hanaHeaders(s.app), env: emailEnv() });
    expect([config.status, await json(config)]).toEqual([200, expect.objectContaining({ google: null, loginMethods: ['email'], oneWallet: true })]);
    expect(await answered(await login(s, await googleBody(s)))).toEqual([403, 'login_method_disabled']);
    // The same scope for an app that lists Google: its client is missing, which must never read as "no Google here".
    await setLoginMethods(s.app.id, 'google,email');
    expect(await answered(await call('/v1/app', { headers: hanaHeaders(s.app), env: emailEnv() }))).toEqual([409, 'no_google_client']);
    expect([s.issuer.checks, s.near.sent]).toEqual([[], []]);
  });
});

describe('`ahead`: the page didn’t wait for google-match', () => {
  it('while the check doesn’t decide, a new wallet is sent back to wait; with email off, or a wallet, it goes on as today', async () => {
    const s = await setup();
    for (const state of ['off', 'report', 'closing'] as const) {
      await setSwitch(state);
      expect(await answered(await login(s, await googleBody(s, { ahead: true }))), state).toEqual([409, 'match_first']);
    }
    expect([s.issuer.checks, s.near.sent, await listed(s.app.scope)]).toEqual([[], [], []]);
    await setSwitch('off');
    s.near.identities.set(`google#${s.google}`, { status: 'own', opened: true });
    expect((await login(s, await googleBody(s, { ahead: true }))).status).toBe(200);
    const googleOnly = await setup('google');
    expect((await login(googleOnly, await googleBody(googleOnly, { ahead: true }))).status).toBe(200);
  });

  it('while the check decides, it is an ordinary sign-in', async () => {
    const s = await setup();
    expect((await login(s, await googleBody(s, { ahead: true }))).status).toBe(200);
    expect(s.issuer.checks).toHaveLength(1);
  });

  it('GET /v1/app says so to the wallet page only, and only while the check decides', async () => {
    const s = await setup();
    const read = async (headers: Record<string, string>): Promise<unknown> => (await json(await call('/v1/app', { headers }))).oneWallet;
    expect(await read(hanaHeaders(s.app))).toBe(true);
    expect(await read(appHeaders(s.app))).toBeUndefined();
    for (const state of ['off', 'report', 'closing'] as const) {
      await setSwitch(state);
      expect(await read(hanaHeaders(s.app)), state).toBeUndefined();
    }
  });
});

describe('logs', () => {
  it('say how the check ended and how long it took, and never whose sign-in it was', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    const s = await setup();
    await login(s, await googleBody(s));
    s.issuer.onResult = () => new Response(null, { status: 500 });
    s.issuer.onCheck = () => new Response(null, { status: 500 });
    await login(s, await googleBody(s));
    await login(s, await emailBody(s));
    await setSwitch('off');
    const DB = dbWith((sql) => (sql.startsWith('INSERT INTO one_wallet_unchecked') ? new Error(`UNIQUE constraint failed: ${s.google}`) : undefined));
    await login(s, await googleBody(s), { bindings: { DB } });
    const requests = lines.filter((l) => l.includes('"/v1/login"') && l.includes('"walletCheck"')).map((l) => JSON.parse(l) as Json);
    expect(requests.map((r) => r.walletCheck).filter(Boolean)).toEqual(['open', 'unavailable', 'unavailable', 'unavailable']);
    expect(requests.some((r) => typeof (r.phases as Json | undefined)?.walletCheck === 'number')).toBe(true);
    const all = lines.join('\n');
    for (const secret of [s.google, s.email, ...s.issuer.checks.map((c) => c.markId)]) expect(all).not.toContain(secret);
    expect(all).not.toContain('constraint failed');
  });
});
