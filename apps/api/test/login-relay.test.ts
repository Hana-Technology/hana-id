import { createExecutionContext, runDurableObjectAlarm, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64UrlEncode, sha256 } from '../src/bytes.ts';
import { ipSubject } from '../src/ip.ts';
import { log } from '../src/log.ts';
import { CORS_MAX_AGE_S } from '../src/http.ts';
import { RELAY_MAX_BODY, RELAY_READS_PER_IP_MINUTE, RELAY_TOMBSTONE_MS, RELAY_TTL_MS, RELAY_WRITES_PER_IP_MINUTE } from '../src/login-relay.ts';
import worker from '../src/index.ts';
import { ORIGIN, call, startOfMinuteClock } from './helpers.ts';
import { AUTH, VAULT } from './login-helpers.ts';

afterEach(() => vi.restoreAllMocks());

const body = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
const random = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

/** A read key and its relayId, as the vault makes them. */
async function newRelay(): Promise<{ id: string; readKey: string }> {
  const key = random(32);
  return { id: base64UrlEncode(await sha256(key)), readKey: base64UrlEncode(key) };
}

const value = (ctBytes = 64): { iv: string; ct: string } => ({ iv: base64UrlEncode(random(12)), ct: base64UrlEncode(random(ctBytes)) });

type Route = 'path' | 'header';

/** The request URL and relay headers of each route: the relayId in the path (before D984), or in x-hana-relay-id (D984). */
const relayUrl = (route: Route, id: string, query = ''): string => (route === 'path' ? `/v1/login-relay/${id}${query}` : `/v1/login-relay${query}`);
const idHeader = (route: Route, id: string): Record<string, string> => (route === 'header' ? { 'x-hana-relay-id': id } : {});

const writeOn = (route: Route, id: string, payload: unknown, origin: string | null = AUTH, ip?: string): Promise<Response> =>
  call(relayUrl(route, id), { method: 'POST', headers: { ...idHeader(route, id), ...(origin ? { origin } : {}), ...(ip ? { 'cf-connecting-ip': ip } : {}) }, body: payload });

const readOn = (route: Route, id: string, readKey: string | null, opts: { origin?: string | null; wait?: string; ip?: string } = {}): Promise<Response> => {
  const origin = opts.origin === undefined ? VAULT : opts.origin;
  const query = opts.wait === undefined ? '' : `?wait=${opts.wait}`;
  return call(relayUrl(route, id, query), {
    method: 'GET',
    headers: { ...idHeader(route, id), ...(origin ? { origin } : {}), ...(readKey ? { 'x-hana-relay-key': readKey } : {}), ...(opts.ip ? { 'cf-connecting-ip': opts.ip } : {}) },
  });
};

/** How many times the per-IP rate limit test has run in this file: each run takes its own IP from it. */
let rateLimitRuns = 0;
const slotOf = (id: string) => env.LOGIN_RELAY.get(env.LOGIN_RELAY.idFromName(id));
const stored = (id: string): Promise<unknown> => runInDurableObject(slotOf(id), (_o, state) => state.storage.kv.get('slot'));

// Every behaviour on both routes: one handler, the relayId from the path or from the header (D984).
describe.each(['path', 'header'] as const)('login relay (relayId in the %s)', (route) => {
  const write = (id: string, payload: unknown, origin: string | null = AUTH, ip?: string): Promise<Response> => writeOn(route, id, payload, origin, ip);
  const read = (id: string, readKey: string | null, opts: { origin?: string | null; wait?: string; ip?: string } = {}): Promise<Response> => readOn(route, id, readKey, opts);

  it('writes once and reads once with the read key (410 after, from the tombstone)', async () => {
    const r = await newRelay();
    const v = value();
    const first = await write(r.id, v);
    expect(first.status).toBe(204);
    expect(first.headers.get('access-control-allow-origin')).toBe(AUTH);
    const second = await write(r.id, value());
    expect([second.status, (await body(second)).code]).toEqual([409, 'relay_used']);

    const got = await read(r.id, r.readKey);
    expect(got.status).toBe(200);
    expect(got.headers.get('access-control-allow-origin')).toBe(VAULT);
    const b = await body(got);
    // heldMs: how long the value sat in the slot (a duration, never the write's timestamp).
    expect(b).toEqual({ iv: v.iv, ct: v.ct, serverTimeMs: expect.any(Number), heldMs: expect.any(Number), requestId: expect.any(String) });
    expect(b.heldMs).toBeGreaterThanOrEqual(0);
    const again = await read(r.id, r.readKey);
    expect([again.status, (await body(again)).code]).toEqual([410, 'relay_gone']);
    expect(await stored(r.id)).toMatchObject({ state: 'consumed' });
    // Still written: a later write can't refill it.
    expect((await write(r.id, value())).status).toBe(409);
  });

  it('without the read key, or with a wrong one: 403, and the slot stays readable', async () => {
    const r = await newRelay();
    const other = await newRelay();
    await write(r.id, value());
    for (const key of [null, other.readKey, r.id, 'x'.repeat(43), `${r.readKey}A`]) {
      const res = await read(r.id, key);
      expect([res.status, (await body(res)).code], String(key)).toEqual([403, 'relay_forbidden']);
    }
    expect((await read(r.id, r.readKey)).status).toBe(200);
  });

  it('an empty slot answers 204 (after `wait`), and a read never creates state', async () => {
    const r = await newRelay();
    expect((await read(r.id, r.readKey)).status).toBe(204);
    const started = Date.now();
    expect((await read(r.id, r.readKey, { wait: '1' })).status).toBe(204);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(await stored(r.id)).toBeUndefined();
  });

  it('the long poll returns as soon as the slot is written', async () => {
    // Without the wall clock (it flaked on a busy machine): the reader is seen waiting in the slot before the write,
    // and the write itself wakes it (its waiter is gone when the write answers; its own timer is 25 s away).
    const r = await newRelay();
    const v = value();
    const waiting = (): Promise<number> => runInDurableObject(slotOf(r.id), (o) => (o as unknown as { waiters: Set<unknown> }).waiters.size);
    const pending = read(r.id, r.readKey, { wait: '25' });
    while ((await waiting()) === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await write(r.id, v)).status).toBe(204);
    expect(await waiting()).toBe(0);
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ iv: v.iv, ct: v.ct });
  });

  it('two waiting readers: exactly one gets the value', async () => {
    const r = await newRelay();
    const a = read(r.id, r.readKey, { wait: '10' });
    const b = read(r.id, r.readKey, { wait: '10' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await write(r.id, value());
    expect([(await a).status, (await b).status].sort()).toEqual([200, 410]);
  });

  it('120 s after the write the value is gone (tombstone, 410), 120 s later everything is deleted', async () => {
    const r = await newRelay();
    const at = Date.now();
    await write(r.id, value());
    const alarm = await runInDurableObject(slotOf(r.id), (_o, state) => state.storage.getAlarm());
    expect(alarm).toBeGreaterThanOrEqual(at + RELAY_TTL_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + RELAY_TTL_MS);

    expect(await runDurableObjectAlarm(slotOf(r.id))).toBe(true);
    const tomb = (await stored(r.id)) as Record<string, unknown>;
    expect(tomb).toEqual({ state: 'expired', expiredAt: expect.any(Number) });
    expect(JSON.stringify(tomb)).not.toMatch(/"(iv|ct)"/u);
    const next = await runInDurableObject(slotOf(r.id), (_o, state) => state.storage.getAlarm());
    expect(next).toBe((tomb.expiredAt as number) + RELAY_TOMBSTONE_MS);
    const gone = await read(r.id, r.readKey);
    expect([gone.status, (await body(gone)).code]).toEqual([410, 'relay_gone']);
    expect((await write(r.id, value())).status).toBe(409);

    expect(await runDurableObjectAlarm(slotOf(r.id))).toBe(true);
    expect(await stored(r.id)).toBeUndefined();
    expect(await runInDurableObject(slotOf(r.id), (_o, state) => state.storage.getAlarm())).toBeNull();
  });

  it('a value past its TTL is gone even before the alarm runs; a consumed value also expires to a tombstone', async () => {
    const r = await newRelay();
    await write(r.id, value());
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + RELAY_TTL_MS + 1);
    expect((await read(r.id, r.readKey)).status).toBe(410);
    vi.restoreAllMocks();

    const c = await newRelay();
    await write(c.id, value());
    expect((await read(c.id, c.readKey)).status).toBe(200);
    await runDurableObjectAlarm(slotOf(c.id));
    expect(await stored(c.id)).toMatchObject({ state: 'expired' });
  });

  it('authOrigin and vaultOrigin write (the vault answers the popup in follow-up slots, batch 8b); only they read', async () => {
    // The vault writes a follow-up slot; the popup (authOrigin) reads it; each slot still takes one write.
    const f = await newRelay();
    expect((await write(f.id, value(), VAULT)).status).toBe(204);
    expect((await write(f.id, value(), VAULT)).status).toBe(409);
    expect((await read(f.id, f.readKey, { origin: AUTH })).status).toBe(200);
    const r = await newRelay();
    for (const origin of [ORIGIN, null]) {
      const res = await write(r.id, value(), origin);
      expect([res.status, (await body(res)).code], String(origin)).toEqual([403, 'origin_not_allowed']);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(await stored(r.id)).toBeUndefined();
    await write(r.id, value());
    for (const origin of [ORIGIN, null]) {
      const res = await read(r.id, r.readKey, { origin });
      expect([res.status, (await body(res)).code]).toEqual([403, 'origin_not_allowed']);
    }
    // The export window (authOrigin) reads its own relay.
    expect((await read(r.id, r.readKey, { origin: AUTH })).status).toBe(200);
  });

  it('checks relayId, the body and `wait`', async () => {
    const r = await newRelay();
    for (const id of [r.id.slice(1), `${r.id}A`, `${r.id.slice(1)}=`, `${r.id.slice(1)}/`]) {
      expect((await body(await write(id, value()))).code, id).toBe('bad_relay_id');
      expect((await body(await read(id, r.readKey))).code, id).toBe('bad_relay_id');
    }
    const bad: unknown[] = [
      {},
      { iv: value().iv },
      { ...value(), extra: 1 },
      { iv: base64UrlEncode(random(11)), ct: value().ct },
      { iv: value().iv, ct: base64UrlEncode(random(15)) },
      { iv: value().iv, ct: 'not base64!' },
      { iv: 12, ct: value().ct },
      [value()],
    ];
    for (const payload of bad) {
      const res = await write(r.id, payload);
      expect([res.status, (await body(res)).code], JSON.stringify(payload)).toEqual([400, 'bad_request']);
    }
    const tooBig = await write(r.id, value(RELAY_MAX_BODY));
    expect([tooBig.status, (await body(tooBig)).code]).toEqual([413, 'bad_request']);
    expect(await stored(r.id)).toBeUndefined();
    // The largest value a popup or the vault ever encrypts (core RELAY_MAX_PLAINTEXT_BYTES, 9000, plus the tag) fits.
    const largest = await newRelay();
    expect((await write(largest.id, value(9000 + 16))).status).toBe(204);
    for (const wait of ['0', '26', '1.5', 'x', '-1', '']) {
      expect((await read(r.id, r.readKey, { wait })).status, wait).toBe(400);
    }
    await write(r.id, value());
    expect((await read(r.id, r.readKey, { wait: '25' })).status).toBe(200);
  });

  it(`rate limits per IP: writes ${RELAY_WRITES_PER_IP_MINUTE} per minute, reads ${RELAY_READS_PER_IP_MINUTE} per minute`, async () => {
    // The windows are fixed minutes: start the run a second into one (helpers.ts startOfMinuteClock).
    await startOfMinuteClock();
    // Its own IP each time it runs (once per route): a random pick matched the other route's 1 time in 250 and started
    // with that run's writes counted.
    const ip = `198.51.100.${++rateLimitRuns}`;
    // The IP's windows filled to two short of their limits in the IP's own object (as the handler names it), then the
    // last two through the handler pass and the next is refused. Before, all 162 requests went through the handler: 30 s
    // and more on a loaded machine, and the test's timeout left its requests running into the next test's log count.
    const ipObject = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`ip:${ipSubject(ip)}`));
    const minute = (name: string, max: number) => [{ name, windowMs: 60_000, max }];
    expect(await ipObject.hit(minute('relay:write:minute', RELAY_WRITES_PER_IP_MINUTE), Date.now(), RELAY_WRITES_PER_IP_MINUTE - 2)).toEqual({ ok: true });
    expect(await ipObject.hit(minute('relay:read:minute', RELAY_READS_PER_IP_MINUTE), Date.now(), RELAY_READS_PER_IP_MINUTE - 2)).toEqual({ ok: true });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await write((await newRelay()).id, value(), AUTH, ip)).status);
    expect(statuses).toEqual([204, 204, 429]);
    const r = await newRelay();
    const reads: number[] = [];
    for (let i = 0; i < 2; i++) reads.push((await read(r.id, r.readKey, { ip })).status);
    expect(reads).toEqual([204, 204]);
    const limited = await read(r.id, r.readKey, { ip });
    expect([limited.status, (await body(limited)).code]).toEqual([429, 'rate_limited']);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another IP is not limited.
    expect((await write((await newRelay()).id, value(), AUTH, '198.51.100.251')).status).toBe(204);
  });

  it('routing: preflight for the Hana origins only (kept 2 h, D984), 405 for other methods', async () => {
    const r = await newRelay();
    for (const origin of [VAULT, AUTH]) {
      const pre = await call(relayUrl(route, r.id), { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-hana-relay-id, x-hana-relay-key' } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBe(origin);
      expect(pre.headers.get('access-control-allow-headers')).toBe('content-type, x-hana-relay-id, x-hana-relay-key');
      expect(pre.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
      expect(pre.headers.get('access-control-max-age')).toBe(String(CORS_MAX_AGE_S));
    }
    expect((await call(relayUrl(route, r.id), { method: 'OPTIONS', headers: { origin: ORIGIN } })).status).toBe(403);
    expect((await call(relayUrl(route, r.id), { method: 'PUT', headers: { ...idHeader(route, r.id), origin: AUTH }, rawBody: '{}' })).status).toBe(405);
  });

  it('never logs the body, the read key or the relay id', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    const r = await newRelay();
    const v = value();
    await write(r.id, v);
    await write(r.id, v);
    await read(r.id, 'A'.repeat(43));
    await read(r.id, r.readKey);
    await read(r.id, r.readKey);
    const all = lines.join('\n');
    expect(lines.filter((l) => l.includes('"endpoint":"/v1/login-relay"'))).toHaveLength(5);
    expect(lines.filter((l) => l.includes(`"relayIdIn":"${route}"`))).toHaveLength(5);
    for (const secret of [v.iv, v.ct, r.readKey, r.id]) expect(all).not.toContain(secret);
  });

  it('an error outside the handler’s own checks (a body stream that fails) is logged without the relay id', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    const r = await newRelay();
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error(`client went away ${r.id}`));
      },
    });
    const request = new Request(`https://api.test${relayUrl(route, r.id)}`, { method: 'POST', headers: { ...idHeader(route, r.id), origin: AUTH, 'content-type': 'application/json', 'cf-connecting-ip': '10.9.9.9' }, body: failing });
    const ctx = createExecutionContext();
    const res = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(500);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(await body(res)).toMatchObject({ code: 'internal' });
    const errors = lines.filter((l) => l.includes('"code":"internal"'));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('"endpoint":"/v1/login-relay"');
    expect(lines.join('\n')).not.toContain(r.id);
  });

  it('503 relay_unavailable when the relay object can’t be reached, for a write and a read', async () => {
    const r = await newRelay();
    const broken = {
      idFromName: (name: string) => env.LOGIN_RELAY.idFromName(name),
      get: () => ({
        write: async () => {
          throw new Error('object unavailable');
        },
        read: async () => {
          throw new Error('object unavailable');
        },
      }),
    } as unknown as typeof env.LOGIN_RELAY;
    const w = await call(relayUrl(route, r.id), { method: 'POST', headers: { ...idHeader(route, r.id), origin: AUTH }, body: value(), env: { LOGIN_RELAY: broken } });
    expect([w.status, (await body(w)).code]).toEqual([503, 'relay_unavailable']);
    const g = await call(relayUrl(route, r.id), { method: 'GET', headers: { ...idHeader(route, r.id), origin: VAULT, 'x-hana-relay-key': r.readKey }, env: { LOGIN_RELAY: broken } });
    expect([g.status, (await body(g)).code]).toEqual([503, 'relay_unavailable']);
    // Nothing was written to the real slot.
    expect(await stored(r.id)).toBeUndefined();
  });
});

describe('login relay: the two routes during the switch (D984)', () => {
  it('log() drops a relay id or read key that reaches it by any field name the relay uses', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    log({ event: 'x', ...({ relayId: 'R1', 'x-hana-relay-id': 'R2', 'x-hana-relay-key': 'K1', nested: { relayId: 'R3' } } as object) } as Parameters<typeof log>[0]);
    const line = spy.mock.calls[0]![0] as string;
    for (const secret of ['R1', 'R2', 'R3', 'K1']) expect(line).not.toContain(secret);
    expect(JSON.parse(line)).toMatchObject({ event: 'x', nested: {} });
  });

  it('one slot whichever route wrote or reads it: a page built before D984 and one built after meet in the same slot', async () => {
    for (const [writer, reader] of [['path', 'header'], ['header', 'path']] as const) {
      const r = await newRelay();
      const v = value();
      expect((await writeOn(writer, r.id, v)).status).toBe(204);
      expect((await writeOn(reader, r.id, value())).status).toBe(409);
      const got = await readOn(reader, r.id, r.readKey);
      expect([got.status, await body(got)]).toEqual([200, expect.objectContaining({ iv: v.iv, ct: v.ct })]);
      // Read once, on either route.
      expect((await readOn(writer, r.id, r.readKey)).status).toBe(410);
    }
  });

  it('each route takes the relayId from its own place only', async () => {
    const r = await newRelay();
    const other = await newRelay();
    await writeOn('path', r.id, value());
    await writeOn('path', other.id, value());
    // The fixed route without the header, with an empty or malformed one: 400 bad_relay_id, nothing read.
    for (const headers of [{}, { 'x-hana-relay-id': '' }, { 'x-hana-relay-id': `${r.id}A` }, { 'x-hana-relay-id': `${r.id.slice(1)}/` }] as Record<string, string>[]) {
      const res = await call('/v1/login-relay', { method: 'GET', headers: { origin: VAULT, 'x-hana-relay-key': r.readKey, ...headers } });
      expect([res.status, (await body(res)).code], JSON.stringify(headers)).toEqual([400, 'bad_relay_id']);
      const w = await call('/v1/login-relay', { method: 'POST', headers: { origin: AUTH, ...headers }, body: value() });
      expect([w.status, (await body(w)).code], JSON.stringify(headers)).toEqual([400, 'bad_relay_id']);
    }
    // The path route ignores the header: the path's slot is the one read (and its read key the one checked).
    const res = await call(`/v1/login-relay/${r.id}`, { method: 'GET', headers: { origin: VAULT, 'x-hana-relay-key': r.readKey, 'x-hana-relay-id': other.id } });
    expect(res.status).toBe(200);
    expect(await stored(other.id)).toMatchObject({ state: 'full' });
    // A trailing slash is the path route with an empty relayId.
    const slash = await call('/v1/login-relay/', { method: 'GET', headers: { origin: VAULT, 'x-hana-relay-key': other.readKey, 'x-hana-relay-id': other.id } });
    expect([slash.status, (await body(slash)).code]).toEqual([400, 'bad_relay_id']);
    expect(await stored(other.id)).toMatchObject({ state: 'full' });
  });

  it('the fixed route’s URL is the same for every slot, so every answer says no-store (no cache may keep one user’s slot under it)', async () => {
    const r = await newRelay();
    const answers = [await readOn('header', r.id, r.readKey), await writeOn('header', r.id, value()), await readOn('header', r.id, 'A'.repeat(43)), await readOn('header', r.id, r.readKey), await readOn('header', r.id, r.readKey), await readOn('header', `${r.id}A`, r.readKey)];
    expect(answers.map((a) => a.status)).toEqual([204, 204, 403, 200, 410, 400]);
    for (const a of answers) expect(a.headers.get('cache-control')).toBe('no-store');
  });
});
