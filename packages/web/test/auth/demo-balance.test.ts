// The mainnet demo's balance line (auth/demo-balance.ts) on each EVM network the demo can sign on: read only from the
// endpoint Hana pins for that network, counting the network's coin and the tokens the demo prices there. The popup's
// banner tests (approve-page.test.ts) cover Base and Stellar in the page; this covers the reads, Arbitrum's included
// (piece F3), which the popup makes only once Arbitrum's review is signed.
import { describe, expect, it } from 'vitest';
import { readDemoBalance } from '../../src/auth/demo-balance.ts';

const ADDRESS = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const answer = (result: string) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });

/** A fetch that answers `eth_getBalance` and `balanceOf` from the tables, and records what was asked where. */
function fake(native: bigint, tokens: Record<string, bigint>) {
  const calls: { url: string; method: string; to?: string }[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { method: string; params: [{ to?: string; data?: string } | string] };
    const p = body.params[0];
    const to = typeof p === 'object' ? p.to : undefined;
    calls.push({ url, method: body.method, ...(to ? { to } : {}) });
    if (body.method === 'eth_getBalance') return answer(`0x${native.toString(16)}`);
    return answer(`0x${(tokens[to ?? ''] ?? 0n).toString(16)}`);
  };
  return { calls, fetchFn };
}

describe('readDemoBalance on the EVM networks', () => {
  it('Arbitrum: Offchain Labs’ public endpoint only, ETH and Circle’s USDC at the table’s prices', async () => {
    // 0.0005 ETH ($4) and 3 USDC ($3.15).
    const { calls, fetchFn } = fake(5n * 10n ** 14n, { '0xaf88d065e77c8cC2239327C5EDb3A432268e5831': 3_000_000n });
    expect(await readDemoBalance({ chain: 'evm', chainId: 42161 }, ADDRESS, fetchFn)).toEqual({ kind: 'known', usdMicros: 7_150_000n });
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set(['https://arb1.arbitrum.io/rpc']));
    expect(calls.map((c) => c.to ?? c.method).sort()).toEqual(['0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'eth_getBalance']);
  });

  it('Base: unchanged, its own endpoint, ETH, USDC and EURC', async () => {
    const { calls, fetchFn } = fake(5n * 10n ** 14n, { '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913': 3_000_000n });
    expect(await readDemoBalance({ chain: 'evm', chainId: 8453 }, ADDRESS, fetchFn)).toEqual({ kind: 'known', usdMicros: 7_150_000n });
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set(['https://mainnet.base.org']));
    expect(calls).toHaveLength(3);
  });

  it('another chain: unknown, and nothing is read', async () => {
    const { calls, fetchFn } = fake(1n, {});
    for (const chainId of [1, 10, 42170, 421614]) expect(await readDemoBalance({ chain: 'evm', chainId }, ADDRESS, fetchFn)).toEqual({ kind: 'unknown' });
    expect(calls).toEqual([]);
  });
});
