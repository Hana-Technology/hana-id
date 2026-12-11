// D1006 (sign-in speed, cut 4): POST /v1/login fetches Google's published keys beside its gate instead of after it,
// and tells the relayer key object a session's relay will go to beside the chain reads instead of after them. Neither
// decides anything, and neither leaves anything behind when the sign-in is refused or abandoned: no nonce used, no
// storage write, no limit counted. Orders are pinned by held reads, never by time; nothing here is retried.
import { env } from 'cloudflare:workers';
import { createExecutionContext, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_HASH_MAX_AGE_MS, NONCE_RESERVATION, type RelayerKey, type RelayResult, parseRelayerKeys } from '../src/relayer-key.ts';
import { claimKeyIndex, relayerKeyCount, relayerKeyName, warmRelay } from '../src/relayer-pool.ts';
import { call, chain, google, newKey, seedApp, uid } from './helpers.ts';
import { hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';
import { GOOGLE_JWKS_URL } from '../src/issuer-keys.ts';
import { NearMock, rsaSigner } from './near-mock.ts';
import { PASSKEYS_ENV, allowPasskeyLogin, es256Passkey, passkeyChain, passkeyLoginBody } from './passkey-helpers.ts';

afterEach(() => vi.restoreAllMocks());

const json = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;

async function setup(key?: string) {
  const app = await seedApp(key ? { key } : {});
  const aud = `${uid()}.apps.googleusercontent.com`;
  const near = withCombinedCall(chain({ [aud]: app.scope }));
  return { app, aud, near, req: await loginBody(app.scope, aud) };
}

/** The request log line of the last POST /v1/login. */
function requestLine(out: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  const lines = out.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
  return lines.filter((l) => l.event === 'request' && l.endpoint === '/v1/login').at(-1)!;
}

/** The relayer key object a session's relay goes to (relayer-pool.ts claimKeyIndex), as the worker finds it. */
async function keyObjectFor(sessionPublicKey: number[]): Promise<{ stub: KeyObject; index: number }> {
  const index = await claimKeyIndex('session', env.RELAYER_KEYS, sessionPublicKey, relayerKeyCount(env, 'session'));
  return { stub: keyObject(relayerKeyName('session', index)), index };
}

/** A relayer key object by name; `get()` is a new stub each time (a stub of a crashed object is broken). */
interface KeyObject {
  get(): DurableObjectStub<RelayerKey>;
  warm(pool: string, keyIndex: number): Promise<void>;
  relay(pool: 'session', keyIndex: number, request: { method: string; args: Record<string, unknown> }): Promise<RelayResult>;
}
function keyObject(name: string): KeyObject {
  const get = () => env.RELAYER_KEY.get(env.RELAYER_KEY.idFromName(name));
  return { get, warm: (pool, keyIndex) => get().warm(pool as never, keyIndex) as Promise<void>, relay: (pool, keyIndex, request) => get().relay(pool, keyIndex, request) as Promise<RelayResult> };
}
/** A relayer key object under a fresh name: cold, nothing stored. */
const freshKeyStub = (): KeyObject => keyObject(`warm-test-${uid()}`);
/** The fetch stub in place (the chain mock's), to wrap: spying again would replace it, not wrap it. */
const installedFetch = () => vi.mocked(globalThis.fetch).getMockImplementation() as typeof fetch;
const revokeCall = (i: number) => ({ method: 'revoke_session', args: { session_public_key: Array(32).fill(i % 256), counter: 1, signature: Array(64).fill(1) } });
/** Crashes the object, as an eviction or a deploy would: memory is lost, storage is kept. */
const crash = (stub: KeyObject): Promise<void> => runInDurableObject(stub.get(), (_i, state) => state.abort('test crash')).catch(() => undefined);
/** What the object holds in memory and in storage. */
const stateOf = (stub: KeyObject) =>
  runInDurableObject(stub.get(), (instance, state) => {
    const o = instance as unknown as { nonce: bigint | null; blockHash: string | null; role: string | null; keyIndex: number; busy: number };
    return { nonce: o.nonce === null ? null : String(o.nonce), blockHash: o.blockHash, role: o.role, keyIndex: o.keyIndex, busy: o.busy, stored: { nonce: state.storage.kv.get<string>('nonce') ?? null, block: state.storage.kv.get('block') ?? null, publicKey: state.storage.kv.get<string>('publicKey') ?? null } };
  });
const chainReads = (near: NearMock) => ({ accessKey: near.rpcMethods.filter((m) => m === 'query').length, block: near.rpcMethods.filter((m) => m === 'block').length, sent: near.sent.length });
const NOTHING_STORED = { nonce: null, block: null, publicKey: null };
const PUBLIC_KEY_0_NONCE = 100n;

describe('Google’s keys are fetched beside the gate', { retry: 0 }, () => {
  it('a request the gate refuses (an unknown app) has still started the fetch: it does not wait for the gate', async () => {
    const { near, req } = await setup();
    expect(near.jwksFetches).toBe(0);
    const res = await call('/v1/login', { headers: hanaHeaders({ key: newKey() }), body: req });
    expect(res.status).toBe(401);
    expect((await json(res)).code).toBe('unknown_app');
    expect(near.jwksFetches).toBe(1);
  });

  it('one fetch serves the warm-up and the token check: a first sign-in in a cold isolate fetches the keys once, and signs in', async () => {
    const { app, near, req } = await setup();
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(200);
    expect(near.jwksFetches).toBe(1);
    // Kept as from any fetch: the next sign-in fetches nothing.
    const again = await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, Object.keys(near.clients)[0]!) });
    expect(again.status).toBe(200);
    expect(near.jwksFetches).toBe(1);
  });

  it('the request’s own check waits for the fetch its gate began: with Google’s answer held, the check starts no second fetch, and signs in on the one answer', async () => {
    const { app, near, req } = await setup();
    const real = installedFetch();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const res = await real(input as RequestInfo, init);
      if (String(input instanceof Request ? input.url : input) === GOOGLE_JWKS_URL) await held;
      return res;
    });
    const pending = call('/v1/login', { headers: hanaHeaders(app), body: req });
    // `get_config` is asked just before the token check (D979): by then the check is under way.
    for (let i = 0; !near.viewCalls.some((v) => v.method === 'get_config'); i++) {
      if (i > 2_000) throw new Error('the request did not reach its token check');
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(near.jwksFetches).toBe(1);
    expect(near.sent).toHaveLength(0);
    release();
    expect((await pending).status).toBe(200);
    expect(near.jwksFetches).toBe(1);
  });

  it('a warm fetch that never settles (its request was cancelled mid-fetch) holds up no other request: the next sign-in fetches for itself and passes (PR 298’s review)', async () => {
    const { app, near, req } = await setup();
    const real = installedFetch();
    let dead = 0;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      // The first request's fetch of Google's keys is never answered, and ignores its abort signal: a dead promise.
      if (url === GOOGLE_JWKS_URL && dead++ === 0) return new Promise<Response>(() => {});
      return real(input as RequestInfo, init);
    });
    // Refused at the gate, its warm fetch left hanging (its execution context is never waited for).
    const first = await call('/v1/login', { headers: hanaHeaders({ key: newKey() }), body: req, exec: createExecutionContext() });
    expect(first.status).toBe(401);
    expect(dead).toBe(1);
    // Another request: handed nothing of the first's, its check fetches for itself, and it signs in.
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(200);
    expect(near.jwksFetches).toBe(1);
    expect(dead).toBe(2);
    // And the one after finds the set cached.
    const again = await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, Object.keys(near.clients)[0]!) });
    expect(again.status).toBe(200);
    expect(dead).toBe(2);
  });

  it('the token check is the same check: a token signed by another key is refused, with the keys warmed', async () => {
    const { app, aud, near } = await setup();
    const forged = await loginBody(app.scope, aud, {}, {}, undefined, await rsaSigner(google.jwk.kid));
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: forged });
    expect(res.status).toBe(401);
    expect((await json(res)).code).toBe('invalid_token');
    expect(near.sent).toHaveLength(0);
  });

  it('Google unreachable: the sign-in is refused as before (issuer_keys_unavailable), after one fetch, not two', async () => {
    const { app, near, req } = await setup();
    near.jwksStatus = 503;
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe('issuer_keys_unavailable');
    expect(near.jwksFetches).toBe(1);
    expect(near.sent).toHaveLength(0);
  });

  it('nothing is fetched for a request without a key header shaped like a publishable key', async () => {
    const { near, req } = await setup();
    expect((await call('/v1/login', { headers: { origin: env.VAULT_ORIGIN! }, body: req })).status).toBe(401);
    expect((await call('/v1/login', { headers: hanaHeaders({ key: 'pk_test_!' }), body: req })).status).toBe(401);
    expect(near.jwksFetches).toBe(0);
  });

  it('the key set is observed once per fetch, as when the check fetched it', async () => {
    await env.DB.prepare('DELETE FROM issuer_key_observations').run();
    const { app, req } = await setup();
    const out = vi.spyOn(console, 'log');
    expect((await call('/v1/login', { headers: hanaHeaders(app), body: req })).status).toBe(200);
    const rows = await env.DB.prepare("SELECT kid FROM issuer_key_observations WHERE provider = 'google'").all();
    expect(rows.results).toEqual([{ kid: google.jwk.kid }]);
    // Its phase in the request log: a duration under a name.
    const phases = requestLine(out).phases as Record<string, number>;
    expect(Number.isInteger(phases.keysWarm) && phases.keysWarm! >= 0).toBe(true);
  });
});

describe('the relayer key object is told beside the chain reads (POST /v1/login)', { retry: 0 }, () => {
  it('while the checks’ chain reads are still unanswered the session’s key object has done its cold start; the relay then reports `warmed`, and no cold start of its own', async () => {
    const { app, near, req } = await setup();
    const { stub } = await keyObjectFor(req.sessionPublicKey as number[]);
    await crash(stub);
    expect((await stateOf(stub)).nonce).toBeNull();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reached!: () => void;
    const seen = new Promise<void>((r) => (reached = r));
    near.onView = (method) => {
      if (method !== 'session_key_in_use') return;
      reached();
      return held;
    };
    const out = vi.spyOn(console, 'log');
    const pending = call('/v1/login', { headers: hanaHeaders(app), body: req });
    await seen;
    // The session-key read is held: nothing was relayed, and the object is ready (its nonce and block are in memory).
    for (let i = 0; (await stateOf(stub)).nonce === null; i++) {
      if (i > 2_000) throw new Error('the key object was not warmed while the chain reads were held');
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(near.sent).toHaveLength(0);
    expect((await stateOf(stub)).blockHash).not.toBeNull();
    release();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(near.sent).toHaveLength(1);
    const line = requestLine(out);
    expect(line.relayInstance).toMatchObject({ cold: false, coldChainRead: false, blockRefresh: false, warmed: true });
    expect(line.phases).toHaveProperty('relayWarm');
  });

  it('never before the token passed its check: a forged token, or one for another session, does not reach the object', async () => {
    const { app, aud, near, req } = await setup();
    const { stub } = await keyObjectFor(req.sessionPublicKey as number[]);
    await crash(stub);
    const forged = await loginBody(app.scope, aud, { sessionPublicKey: req.sessionPublicKey }, {}, undefined, await rsaSigner(google.jwk.kid));
    expect((await call('/v1/login', { headers: hanaHeaders(app), body: forged })).status).toBe(401);
    // A genuine token whose nonce commits to another expiry than the request's.
    const other = { ...req, expiresAtMs: (req.expiresAtMs as number) - 1 };
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: other });
    expect((await json(res)).code).toBe('nonce_mismatch');
    expect(await stateOf(stub)).toMatchObject({ nonce: null, blockHash: null, role: null });
    expect(near.sent).toHaveLength(0);
  });

  it('a sign-in refused after it (a session key already in use): nothing was signed, sent, counted against a nonce or stored by the warm-up', async () => {
    const { app, near, req } = await setup();
    const { stub } = await keyObjectFor(req.sessionPublicKey as number[]);
    await crash(stub);
    const before = (await stateOf(stub)).stored;
    near.views.session_key_in_use = () => true;
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req });
    expect(res.status).toBe(409);
    expect(near.sent).toHaveLength(0);
    const after = await stateOf(stub);
    expect(after.stored).toEqual(before);
    expect(after.busy).toBe(0);
  });

  it('a passkey proof is not warmed for (its relay has its own slots and deadline)', async () => {
    const app = await seedApp();
    await allowPasskeyLogin(app.id);
    passkeyChain(app.scope);
    const req = await passkeyLoginBody(es256Passkey(), app.scope);
    const out = vi.spyOn(console, 'log');
    const res = await call('/v1/login', { headers: hanaHeaders(app), body: req, env: PASSKEYS_ENV });
    // The proof was accepted and relayed: the sign-in passed the place where a Google one is warmed for.
    expect(res.status).toBe(200);
    const phases = requestLine(out).phases as Record<string, number>;
    expect(phases).toHaveProperty('relay');
    expect(phases).not.toHaveProperty('relayWarm');
  });

  it('without an execution context nothing is warmed (nothing would keep the calls alive)', async () => {
    const { app, near, req } = await setup();
    const worker = (await import('../src/index.ts')).default as unknown as { fetch(r: Request, e: typeof env): Promise<Response> };
    const out = vi.spyOn(console, 'log');
    const headers = new Headers({ ...hanaHeaders({ key: newKey() }), 'content-type': 'application/json', 'cf-connecting-ip': '10.9.8.7' });
    expect((await worker.fetch(new Request('https://api.test/v1/login', { method: 'POST', headers, body: JSON.stringify(req) }), env)).status).toBe(401);
    expect(near.jwksFetches).toBe(0);
    headers.set('x-hana-key', app.key);
    const res = await worker.fetch(new Request('https://api.test/v1/login', { method: 'POST', headers, body: JSON.stringify(req) }), env);
    expect(res.status).toBe(200);
    const phases = requestLine(out).phases as Record<string, number>;
    expect(phases).not.toHaveProperty('relayWarm');
    expect(phases).not.toHaveProperty('keysWarm');
  });
});

describe('RelayerKey.warm', { retry: 0 }, () => {
  it('a new object: the cold start’s two reads and nothing else; the relay after it reads nothing, starts from the chain’s nonce and reports `warmed` once', async () => {
    const near = new NearMock();
    near.install();
    const stub = freshKeyStub();
    await stub.warm('session', 0);
    expect(chainReads(near)).toEqual({ accessKey: 1, block: 1, sent: 0 });
    expect(await stateOf(stub)).toMatchObject({ nonce: String(PUBLIC_KEY_0_NONCE), role: 'session', keyIndex: 0, stored: NOTHING_STORED });
    const first = (await stub.relay('session', 0, revokeCall(1))) as RelayResult;
    expect(first.ok).toBe(true);
    expect(first.instance).toMatchObject({ cold: false, coldChainRead: false, blockRefresh: false, warmed: true, served: 0 });
    expect(near.sent.at(-1)!.nonce).toBe(PUBLIC_KEY_0_NONCE + 1n);
    expect(chainReads(near)).toEqual({ accessKey: 1, block: 1, sent: 1 });
    const second = (await stub.relay('session', 0, revokeCall(2))) as RelayResult;
    expect(second.instance).not.toHaveProperty('warmed');
    expect(near.sent.at(-1)!.nonce).toBe(PUBLIC_KEY_0_NONCE + 2n);
  });

  it('an object restarted with a reservation stored: no chain read; it uses no nonce and writes nothing (the relay after it sends the same nonce as without it)', async () => {
    const near = new NearMock();
    near.install();
    const nonceAfterRestart = async (warm: boolean): Promise<bigint> => {
      const stub = freshKeyStub();
      expect(((await stub.relay('session', 0, revokeCall(1))) as RelayResult).ok).toBe(true);
      await crash(stub);
      const stored = (await stateOf(stub)).stored;
      const before = chainReads(near);
      if (warm) {
        await stub.warm('session', 0);
        await stub.warm('session', 0);
        expect(chainReads(near)).toEqual(before);
        expect((await stateOf(stub)).stored).toEqual(stored);
      }
      const r = (await stub.relay('session', 0, revokeCall(2))) as RelayResult;
      expect(r.instance).toMatchObject(warm ? { cold: false, warmed: true } : { cold: true });
      return near.sent.at(-1)!.nonce - near.sent.at(-2)!.nonce;
    };
    // The step from the first relay's nonce to the one after a restart: the reservation's, with or without a warm-up.
    expect(await nonceAfterRestart(true)).toBe(await nonceAfterRestart(false));
    expect(await nonceAfterRestart(true)).toBe(BigInt(NONCE_RESERVATION));
  });

  it('a kept block older than 60 min: one block read, so the relay after it reads none; a fresh one: nothing at all', async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const near = new NearMock();
    near.install();
    const stub = freshKeyStub();
    expect(((await stub.relay('session', 0, revokeCall(1))) as RelayResult).ok).toBe(true);
    const base = chainReads(near);
    now += BLOCK_HASH_MAX_AGE_MS;
    await stub.warm('session', 0);
    expect(chainReads(near)).toEqual(base);
    now += 1;
    await stub.warm('session', 0);
    expect(chainReads(near)).toEqual({ ...base, block: base.block + 1 });
    const r = (await stub.relay('session', 0, revokeCall(2))) as RelayResult;
    expect(r.instance).toMatchObject({ cold: false, blockRefresh: false, warmed: true });
    expect(chainReads(near)).toEqual({ accessKey: base.accessKey, block: base.block + 1, sent: 2 });
    // Hot: a warm-up reads nothing, and the next relay is not marked.
    await stub.warm('session', 0);
    expect(((await stub.relay('session', 0, revokeCall(3))) as RelayResult).instance).not.toHaveProperty('warmed');
    expect(chainReads(near).block).toBe(base.block + 1);
  });

  it('a relay that arrives while the warm-up’s reads are in flight waits for them: one cold start, not two, and the right nonce', async () => {
    const near = new NearMock();
    near.install();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const real = installedFetch();
    let holding = true;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { method?: string }) : {};
      if (holding && body.method === 'block') await held;
      return real(input as RequestInfo, init);
    });
    const stub = freshKeyStub();
    const warming = stub.warm('session', 0);
    for (let i = 0; !near.rpcMethods.includes('query'); i++) {
      if (i > 2_000) throw new Error('the warm-up did not read the chain');
      await new Promise((r) => setTimeout(r, 5));
    }
    const relaying = stub.relay('session', 0, revokeCall(1));
    for (let i = 0; (await stateOf(stub)).busy < 1; i++) {
      if (i > 2_000) throw new Error('the relay did not reach the object');
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(near.sent).toHaveLength(0);
    holding = false;
    release();
    await warming;
    const r = await relaying;
    expect(r.ok).toBe(true);
    expect(chainReads(near)).toEqual({ accessKey: 1, block: 1, sent: 1 });
    expect(near.sent[0]!.nonce).toBe(PUBLIC_KEY_0_NONCE + 1n);
    expect(r.instance).toMatchObject({ cold: false, warmed: true });
  });

  it('never throws: with the chain unreachable it leaves the object cold, and the relay does its own cold start as before', async () => {
    const near = new NearMock();
    near.install();
    const real = installedFetch();
    let down = true;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => (down ? Promise.reject(new TypeError('Network connection lost.')) : real(input as RequestInfo, init)));
    const stub = freshKeyStub();
    await expect(stub.warm('session', 0)).resolves.toBeUndefined();
    expect((await stateOf(stub)).nonce).toBeNull();
    down = false;
    const r = (await stub.relay('session', 0, revokeCall(1))) as RelayResult;
    expect(r.ok).toBe(true);
    expect(r.instance).toMatchObject({ cold: true, coldChainRead: true });
    expect(r.instance).not.toHaveProperty('warmed');
  });

  it('another pool, another index, an index outside the pool or an unknown pool: nothing, and the object keeps its role', async () => {
    const near = new NearMock();
    near.install();
    const stub = freshKeyStub();
    await expect(stub.warm('nope' as never, 0)).resolves.toBeUndefined();
    await expect(stub.warm('session', parseRelayerKeys(env.RELAYER_KEYS).length)).resolves.toBeUndefined();
    expect(await stateOf(stub)).toMatchObject({ nonce: null, role: null });
    expect(((await stub.relay('session', 0, revokeCall(1))) as RelayResult).ok).toBe(true);
    await crash(stub);
    await stub.warm('session', 0);
    const before = chainReads(near);
    await stub.warm('owner', 0);
    await stub.warm('session', 1);
    expect(await stateOf(stub)).toMatchObject({ role: 'session', keyIndex: 0 });
    expect(chainReads(near)).toEqual(before);
    expect(((await stub.relay('session', 0, revokeCall(2))) as RelayResult).ok).toBe(true);
  });
});

describe('warmRelay (the pool’s side)', { retry: 0 }, () => {
  it('warms the very object the claim’s relay goes to, and never rejects (an unconfigured pool, a failing object)', async () => {
    const near = new NearMock();
    near.install();
    const sessionPublicKey = Array.from(crypto.getRandomValues(new Uint8Array(32)));
    const { stub, index } = await keyObjectFor(sessionPublicKey);
    await crash(stub);
    await warmRelay(env, 'session', { sessionPublicKey, expiresAtMs: 1, counter: 1 });
    expect(await stateOf(stub)).toMatchObject({ role: 'session', keyIndex: index });
    expect((await stateOf(stub)).nonce).not.toBeNull();
    expect(near.sent).toHaveLength(0);
    await expect(warmRelay({ ...env, RELAYER_KEYS: '' } as typeof env, 'session', { sessionPublicKey, expiresAtMs: 1, counter: 1 })).resolves.toBeUndefined();
    const broken = { ...env, RELAYER_KEY: { idFromName: () => { throw new Error('no object'); } } } as unknown as typeof env;
    await expect(warmRelay(broken, 'session', { sessionPublicKey, expiresAtMs: 1, counter: 1 })).resolves.toBeUndefined();
  });
});
