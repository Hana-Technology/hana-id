// NearRpc's retries: reads (READ_METHODS) are retried on no answer (429, 408, 502-504, a network failure) for up to
// 4 tries and about 20 s; a send is sent exactly once, whatever happens. A fake fetch and an injected clock and sleep:
// no network, no real waits.
import { KeyPair } from '@near-js/crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRetriedRead, NearRpc, READ_MAX_TRIES, READ_METHODS, READ_RETRY_BUDGET_MS, ReadTimeLimit, RETRY_AFTER_CAP_MS, retryAfterMs } from '../lib/near.ts';

type Answer = Response | Error;

/** A fake RPC: each call takes the next answer for its method (the last one repeats); counts calls per method. */
function fakeRpc(answers: Record<string, Answer[]>) {
  const calls: Record<string, number> = {};
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const { method } = JSON.parse(init.body) as { method: string };
    const i = calls[method] ?? 0;
    calls[method] = i + 1;
    const list = answers[method] ?? [];
    const a = list[Math.min(i, list.length - 1)];
    if (!a) throw new Error(`unexpected method ${method}`);
    if (a instanceof Error) throw a;
    return a.clone();
  });
  return calls;
}

/** A clock that only moves when slept on; records each wait and each log line. */
function clock(random = 0.5) {
  let t = 1_000_000;
  const waits: number[] = [];
  const logs: string[] = [];
  return {
    waits,
    logs,
    deps: {
      now: () => t,
      sleep: async (ms: number) => {
        waits.push(ms);
        t += ms;
      },
      random: () => random,
      log: (line: string) => logs.push(line),
    },
  };
}

const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 'x', result });
const http = (status: number, headers: Record<string, string> = {}) => new Response('busy', { status, headers });
const viewResult = { result: [...Buffer.from(JSON.stringify({ votes: 2 }))] };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('NearRpc read retries', () => {
  it('allow-lists exactly the reads the lib makes', () => {
    expect([...READ_METHODS].sort()).toEqual(['block', 'query', 'status', 'tx']);
    for (const write of ['send_tx', 'broadcast_tx_commit', 'broadcast_tx_async']) expect(READ_METHODS.has(write)).toBe(false);
  });

  it('a 429 then a 200 on a view: the view answers, after one wait and one log line', async () => {
    const calls = fakeRpc({ query: [http(429), ok(viewResult)] });
    const c = clock();
    const rpc = new NearRpc('https://rpc.invalid', undefined, c.deps);
    expect(await rpc.view('dao.testnet', 'get_governance')).toEqual({ votes: 2 });
    expect(calls.query).toBe(2);
    expect(c.waits).toEqual([1_000]);
    expect(c.logs).toEqual(['NEAR node busy (HTTP 429): trying again in 1 s (2 of 4)']);
  });

  it.each([408, 502, 503, 504])('retries HTTP %i', async (status) => {
    const calls = fakeRpc({ status: [http(status), ok({ chain_id: 'testnet' })] });
    expect(await new NearRpc('https://rpc.invalid', undefined, clock().deps).chainId()).toBe('testnet');
    expect(calls.status).toBe(2);
  });

  it('retries a network failure (fetch failed) on a block read', async () => {
    const calls = fakeRpc({ block: [new TypeError('fetch failed'), ok({ header: { timestamp_nanosec: '2000000000' } })] });
    const c = clock();
    expect(await new NearRpc('https://rpc.invalid', undefined, c.deps).blockTimeMs()).toBe(2_000);
    expect(calls.block).toBe(2);
    expect(c.logs[0]).toContain('fetch failed');
  });

  it('send_tx answering 429 is called once and fails; nothing waits', async () => {
    const kp = KeyPair.fromRandom('ed25519');
    const calls = fakeRpc({ query: [ok({ nonce: 1, block_hash: '11111111111111111111111111111111', permission: 'FullAccess' })], send_tx: [http(429)] });
    const c = clock();
    const err = await new NearRpc('https://rpc.invalid', undefined, c.deps).sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', []).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^NEAR rejected transaction [1-9A-HJ-NP-Za-km-z]{43,44}: NEAR RPC HTTP 429$/u);
    expect(calls.send_tx).toBe(1);
    expect(c.waits).toEqual([]);
    expect(c.logs).toEqual([]);
  });

  it.each([
    ['an empty object', {}],
    ['an outcome with no receipts list', { status: { SuccessValue: '' } }],
    ['a status that is not an object', { status: 'ok', receipts_outcome: [] }],
  ])('send_tx answering %s: the error names the transaction (it may have landed), and onSigned had its hash first', async (_what, answer) => {
    const kp = KeyPair.fromRandom('ed25519');
    const calls = fakeRpc({ query: [ok({ nonce: 7, block_hash: '11111111111111111111111111111111', permission: 'FullAccess' })], send_tx: [ok(answer)], tx: [Response.json({ error: { cause: { name: 'UNKNOWN_TRANSACTION' }, data: 'not found' } })] });
    const signed: { hash: string; nonce: string; publicKey: string; sendsBefore: number }[] = [];
    const err = await new NearRpc('https://rpc.invalid', undefined, clock().deps)
      .sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', [], 3_000, { onSigned: (t) => signed.push({ ...t, sendsBefore: calls.send_tx ?? 0 }) })
      .catch((e: Error) => e);
    expect(signed).toHaveLength(1);
    expect(signed[0]).toMatchObject({ nonce: '8', publicKey: kp.getPublicKey().toString(), sendsBefore: 0 });
    expect(signed[0]!.hash).toMatch(/^[1-9A-HJ-NP-Za-km-z]{43,44}$/u);
    expect((err as Error).message).toContain(signed[0]!.hash);
    expect(calls.send_tx).toBe(1);
  });

  it('an error before signing (no such access key) never calls onSigned and names no transaction', async () => {
    const kp = KeyPair.fromRandom('ed25519');
    fakeRpc({ query: [Response.json({ error: { cause: { name: 'UNKNOWN_ACCESS_KEY' }, data: 'no key' } })] });
    let called = 0;
    const err = await new NearRpc('https://rpc.invalid', undefined, clock().deps).sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', [], 3_000, { onSigned: () => called++ }).catch((e: Error) => e);
    expect(called).toBe(0);
    expect((err as Error).message).toMatch(/is not an access key of a\.testnet/u);
  });

  it('send_tx failing on the network is sent once, then waited for by hash (never resent); a raw broadcast_tx_commit answering 503 is called once', async () => {
    const kp = KeyPair.fromRandom('ed25519');
    const calls = fakeRpc({
      query: [ok({ nonce: 1, block_hash: '11111111111111111111111111111111', permission: 'FullAccess' })],
      send_tx: [new TypeError('fetch failed')],
      tx: [Response.json({ error: { cause: { name: 'UNKNOWN_TRANSACTION' }, data: 'not found' } })],
      broadcast_tx_commit: [http(503)],
    });
    const c = clock();
    const rpc = new NearRpc('https://rpc.invalid', undefined, c.deps);
    const err = await rpc.sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', [], 5_000).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^Timed out waiting for transaction [1-9A-HJ-NP-Za-km-z]{43,44}: it may or may not have landed: read the chain before sending again$/u);
    expect(calls.send_tx).toBe(1);
    expect(calls.tx).toBeGreaterThan(1);
    await expect(rpc.call('broadcast_tx_commit', ['x'])).rejects.toThrow('NEAR RPC HTTP 503');
    expect(calls.broadcast_tx_commit).toBe(1);
  });

  it.each([408, 502, 503, 504])('send_tx answering %i is sent once, then found by hash: the result, not "rejected"', async (status) => {
    const kp = KeyPair.fromRandom('ed25519');
    const final = { status: { SuccessValue: Buffer.from('"done"').toString('base64') }, receipts_outcome: [], transaction: { hash: 'h' } };
    const calls = fakeRpc({ query: [ok({ nonce: 1, block_hash: '11111111111111111111111111111111', permission: 'FullAccess' })], send_tx: [http(status)], tx: [ok(final)] });
    const r = await new NearRpc('https://rpc.invalid', undefined, clock().deps).sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', []);
    expect(r.value).toBe('done');
    expect(calls).toEqual({ query: 1, send_tx: 1, tx: 1 });
  });

  it('tx with a signed transaction in its params is not a read: tried exactly once', async () => {
    const calls = fakeRpc({ tx: [http(503)] });
    const c = clock();
    const rpc = new NearRpc('https://rpc.invalid', undefined, c.deps);
    await expect(rpc.call('tx', { signed_tx_base64: 'AAAA', wait_until: 'FINAL' })).rejects.toThrow('NEAR RPC HTTP 503');
    await expect(rpc.call('tx', { tx_hash: 'h', signed_tx_base64: 'AAAA' })).rejects.toThrow('NEAR RPC HTTP 503');
    await expect(rpc.call('tx', ['h', 'a.testnet'])).rejects.toThrow('NEAR RPC HTTP 503');
    expect(calls.tx).toBe(3);
    expect(c.waits).toEqual([]);
    expect(isRetriedRead('tx', { tx_hash: 'h', sender_account_id: 'a.testnet' })).toBe(true);
  });

  it('a TypeError that is not fetch\'s network failure (a bad URL) is not retried', async () => {
    const bad = new TypeError('Failed to parse URL from not a url', { cause: new TypeError('Invalid URL') });
    const calls = fakeRpc({ status: [bad] });
    const c = clock();
    await expect(new NearRpc('not a url', undefined, c.deps).chainId()).rejects.toBe(bad);
    expect(calls.status).toBe(1);
    expect(c.waits).toEqual([]);
  });

  it('honours Retry-After, capped at 10 s', async () => {
    const calls = fakeRpc({ status: [http(429, { 'retry-after': '3' }), http(429, { 'retry-after': '120' }), ok({ chain_id: 'testnet' })] });
    const c = clock();
    expect(await new NearRpc('https://rpc.invalid', undefined, c.deps).chainId()).toBe('testnet');
    expect(calls.status).toBe(3);
    expect(c.waits).toEqual([3_000, RETRY_AFTER_CAP_MS]);
    expect(c.logs[1]).toBe('NEAR node busy (HTTP 429): trying again in 10 s (3 of 4)');
  });

  it('reads Retry-After as seconds or an HTTP date', () => {
    const now = Date.parse('2026-12-18T10:00:00Z');
    expect(retryAfterMs('5', now)).toBe(5_000);
    expect(retryAfterMs('Fri, 18 Dec 2026 10:00:07 GMT', now)).toBe(7_000);
    expect(retryAfterMs('soon', now)).toBeUndefined();
    expect(retryAfterMs(null, now)).toBeUndefined();
  });

  it('jitters the backoff (1 s, 2 s, 4 s, each ±20%)', async () => {
    fakeRpc({ status: [http(503)] });
    const low = clock(0);
    await new NearRpc('https://rpc.invalid', undefined, low.deps).chainId().catch(() => undefined);
    expect(low.waits).toEqual([800, 1_600, 3_200]);
    fakeRpc({ status: [http(503)] });
    const high = clock(0.999);
    await new NearRpc('https://rpc.invalid', undefined, high.deps).chainId().catch(() => undefined);
    expect(high.waits.map((w) => Math.round(w / 10) * 10)).toEqual([1_200, 2_400, 4_800]);
  });

  it('gives up after 4 tries with the error as before', async () => {
    const calls = fakeRpc({ query: [http(502)] });
    const c = clock();
    await expect(new NearRpc('https://rpc.invalid', undefined, c.deps).account('a.testnet')).rejects.toThrow(/^NEAR RPC HTTP 502$/u);
    expect(calls.query).toBe(READ_MAX_TRIES);
    expect(c.waits).toEqual([1_000, 2_000, 4_000]);
    expect(c.logs.map((l) => l.slice(-8))).toEqual(['(2 of 4)', '(3 of 4)', '(4 of 4)']);
  });

  it('a network failure given up on is the original error', async () => {
    const original = new TypeError('fetch failed');
    fakeRpc({ status: [original] });
    await expect(new NearRpc('https://rpc.invalid', undefined, clock().deps).chainId()).rejects.toBe(original);
  });

  it('does not retry a JSON-RPC error (an answer), at HTTP 200 or 500, nor a view that panics', async () => {
    const calls = fakeRpc({
      status: [Response.json({ error: { cause: { name: 'INTERNAL_ERROR' }, data: 'node restarting' } }, { status: 500 })],
      block: [Response.json({ error: { cause: { name: 'UNKNOWN_BLOCK' }, data: 'no block' } })],
      query: [ok({ error: 'wasm execution failed with error: MethodNotFound' })],
    });
    const c = clock();
    const rpc = new NearRpc('https://rpc.invalid', undefined, c.deps);
    await expect(rpc.chainId()).rejects.toThrow('INTERNAL_ERROR: node restarting');
    await expect(rpc.blockTimeMs()).rejects.toThrow('UNKNOWN_BLOCK');
    await expect(rpc.view('a.testnet', 'nope')).rejects.toThrow('MethodNotFound');
    expect(calls).toEqual({ status: 1, block: 1, query: 1 });
    expect(c.waits).toEqual([]);
  });

  it('does not retry a request aborted by the caller\'s own timeout, nor another HTTP status', async () => {
    const calls = fakeRpc({ status: [new DOMException('The operation was aborted due to timeout', 'TimeoutError')], block: [http(404)] });
    const c = clock();
    const rpc = new NearRpc('https://rpc.invalid', undefined, c.deps);
    await expect(rpc.chainId()).rejects.toThrow('timeout');
    await expect(rpc.blockTimeMs()).rejects.toThrow('NEAR RPC HTTP 404');
    expect(calls).toEqual({ status: 1, block: 1 });
  });

  it('the total time limit holds: no wait that would end past about 20 s from the first try', async () => {
    const calls = fakeRpc({ status: [http(429, { 'retry-after': '9' })] });
    const c = clock();
    await expect(new NearRpc('https://rpc.invalid', undefined, c.deps).chainId()).rejects.toThrow('NEAR RPC HTTP 429');
    // 9 s, then 9 s (18 s); a third 9 s would end at 27 s: it gives up on the third try instead.
    expect(c.waits).toEqual([9_000, 9_000]);
    expect(calls.status).toBe(3);
    expect(c.waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(READ_RETRY_BUDGET_MS);
  });

  it('the time limit counts slow answers too', async () => {
    const c = clock();
    // Each try takes 8 s of the clock before its 503.
    let n = 0;
    vi.stubGlobal('fetch', async () => {
      n++;
      await c.deps.sleep(8_000);
      return http(503);
    });
    await expect(new NearRpc('https://rpc.invalid', undefined, c.deps).chainId()).rejects.toThrow('NEAR RPC HTTP 503');
    // 8 s + 1 s wait + 8 s = 17 s; a 2 s wait would end at 19 s (allowed), the third try ends at 27 s; no fourth wait.
    expect(n).toBe(3);
  });

  it('a tx status read (waiting for a sent transaction) is retried; the send before it is not', async () => {
    const kp = KeyPair.fromRandom('ed25519');
    const final = { status: { SuccessValue: '' }, receipts_outcome: [], transaction: { hash: 'h' } };
    const calls = fakeRpc({
      query: [ok({ nonce: 1, block_hash: '11111111111111111111111111111111', permission: 'FullAccess' })],
      send_tx: [Response.json({ error: { cause: { name: 'TIMEOUT_ERROR' }, data: 'timeout' } })],
      tx: [http(429), ok(final)],
    });
    const c = clock();
    const r = await new NearRpc('https://rpc.invalid', undefined, c.deps).sendTx({ accountId: 'a.testnet', keyPair: kp }, 'b.testnet', []);
    expect(r.value).toBeNull();
    expect(calls).toEqual({ query: 1, send_tx: 1, tx: 2 });
  });

  it('each try is limited to what is left of the 20 s: tries that hang end at the limit, which is not retried', async () => {
    const c = clock();
    // The limit's signal: aborts at once, as the clock reaches the try's end (what is left of the 20 s).
    const limits: number[] = [];
    const deps = {
      ...c.deps,
      timeoutSignal: (ms: number) => {
        limits.push(ms);
        const ctl = new AbortController();
        queueMicrotask(() => {
          void c.deps.sleep(ms).then(() => ctl.abort(new DOMException('limit', 'TimeoutError')));
        });
        return ctl.signal;
      },
    };
    let n = 0;
    vi.stubGlobal('fetch', (_u: string, init: { signal?: AbortSignal }) => {
      n++;
      return new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(init.signal!.reason)));
    });
    const err = await new NearRpc('https://rpc.invalid', undefined, deps).chainId().catch((e: Error) => e);
    expect(err).toBeInstanceOf(ReadTimeLimit);
    expect((err as Error).message).toBe('NEAR RPC gave no answer to status within 20 s');
    expect(n).toBe(1);
    expect(limits).toEqual([READ_RETRY_BUDGET_MS]);
  });

  it('after a 429 and a wait, the next try gets only the rest of the 20 s; the caller\'s own timeout still applies', async () => {
    const c = clock();
    const limits: number[] = [];
    const deps = { ...c.deps, timeoutSignal: (ms: number) => (limits.push(ms), new AbortController().signal) };
    const signals: (AbortSignal | undefined)[] = [];
    let n = 0;
    vi.stubGlobal('fetch', async (_u: string, init: { signal?: AbortSignal }) => {
      signals.push(init.signal);
      return ++n === 1 ? http(429, { 'retry-after': '5' }) : ok({ chain_id: 'testnet' });
    });
    expect(await new NearRpc('https://rpc.invalid', 60_000, deps).chainId()).toBe('testnet');
    expect(limits).toEqual([20_000, 15_000]);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });

  it('a JSON-RPC answer that lands as the limit runs out keeps its meaning: an unknown account is still null', async () => {
    const ctl = new AbortController();
    vi.stubGlobal('fetch', async () => {
      ctl.abort(new DOMException('limit', 'TimeoutError'));
      return Response.json({ error: { cause: { name: 'UNKNOWN_ACCOUNT' }, data: 'nobody.testnet does not exist' } });
    });
    const rpc = new NearRpc('https://rpc.invalid', undefined, { ...clock().deps, timeoutSignal: () => ctl.signal });
    expect(await rpc.account('nobody.testnet')).toBeNull();
  });
});
