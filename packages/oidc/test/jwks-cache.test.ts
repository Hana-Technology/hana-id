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

  describe('warm: the fetch a check would make, started ahead of it (D1006)', () => {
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

    it('a cold cache: one fetch starts; a check that comes while it is in flight waits for it and makes none of its own; the fetch is reported once, to the warm’s hooks', async () => {
      const g = gated([signer.jwk]);
      const cache = new JwksCache(URL_, { fetch: g.fetch });
      const seen: string[] = [];
      const warmed = cache.warm(T0, { onFetch: (kids) => void seen.push(`warm:${kids.join()}`) });
      expect(g.fetches()).toBe(1);
      const first = cache.key('k1', T0 + 5, { onFetch: (kids) => void seen.push(`check:${kids.join()}`) });
      const second = cache.published(T0 + 6);
      await Promise.resolve();
      expect(g.fetches()).toBe(1);
      g.waiting[0]!.answer();
      expect(await first).toEqual(signer.jwk);
      expect(await second).toEqual([signer.jwk]);
      await warmed;
      expect(g.fetches()).toBe(1);
      expect(seen).toEqual(['warm:k1']);
      // The set is cached as from any fetch: a later check within its TTL fetches nothing.
      expect(await cache.key('k1', T0 + 60_000)).toEqual(signer.jwk);
      expect(g.fetches()).toBe(1);
    });

    it('nothing when the set is fresh, when a warm fetch is already in flight, or inside the failure backoff', async () => {
      const jwks = new FakeJwks([signer.jwk]);
      jwks.cacheControl = 'max-age=3600';
      const fresh = new JwksCache(URL_, { fetch: jwks.fetch });
      await fresh.key('k1', T0);
      await fresh.warm(T0 + 1);
      await fresh.warm(T0 + 3_599_999);
      expect(jwks.fetches).toBe(1);
      // Expired: it fetches again.
      await fresh.warm(T0 + 3_600_000);
      expect(jwks.fetches).toBe(2);

      const g = gated([signer.jwk]);
      const twice = new JwksCache(URL_, { fetch: g.fetch });
      const a = twice.warm(T0);
      const b = twice.warm(T0 + 1);
      expect(g.fetches()).toBe(1);
      g.waiting[0]!.answer();
      await Promise.all([a, b]);

      const down = new FakeJwks([signer.jwk]);
      down.networkError = true;
      const failing = new JwksCache(URL_, { fetch: down.fetch });
      await failing.warm(T0);
      await failing.warm(T0 + 9_999);
      expect(down.fetches).toBe(1);
      await failing.warm(T0 + 10_000);
      expect(down.fetches).toBe(2);
    });

    it('never rejects; a failed warm fetch is the waiting check’s failure too (no second fetch), and the next check fetches as after any failure', async () => {
      const g = gated([signer.jwk]);
      const cache = new JwksCache(URL_, { fetch: g.fetch });
      const warmed = cache.warm(T0);
      const check = cache.key('k1', T0 + 1);
      const settledCheck = check.then(
        () => 'ok',
        (e: unknown) => e,
      );
      g.waiting[0]!.fail();
      await expect(warmed).resolves.toBeUndefined();
      expect(await settledCheck).toBeInstanceOf(JwksUnavailableError);
      expect(g.fetches()).toBe(1);
      // Inside the backoff a check fails without fetching; after it, it fetches itself (the warm fetch is forgotten).
      await expect(cache.key('k1', T0 + 9_999)).rejects.toBeInstanceOf(JwksUnavailableError);
      expect(g.fetches()).toBe(1);
      const later = cache.key('k1', T0 + 10_000);
      expect(g.fetches()).toBe(2);
      g.waiting[1]!.answer();
      expect(await later).toEqual(signer.jwk);
    });

    it('an expired set within its grace is still served to a check when the warm fetch fails, as when the check’s own fetch fails', async () => {
      const jwks = new FakeJwks([signer.jwk]);
      jwks.cacheControl = 'max-age=300';
      const cache = new JwksCache(URL_, { fetch: jwks.fetch, staleGraceMs: 3_600_000 });
      await cache.key('k1', T0);
      jwks.networkError = true;
      let stale = 0;
      const warmed = cache.warm(T0 + 300_000);
      expect(await cache.key('k1', T0 + 300_001, { onStale: () => void stale++ })).toEqual(signer.jwk);
      await warmed;
      expect(jwks.fetches).toBe(2);
      expect(stale).toBe(1);
    });

    it('once it settled it is forgotten: a later expiry is fetched by the check itself', async () => {
      const jwks = new FakeJwks([signer.jwk]);
      jwks.cacheControl = 'max-age=300';
      const cache = new JwksCache(URL_, { fetch: jwks.fetch });
      await cache.warm(T0);
      expect(jwks.fetches).toBe(1);
      expect(await cache.key('k1', T0 + 300_000)).toEqual(signer.jwk);
      expect(jwks.fetches).toBe(2);
    });
  });
});
