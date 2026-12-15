// Size-capped body reads (H1, M1): a huge or endless body fails as a fetch failure, whatever its headers say.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BodyTooLarge, fetchFailure, HttpStatusError, MAX_FETCH_ERROR_CHARS, readCapped, readJsonCapped } from '../src/http.ts';
import { fetchEmailJwks, fetchGoogleJwks, fetchIdentityDocument } from '../src/index.ts';
import { Rpc, RpcError } from '../src/near.ts';

const endless = () => new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(new Uint8Array(64 * 1024).fill(32)) });

afterEach(() => vi.restoreAllMocks());

describe('readCapped', () => {
  it('reads a body within the limit', async () => {
    expect(await readCapped(new Response('hello'), 5)).toBe('hello');
    expect(await readJsonCapped(Response.json({ a: 1 }), 100)).toEqual({ a: 1 });
    expect(await readCapped(new Response(null), 5)).toBe('');
  });

  it('refuses by Content-Length before reading, and by counting when the header is missing or lies', async () => {
    await expect(readCapped(new Response('x'.repeat(10), { headers: { 'content-length': '10' } }), 5)).rejects.toBeInstanceOf(BodyTooLarge);
    await expect(readCapped(new Response(endless()), 1024 * 1024)).rejects.toBeInstanceOf(BodyTooLarge);
    await expect(readCapped(new Response(endless(), { headers: { 'content-length': '10' } }), 1024)).rejects.toBeInstanceOf(BodyTooLarge);
  });
});

describe('every third-party read is capped', () => {
  it("Google's and Hana's JWKS fail on an endless body", async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(endless()));
    await expect(fetchGoogleJwks()).rejects.toBeInstanceOf(BodyTooLarge);
    await expect(fetchEmailJwks('https://api.test/v1/email/jwks.json')).rejects.toBeInstanceOf(BodyTooLarge);
    // An oversized 200 from Hana's identity endpoints is a finding (critical at once), not a fetch failure (D210).
    expect(await fetchIdentityDocument('https://api.test/v1/identity/jwks.json')).toEqual({ kind: 'too_large' });
    expect(await fetchIdentityDocument('https://api.test/v1/identity/.well-known/openid-configuration')).toEqual({ kind: 'too_large' });
  });

  it("Hana's identity documents: no cache, no redirect followed, only a 200 is a body, other statuses throw", async () => {
    const seen: RequestInit[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init ?? {});
      const url = String(input);
      if (url.endsWith('/jwks.json')) return new Response('{"keys":[]}');
      if (url.endsWith('/moved')) return new Response(null, { status: 302, headers: { location: 'https://evil.example/jwks.json' } });
      if (url.endsWith('/empty')) return new Response('', { status: 204 });
      return new Response('down', { status: 503 });
    });
    expect(await fetchIdentityDocument('https://api.test/v1/identity/jwks.json')).toEqual({ kind: 'body', text: '{"keys":[]}' });
    expect(await fetchIdentityDocument('https://api.test/moved')).toEqual({ kind: 'redirect', status: 302, location: 'https://evil.example/jwks.json' });
    await expect(fetchIdentityDocument('https://api.test/empty')).rejects.toThrow(/HTTP 204/u);
    await expect(fetchIdentityDocument('https://api.test/v1/identity/.well-known/openid-configuration')).rejects.toThrow(/HTTP 503/u);
    expect(seen.every((i) => i.cache === 'no-store' && i.redirect === 'manual' && i.signal instanceof AbortSignal)).toBe(true);
  });

  it('a NEAR RPC answer over the cap is a transient RPC error (the fallback is tried)', async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(endless());
    });
    const err = await new Rpc(['https://a.invalid', 'https://b.invalid']).call('status', []).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect((err as RpcError).transient).toBe(true);
    expect(urls).toEqual(['https://a.invalid', 'https://b.invalid']);
  });
});

describe('why a fetch of Hana\'s documents failed (D1067)', () => {
  it("a non-OK status throws an HttpStatusError with Cloudflare's error code from its error page, never the body", async () => {
    const bodies: Record<string, () => Response> = {
      '/cf1042': () => new Response('error code: 1042', { status: 404 }),
      '/cf1042-nl': () => new Response('error code: 1042\n', { status: 404 }),
      '/down': () => new Response('down', { status: 503 }),
      '/secret': () => new Response('error code: 1042 token=abc', { status: 404 }),
      '/long': () => new Response(`error code: 1042${' '.repeat(100)}`, { status: 404 }),
      '/endless': () => new Response(endless(), { status: 500 }),
      '/digits': () => new Response('error code: 1234567', { status: 404 }),
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => bodies[new URL(String(input)).pathname]!());
    const failed = async (path: string, read: (url: string) => Promise<unknown>) => fetchFailure(await read(`https://api.test${path}`).catch((e: unknown) => e));
    for (const read of [fetchIdentityDocument, fetchEmailJwks]) {
      expect(await failed('/cf1042', read)).toEqual({ code: 'http_404:cf_1042' });
      expect(await failed('/cf1042-nl', read)).toEqual({ code: 'http_404:cf_1042' });
      expect(await failed('/down', read)).toEqual({ code: 'http_503' });
      // Anything beyond the bare code, a body over 64 bytes or an endless one: the status alone.
      expect(await failed('/secret', read)).toEqual({ code: 'http_404' });
      expect(await failed('/long', read)).toEqual({ code: 'http_404' });
      expect(await failed('/endless', read)).toEqual({ code: 'http_500' });
      expect(await failed('/digits', read)).toEqual({ code: 'http_404' });
    }
    const err = await fetchIdentityDocument('https://api.test/secret').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpStatusError);
    expect((err as Error).message).toBe('identity document HTTP 404');
  });

  it('a timeout, a cap, bad JSON, a network error and anything else: a fixed code, the message only for the last two', async () => {
    expect(fetchFailure(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toEqual({ code: 'timeout' });
    expect(fetchFailure(new DOMException('aborted', 'AbortError'))).toEqual({ code: 'timeout' });
    expect(fetchFailure(new BodyTooLarge(10))).toEqual({ code: 'too_large' });
    expect(fetchFailure(new SyntaxError('Unexpected token'))).toEqual({ code: 'not_json' });
    expect(fetchFailure(new TypeError('Network connection lost.'))).toEqual({ code: 'network', message: 'TypeError: Network connection lost.' });
    expect(fetchFailure(new Error('internal error'))).toEqual({ code: 'error', message: 'Error: internal error' });
    expect(fetchFailure('a string')).toEqual({ code: 'error', message: 'a string' });
    // Printable and capped: control and non-ASCII characters escaped, cut at MAX_FETCH_ERROR_CHARS.
    expect(fetchFailure(new Error('line\nbreak \u00e9'))).toEqual({ code: 'error', message: 'Error: line\\nbreak \\u00e9' });
    const long = fetchFailure(new TypeError('x'.repeat(500)));
    expect(long.message).toHaveLength(MAX_FETCH_ERROR_CHARS);
    expect(long.message?.endsWith('...')).toBe(true);
  });
});
