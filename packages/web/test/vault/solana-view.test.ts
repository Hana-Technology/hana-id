// vault/solana.ts: the devnet check's provider reads, alone. Every provider must answer, prove devnet by its genesis
// hash and vouch for the blockhash; anything else fails closed.
import { SOLANA_DEVNET_GENESIS_HASH, SOLANA_MAINNET_GENESIS_HASH } from '@hana-id/core';
import { describe, expect, it, vi } from 'vitest';
import { SOLANA_BLOCK_TIME_FALLBACK_SLOTS, SOLANA_MAINNET_CHECK_BUDGET_MS, SOLANA_MAINNET_MAX_STATE_AGE_MS, SOLANA_MAINNET_REASK_MS, SOLANA_MAX_SLOT_GAP, SOLANA_MIN_SLOT_REASK_MS, SOLANA_RPC_MAX_BYTES, SolanaRpcUnavailable, SolanaView } from '../../src/vault/solana.ts';

const A = 'https://a.example';
const B = 'https://b.example';
const HASH = '4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM';
type Answer = (method: string, id: number) => Response | Promise<Response> | 'throw';
const ok = (id: number, result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 });

function fake(per: Record<string, Answer>) {
  const calls: { url: string; method: string; params: unknown }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const b = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown };
    calls.push({ url, method: b.method, params: b.params });
    const r = per[url]!(b.method, b.id);
    if (r === 'throw') throw new TypeError('Failed to fetch');
    return r;
  }) as typeof fetch;
  return { fetchFn, calls };
}
const devnet = (valid: boolean): Answer => (method, id) => (method === 'getGenesisHash' ? ok(id, SOLANA_DEVNET_GENESIS_HASH) : ok(id, { context: { slot: 9 }, value: valid }));

describe('SolanaView.currentBlockhash on devnet (phase 1, unchanged)', () => {
  it('valid only when every provider is devnet and vouches', async () => {
    expect(await new SolanaView([A, B], fake({ [A]: devnet(true), [B]: devnet(true) }).fetchFn).currentBlockhash(HASH)).toBe('valid');
    expect(await new SolanaView([A, B], fake({ [A]: devnet(true), [B]: devnet(false) }).fetchFn).currentBlockhash(HASH)).toBe('not_valid');
    expect(await new SolanaView([A], fake({ [A]: devnet(false) }).fetchFn).currentBlockhash(HASH)).toBe('not_valid');
  });

  it('asks each provider getGenesisHash and isBlockhashValid at processed', async () => {
    const f = fake({ [A]: devnet(true) });
    await new SolanaView([A], f.fetchFn).currentBlockhash(HASH);
    expect(f.calls.map((c) => [c.method, c.params]).sort()).toEqual([
      ['getGenesisHash', []],
      ['isBlockhashValid', [HASH, { commitment: 'processed' }]],
    ]);
  });

  it('one call after the other per provider, never two at once (phase 2); the providers side by side', async () => {
    let open = 0;
    let most = 0;
    const order: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { id: number; method: string };
      order.push(`${String(input)} ${b.method}`);
      if (String(input) === A) {
        open++;
        most = Math.max(most, open);
        await new Promise((r) => setTimeout(r, 5));
        open--;
      }
      return devnet(true)(b.method, b.id) as Response;
    }) as typeof fetch;
    expect(await new SolanaView([A, B], fetchFn).currentBlockhash(HASH)).toBe('valid');
    expect(most).toBe(1);
    expect(order.filter((o) => o.startsWith(A))).toEqual([`${A} getGenesisHash`, `${A} isBlockhashValid`]);
    // B's first call didn't wait for A's two.
    expect(order.indexOf(`${B} getGenesisHash`)).toBeLessThan(order.indexOf(`${A} isBlockhashValid`));
  });

  it('asks nothing more of a provider that isn’t devnet', async () => {
    const f = fake({ [A]: (m, id) => (m === 'getGenesisHash' ? ok(id, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') : ok(id, { value: true })) });
    await expect(new SolanaView([A], f.fetchFn).currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(f.calls.map((c) => c.method)).toEqual(['getGenesisHash']);
  });

  it.each<[string, Answer]>([
    ['a network failure', () => 'throw'],
    ['an HTTP error', () => new Response('{}', { status: 429 })],
    ['a body that isn’t JSON', () => new Response('nope', { status: 200 })],
    ['a JSON-RPC error', (_, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32005, message: 'x' } }), { status: 200 })],
    ['another request’s id', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_DEVNET_GENESIS_HASH) : ok(id + 100, { value: true }))],
    ['no jsonrpc tag', (_, id) => new Response(JSON.stringify({ id, result: SOLANA_DEVNET_GENESIS_HASH }), { status: 200 })],
    ['mainnet’s genesis hash', (m, id) => (m === 'getGenesisHash' ? ok(id, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') : ok(id, { value: true }))],
    ['a value that isn’t a boolean', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_DEVNET_GENESIS_HASH) : ok(id, { value: 'true' }))],
    ['a bare boolean result', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_DEVNET_GENESIS_HASH) : ok(id, true))],
  ])('fails closed on %s from any one provider', async (_, bad) => {
    await expect(new SolanaView([A, B], fake({ [A]: devnet(true), [B]: bad }).fetchFn).currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('fails closed on an answer over SOLANA_RPC_MAX_BYTES, declared or streamed, before parsing it', async () => {
    const big = (_: string, id: number) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: SOLANA_DEVNET_GENESIS_HASH, pad: 'x'.repeat(SOLANA_RPC_MAX_BYTES) }), { status: 200 });
    await expect(new SolanaView([A], fake({ [A]: big }).fetchFn).currentBlockhash(HASH)).rejects.toThrow(/too large/u);
    const declared: Answer = (_, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: SOLANA_DEVNET_GENESIS_HASH }), { status: 200, headers: { 'content-length': String(SOLANA_RPC_MAX_BYTES + 1) } });
    await expect(new SolanaView([A], fake({ [A]: declared }).fetchFn).currentBlockhash(HASH)).rejects.toThrow(/too large/u);
    // Just under the cap is read.
    const near: Answer = (m, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: m === 'getGenesisHash' ? SOLANA_DEVNET_GENESIS_HASH : { value: true }, pad: 'x'.repeat(SOLANA_RPC_MAX_BYTES - 200) }), { status: 200 });
    expect(await new SolanaView([A], fake({ [A]: near }).fetchFn).currentBlockhash(HASH)).toBe('valid');
  });

  it('gives up on a provider that hangs past its time limit', async () => {
    const fetchFn = (async (_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    await expect(new SolanaView([A], fetchFn, 20).currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('needs at least one provider', () => {
    expect(() => new SolanaView([])).toThrow();
  });
});

describe('SolanaView on devnet reads no slot (phase 1’s answers, as they were)', () => {
  it('an answer without context, or with any context, still counts on devnet', async () => {
    const noContext: Answer = (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_DEVNET_GENESIS_HASH) : ok(id, { value: true }));
    const oddSlot: Answer = (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_DEVNET_GENESIS_HASH) : ok(id, { context: { slot: 'x' }, value: true }));
    expect(await new SolanaView([A, B], fake({ [A]: noContext, [B]: oddSlot }).fetchFn).currentBlockhash(HASH)).toBe('valid');
  });

  it('the default network is devnet, and an explicit devnet is the same view', async () => {
    const f = fake({ [A]: devnet(true) });
    expect(await new SolanaView([A], f.fetchFn, undefined, { network: 'devnet' }).currentBlockhash(HASH)).toBe('valid');
    // Mainnet's hash is not devnet's: a devnet view never accepts it.
    const m = fake({ [A]: (method, id) => (method === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id, { context: { slot: 1 }, value: true })) });
    await expect(new SolanaView([A], m.fetchFn).currentBlockhash(HASH)).rejects.toThrow(/not on devnet/u);
  });
});

// Mainnet (M2d, D1166): exactly two providers, both proved mainnet every time, both vouching, slots at most
// SOLANA_MAX_SLOT_GAP apart, one re-ask on a split answer. Hostile cases are marked H.
describe('SolanaView.currentBlockhash on mainnet', () => {
  const SOLANA_TESTNET_GENESIS_HASH = '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY';
  /** A mainnet provider: its genesis hash, then each isBlockhashValid answer in turn (the last one repeats). */
  const mainnet =
    (...turns: { valid: boolean; slot?: unknown }[]): Answer =>
    (() => {
      let n = 0;
      return (method: string, id: number) => {
        if (method === 'getGenesisHash') return ok(id, SOLANA_MAINNET_GENESIS_HASH);
        const t = turns[Math.min(n++, turns.length - 1)]!;
        return ok(id, { context: 'slot' in t ? { slot: t.slot } : { slot: 300_000_000 }, value: t.valid });
      };
    })();
  const view = (per: Record<string, Answer>, timeoutMs?: number) => {
    const f = fake(per);
    const waits: number[] = [];
    const v = new SolanaView([A, B], f.fetchFn, timeoutMs, {
      network: 'mainnet',
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    return { v, calls: f.calls, waits };
  };
  const asked = (calls: { url: string; method: string }[], url: string, method: string) => calls.filter((c) => c.url === url && c.method === method).length;

  it('the constants: 32 slots, 1,200 ms', () => {
    expect(SOLANA_MAX_SLOT_GAP).toBe(32);
    expect(SOLANA_MAINNET_REASK_MS).toBe(1_200);
  });

  it('valid when both are mainnet and say true, slots 2 apart; each asked its genesis hash first; no re-ask', async () => {
    const { v, calls, waits } = view({ [A]: mainnet({ valid: true, slot: 300_000_002 }), [B]: mainnet({ valid: true, slot: 300_000_000 }) });
    expect(await v.currentBlockhash(HASH)).toBe('valid');
    for (const url of [A, B]) {
      expect(calls.filter((c) => c.url === url).map((c) => [c.method, c.params])).toEqual([
        ['getGenesisHash', []],
        ['isBlockhashValid', [HASH, { commitment: 'processed' }]],
      ]);
    }
    expect(waits).toEqual([]);
  });

  it('slots exactly SOLANA_MAX_SLOT_GAP apart still count, either way round', async () => {
    expect(await view({ [A]: mainnet({ valid: true, slot: 1_000 }), [B]: mainnet({ valid: true, slot: 1_032 }) }).v.currentBlockhash(HASH)).toBe('valid');
    expect(await view({ [A]: mainnet({ valid: true, slot: 1_032 }), [B]: mainnet({ valid: true, slot: 1_000 }) }).v.currentBlockhash(HASH)).toBe('valid');
    expect(await view({ [A]: mainnet({ valid: true, slot: 0 }), [B]: mainnet({ valid: true, slot: 0 }) }).v.currentBlockhash(HASH)).toBe('valid');
  });

  it('H providers disagree: A true, B false, again after the re-ask: not_valid, exactly one re-ask (1,200 ms), no third', async () => {
    const { v, calls, waits } = view({ [A]: mainnet({ valid: true }), [B]: mainnet({ valid: false }) });
    expect(await v.currentBlockhash(HASH)).toBe('not_valid');
    expect(waits).toEqual([SOLANA_MAINNET_REASK_MS]);
    for (const url of [A, B]) {
      expect(asked(calls, url, 'isBlockhashValid')).toBe(2);
      // The re-ask proves mainnet again before it asks about the blockhash.
      expect(asked(calls, url, 'getGenesisHash')).toBe(2);
    }
    expect(calls.map((c) => `${c.url} ${c.method}`).filter((c) => c.startsWith(A))).toEqual([`${A} getGenesisHash`, `${A} isBlockhashValid`, `${A} getGenesisHash`, `${A} isBlockhashValid`]);
  });

  it('H the split the other way round, and a re-ask that flips the split: still not_valid', async () => {
    expect(await view({ [A]: mainnet({ valid: false }), [B]: mainnet({ valid: true }) }).v.currentBlockhash(HASH)).toBe('not_valid');
    expect(await view({ [A]: mainnet({ valid: true }, { valid: false }), [B]: mainnet({ valid: false }, { valid: true }) }).v.currentBlockhash(HASH)).toBe('not_valid');
    // Both false on the re-ask.
    expect(await view({ [A]: mainnet({ valid: true }, { valid: false }), [B]: mainnet({ valid: false }) }).v.currentBlockhash(HASH)).toBe('not_valid');
  });

  it('A true, B false, then B true on the re-ask: valid (a hash one node saw a moment before the other)', async () => {
    const { v, waits } = view({ [A]: mainnet({ valid: true }), [B]: mainnet({ valid: false }, { valid: true }) });
    expect(await v.currentBlockhash(HASH)).toBe('valid');
    expect(waits).toEqual([SOLANA_MAINNET_REASK_MS]);
  });

  it('H both false: not_valid at once, no re-ask (it can never turn two false into a pass)', async () => {
    const { v, calls, waits } = view({ [A]: mainnet({ valid: false }, { valid: true }), [B]: mainnet({ valid: false }, { valid: true }) });
    expect(await v.currentBlockhash(HASH)).toBe('not_valid');
    expect(waits).toEqual([]);
    expect(asked(calls, A, 'isBlockhashValid') + asked(calls, B, 'isBlockhashValid')).toBe(2);
  });

  it('the re-ask really waits: a real timer of SOLANA_MAINNET_REASK_MS by default', async () => {
    vi.useFakeTimers();
    try {
      const f = fake({ [A]: mainnet({ valid: true }), [B]: mainnet({ valid: false }, { valid: true }) });
      const p = new SolanaView([A, B], f.fetchFn, undefined, { network: 'mainnet' }).currentBlockhash(HASH);
      await vi.advanceTimersByTimeAsync(SOLANA_MAINNET_REASK_MS - 1);
      expect(f.calls.filter((c) => c.method === 'isBlockhashValid')).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toBe('valid');
      expect(f.calls.filter((c) => c.method === 'isBlockhashValid')).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  const silent: [string, Answer][] = [
    ['a network failure (or a redirect: the view asks redirect: error)', () => 'throw'],
    ['HTTP 429', () => new Response('{}', { status: 429 })],
    ['HTTP 500', () => new Response('{}', { status: 500 })],
    ['a 3xx answer', () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example' } })],
    [
      'an answer cut off mid-body',
      (m, id) => {
        if (m === 'getGenesisHash') return ok(id, SOLANA_MAINNET_GENESIS_HASH);
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0","id":'));
            c.error(new TypeError('network error'));
          },
        });
        return new Response(body, { status: 200 });
      },
    ],
    ['an answer over the byte cap', (m, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: m === 'getGenesisHash' ? SOLANA_MAINNET_GENESIS_HASH : { context: { slot: 1 }, value: true }, pad: 'x'.repeat(SOLANA_RPC_MAX_BYTES) }), { status: 200 })],
    ['another request’s id', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id + 1, { context: { slot: 300_000_000 }, value: true }))],
    ['a JSON-RPC error', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32005, message: 'x' } }), { status: 200 }))],
    ['an error beside a result', (m, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: m === 'getGenesisHash' ? SOLANA_MAINNET_GENESIS_HASH : { context: { slot: 300_000_000 }, value: true }, error: null }), { status: 200 })],
    ['a value that isn’t a boolean', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id, { context: { slot: 300_000_000 }, value: 1 }))],
  ];
  it.each(silent)('H one silent or out of shape (%s): unavailable, and A’s true never signs alone', async (_, bad) => {
    for (const [a, b] of [
      [A, B],
      [B, A],
    ] as const) {
      await expect(view({ [a]: mainnet({ valid: true }), [b]: bad }).v.currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    }
  });

  it('H one silent: B hangs past the time limit', async () => {
    const hang: Answer = (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : (new Promise<Response>(() => undefined) as Promise<Response>));
    const f = fake({ [A]: mainnet({ valid: true }), [B]: hang });
    // The fake's hang ignores the signal; the view's own abort must still end the call: wrap it so the abort rejects.
    const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) =>
      Promise.race([f.fetchFn(input, init), new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))])) as typeof fetch;
    await expect(new SolanaView([A, B], fetchFn, 20, { network: 'mainnet' }).currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('H one silent only on the re-ask: unavailable, not the first answer', async () => {
    let n = 0;
    const flaky: Answer = (m, id) => {
      if (m === 'getGenesisHash') return ok(id, SOLANA_MAINNET_GENESIS_HASH);
      return n++ === 0 ? ok(id, { context: { slot: 300_000_000 }, value: false }) : new Response('{}', { status: 429 });
    };
    const { v, waits } = view({ [A]: mainnet({ valid: true }), [B]: flaky });
    await expect(v.currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(waits).toEqual([SOLANA_MAINNET_REASK_MS]);
  });

  it.each<[string, unknown]>([
    ['devnet’s hash', SOLANA_DEVNET_GENESIS_HASH],
    ['testnet’s hash', SOLANA_TESTNET_GENESIS_HASH],
    ['an empty string', ''],
    ['a number', 5],
    ['null', null],
    ['mainnet’s hash in another case', SOLANA_MAINNET_GENESIS_HASH.toLowerCase()],
  ])('H wrong genesis (%s) on B, A right: unavailable, and isBlockhashValid is never sent to B', async (_, wrong) => {
    const liar: Answer = (m, id) => (m === 'getGenesisHash' ? ok(id, wrong) : ok(id, { context: { slot: 300_000_000 }, value: true }));
    const { v, calls } = view({ [A]: mainnet({ valid: true }), [B]: liar });
    await expect(v.currentBlockhash(HASH)).rejects.toThrow(/not on mainnet/u);
    expect(asked(calls, B, 'isBlockhashValid')).toBe(0);
  });

  it('H both wrong the same way (both devnet): unavailable, no blockhash question to either', async () => {
    const { v, calls } = view({ [A]: devnet(true), [B]: devnet(true) });
    await expect(v.currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(calls.filter((c) => c.method === 'isBlockhashValid')).toEqual([]);
  });

  it('H a provider re-pointed between two requests (mainnet, then devnet): caught on the second request', async () => {
    let genesis = SOLANA_MAINNET_GENESIS_HASH;
    const moving: Answer = (m, id) => (m === 'getGenesisHash' ? ok(id, genesis) : ok(id, { context: { slot: 300_000_000 }, value: true }));
    const { v } = view({ [A]: mainnet({ valid: true }), [B]: moving });
    expect(await v.currentBlockhash(HASH)).toBe('valid');
    genesis = SOLANA_DEVNET_GENESIS_HASH;
    await expect(v.currentBlockhash(HASH)).rejects.toThrow(/not on mainnet/u);
  });

  it('H a mismatch mid-run: B re-pointed to devnet between the first ask and the re-ask: unavailable', async () => {
    let n = 0;
    const moving: Answer = (m, id) => {
      if (m === 'getGenesisHash') return ok(id, n === 0 ? SOLANA_MAINNET_GENESIS_HASH : SOLANA_DEVNET_GENESIS_HASH);
      n++;
      // A devnet node would call a devnet hash valid: the re-ask must never get that far.
      return ok(id, { context: { slot: 300_000_000 }, value: n > 1 });
    };
    const { v, calls, waits } = view({ [A]: mainnet({ valid: true }), [B]: moving });
    await expect(v.currentBlockhash(HASH)).rejects.toThrow(/not on mainnet/u);
    expect(waits).toEqual([SOLANA_MAINNET_REASK_MS]);
    expect(asked(calls, B, 'isBlockhashValid')).toBe(1);
  });

  it('H a lagging block: B 33 slots behind A (or ahead), both true: unavailable, and no re-ask on a split that lags', async () => {
    await expect(view({ [A]: mainnet({ valid: true, slot: 1_033 }), [B]: mainnet({ valid: true, slot: 1_000 }) }).v.currentBlockhash(HASH)).rejects.toThrow(/slots apart/u);
    await expect(view({ [A]: mainnet({ valid: true, slot: 1_000 }), [B]: mainnet({ valid: true, slot: 1_033 }) }).v.currentBlockhash(HASH)).rejects.toThrow(/slots apart/u);
    const split = view({ [A]: mainnet({ valid: true, slot: 1_033 }), [B]: mainnet({ valid: false, slot: 1_000 }) });
    await expect(split.v.currentBlockhash(HASH)).rejects.toThrow(/slots apart/u);
    expect(split.waits).toEqual([]);
    // Both false but far apart: still unavailable (the gap is checked before the answers are read).
    await expect(view({ [A]: mainnet({ valid: false, slot: 5_000 }), [B]: mainnet({ valid: false, slot: 1_000 }) }).v.currentBlockhash(HASH)).rejects.toThrow(/slots apart/u);
  });

  it('H a lag that opens on the re-ask: unavailable', async () => {
    const { v, waits } = view({ [A]: mainnet({ valid: true, slot: 1_000 }, { valid: true, slot: 1_040 }), [B]: mainnet({ valid: false, slot: 1_000 }, { valid: true, slot: 1_001 }) });
    await expect(v.currentBlockhash(HASH)).rejects.toThrow(/slots apart/u);
    expect(waits).toEqual([SOLANA_MAINNET_REASK_MS]);
  });

  it.each<[string, { valid: boolean; slot?: unknown } | 'no-context']>([
    ['missing', 'no-context'],
    ['undefined', { valid: true, slot: undefined }],
    ['negative', { valid: true, slot: -1 }],
    ['a float', { valid: true, slot: 300_000_000.5 }],
    ['a string', { valid: true, slot: '300000000' }],
    ['above 2^53', { valid: true, slot: 2 ** 53 + 2 }],
    ['null', { valid: true, slot: null }],
  ])('H B’s slot %s: unavailable', async (_, b) => {
    const bad: Answer =
      b === 'no-context' ? (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id, { value: true })) : mainnet(b);
    await expect(view({ [A]: mainnet({ valid: true }), [B]: bad }).v.currentBlockhash(HASH)).rejects.toThrow(/no slot/u);
  });

  it.each<[string, readonly string[], RegExp]>([
    ['one endpoint', [A], /exactly two providers/u],
    ['three endpoints', [A, B, 'https://c.example'], /exactly two providers/u],
    ['the same origin twice', [`${A}/one`, `${A}/two`], /two hosts/u],
    ['the same URL twice', [A, A], /two hosts/u],
    ['the same host on another port', [A, `${A}:8443`], /two hosts/u],
    ['the same host in capitals', [A, A.toUpperCase()], /two hosts/u],
    ['a trailing-dot host (the same name)', [A, 'https://solana-a.example.'.replace('solana-a', 'a')], /ends in a dot/u],
    ['a trailing-dot host (another name)', [A, 'https://c.example.'], /ends in a dot/u],
    ['plain http', [A, 'http://c.example'], /not https/u],
    ['plain http on the loopback', ['http://127.0.0.1:8899', 'http://localhost:8900'], /not https/u],
    ['another scheme', [A, 'wss://c.example'], /not https/u],
    ['credentials in the URL', [A, 'https://user:pw@c.example'], /credentials/u],
    ['a URL that doesn’t parse', [A, 'not a url'], /not a URL/u],
    ['an IPv4 host', [A, 'https://1.2.3.4'], /is an IP address/u],
    ['an IPv4 host in its number spelling', [A, 'https://2130706433'], /is an IP address/u],
    ['an IPv4 host in hex and short spelling', [A, 'https://0x7f.1/rpc'], /is an IP address/u],
    ['an IPv6 loopback', [A, 'https://[::1]:8899'], /is an IP address/u],
    ['an IPv6 host', [A, 'https://[2001:db8::1]'], /is an IP address/u],
    ['localhost', [A, 'https://localhost:8899'], /is localhost/u],
    ['a name under localhost', [A, 'https://solana.localhost'], /is localhost/u],
  ])('H a mainnet view with %s: the constructor throws, saying why', (_, endpoints, why) => {
    expect(() => new SolanaView(endpoints, fake({}).fetchFn, undefined, { network: 'mainnet' })).toThrow(why);
  });

  it('the IP and localhost reasons, word for word', () => {
    expect(() => new SolanaView([A, 'https://8.8.8.8'], fake({}).fetchFn, undefined, { network: 'mainnet' })).toThrow('Solana mainnet: a provider host is an IP address');
    expect(() => new SolanaView([A, 'https://localhost'], fake({}).fetchFn, undefined, { network: 'mainnet' })).toThrow('Solana mainnet: a provider host is localhost');
  });

  it('two https hosts, paths and ports as given: built', () => {
    expect(() => new SolanaView([`${A}/rpc`, `${B}:8443/x`], fake({}).fetchFn, undefined, { network: 'mainnet' })).not.toThrow();
  });

  it('devnet keeps phase 1’s endpoint rule (any count, no host check)', () => {
    expect(() => new SolanaView(['http://127.0.0.1:8899', 'http://127.0.0.1:8900'], fake({}).fetchFn)).not.toThrow();
  });

  it.each(['testnet', 'mainnet-beta', 'Mainnet', '', null])('H an unknown network (%s): the constructor throws', (network) => {
    expect(() => new SolanaView([A, B], fake({}).fetchFn, undefined, { network: network as never })).toThrow(/devnet or mainnet/u);
  });

  it('the providers side by side, each one’s calls in turn', async () => {
    let open = 0;
    let most = 0;
    const order: string[] = [];
    const a = mainnet({ valid: true });
    const b = mainnet({ valid: true });
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id: number; method: string };
      order.push(`${String(input)} ${body.method}`);
      if (String(input) === A) {
        open++;
        most = Math.max(most, open);
        await new Promise((r) => setTimeout(r, 5));
        open--;
      }
      return (String(input) === A ? a : b)(body.method, body.id) as Response;
    }) as typeof fetch;
    expect(await new SolanaView([A, B], fetchFn, undefined, { network: 'mainnet' }).currentBlockhash(HASH)).toBe('valid');
    expect(most).toBe(1);
    expect(order.indexOf(`${B} getGenesisHash`)).toBeLessThan(order.indexOf(`${A} isBlockhashValid`));
  });
});

// D1173: the staff mainnet demo's one provider (PublicNode). Only when the vault says it is a demo build
// (`demoBuild: true`); every other mainnet view still needs exactly two. Hostile cases are marked H.
describe('SolanaView on mainnet with one provider: the staff demo only (D1173)', () => {
  const MAINNET_SLOT = 300_000_000;
  const single =
    (...turns: { valid: boolean; slot?: unknown; genesis?: string }[]): Answer =>
    (() => {
      let n = 0;
      let g = 0;
      return (method: string, id: number) => {
        if (method === 'getGenesisHash') return ok(id, turns[Math.min(g++, turns.length - 1)]!.genesis ?? SOLANA_MAINNET_GENESIS_HASH);
        const t = turns[Math.min(n++, turns.length - 1)]!;
        return ok(id, { context: 'slot' in t ? { slot: t.slot } : { slot: MAINNET_SLOT }, value: t.valid });
      };
    })();
  const demoView = (answer: Answer, timeoutMs?: number) => {
    const f = fake({ [A]: answer });
    const waits: number[] = [];
    const v = new SolanaView([A], f.fetchFn, timeoutMs, { network: 'mainnet', demoBuild: true, sleep: async (ms) => void waits.push(ms) });
    return { v, calls: f.calls, waits };
  };

  it('valid when the one provider proves mainnet and says true: its genesis hash, then the blockhash; no re-ask', async () => {
    const { v, calls, waits } = demoView(single({ valid: true }));
    expect(await v.currentBlockhash(HASH)).toBe('valid');
    expect(calls.map((c) => [c.url, c.method, c.params])).toEqual([
      [A, 'getGenesisHash', []],
      [A, 'isBlockhashValid', [HASH, { commitment: 'processed' }]],
    ]);
    expect(waits).toEqual([]);
  });

  it('H it says false: not_valid at once, never re-asked (the same node again is no second word)', async () => {
    const { v, calls, waits } = demoView(single({ valid: false }, { valid: true }));
    expect(await v.currentBlockhash(HASH)).toBe('not_valid');
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([]);
  });

  it('H its genesis hash is asked on every request: re-pointed at devnet (or testnet) between two requests, caught', async () => {
    const { v, calls } = demoView(single({ valid: true }, { valid: true, genesis: SOLANA_DEVNET_GENESIS_HASH }, { valid: true, genesis: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY' }));
    expect(await v.currentBlockhash(HASH)).toBe('valid');
    await expect(v.currentBlockhash(HASH)).rejects.toThrow('Solana RPC: the provider is not on mainnet');
    await expect(v.currentBlockhash(HASH)).rejects.toThrow(SolanaRpcUnavailable);
    // Nothing more was asked of it once it named another cluster.
    expect(calls.map((c) => c.method)).toEqual(['getGenesisHash', 'isBlockhashValid', 'getGenesisHash', 'getGenesisHash']);
  });

  it.each<[string, Answer]>([
    ['an answer without a slot', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id, { value: true }))],
    ['a negative slot', single({ valid: true, slot: -1 })],
    ['a string slot', single({ valid: true, slot: '1' })],
    ['a value that isn’t a boolean', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id, { context: { slot: 1 }, value: 'true' }))],
    ['a JSON-RPC error', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'x' } })))],
    ['HTTP 429', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : new Response('{}', { status: 429 }))],
    ['a fetch that fails', () => 'throw'],
    ['a wrong id', (m, id) => (m === 'getGenesisHash' ? ok(id, SOLANA_MAINNET_GENESIS_HASH) : ok(id + 1, { context: { slot: 1 }, value: true }))],
  ])('H %s: unavailable (fail closed), never valid', async (_, answer) => {
    await expect(demoView(answer).v.currentBlockhash(HASH)).rejects.toThrow(SolanaRpcUnavailable);
  });

  it('H a provider that hangs past its time limit (after proving mainnet): unavailable', async () => {
    const fetchFn = (async (_: RequestInfo | URL, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { id: number; method: string };
      if (b.method === 'getGenesisHash') return ok(b.id, SOLANA_MAINNET_GENESIS_HASH);
      return new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }) as typeof fetch;
    await expect(new SolanaView([A], fetchFn, 20, { network: 'mainnet', demoBuild: true }).currentBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it.each<[string, string, RegExp]>([
    ['plain http', 'http://a.example', /not https/u],
    ['http on the loopback', 'http://127.0.0.1:8899', /not https/u],
    ['credentials', 'https://user:pw@a.example', /credentials/u],
    ['a trailing-dot host', 'https://a.example.', /ends in a dot/u],
    ['an IPv4 host', 'https://8.8.8.8', /is an IP address/u],
    ['an IPv4 host in its number spelling', 'https://2130706433', /is an IP address/u],
    ['an IPv6 host', 'https://[2001:db8::1]', /is an IP address/u],
    ['localhost', 'https://localhost:8899', /is localhost/u],
    ['a name under localhost', 'https://solana.localhost', /is localhost/u],
    ['a URL that doesn’t parse', 'not a url', /not a URL/u],
  ])('H one provider with %s: refused even in a demo build', (_, url, why) => {
    expect(() => new SolanaView([url], fake({}).fetchFn, undefined, { network: 'mainnet', demoBuild: true })).toThrow(why);
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['false', false],
    ['a truthy string', 'true'],
    ['1', 1],
    ['an object', {}],
  ])('H demoBuild %s: one provider is refused (exactly two)', (_, demoBuild) => {
    expect(() => new SolanaView([A], fake({}).fetchFn, undefined, { network: 'mainnet', ...(demoBuild === undefined ? {} : { demoBuild: demoBuild as boolean }) })).toThrow('Solana mainnet: exactly two providers');
  });

  it('H a demo build still refuses none, three, and two on one host; two hosts keep the agreement rules', async () => {
    const opts = { network: 'mainnet' as const, demoBuild: true };
    expect(() => new SolanaView([], fake({}).fetchFn, undefined, opts)).toThrow('Solana: no provider');
    expect(() => new SolanaView([A, B, 'https://c.example'], fake({}).fetchFn, undefined, opts)).toThrow('Solana mainnet: one provider (the staff demo, D1173) or two');
    expect(() => new SolanaView([A, `${A}:8443`], fake({}).fetchFn, undefined, opts)).toThrow(/two hosts/u);
    // Two in a demo build: both must vouch, one re-ask on a split, as M2d.
    const waits: number[] = [];
    const f = fake({ [A]: single({ valid: true }), [B]: single({ valid: false }) });
    const two = new SolanaView([A, B], f.fetchFn, undefined, { ...opts, sleep: async (ms) => void waits.push(ms) });
    expect(await two.currentBlockhash(HASH)).toBe('not_valid');
    expect(waits).toEqual([SOLANA_MAINNET_REASK_MS]);
  });

  it('H the endpoints are copied at construction: changing the caller’s array afterwards changes nothing', async () => {
    const list = [A];
    const f = fake({ [A]: single({ valid: true }), [B]: single({ valid: true }) });
    const v = new SolanaView(list, f.fetchFn, undefined, { network: 'mainnet', demoBuild: true });
    list.push(B);
    list[0] = 'https://8.8.8.8';
    expect(await v.currentBlockhash(HASH)).toBe('valid');
    expect(f.calls.map((c) => c.url)).toEqual([A, A]);
  });

  it('devnet is unchanged by demoBuild: one devnet provider was always enough', async () => {
    const v = new SolanaView([A], fake({ [A]: devnet(true) }).fetchFn, undefined, { demoBuild: true });
    expect(await v.currentBlockhash(HASH)).toBe('valid');
  });
});

// M2g: the test-send check's question, the reverse of currentBlockhash. 'current' as soon as any mainnet provider
// calls the blockhash current; 'not_current' only when every one proved mainnet and said no (two: within the slot
// gap); anything else unavailable. One round, no re-ask, the genesis hash first every time, one budget for it all.
describe('SolanaView.blockhashOnAny (M2g, the test-send check)', () => {
  const SLOT = 300_000_000;
  /** The vault's clock in these tests; a fresh provider's finalized block is 13 s older. */
  const NOW = 1_800_000_000_000;
  interface Turn {
    valid?: boolean | 'down' | 'hang' | 'stuck' | 'shape';
    slot?: unknown;
    genesis?: string | 'down';
    /** getSlot('finalized'): default the answer's slot less 32. */
    finalized?: unknown;
    /** getBlockTime of it (unix s): default NOW less 13 s; 'error' a JSON-RPC error answer, 'down' an HTTP failure. */
    time?: unknown;
    /** getBlockTime of the fallback slot (the finalized one less 4): default NOW less 15 s. */
    fallbackTime?: unknown;
  }
  const provider = (...turns: Turn[]) => turns;
  function make(per: Record<string, Turn[]>, endpoints: string[], timeoutMs?: number) {
    const calls: { url: string; method: string; params: unknown }[] = [];
    const aborted: string[] = [];
    const seen = new Map<string, number>();
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const b = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown };
      calls.push({ url, method: b.method, params: b.params });
      init?.signal?.addEventListener('abort', () => aborted.push(`${url} ${b.method}`), { once: true });
      const turnsOf = per[url]!;
      const n = seen.get(`${url} ${b.method}`) ?? 0;
      seen.set(`${url} ${b.method}`, n + 1);
      const t = turnsOf[Math.min(n, turnsOf.length - 1)]!;
      if (b.method === 'getGenesisHash') {
        if (t.genesis === 'down') throw new TypeError('Failed to fetch');
        return ok(b.id, t.genesis ?? SOLANA_MAINNET_GENESIS_HASH);
      }
      if (b.method === 'getSlot') {
        if (t.finalized === 'down') return new Response('{}', { status: 503 });
        return ok(b.id, 'finalized' in t ? t.finalized : (typeof t.slot === 'number' ? t.slot : SLOT) - 32);
      }
      if (b.method === 'getBlockTime') {
        const fin = 'finalized' in t ? t.finalized : (typeof t.slot === 'number' ? t.slot : SLOT) - 32;
        const v = (b.params as number[])[0] === fin ? ('time' in t ? t.time : NOW / 1000 - 13) : 'fallbackTime' in t ? t.fallbackTime : NOW / 1000 - 15;
        if (v === 'error') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, error: { code: -32004, message: 'Block not available for slot' } }), { status: 200 });
        if (v === 'down') return new Response('{}', { status: 503 });
        return ok(b.id, v);
      }
      if (t.valid === 'down') return new Response('{}', { status: 503 });
      if (t.valid === 'hang') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      if (t.valid === 'stuck') return new Promise<Response>(() => undefined);
      if (t.valid === 'shape') return ok(b.id, { context: { slot: SLOT }, value: 'yes' });
      return ok(b.id, { context: 'slot' in t ? { slot: t.slot } : { slot: SLOT }, value: t.valid ?? false });
    }) as typeof fetch;
    const waits: number[] = [];
    const v = new SolanaView(endpoints, fetchFn, timeoutMs, { network: 'mainnet', demoBuild: endpoints.length === 1, sleep: async (ms) => void waits.push(ms), now: () => NOW });
    return { v, calls, aborted, waits };
  }
  const pair = (a: Turn[], b: Turn[], timeoutMs?: number) => make({ [A]: a, [B]: b }, [A, B], timeoutMs);
  const one = (a: Turn[], timeoutMs?: number) => make({ [A]: a }, [A], timeoutMs);
  const methods = (calls: { url: string; method: string }[], url: string) => calls.filter((c) => c.url === url).map((c) => c.method);

  it.each<[string, Turn, Turn, 'current' | 'not_current']>([
    ['both no', { valid: false }, { valid: false }, 'not_current'],
    ['A yes, B no', { valid: true }, { valid: false }, 'current'],
    ['A no, B yes', { valid: false }, { valid: true }, 'current'],
    ['both yes', { valid: true }, { valid: true }, 'current'],
    ['A yes, B down', { valid: true }, { valid: 'down' }, 'current'],
    ['A yes, B out of shape', { valid: true }, { valid: 'shape' }, 'current'],
    ['A yes, B not mainnet', { valid: true }, { genesis: SOLANA_DEVNET_GENESIS_HASH }, 'current'],
    ['A yes, B 500 slots behind', { valid: true }, { valid: false, slot: SLOT - 500 }, 'current'],
    ['both no, 32 slots apart', { valid: false }, { valid: false, slot: SLOT - 32 }, 'not_current'],
  ])('two providers, %s: %s', async (_, a, b, want) => {
    const { v, calls, waits } = pair([a], [b]);
    expect(await v.blockhashOnAny(HASH)).toBe(want);
    // One round, never re-asked, no wait.
    expect(calls.filter((c) => c.method === 'isBlockhashValid').length).toBeLessThanOrEqual(2);
    expect(waits).toEqual([]);
  });

  it.each<[string, Turn, Turn]>([
    ['A no, B down', { valid: false }, { valid: 'down' }],
    ['A no, B genesis call down', { valid: false }, { genesis: 'down' }],
    ['A no, B out of shape', { valid: false }, { valid: 'shape' }],
    ['A no, B devnet’s genesis hash', { valid: false }, { genesis: SOLANA_DEVNET_GENESIS_HASH }],
    ['A no, B no slot', { valid: false }, { valid: false, slot: undefined }],
    ['A no, B a negative slot', { valid: false }, { valid: false, slot: -1 }],
    ['both no, 33 slots apart', { valid: false }, { valid: false, slot: SLOT - 33 }],
    ['both down', { valid: 'down' }, { valid: 'down' }],
    ['A no, B no but stuck behind (its finalized block 2 minutes old)', { valid: false }, { valid: false, time: NOW / 1000 - 120 }],
  ])('H two providers, %s: unavailable (fail closed)', async (_, a, b) => {
    const { v } = pair([a], [b]);
    await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('each provider: its genesis hash first, then the blockhash at processed; asked again next time, never re-asked within one', async () => {
    const { v, calls } = pair([{ valid: false }], [{ valid: false }]);
    expect(await v.blockhashOnAny(HASH)).toBe('not_current');
    expect(await v.blockhashOnAny(HASH)).toBe('not_current');
    const round = ['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime'];
    for (const url of [A, B]) expect(methods(calls, url)).toEqual([...round, ...round]);
    expect(calls.find((c) => c.method === 'isBlockhashValid')!.params).toEqual([HASH, { commitment: 'processed' }]);
    expect(calls.find((c) => c.method === 'getSlot')!.params).toEqual([{ commitment: 'finalized' }]);
    expect(calls.find((c) => c.method === 'getBlockTime')!.params).toEqual([SLOT - 32]);
  });

  it('H a provider that isn’t mainnet is never asked the blockhash', async () => {
    const { v, calls } = pair([{ valid: false }], [{ genesis: SOLANA_DEVNET_GENESIS_HASH, valid: true }]);
    await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(methods(calls, B)).toEqual(['getGenesisHash']);
  });

  it('H a provider re-pointed at another cluster between two checks is caught at the second', async () => {
    const { v } = pair([{ valid: false }], [{ valid: false }, { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: false }]);
    expect(await v.blockhashOnAny(HASH)).toBe('not_current');
    await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it.each<[string, Turn, 'current' | 'not_current' | 'unavailable']>([
    ['says yes', { valid: true }, 'current'],
    ['says no', { valid: false }, 'not_current'],
    ['says no a few slots behind, its state fresh (no second view to compare: the residual risk, narrowed by the re-ask before signing)', { valid: false, slot: SLOT - 3 }, 'not_current'],
    ['H says no, stuck behind (its finalized block 2 minutes old)', { valid: false, time: NOW / 1000 - 120 }, 'unavailable'],
    ['H says no, its block time 31 s old', { valid: false, time: NOW / 1000 - 31 }, 'unavailable'],
    ['says no, its block time 29 s old', { valid: false, time: NOW / 1000 - 29 }, 'not_current'],
    ['says no, its latest finalized block not on the node (a JSON-RPC error): the slot 4 before, fresh', { valid: false, time: 'error' }, 'not_current'],
    ['H says no, the block time an error for both slots', { valid: false, time: 'error', fallbackTime: 'error' }, 'unavailable'],
    ['H says no, the fallback slot’s block time stale (31 s)', { valid: false, time: 'error', fallbackTime: NOW / 1000 - 31 }, 'unavailable'],
    ['H says no, getBlockTime down (HTTP, not an error answer): no fallback, unavailable', { valid: false, time: 'down' }, 'unavailable'],
    ['H says no, its block time 2 minutes ahead of the vault’s clock', { valid: false, time: NOW / 1000 + 120 }, 'unavailable'],
    ['H says no, no block time (null)', { valid: false, time: null }, 'unavailable'],
    ['H says no, a block time that isn’t an integer', { valid: false, time: NOW / 1000 - 13.5 }, 'unavailable'],
    ['H says no, getSlot down', { valid: false, finalized: 'down' }, 'unavailable'],
    ['H says no, getSlot out of shape', { valid: false, finalized: '68' }, 'unavailable'],
    ['says yes: no freshness asked (a refusal either way)', { valid: true, time: null }, 'current'],
    ['down', { valid: 'down' }, 'unavailable'],
    ['out of shape', { valid: 'shape' }, 'unavailable'],
    ['no slot', { valid: false, slot: 'x' }, 'unavailable'],
    ['devnet’s genesis hash', { genesis: SOLANA_DEVNET_GENESIS_HASH, valid: false }, 'unavailable'],
  ])('one provider (the staff demo), %s: %s', async (_, a, want) => {
    const { v, calls } = one([a]);
    if (want === 'unavailable') await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    else expect(await v.blockhashOnAny(HASH)).toBe(want);
    expect(calls.filter((c) => c.method === 'isBlockhashValid').length).toBeLessThanOrEqual(1);
  });

  // A load-balanced endpoint: the node that answered the blockhash may be a slot or two behind the one that gives the
  // finalized slot (measured on mainnet: often, by 1 or 2). Its "no" is asked once more at that slot or later.
  describe('a "no" read behind the provider’s own finalized slot', () => {
    const REAL = 482_964_387;
    const behind = (turns: Turn[]) => turns.map((t) => ({ finalized: REAL, ...t }));

    it('asked once more at the finalized slot or later (minContextSlot), after a short wait: a fresh no counts', async () => {
      const { v, calls, waits } = one(behind([{ valid: false, slot: REAL - 2 }, { valid: false, slot: REAL + 1 }]));
      expect(await v.blockhashOnAny(HASH)).toBe('not_current');
      const asks = calls.filter((c) => c.method === 'isBlockhashValid').map((c) => c.params);
      expect(asks).toEqual([[HASH, { commitment: 'processed' }], [HASH, { commitment: 'processed', minContextSlot: REAL }]]);
      expect(waits).toEqual([SOLANA_MIN_SLOT_REASK_MS]);
      expect(methods(calls, A)).toEqual(['getGenesisHash', 'isBlockhashValid', 'getSlot', 'getBlockTime', 'isBlockhashValid']);
    });

    it('a re-ask that says yes: current (a refusal either way)', async () => {
      const { v } = one(behind([{ valid: false, slot: REAL - 1 }, { valid: true, slot: REAL }]));
      expect(await v.blockhashOnAny(HASH)).toBe('current');
    });

    it('a "no" read exactly at the finalized slot: no re-ask', async () => {
      const { v, calls, waits } = one(behind([{ valid: false, slot: REAL }]));
      expect(await v.blockhashOnAny(HASH)).toBe('not_current');
      expect(calls.filter((c) => c.method === 'isBlockhashValid')).toHaveLength(1);
      expect(waits).toEqual([]);
    });

    it.each<[string, Turn[]]>([
      ['H behind twice (a node that ignores minContextSlot)', [{ valid: false, slot: REAL - 1 }, { valid: false, slot: REAL - 1 }]],
      ['H behind, then out of shape', [{ valid: false, slot: REAL - 1 }, { valid: 'shape' }]],
      ['H behind, then down', [{ valid: false, slot: REAL - 1 }, { valid: 'down' }]],
    ])('%s: unavailable, never a third ask', async (_, turns) => {
      const { v, calls } = one(behind(turns));
      await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
      expect(calls.filter((c) => c.method === 'isBlockhashValid')).toHaveLength(2);
    });

    it('H behind, and the node refuses the minimum (JSON-RPC -32016) twice: unavailable', async () => {
      const calls: string[] = [];
      let asked = 0;
      const f = (async (_: RequestInfo | URL, init?: RequestInit) => {
        const b = JSON.parse(String(init?.body)) as { id: number; method: string };
        calls.push(b.method);
        const answer = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result }), { status: 200 });
        if (b.method === 'getGenesisHash') return answer(SOLANA_MAINNET_GENESIS_HASH);
        if (b.method === 'getSlot') return answer(REAL);
        if (b.method === 'getBlockTime') return answer(NOW / 1000 - 13);
        if (asked++ === 0) return answer({ context: { slot: REAL - 2 }, value: false });
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, error: { code: -32016, message: 'Minimum context slot has not been reached' } }), { status: 200 });
      }) as typeof fetch;
      const v = new SolanaView([A], f, undefined, { network: 'mainnet', demoBuild: true, sleep: async () => undefined, now: () => NOW });
      await expect(v.blockhashOnAny(HASH)).rejects.toThrow('behind the provider’s own finalized slot');
      expect(calls.filter((m) => m === 'isBlockhashValid')).toHaveLength(2);
    });

    it('two providers, each a slot behind once (the common mainnet case): both re-asked, not_current', async () => {
      const { v } = pair(behind([{ valid: false, slot: REAL - 1 }, { valid: false, slot: REAL + 2 }]), behind([{ valid: false, slot: REAL - 2 }, { valid: false, slot: REAL }]));
      expect(await v.blockhashOnAny(HASH)).toBe('not_current');
    });
  });

  it('H the caller’s signal aborts: every call in flight stopped, unavailable', async () => {
    const { v, aborted } = pair([{ valid: 'hang' }], [{ valid: 'hang' }]);
    const stop = new AbortController();
    const p = v.blockhashOnAny(HASH, stop.signal);
    await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    await expect(p).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(new Set(aborted)).toEqual(new Set([`${A} isBlockhashValid`, `${B} isBlockhashValid`]));
  });

  it('H a signal already aborted: unavailable, nothing sent', async () => {
    const { v, calls } = pair([{ valid: true }], [{ valid: true }]);
    const stop = new AbortController();
    stop.abort();
    await expect(v.blockhashOnAny(HASH, stop.signal)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(calls).toEqual([]);
  });

  it('H a yes and an abort: still unavailable (the caller no longer needs the answer)', async () => {
    const { v } = pair([{ valid: true }], [{ valid: 'hang' }]);
    const stop = new AbortController();
    const p = v.blockhashOnAny(HASH, stop.signal);
    await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    await expect(p).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('H a provider that never answers: unavailable after the call limit, its call aborted', async () => {
    const { v, aborted } = pair([{ valid: false }], [{ valid: 'hang' }], 20);
    await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
    expect(aborted).toContain(`${B} isBlockhashValid`);
  });

  it('H a provider whose fetch ignores the abort (never settles): still unavailable after the call limit', async () => {
    const { v } = pair([{ valid: false }], [{ valid: 'stuck' }], 20);
    await expect(v.blockhashOnAny(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('H the whole check’s budget (20 s) spent between calls: unavailable, the blockhash never asked', async () => {
    let now = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const { v, calls } = pair([{ valid: true }], [{ valid: true }]);
      const p = v.blockhashOnAny(HASH);
      now = SOLANA_MAINNET_CHECK_BUDGET_MS;
      await expect(p).rejects.toBeInstanceOf(SolanaRpcUnavailable);
      expect(calls.map((c) => c.method)).toEqual(['getGenesisHash', 'getGenesisHash']);
    } finally {
      spy.mockRestore();
    }
  });

  it('the budget caps a call: a call started with 30 ms left is given up after them, not after the call limit', async () => {
    let now = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const { v } = one([{ valid: 'hang' }], 60_000);
      const p = v.blockhashOnAny(HASH);
      now = SOLANA_MAINNET_CHECK_BUDGET_MS - 30;
      const started = Date.now();
      await expect(p).rejects.toBeInstanceOf(SolanaRpcUnavailable);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      spy.mockRestore();
    }
  });

  it('the constants: 20 s, as Sui’s; a fresh state within 30 s; the fallback 4 slots back', () => {
    expect(SOLANA_MAINNET_CHECK_BUDGET_MS).toBe(20_000);
    expect(SOLANA_MAINNET_MAX_STATE_AGE_MS).toBe(30_000);
    expect(SOLANA_BLOCK_TIME_FALLBACK_SLOTS).toBe(4);
  });

  it('the fallback asks the slot 4 before, once, and only after an error answer', async () => {
    const { v, calls } = one([{ valid: false, time: 'error' }]);
    expect(await v.blockhashOnAny(HASH)).toBe('not_current');
    expect(calls.filter((c) => c.method === 'getBlockTime').map((c) => c.params)).toEqual([[SLOT - 32], [SLOT - 36]]);
  });

  it('H asked of a devnet view: a plain Error (a caller’s mistake), never "can’t answer", nothing sent', async () => {
    const f = fake({ [A]: devnet(false) });
    const v = new SolanaView([A], f.fetchFn);
    const e = await v.blockhashOnAny(HASH).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(SolanaRpcUnavailable);
    expect(f.calls).toEqual([]);
  });

  it('currentBlockhash is unchanged by it: both must still say yes there', async () => {
    const { v } = pair([{ valid: true }], [{ valid: false }]);
    expect(await v.currentBlockhash(HASH)).toBe('not_valid');
  });
});
