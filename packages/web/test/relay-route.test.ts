// D984: the auth pages and the vault call the login relay at one fixed URL, the slot's id in `x-hana-relay-id`: the
// browser keeps one preflight for every sign-in, and no relay id (also the OAuth `state`) is in a URL.
import { LOGIN_RELAY_PATH, RELAY_ID_HEADER, base64UrlEncode } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { authApi } from '../src/auth/api.ts';
import { VaultApi } from '../src/vault/api.ts';

const API = 'https://api.test';
const id = (fill: string): string => fill.repeat(43);
const value = { iv: 'A'.repeat(16), ct: 'B'.repeat(24) };

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  keepalive: boolean;
  cache: RequestCache | undefined;
  credentials: RequestCredentials | undefined;
  referrerPolicy: ReferrerPolicy | undefined;
}

function recorder(answer: () => Response): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    seen.push({ url: String(input), method: init?.method ?? 'GET', headers, keepalive: init?.keepalive === true, cache: init?.cache, credentials: init?.credentials, referrerPolicy: init?.referrerPolicy });
    return answer();
  }) as typeof fetch;
  return { fetch: fetchFn, seen };
}

/**
 * Every relay request: `no-store` (one URL serves every slot, so a long-poll must never be answered from, or wait behind
 * another in, the browser's HTTP cache), no cookies, no referrer (PR 243's review).
 */
const expectPrivateNoStore = (seen: Seen[]): void => {
  expect(seen.length).toBeGreaterThan(0);
  for (const s of seen) expect({ cache: s.cache, credentials: s.credentials, referrerPolicy: s.referrerPolicy }).toEqual({ cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
};

describe('the login relay route (D984)', () => {
  it('names the API’s fixed route and header', () => {
    expect([LOGIN_RELAY_PATH, RELAY_ID_HEADER]).toEqual(['/v1/login-relay', 'x-hana-relay-id']);
  });

  it('auth pages: writes and reads go to one URL whatever the slot, the id in the header only', async () => {
    const w = recorder(() => new Response(null, { status: 204 }));
    const api = authApi(API, w.fetch);
    await api.writeRelay(id('a'), value);
    await api.writeRelay(id('b'), value);
    expect(w.seen.map((s) => [s.url, s.method, s.headers[RELAY_ID_HEADER], s.keepalive])).toEqual([
      [`${API}/v1/login-relay`, 'POST', id('a'), true],
      [`${API}/v1/login-relay`, 'POST', id('b'), true],
    ]);
    const r = recorder(() => new Response(null, { status: 204 }));
    const reader = authApi(API, r.fetch);
    expect(await reader.readRelay(id('c'), id('k'), 25)).toBeNull();
    expect(await reader.readRelay(id('d'), id('k'), 25)).toBeNull();
    expect(r.seen.map((s) => [s.url, s.method, s.headers[RELAY_ID_HEADER], s.headers['x-hana-relay-key']])).toEqual([
      [`${API}/v1/login-relay?wait=25`, 'GET', id('c'), id('k')],
      [`${API}/v1/login-relay?wait=25`, 'GET', id('d'), id('k')],
    ]);
    for (const s of [...w.seen, ...r.seen]) for (const slot of ['a', 'b', 'c', 'd']) expect(s.url).not.toContain(id(slot));
    expectPrivateNoStore([...w.seen, ...r.seen]);
  });

  it('auth pages: a malformed relayId is refused before any request', async () => {
    const w = recorder(() => new Response(null, { status: 204 }));
    const api = authApi(API, w.fetch);
    for (const bad of ['', id('a').slice(1), `${id('a').slice(1)}/`, `${id('a').slice(1)}\n`]) {
      await expect(api.writeRelay(bad, value)).rejects.toThrow('Malformed relayId');
      await expect(api.readRelay(bad, id('k'), 25)).rejects.toThrow('Malformed relayId');
    }
    expect(w.seen).toEqual([]);
  });

  it('vault: reads and follow-up writes go to one URL whatever the slot, the id in the header only', async () => {
    const rec = recorder(() => new Response(null, { status: 204 }));
    const api = new VaultApi({ apiUrl: `${API}/`, publishableKey: 'pk_test_x', parentOrigin: 'https://wallet.example', fetch: rec.fetch });
    const readKey = new Uint8Array(32).fill(7);
    expect(await api.relayRead(id('e'), readKey, 25)).toEqual({ kind: 'empty' });
    expect(await api.relayRead(id('f'), readKey, 25)).toEqual({ kind: 'empty' });
    await api.relayWrite(id('g'), value);
    expect(rec.seen.map((s) => [s.url, s.method, s.headers[RELAY_ID_HEADER]])).toEqual([
      [`${API}/v1/login-relay?wait=25`, 'GET', id('e')],
      [`${API}/v1/login-relay?wait=25`, 'GET', id('f')],
      [`${API}/v1/login-relay`, 'POST', id('g')],
    ]);
    expect(rec.seen[0]!.headers['x-hana-relay-key']).toBe(base64UrlEncode(readKey));
    expectPrivateNoStore(rec.seen);
    // Not app-gated: no publishable key or parent origin goes with a relay call.
    for (const s of rec.seen) expect(Object.keys(s.headers).filter((h) => h.startsWith('x-hana-')).sort()).toEqual(s.method === 'GET' ? ['x-hana-relay-id', 'x-hana-relay-key'] : ['x-hana-relay-id']);
  });
});
