// JwksCache's fetch limits and TTL options (the Google defaults are covered through verifyIdToken in id-token.test.ts,
// the Access settings in access.test.ts).
import { beforeAll, describe, expect, it } from 'vitest';
import { FETCH_TIMEOUT_MS, JwksUnavailableError, MAX_BODY_BYTES } from '../src/index.ts';
import { JwksCache } from '../src/jwks-cache.ts';
import { FakeJwks, type RsaSigner, rsaSigner } from './helpers.ts';

const T0 = 1_800_000_000_000;
const URL_ = 'https://issuer.test/jwks';

let signer: RsaSigner;
beforeAll(async () => {
  signer = await rsaSigner('k1');
});

describe('JwksCache', () => {
  it('defaults: an 8 s timeout and a 64 KiB body cap', () => {
    expect(FETCH_TIMEOUT_MS).toBe(8_000);
    expect(MAX_BODY_BYTES).toBe(65_536);
  });

  it('every fetch carries an abort signal, and a hung endpoint fails closed after timeoutMs', async () => {
    const jwks = new FakeJwks([signer.jwk]);
    jwks.hang = true;
    const cache = new JwksCache(URL_, { fetch: jwks.fetch, timeoutMs: 20 });
    await expect(cache.key('k1', T0)).rejects.toBeInstanceOf(JwksUnavailableError);
    expect(jwks.inits[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(jwks.inits[0]?.headers).toEqual({ accept: 'application/json' });
  });

  it('refuses a body over maxBodyBytes, declared or streamed, and accepts one at the cap', async () => {
    const body = JSON.stringify({ keys: [signer.jwk] });
    const at = (maxBodyBytes: number, padded: string): Promise<unknown> => {
      const jwks = new FakeJwks();
      jwks.body = padded;
      return new JwksCache(URL_, { fetch: jwks.fetch, maxBodyBytes }).key('k1', T0);
    };
    const size = new TextEncoder().encode(body).byteLength;
    expect(await at(size, body)).toEqual(signer.jwk);
    await expect(at(size - 1, body)).rejects.toThrow('JWKS response too large');
    // A streamed body (no Content-Length) is cut off at the cap.
    const streamed: typeof fetch = () =>
      Promise.resolve(new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(' '.repeat(100) + body)), c.close()) })));
    await expect(new JwksCache(URL_, { fetch: streamed, maxBodyBytes: 100 }).key('k1', T0)).rejects.toThrow('JWKS response too large');
    expect(await new JwksCache(URL_, { fetch: streamed, maxBodyBytes: 100 + size }).key('k1', T0)).toEqual(signer.jwk);
    // A Content-Length over the cap is refused unread.
    const declared: typeof fetch = () => Promise.resolve(new Response(body, { headers: { 'content-length': String(10 * MAX_BODY_BYTES) } }));
    await expect(new JwksCache(URL_, { fetch: declared }).key('k1', T0)).rejects.toThrow('JWKS response too large');
  });

  it('TTL: max-age clamped to [minTtlMs, maxTtlMs]; no-cache and no-store mean 0 only with respectNoCache', async () => {
    const fetchesFor = async (cacheControl: string | undefined, later: number, opts: { minTtlMs?: number; maxTtlMs?: number; respectNoCache?: boolean }): Promise<number> => {
      const jwks = new FakeJwks([signer.jwk]);
      jwks.cacheControl = cacheControl;
      const cache = new JwksCache(URL_, { fetch: jwks.fetch, ...opts });
      await cache.key('k1', T0);
      await cache.key('k1', T0 + later);
      return jwks.fetches;
    };
    const access = { minTtlMs: 0, maxTtlMs: 600_000, respectNoCache: true };
    expect(await fetchesFor('max-age=0', 1, access)).toBe(2);
    expect(await fetchesFor('no-cache', 1, access)).toBe(2);
    expect(await fetchesFor('private, no-store', 1, access)).toBe(2);
    expect(await fetchesFor('max-age=60, no-cache', 1, access)).toBe(2);
    expect(await fetchesFor('max-age=60', 59_000, access)).toBe(1);
    expect(await fetchesFor('max-age=60', 61_000, access)).toBe(2);
    expect(await fetchesFor('max-age=86400', 599_000, access)).toBe(1);
    expect(await fetchesFor('max-age=86400', 601_000, access)).toBe(2);
    expect(await fetchesFor(undefined, 599_000, access)).toBe(1);
    expect(await fetchesFor(undefined, 601_000, access)).toBe(2);
    // Google's defaults: a 5-minute floor, no-cache ignored (1 h without a max-age).
    expect(await fetchesFor('max-age=0', 299_000, {})).toBe(1);
    expect(await fetchesFor('no-cache', 3_599_000, {})).toBe(1);
    expect(await fetchesFor('no-cache', 3_601_000, {})).toBe(2);
  });

  describe('warm: the fetch a check would make, started ahead of it by the same request (D1006)', () => {
    /** An endpoint whose answers the test releases one by one; counts the fetches. */
    function gated(keys: unknown[]) {
      const waiting: { answer(): void; fail(): void }[] = [];
      let fetches = 0;
      const fetch = (): Promise<Response> => {
        fetches += 1;
        return new Promise((resolve, reject) => {
          waiting.push({ answer: () => resolve(Response.json({ keys }, { headers: { 'cache-control': 'max-age=3600' } })), fail: () => reject(new TypeError('Network connection lost.')) });
        });
      };
      return { fetch, waiting, fetches: () => fetches };
    }
    const tick = async (): Promise<void> => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };

    it('a cold cache: one fetch starts; the same request’s check, handed the promise, waits for it and makes none of its own; reported once, to the warm’s hooks', async () => {
      const g = gated([signer.jwk]);
      const cache = new JwksCache(URL_, { fetch: g.fetch });
      const seen: string[] = [];
      const ahead = cache.warm(T0, { onFetch: (kids) => void seen.push(`warm:${kids.join()}`) });
      expect(ahead).toBeInstanceOf(Promise);
      expect(g.fetches()).toBe(1);
      const check = cache.key('k1', T0, { onFetch: (kids) => void seen.push(`check:${kids.join()}`) }, ahead!);
      await tick();
      expect(g.fetches()).toBe(1);
      g.waiting[0]!.answer();
      expect(await check).toEqual(signer.jwk);
      await expect(ahead).resolves.toBeUndefined();
      expect(g.fetches()).toBe(1);
      expect(seen).toEqual(['warm:k1']);
      // The set is cached as from any fetch: a later check within its TTL fetches nothing.
      expect(await cache.key('k1', T0 + 60_000)).toEqual(signer.jwk);
      expect(g.fetches()).toBe(1);
    });

    it('a warm fetch that never settles (its request was cancelled) holds up nobody else: another request’s check and warm fetch for themselves and pass (PR 298’s review)', async () => {
      const g = gated([signer.jwk]);
      const cache = new JwksCache(URL_, { fetch: g.fetch });
      const dead = cache.warm(T0);
      expect(g.fetches()).toBe(1);
      // Another request, later, with no promise of its own: it fetches, as before D1006, and gets its key.
      const check = cache.key('k1', T0 + 5);
      const published = cache.published(T0 + 6);
      await tick();
      expect(g.fetches()).toBe(3);
      g.waiting[1]!.answer();
      g.waiting[2]!.answer();
      expect(await check).toEqual(signer.jwk);
      expect(await published).toEqual([signer.jwk]);
      // Once that set has expired the dead fetch is still unanswered: a new request warms and checks all the same.
      const later = T0 + 6 + 3_600_000;
      const ahead = cache.warm(later);
      expect(ahead).toBeInstanceOf(Promise);
      expect(g.fetches()).toBe(4);
      const again = cache.key('k1', later, undefined, ahead!);
      g.waiting[3]!.answer();
      expect(await again).toEqual(signer.jwk);
      expect(g.fetches()).toBe(4);
      // The first request's promise never settled, and nothing waited for it.
      let settled = false;
      void dead!.then(() => (settled = true));
      await tick();
      expect(settled).toBe(false);
    });

    it('the same request’s check is bounded by the fetch’s own timeout: a fetch that hangs is aborted, and the check fails closed without a second fetch', async () => {
      // The fetch's abort signal is the runtime's own timer (as in "a hung endpoint fails closed" above): no time is
      // asserted here, only that the check ends, by that signal, with one fetch.
      const jwks = new FakeJwks([signer.jwk]);
      jwks.hang = true;
      const cache = new JwksCache(URL_, { fetch: jwks.fetch, timeoutMs: 20 });
      const ahead = cache.warm(T0);
      await expect(cache.key('k1', T0, undefined, ahead!)).rejects.toBeInstanceOf(JwksUnavailableError);
      expect(jwks.fetches).toBe(1);
      expect(jwks.inits[0]?.signal?.aborted).toBe(true);
    });

    it('null when the set is fresh or inside the failure backoff; every cold call fetches for its own request', async () => {
      const jwks = new FakeJwks([signer.jwk]);
      jwks.cacheControl = 'max-age=3600';
      const fresh = new JwksCache(URL_, { fetch: jwks.fetch });
      await fresh.key('k1', T0);
      expect(fresh.warm(T0 + 1)).toBeNull();
      expect(fresh.warm(T0 + 3_599_999)).toBeNull();
      expect(jwks.fetches).toBe(1);
      // Expired: it fetches again.
      await fresh.warm(T0 + 3_600_000);
      expect(jwks.fetches).toBe(2);

      // A warm fetch still unanswered: no second one is started within the fetch's timeout (and the second caller is
      // handed nothing to wait on); after it, one more.
      const g = gated([signer.jwk]);
      const twice = new JwksCache(URL_, { fetch: g.fetch, timeoutMs: 8_000 });
      expect(twice.warm(T0)).toBeInstanceOf(Promise);
      expect(twice.warm(T0 + 1)).toBeNull();
      expect(twice.warm(T0 + 7_999)).toBeNull();
      expect(g.fetches()).toBe(1);
      expect(twice.warm(T0 + 8_000)).toBeInstanceOf(Promise);
      expect(g.fetches()).toBe(2);

      const down = new FakeJwks([signer.jwk]);
      down.networkError = true;
      const failing = new JwksCache(URL_, { fetch: down.fetch });
      await failing.warm(T0);
      expect(failing.warm(T0 + 9_999)).toBeNull();
      expect(down.fetches).toBe(1);
      await failing.warm(T0 + 10_000);
      expect(down.fetches).toBe(2);
    });

    it('never rejects; a failed warm fetch is its request’s check’s failure too (no second fetch), and a later check fetches as after any failure', async () => {
      const g = gated([signer.jwk]);
      const cache = new JwksCache(URL_, { fetch: g.fetch });
      const ahead = cache.warm(T0);
      const check = cache.key('k1', T0, undefined, ahead!).then(
        () => 'ok',
        (e: unknown) => e,
      );
      g.waiting[0]!.fail();
      await expect(ahead).resolves.toBeUndefined();
      expect(await check).toBeInstanceOf(JwksUnavailableError);
      expect(g.fetches()).toBe(1);
      const next = cache.key('k1', T0 + 10_000);
      await tick();
      expect(g.fetches()).toBe(2);
      g.waiting[1]!.answer();
      expect(await next).toEqual(signer.jwk);
    });

    it('a stale set within its grace still serves the kid when the request’s warm fetch failed', async () => {
      const jwks = new FakeJwks([signer.jwk]);
      jwks.cacheControl = 'max-age=300';
      const cache = new JwksCache(URL_, { fetch: jwks.fetch, staleGraceMs: 60_000 });
      await cache.key('k1', T0);
      jwks.networkError = true;
      const at = T0 + 300_000;
      const ahead = cache.warm(at);
      expect(await cache.key('k1', at, undefined, ahead!)).toEqual(signer.jwk);
      expect(jwks.fetches).toBe(2);
    });
  });
});
