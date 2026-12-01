// D943: the platform API's per-IP flood brake (check 0, src/platform/ip-limit.ts, request.ts), the in-Worker stand-in
// for the Cloudflare zone rule while the API is served from workers.dev. Over the limit: 429 `platform:ip:requests`
// with `retry-after: 10`, before the body, D1, any Durable Object or any signature work (the key's windows, its nonce,
// the IP's failure window and the call log untouched); the same bytes for a known and an unknown key id, a valid and
// an invalid signature; under it, nothing changes; the key is the env and the platform's IP subject (IPv6 by /48); a
// route outside /v1/platform never asks it; a binding missing or throwing fails closed (503), except the self-revoke's
// path, which goes on to the later checks; the self-revoke's own small allowance once the brake refuses; and the
// binding as the tests' wrangler config holds it (so no test skips it).
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { placedStub } from '../src/placement.ts';
import { PLATFORM_IP_PERIOD_S, PLATFORM_IP_REQUESTS, PLATFORM_IP_REVOKES, platformIpKey } from '../src/platform/ip-limit.ts';
import { FLOOD_LIMIT, PLATFORM_WINDOWS } from '../src/platform/request.ts';
import worker from '../src/index.ts';
import { callsOf, deliver, freshIp, freshNow, keyPair, keyRow, seedKey, send } from './platform-helpers.ts';
import { realClock } from './rpc-helpers.ts';

const MIN = 60_000;
const REVOKE = { method: 'POST', path: '/v1/platform/credential/revoke' } as const;

type Limiter = { limit(o: { key: string }): Promise<{ success: boolean }> };
/** A binding that answers `success` and records the keys it was asked. */
const stub = (success: boolean | (() => boolean), keys: string[] = []): Limiter => ({
  limit: async ({ key }) => {
    keys.push(key);
    return { success: typeof success === 'function' ? success() : success };
  },
});
const throwing: Limiter = { limit: () => Promise.reject(new Error('rate limiting unavailable')) };
const refuse = () => stub(false);

/** These tests' own timeout, and how long `inOneWindow` keeps trying within it. */
const WINDOW_TEST_MS = 60_000;
const WINDOW_TRIES_MS = 45_000;

/**
 * Runs `fill` and then `check` within one of the real binding's windows: fixed 10 s epochs of the real wall clock (this
 * isolate's `Date.now` is floored at the tests' simulated times, so the real clock is read). Starts early in a window;
 * a run that crossed into the next one is never checked, but tried again with a fresh address until WINDOW_TRIES_MS,
 * then fails saying so.
 */
async function inOneWindow(fill: (ip: string) => Promise<void>, check: (ip: string) => Promise<void>): Promise<void> {
  const epoch = () => Math.floor(realClock() / 10_000);
  const deadline = realClock() + WINDOW_TRIES_MS;
  while (realClock() < deadline) {
    if (realClock() % 10_000 > 5000) await new Promise((r) => setTimeout(r, 10_000 - (realClock() % 10_000) + 50));
    const ip = freshIp();
    const start = epoch();
    await fill(ip);
    if (epoch() !== start) continue;
    await check(ip);
    return;
  }
  throw new Error(`every try crossed a 10 s window of the binding within ${WINDOW_TRIES_MS / 1000} s (the machine too slow): nothing was checked`);
}

/** A binding nothing may touch: any property read is recorded and throws. */
function untouchable(name: string, touched: string[]): never {
  return new Proxy(
    {},
    {
      get(_t, p) {
        touched.push(`${name}.${String(p)}`);
        throw new Error(`${name} touched`);
      },
    },
  ) as never;
}

/** The key's own windows, its nonce object, the IP's failure window: each still empty at `now` (one hit of max 1 passes). */
async function untouched(keyId: string, ip: string, now: number): Promise<void> {
  expect(await placedStub(env, env.RATE_LIMITER, `platform:key:${keyId}`).hit([{ name: 'req:minute', windowMs: MIN, max: 1 }], now)).toMatchObject({ ok: true });
  expect(await env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`platform:ip:v4:${ip}`)).hit([{ ...PLATFORM_WINDOWS.ip[0], max: 1 }], now)).toMatchObject({ ok: true });
}

describe('check 0: the per-IP flood brake (D943)', () => {
  it('is bound in the tests’ config, as every env’s: 100 per 10 s (no test skips it)', async () => {
    expect(typeof env.PLATFORM_IP_LIMIT?.limit).toBe('function');
    expect(typeof env.PLATFORM_REVOKE_IP_LIMIT?.limit).toBe('function');
    expect([PLATFORM_IP_REQUESTS, PLATFORM_IP_PERIOD_S, PLATFORM_IP_REVOKES]).toEqual([100, 10, 20]);
  });

  it('the real binding: past 100 requests from one IP in its 10 s window, the next is 429 platform:ip:requests', async () => {
    const k = await seedKey();
    let r: Awaited<ReturnType<typeof send>> | undefined;
    await inOneWindow(
      async (ip) => {
        for (let i = 0; i < PLATFORM_IP_REQUESTS; i++) await env.PLATFORM_IP_LIMIT.limit({ key: platformIpKey(env.ENV_NAME, `v4:${ip}`) });
        r = await send(k, { now: freshNow(), ip });
      },
      async () => {
        expect([r!.status, r!.body.code, r!.body.limit, r!.body.retryAfterS]).toEqual([429, 'rate_limited', FLOOD_LIMIT, 10]);
        expect(r!.res.headers.get('retry-after')).toBe('10');
      },
    );
    // Another IP is unaffected.
    expect((await send(k, { now: freshNow() })).status).toBe(200);
  }, WINDOW_TEST_MS);

  it('refuses before anything else: no body read, no D1, no Durable Object; the key’s windows, nonce and the IP’s failure window untouched', async () => {
    const k = await seedKey();
    const now = freshNow();
    const ip = freshIp();
    const touched: string[] = [];
    const nothing = () => ({ PLATFORM_IP_LIMIT: refuse(), DB: untouchable('DB', touched), RATE_LIMITER: untouchable('RATE_LIMITER', touched) });
    const r = await send(k, { now, ip, bindings: nothing() });
    expect([r.status, r.body.code, r.body.limit, r.body.retryAfterS, r.body.error]).toEqual([429, 'rate_limited', FLOOD_LIMIT, 10, 'Too many requests from this address: try again in 10 seconds']);
    expect(r.res.headers.get('retry-after')).toBe('10');
    expect(r.res.headers.get('x-request-id')).toBe(r.body.requestId);
    // A write's body is never read.
    const post = await send(k, { now, ip, method: 'POST', path: '/v1/platform/apps', body: JSON.stringify({ scopeId: k.scope, name: 'X' }), idempotencyKey: 'flood-idem-1', bindings: nothing() });
    expect(post.status).toBe(429);
    const req = post.request();
    expect((await deliver(req, now, nothing() as never)).status).toBe(429);
    expect(req.bodyUsed).toBe(false);
    expect(touched).toEqual([]);
    // Nothing was charged or recorded: the call log, the key's minute and the IP's failure window are as before, and its
    // nonce unused (the same signed request is admitted afterwards).
    expect(await callsOf(k.id)).toEqual([]);
    await untouched(k.id, ip, now);
    const again = await deliver(r.request(), now);
    expect(again.status, await again.clone().text()).toBe(200);
  });

  it('one answer whatever the request names: a valid signature, a bad one, an unknown key id, no headers at all, the same bytes', async () => {
    const k = await seedKey();
    const now = freshNow();
    const other = (await keyPair()).privateKey;
    const brake = { PLATFORM_IP_LIMIT: refuse() };
    const answers = [
      await send(k, { now, ray: 'rayflood1', bindings: brake }),
      await send(k, { now, ray: 'rayflood1', signWith: other, bindings: brake }),
      await send({ id: 'pkc_9Fq2Vx9Lm4Rt8Kz', privateKey: other }, { now, ray: 'rayflood1', bindings: brake }),
      await send(k, { now, ray: 'rayflood1', headers: { 'journear-key-id': null, 'journear-signature': null, 'journear-nonce': null, 'journear-timestamp': null }, bindings: brake }),
      await send(k, { now, ray: 'rayflood1', path: '/v1/platform/nothing-here', bindings: brake }),
    ];
    for (const a of answers.slice(1)) {
      expect(a.status).toBe(answers[0]!.status);
      expect(a.text).toBe(answers[0]!.text);
      expect(a.headers).toEqual(answers[0]!.headers);
    }
    expect(answers[0]!.status).toBe(429);
  });

  it('under the limit nothing changes; the key is the env and the IP subject (IPv4 by address, IPv6 by /48)', async () => {
    const k = await seedKey();
    const keys: string[] = [];
    const ip = freshIp();
    const real = env.PLATFORM_IP_LIMIT;
    const recording: Limiter = { limit: (o) => (keys.push(o.key), real.limit(o)) };
    expect((await send(k, { now: freshNow(), ip, bindings: { PLATFORM_IP_LIMIT: recording as never } })).status).toBe(200);
    expect((await send(k, { now: freshNow(), ip: '2001:db8:4c1:77::5', bindings: { PLATFORM_IP_LIMIT: recording as never } })).status).toBe(200);
    expect((await send(k, { now: freshNow(), ip: '2001:db8:4c1:ffff::9', bindings: { PLATFORM_IP_LIMIT: recording as never } })).status).toBe(200);
    expect(keys).toEqual([`${env.ENV_NAME}:platform-ip:v4:${ip}`, `${env.ENV_NAME}:platform-ip:v6:2001:db8:4c1::/48`, `${env.ENV_NAME}:platform-ip:v6:2001:db8:4c1::/48`]);
  });

  it('a missing or malformed cf-connecting-ip: one shared `other` window, whatever the value (a garbage value opens no fresh one)', async () => {
    const k = await seedKey();
    const keys: string[] = [];
    const real = env.PLATFORM_IP_LIMIT;
    const recording: Limiter = { limit: (o) => (keys.push(o.key), real.limit(o)) };
    for (const ip of ['not-an-ip', 'zz:zz', '999.1.1.1', `junk-${Math.random()}`]) {
      expect((await send(k, { now: freshNow(), ip, bindings: { PLATFORM_IP_LIMIT: recording as never } })).status, ip).toBe(200);
    }
    expect((await send(k, { now: freshNow(), headers: { 'cf-connecting-ip': null }, bindings: { PLATFORM_IP_LIMIT: recording as never } })).status).toBe(200);
    expect(new Set(keys)).toEqual(new Set([`${env.ENV_NAME}:platform-ip:other`]));
    expect(keys).toHaveLength(5);
    // Refused there: every garbage value gets the same 429 (one window).
    const asked: string[] = [];
    for (const ip of ['nonsense-1', 'nonsense-2']) {
      const r = await send(k, { now: freshNow(), ip, bindings: { PLATFORM_IP_LIMIT: stub(false, asked) as never } });
      expect([r.status, r.body.limit]).toEqual([429, FLOOD_LIMIT]);
    }
    expect(asked).toEqual([`${env.ENV_NAME}:platform-ip:other`, `${env.ENV_NAME}:platform-ip:other`]);
  });

  it('a route outside /v1/platform never asks it; a platform route through the real router does', async () => {
    const keys: string[] = [];
    const ctx = createExecutionContext();
    const bindings = { ...env, PLATFORM_IP_LIMIT: stub(false, keys), PLATFORM_REVOKE_IP_LIMIT: stub(false, keys) };
    const health = await worker.fetch!(new Request('https://api.test/v1/health', { headers: { 'cf-connecting-ip': freshIp() } }) as never, bindings as never, ctx);
    expect(health.status).toBe(200);
    const none = await worker.fetch!(new Request('https://api.test/v1/nope', { headers: { 'cf-connecting-ip': freshIp() } }) as never, bindings as never, ctx);
    expect(none.status).toBe(404);
    expect(keys).toEqual([]);
    const platform = await worker.fetch!(new Request('https://api.test/v1/platform/credential', { headers: { 'cf-connecting-ip': '203.0.113.77' } }) as never, bindings as never, ctx);
    await waitOnExecutionContext(ctx);
    expect([platform.status, ((await platform.json()) as { limit: string }).limit]).toEqual([429, FLOOD_LIMIT]);
    expect(keys).toEqual([`${env.ENV_NAME}:platform-ip:v4:203.0.113.77`]);
  });

  for (const [what, binding] of [
    ['missing', undefined],
    ['throwing', throwing],
  ] as const) {
    it(`the binding ${what}: 503 rate_limiter_unavailable before anything else; the self-revoke’s path goes on to the later checks and stops the key`, async () => {
      const k = await seedKey();
      const now = freshNow();
      const touched: string[] = [];
      const r = await send(k, { now, bindings: { PLATFORM_IP_LIMIT: binding as never, DB: untouchable('DB', touched), RATE_LIMITER: untouchable('RATE_LIMITER', touched) } });
      expect([r.status, r.body.code]).toEqual([503, 'rate_limiter_unavailable']);
      expect(touched).toEqual([]);
      expect(await callsOf(k.id)).toEqual([]);
      // The self-revoke: the same rule as every other limiter (a stop goes ahead); the later checks still bound it, so a
      // forged one gets the one 401 there.
      const forged = await send({ id: k.id, privateKey: (await keyPair()).privateKey }, { now, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: binding as never } });
      expect(forged.status).toBe(401);
      const stop = await send(k, { now, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: binding as never, PLATFORM_REVOKE_IP_LIMIT: binding as never } });
      expect(stop.status, stop.text).toBe(200);
      expect((await keyRow(k.id)).status).toBe('revoked');
    });

    it(`the binding ${what} on the self-revoke’s path: its allowance is still asked, so 20 per 10 s stays the bound`, async () => {
      const k = await seedKey();
      const ip = freshIp();
      const touched: string[] = [];
      const asked: string[] = [];
      // The allowance full: the same 429, nothing touched.
      const full = await send(k, { now: freshNow(), ip, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: binding as never, PLATFORM_REVOKE_IP_LIMIT: stub(false, asked) as never, DB: untouchable('DB', touched), RATE_LIMITER: untouchable('RATE_LIMITER', touched) } });
      expect([full.status, full.body.limit]).toEqual([429, FLOOD_LIMIT]);
      expect(touched).toEqual([]);
      expect(asked).toEqual([`${env.ENV_NAME}:platform-revoke-ip:v4:${ip}`]);
      // Room in it: the stop goes ahead.
      const stop = await send(k, { now: freshNow(), ip, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: binding as never, PLATFORM_REVOKE_IP_LIMIT: stub(true, asked) as never } });
      expect(stop.status, stop.text).toBe(200);
      expect(asked).toHaveLength(2);
      expect((await keyRow(k.id)).status).toBe('revoked');
    });
  }
});

describe('the self-revoke’s own allowance once the brake refuses (D943)', () => {
  it('a flood from the network’s address doesn’t hold its stop back: the revoke path asks its allowance, keyed by the IP subject only', async () => {
    const k = await seedKey();
    const ip = freshIp();
    const asked: string[] = [];
    const r = await send(k, { now: freshNow(), ip, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: refuse(), PLATFORM_REVOKE_IP_LIMIT: stub(true, asked) as never } });
    expect(r.status, r.text).toBe(200);
    expect((await keyRow(k.id)).status).toBe('revoked');
    expect(asked).toEqual([`${env.ENV_NAME}:platform-revoke-ip:v4:${ip}`]);
  });

  it('only the self-revoke’s path: an ordinary call past the brake never asks it', async () => {
    const k = await seedKey();
    const asked: string[] = [];
    const r = await send(k, { now: freshNow(), bindings: { PLATFORM_IP_LIMIT: refuse(), PLATFORM_REVOKE_IP_LIMIT: stub(true, asked) as never } });
    expect([r.status, r.body.limit]).toEqual([429, FLOOD_LIMIT]);
    expect(asked).toEqual([]);
  });

  it('the allowance full too: the same 429, nothing touched; a forged revoke within it meets the ordinary checks (401)', async () => {
    const k = await seedKey();
    const now = freshNow();
    const touched: string[] = [];
    const full = await send(k, { now, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: refuse(), PLATFORM_REVOKE_IP_LIMIT: refuse(), DB: untouchable('DB', touched), RATE_LIMITER: untouchable('RATE_LIMITER', touched) } });
    expect([full.status, full.body.limit, full.res.headers.get('retry-after')]).toEqual([429, FLOOD_LIMIT, '10']);
    expect(touched).toEqual([]);
    expect((await keyRow(k.id)).status).toBe('active');
    const forged = await send({ id: k.id, privateKey: (await keyPair()).privateKey }, { now, ...REVOKE, body: '{}', bindings: { PLATFORM_IP_LIMIT: refuse(), PLATFORM_REVOKE_IP_LIMIT: stub(true) as never } });
    expect(forged.status).toBe(401);
    expect((await keyRow(k.id)).status).toBe('active');
  });

  it('the real bindings: 100 requests then 20 self-revokes from one IP pass the brake, the 21st revoke doesn’t', async () => {
    const forger = { id: (await seedKey()).id, privateKey: (await keyPair()).privateKey };
    let passed: number[] = [];
    let last: Awaited<ReturnType<typeof send>> | undefined;
    await inOneWindow(
      async (ip) => {
        for (let i = 0; i < PLATFORM_IP_REQUESTS; i++) await env.PLATFORM_IP_LIMIT.limit({ key: platformIpKey(env.ENV_NAME, `v4:${ip}`) });
        // Forged revokes (another key's signature): each passes the brake on the allowance and is then the one 401.
        passed = [];
        for (let i = 0; i < PLATFORM_IP_REVOKES; i++) passed.push((await send(forger, { now: freshNow(), ip, ...REVOKE, body: '{}' })).status);
        // The 21st (a forged one too, so a run retried after crossing a window never stops the key).
        last = await send(forger, { now: freshNow(), ip, ...REVOKE, body: '{}' });
      },
      async () => {
        expect(passed).toEqual(Array<number>(PLATFORM_IP_REVOKES).fill(401));
        expect([last!.status, last!.body.limit]).toEqual([429, FLOOD_LIMIT]);
      },
    );
    expect((await keyRow(forger.id)).status).toBe('active');
  }, WINDOW_TEST_MS);
});

describe('the refusal is read like any other 429', () => {
  it('its body: error, code, limit, retryAfterS, requestId; headers: retry-after, x-request-id, no CORS', async () => {
    const k = await seedKey();
    const r = await send(k, { now: freshNow(), bindings: { PLATFORM_IP_LIMIT: refuse() } });
    expect(Object.keys(r.body).sort()).toEqual(['code', 'error', 'limit', 'requestId', 'retryAfterS']);
    expect(r.headers.filter(([h]) => h.startsWith('access-control-'))).toEqual([]);
    expect(r.headers.map(([h]) => h)).toEqual(expect.arrayContaining(['retry-after', 'x-request-id', 'content-type']));
  });
});
