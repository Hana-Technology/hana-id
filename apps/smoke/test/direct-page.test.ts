// @vitest-environment happy-dom
// @vitest-environment-options {"url":"http://localhost:5173/direct.html"}
// Boots the real direct page (direct.html + src/direct.ts) against a mocked API, RPC, Google (the implicit flow's popup
// and callback) and MPC: wiring, the UNSET-key guard, the client choice, a whole run (openid-only sign-in →
// create_session → derive → revoke → replays), and that a token with a claim outside the allow-list is never sent
// (D271).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base58 } from '@scure/base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CKD_DST, base64UrlEncode, ckdAppId, sessionNonce, toHex, utf8 } from '@hana-id/core';
import type { PageEnv } from '../src/config.ts';

const html = readFileSync(join(import.meta.dirname, '..', 'direct.html'), 'utf8');
const body = /<body>([\s\S]*)<\/body>/u.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/gu, '');
const PK = 'pk_test_1111111111111111111111';
const OWN = 'own.apps.googleusercontent.com';
const SHARED = 'shared.apps.googleusercontent.com';
const SUB = '110248495921238986420';
const G1 = bls.G1.ProjectivePoint;
const G2 = bls.G2.ProjectivePoint;
const MSK = 12345n;
const networkKeyBytes = G2.BASE.multiply(MSK).toRawBytes(true);
const validKey = `bls12381g2:${base58.encode(networkKeyBytes)}`;

const baseEnv: PageEnv = {
  name: 'sandbox-dev',
  network: 'testnet',
  signer: 'hana-id-signer-dev1.testnet',
  relayer: 'hana-id-relayer-dev1.testnet',
  mpc: 'v1.signer-prod.testnet',
  ckdDomainId: 2,
  ckdNetworkKey: 'UNSET-run-scripts/fetch-ckd-key.ts',
  rpc: 'https://rpc.example',
  apiUrl: 'https://api.example',
  apiUrlOverridden: false,
  manifestApiUrl: 'https://api.example',
  vaultOrigin: null,
  authOrigin: null,
};

type Json = Record<string, unknown>;
const view = (value: unknown) => Response.json({ jsonrpc: '2.0', id: 'x', result: { result: [...new TextEncoder().encode(JSON.stringify(value))] } });
const apiError = (status: number, code: string, error: string) => Response.json({ error, code, requestId: 'rq' }, { status });

/** CKD as the MPC answers it for `path`, encrypted to the request's pk1 (see ckd.test.ts). */
function mpcAnswer(pk1: string, path: string) {
  const appId = ckdAppId(baseEnv.signer, path);
  const h = G1.fromAffine(bls.G1.hashToCurve(Uint8Array.from([...networkKeyBytes, ...appId]), { DST: CKD_DST }).toAffine());
  const y = 777n;
  const a1 = G1.fromHex(base58.decode(pk1.slice('bls12381g1:'.length)));
  return {
    big_y: `bls12381g1:${base58.encode(G1.BASE.multiply(y).toRawBytes(true))}`,
    big_c: `bls12381g1:${base58.encode(h.multiply(MSK).add(a1.multiply(y)).toRawBytes(true))}`,
  };
}

/** A stateful fake of the API + chain: enough of the API's session checks to see replays rejected. */
function mockBackend(opts: { signer?: string; rejectPii?: boolean; noWallet?: boolean; member?: boolean; lag?: number } = {}) {
  const calls: { url: string; body: Json | null; headers: Headers }[] = [];
  const sessions = new Map<string, { path: string; used: number; revoked: boolean; maxUses: number }>();
  let txs = 0;
  let lag = opts.lag ?? 0;
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const reqBody = typeof init?.body === 'string' ? (JSON.parse(init.body) as Json) : null;
    calls.push({ url, body: reqBody, headers: new Headers(init?.headers) });
    const tx = () => `Tx${++txs}`;
    switch (url) {
      case 'https://api.example/v1/app':
        return Response.json({ scopeId: 's1', signer: opts.signer ?? baseEnv.signer, google: { clientId: OWN, mode: 'own' }, requestId: 'r1' });
      case 'https://api.example/v1/login': {
        // As the API answers a token with a claim outside its allow-list (always on, D271).
        if (opts.rejectPii) return Response.json({ error: 'The ID token carries a claim outside the allow-list', code: 'token_has_pii', data: { claim: 'email' }, requestId: 'rq' }, { status: 400 });
        const b = reqBody as { jwt: string; sessionPublicKey: number[]; keyIndex: number; maxUses: number; expiresAtMs: number; salt: number[]; pk1: string };
        if (opts.noWallet) return apiError(409, 'google_unknown', 'Google has not said which email address this account uses');
        const key = toHex(Uint8Array.from(b.sessionPublicKey));
        if (sessions.has(key)) return apiError(409, 'session_exists', 'This session key is already in use');
        const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b.jwt.split('.')[1]!.replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0)))) as { nonce: string };
        const expected = sessionNonce({ signer: baseEnv.signer, scopeId: 's1', sessionPublicKey: Uint8Array.from(b.sessionPublicKey), expiresAtMs: b.expiresAtMs, keyIndex: b.keyIndex, maxUses: b.maxUses, salt: Uint8Array.from(b.salt) });
        if (claims.nonce !== expected) return apiError(400, 'nonce_mismatch', 'The ID token nonce does not commit to this session');
        const path = opts.member ? `s1#email#e1.root#${b.keyIndex}` : `s1#google#${SUB}#${b.keyIndex}`;
        sessions.set(key, { path, used: 1, revoked: false, maxUses: b.maxUses });
        return Response.json({ result: mpcAnswer(b.pk1, path), session: { scope_id: 's1', expires_at_ms: b.expiresAtMs, max_uses: b.maxUses, used: 1 }, nearTx: tx(), requestId: 'r2' });
      }
      case 'https://api.example/v1/derive':
      case 'https://api.example/v1/sessions/revoke': {
        const b = reqBody as { sessionPublicKey: number[]; counter: number; pk1?: string };
        const s = sessions.get(toHex(Uint8Array.from(b.sessionPublicKey)));
        if (!s || s.revoked) return apiError(404, 'unknown_session', 'Unknown or expired session');
        if (!url.endsWith('/revoke') && s.used >= s.maxUses) return apiError(409, 'session_exhausted', 'Session use limit reached, open a new session');
        if (b.counter <= s.used) return apiError(409, 'counter_used', `Counter already used (replayed request); the next one is ${s.used + 1}`);
        if (b.counter !== s.used + 1) return apiError(422, 'contract_rejected', 'Wrong counter (replayed or out of order)');
        if (url.endsWith('/revoke')) {
          s.revoked = true;
          return Response.json({ result: null, nearTx: tx(), requestId: 'r4' });
        }
        s.used += 1;
        return Response.json({ result: mpcAnswer(b.pk1!, s.path), nearTx: tx(), requestId: 'r3' });
      }
      case 'https://rpc.example': {
        const rpc = reqBody as { method: string; params: { method_name?: string; args_base64?: string } };
        if (rpc.method === 'tx') {
          return Response.json({ jsonrpc: '2.0', id: 'x', result: { transaction_outcome: { outcome: { gas_burnt: 2e12, tokens_burnt: '0' } }, receipts_outcome: [{ outcome: { gas_burnt: 1e13, tokens_burnt: '0' } }] } });
        }
        if (rpc.params.method_name === 'get_scope') return view({ id: 's1', clients: [['google', OWN]], allow_shared: true, owners: [], pending: [] });
        if (rpc.params.method_name === 'get_config') return view({ shared_clients: [['google', SHARED]], pending_shared_clients: [], mpc: 'm', ckd_domain_id: 2 });
        if (rpc.params.method_name === 'get_session') {
          const { session_public_key } = JSON.parse(atob(rpc.params.args_base64!)) as { session_public_key: number[] };
          const s = lag-- > 0 ? undefined : sessions.get(toHex(Uint8Array.from(session_public_key)));
          return view(s && !s.revoked ? { path: s.path, scope_id: 's1', expires_at_ms: 1, max_uses: s.maxUses, used: s.used } : null);
        }
        return new Response('unknown rpc', { status: 500 });
      }
      default:
        return new Response('not found', { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, sessions };
}

const CALLBACK = 'hana-smoke-direct-callback';
const realOpen = window.open;

/**
 * Google's implicit flow stand-in: records the popup URLs the page opens (`blocked`: window.open returns null) and
 * hands a callback fragment back as direct-callback.html does (postMessage from this origin).
 */
function mockGoogle(opts: { blocked?: boolean } = {}) {
  const opened: URL[] = [];
  window.open = ((u: string) => {
    opened.push(new URL(u));
    return opts.blocked ? null : ({ closed: false } as Window);
  }) as typeof window.open;
  const last = () => opened.at(-1)!;
  const deliver = (hash: string, origin = location.origin) => window.dispatchEvent(new MessageEvent('message', { data: { t: CALLBACK, hash }, origin }));
  const part = (o: Json) => base64UrlEncode(utf8(JSON.stringify(o)));
  const token = (claims: Json) => `${part({ alg: 'RS256', kid: 'k' })}.${part(claims)}.c2ln`;
  /** Google's answer for the last popup: an openid-only token (the spike's claims) plus `extra` claims. */
  const answer = (extra: Json = {}, sub = SUB) => {
    const u = last();
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: 'https://accounts.google.com', azp: u.searchParams.get('client_id'), aud: u.searchParams.get('client_id'), sub, nonce: u.searchParams.get('nonce'), iat: now, nbf: now, exp: now + 3600, jti: 'j', ...extra };
    return `id_token=${token(claims)}&state=${u.searchParams.get('state')}`;
  };
  const signIn = (extra: Json = {}, sub = SUB) => deliver(answer(extra, sub));
  return { opened, last, deliver, answer, signIn };
}

/** Clicks the page's Google button (rendered once the session is ready), which opens the popup. */
async function clickSignIn(): Promise<void> {
  await vi.waitFor(() => expect(document.getElementById('google-sign-in')).not.toBeNull());
  await idle();
  button('google-sign-in').click();
}

async function boot(env: Partial<PageEnv> = {}): Promise<void> {
  document.body.innerHTML = body;
  (globalThis as Record<string, unknown>).__HANA_SMOKE_ENV__ = { ...baseEnv, ...env };
  vi.resetModules();
  await import('../src/direct.ts');
}

// The page's modules loaded once while the file is collected, under no test's timeout: each test's `boot` then only runs
// them again. The first import's transforms queue at the vitest server behind every other file's, and on a loaded
// machine that took the first test past its 5 s (2026-12-07; 0.14 s unloaded, 0.06 s for each later test).
await boot();

const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const text = (id: string) => document.getElementById(id)!.textContent ?? '';

async function loadApp(): Promise<void> {
  (document.getElementById('pk') as HTMLInputElement).value = PK;
  button('load-app').click();
  await vi.waitFor(() => expect(document.querySelectorAll('input[name="client"]').length).toBeGreaterThan(0));
}

async function idle(): Promise<void> {
  await vi.waitFor(() => expect(button('load-app').disabled).toBe(false));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  window.open = realOpen;
});

describe('smoke page', () => {
  it('shows the environment and refuses to start while ckdNetworkKey is UNSET', async () => {
    mockBackend();
    await boot();
    expect(text('env')).toContain('hana-id-signer-dev1.testnet');
    expect(document.getElementById('env-problem')!.hidden).toBe(false);
    expect(text('env-problem')).toMatch(/UNSET placeholder/);
    await loadApp();
    expect(button('start').disabled).toBe(true);
  });

  it('loads the app, keeps the publishable key, and offers own and shared clients', async () => {
    const { calls } = mockBackend();
    await boot({ ckdNetworkKey: validKey });
    expect(document.getElementById('env-problem')!.hidden).toBe(true);
    expect(button('start').disabled).toBe(true);
    await loadApp();
    expect(calls[0]!.headers.get('x-hana-key')).toBe(PK);
    expect(localStorage.getItem('hana-smoke.publishableKey')).toBe(PK);
    expect(text('app')).toContain('s1');
    const labels = [...document.querySelectorAll('#clients label')].map((l) => l.textContent);
    expect(labels).toEqual([`own client: ${OWN}`, `shared client: ${SHARED}`]);
    expect((document.querySelector('input[name="client"]:checked') as HTMLInputElement).value).toBe('0');
    expect(button('start').disabled).toBe(false);
    expect(button('derive-again').disabled).toBe(true);
  });

  it('rejects an API whose signer is not the manifest signer', async () => {
    mockBackend({ signer: 'someone-else.testnet' });
    await boot({ ckdNetworkKey: validKey });
    (document.getElementById('pk') as HTMLInputElement).value = PK;
    button('load-app').click();
    await vi.waitFor(() => expect(text('log')).toMatch(/is not this page's hana-id-signer-dev1.testnet/));
    expect(button('start').disabled).toBe(true);
  });

  it('runs a whole session: sign-in, login, derive again, replays, revoke', async () => {
    const backend = mockBackend();
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    // Shared client this time.
    (document.querySelectorAll<HTMLInputElement>('input[name="client"]')[1]!).checked = true;
    (document.getElementById('key-index') as HTMLInputElement).value = '1';
    button('start').click();
    await clickSignIn();
    // Google's implicit flow, openid only (never Google Identity Services, whose tokens carry `email`).
    const auth = google.last();
    expect(`${auth.origin}${auth.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(auth.searchParams)).toEqual({
      client_id: SHARED,
      redirect_uri: 'http://localhost:5173/direct-callback.html',
      response_type: 'id_token',
      response_mode: 'fragment',
      scope: 'openid',
      nonce: expect.any(String),
      state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
      prompt: 'select_account',
    });
    expect(text('pending')).toContain(auth.searchParams.get('nonce')!);
    expect(document.querySelector('script[src*="accounts.google.com/gsi"]')).toBeNull();

    google.signIn();
    await vi.waitFor(() => expect(document.querySelectorAll('#runs tr')).toHaveLength(1));
    await idle();
    const path = `s1#google#${SUB}#1`;
    expect(text('session')).toContain(path);
    const create = backend.calls.find((c) => c.url.endsWith('/v1/login'))!;
    expect(create.body).toMatchObject({ keyIndex: 1, maxUses: 5 });
    expect(create.body).not.toHaveProperty('scopeId');
    // The session key's signature for the first derive, 64 bytes.
    expect(create.body!.signature).toHaveLength(64);
    const result = text('result');
    expect(result).toMatch(/G[A-Z2-7]{55}/u);
    expect(result).toMatch(/0x[0-9a-fA-F]{40}/u);
    expect(result).toContain(toHex(ckdAppId(baseEnv.signer, path)));
    const firstRow = document.querySelector('#runs tr')!.textContent!;
    expect(firstRow).toContain('shared');
    // The run names the API it called (the ship gate compares only runs against the vault's API).
    expect(JSON.parse(localStorage.getItem('hana-smoke.runs')!)[0]).toMatchObject({ apiUrl: baseEnv.apiUrl, counter: 1 });

    // The Google token never reaches the DOM or storage.
    const jwt = create.body!.jwt as string;
    expect(document.body.innerHTML).not.toContain(jwt);
    expect(JSON.stringify({ ...localStorage })).not.toContain(jwt.split('.')[1]!);

    button('derive-again').click();
    await vi.waitFor(() => expect(document.querySelectorAll('#runs tr')).toHaveLength(2));
    await idle();
    const derives = backend.calls.filter((c) => c.url.endsWith('/v1/derive'));
    expect(derives.map((c) => c.body!.counter)).toEqual([2]);
    // Same path in the same session: same addresses, check is OK.
    expect(document.querySelectorAll('#runs tr')[1]!.textContent).toMatch(/#1: OK — same path, same session: same addresses/);
    await vi.waitFor(() => expect(text('timings')).toContain('12.00 Tgas'));

    button('replay-derive').click();
    await vi.waitFor(() => expect(text('log')).toMatch(/Replay of derive rejected as expected: 409 counter_used/));
    await idle();
    button('replay-session').click();
    await vi.waitFor(() => expect(text('log')).toMatch(/Replay of login rejected as expected: 409 session_exists/));
    await idle();

    button('revoke').click();
    await vi.waitFor(() => expect(text('log')).toMatch(/revoke_session: done/));
    await idle();
    const revoke = backend.calls.find((c) => c.url.endsWith('/v1/sessions/revoke'))!;
    expect(revoke.body!.counter).toBe(3);
    expect(button('revoke').disabled).toBe(true);

    button('derive-again').click();
    await vi.waitFor(() => expect(text('log')).toMatch(/404 unknown_session/));
    await idle();
    expect(document.querySelectorAll('#runs tr')).toHaveLength(2);

    button('restart').click();
    expect(button('start').disabled).toBe(false);
    expect(text('result')).toBe('');
  });

  it.each(['email', 'email_verified', 'name', 'picture', 'hd', 'unknown_claim'])('never sends a token carrying %s: refused in the page, no /v1/login call', async (claim) => {
    const backend = mockBackend();
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    google.signIn({ [claim]: claim === 'email' ? 'ada@example.com' : 'x' });
    await vi.waitFor(() => expect(text('log')).toContain(`the claim "${claim}", outside the allow-list (openid only): not sent`));
    await idle();
    expect(backend.calls.some((c) => c.url.endsWith('/v1/login') || c.url.endsWith('/v1/derive'))).toBe(false);
    expect(document.body.innerHTML).not.toContain('ada@example.com');
    expect(document.querySelectorAll('#runs tr')).toHaveLength(0);
  });

  it('explains an API token_has_pii refusal (the page’s and the API’s allow-lists would differ)', async () => {
    const backend = mockBackend({ rejectPii: true });
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    google.signIn();
    await vi.waitFor(() => expect(text('log')).toMatch(/400 token_has_pii.*outside its allow-list.*report it/u));
    await idle();
    expect(backend.calls.some((c) => c.url.endsWith('/v1/derive'))).toBe(false);
    expect(document.querySelectorAll('#runs tr')).toHaveLength(0);
  });

  it('opens existing wallets only: the API’s refusal of a new one is shown, and nothing is derived', async () => {
    const backend = mockBackend({ noWallet: true });
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    google.signIn();
    await vi.waitFor(() => expect(text('log')).toMatch(/409 google_unknown/u));
    await idle();
    expect(backend.calls.some((c) => c.url.endsWith('/v1/derive'))).toBe(false);
    expect(document.querySelectorAll('#runs tr')).toHaveLength(0);
  });

  it('takes the path from NEAR, asked again while the node is behind: a linked sign-in opens its account’s wallet', async () => {
    mockBackend({ member: true, lag: 1 });
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    google.signIn();
    await vi.waitFor(() => expect(document.querySelectorAll('#runs tr')).toHaveLength(1), { timeout: 4000 });
    expect(text('session')).toContain('s1#email#e1.root#0');
  });

  it('takes only its own sign-in’s fragment: another state, another origin and a repeated state are ignored', async () => {
    const backend = mockBackend();
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    const good = google.answer();
    const state = google.last().searchParams.get('state')!;
    google.deliver(good.replace(state, 'A'.repeat(43)));
    google.deliver(good, 'https://evil.example');
    google.deliver(`${good}&state=${state}`);
    await new Promise((r) => setTimeout(r, 20));
    expect(backend.calls.some((c) => c.url.endsWith('/v1/login'))).toBe(false);
    // The right one still works afterwards.
    google.deliver(good);
    await vi.waitFor(() => expect(document.querySelectorAll('#runs tr')).toHaveLength(1));
  });

  it('accepts the fragment over the BroadcastChannel (when Google severed the opener), and reports a Google error', async () => {
    mockBackend();
    const google = mockGoogle();
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    const denied = `error=access_denied&state=${google.last().searchParams.get('state')}`;
    const channel = new BroadcastChannel(CALLBACK);
    channel.postMessage({ t: CALLBACK, hash: denied });
    channel.close();
    await vi.waitFor(() => expect(text('log')).toContain('Google sign-in failed: access_denied'));
    // A new click opens a new popup with a new state; its answer comes over the channel too.
    button('google-sign-in').click();
    expect(google.opened).toHaveLength(2);
    const again = new BroadcastChannel(CALLBACK);
    again.postMessage({ t: CALLBACK, hash: google.answer() });
    again.close();
    await vi.waitFor(() => expect(document.querySelectorAll('#runs tr')).toHaveLength(1));
  });

  it('says so when the browser blocks the popup', async () => {
    mockBackend();
    mockGoogle({ blocked: true });
    await boot({ ckdNetworkKey: validKey });
    await loadApp();
    button('start').click();
    await clickSignIn();
    await vi.waitFor(() => expect(text('log')).toContain('blocked the Google sign-in popup'));
  });

  it('restores the results log from storage and exports it as JSON', async () => {
    mockBackend();
    const run = { run: 1, path: 's1#google#111#0', stellar: 'GA', evm: '0xA', appIdHex: 'aa', derivation: 1, pkPrefix: 'pk_test_x', clientMode: 'own', keyIndex: 0, env: 'sandbox-dev', signer: baseEnv.signer, sessionKeyPrefix: '00', timings: { googleMs: 1, createSessionMs: 2, deriveMs: 3, decryptVerifyMs: 4, totalMs: 10 }, createSessionGas: null, deriveGas: null };
    localStorage.setItem('hana-smoke.runs', JSON.stringify([run]));
    const writeText = vi.fn(async (_: string) => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await boot();
    expect(document.querySelectorAll('#runs tr')).toHaveLength(1);
    expect(document.querySelectorAll('#timings tr')).toHaveLength(1);
    button('copy-json').click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect((JSON.parse(writeText.mock.calls[0]![0]) as { runs: unknown[] }).runs).toEqual([run]);
  });
});
