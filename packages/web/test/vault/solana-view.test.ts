// vault/solana.ts: the devnet check's provider reads, alone. Every provider must answer, prove devnet by its genesis
// hash and vouch for the blockhash; anything else fails closed.
import { SOLANA_DEVNET_GENESIS_HASH } from '@hana-id/core';
import { describe, expect, it } from 'vitest';
import { SOLANA_RPC_MAX_BYTES, SolanaRpcUnavailable, SolanaView } from '../../src/vault/solana.ts';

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

describe('SolanaView.devnetBlockhash', () => {
  it('valid only when every provider is devnet and vouches', async () => {
    expect(await new SolanaView([A, B], fake({ [A]: devnet(true), [B]: devnet(true) }).fetchFn).devnetBlockhash(HASH)).toBe('valid');
    expect(await new SolanaView([A, B], fake({ [A]: devnet(true), [B]: devnet(false) }).fetchFn).devnetBlockhash(HASH)).toBe('not_valid');
    expect(await new SolanaView([A], fake({ [A]: devnet(false) }).fetchFn).devnetBlockhash(HASH)).toBe('not_valid');
  });

  it('asks each provider getGenesisHash and isBlockhashValid at processed', async () => {
    const f = fake({ [A]: devnet(true) });
    await new SolanaView([A], f.fetchFn).devnetBlockhash(HASH);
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
    expect(await new SolanaView([A, B], fetchFn).devnetBlockhash(HASH)).toBe('valid');
    expect(most).toBe(1);
    expect(order.filter((o) => o.startsWith(A))).toEqual([`${A} getGenesisHash`, `${A} isBlockhashValid`]);
    // B's first call didn't wait for A's two.
    expect(order.indexOf(`${B} getGenesisHash`)).toBeLessThan(order.indexOf(`${A} isBlockhashValid`));
  });

  it('asks nothing more of a provider that isn’t devnet', async () => {
    const f = fake({ [A]: (m, id) => (m === 'getGenesisHash' ? ok(id, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') : ok(id, { value: true })) });
    await expect(new SolanaView([A], f.fetchFn).devnetBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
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
    await expect(new SolanaView([A, B], fake({ [A]: devnet(true), [B]: bad }).fetchFn).devnetBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('fails closed on an answer over SOLANA_RPC_MAX_BYTES, declared or streamed, before parsing it', async () => {
    const big = (_: string, id: number) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: SOLANA_DEVNET_GENESIS_HASH, pad: 'x'.repeat(SOLANA_RPC_MAX_BYTES) }), { status: 200 });
    await expect(new SolanaView([A], fake({ [A]: big }).fetchFn).devnetBlockhash(HASH)).rejects.toThrow(/too large/u);
    const declared: Answer = (_, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: SOLANA_DEVNET_GENESIS_HASH }), { status: 200, headers: { 'content-length': String(SOLANA_RPC_MAX_BYTES + 1) } });
    await expect(new SolanaView([A], fake({ [A]: declared }).fetchFn).devnetBlockhash(HASH)).rejects.toThrow(/too large/u);
    // Just under the cap is read.
    const near: Answer = (m, id) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result: m === 'getGenesisHash' ? SOLANA_DEVNET_GENESIS_HASH : { value: true }, pad: 'x'.repeat(SOLANA_RPC_MAX_BYTES - 200) }), { status: 200 });
    expect(await new SolanaView([A], fake({ [A]: near }).fetchFn).devnetBlockhash(HASH)).toBe('valid');
  });

  it('gives up on a provider that hangs past its time limit', async () => {
    const fetchFn = (async (_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
    await expect(new SolanaView([A], fetchFn, 20).devnetBlockhash(HASH)).rejects.toBeInstanceOf(SolanaRpcUnavailable);
  });

  it('needs at least one provider', () => {
    expect(() => new SolanaView([])).toThrow();
  });
});
