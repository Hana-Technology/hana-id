// The mainnet demo's balance line on Sonic mainnet (146), auth/demo-balance.ts: read from the two pinned providers
// (Sonic Labs and PublicNode) at one block, and a number only when both agree on all five assets. Anything else is
// unknown. Nothing reads Sonic yet: the popup reads a balance only on a network the demo signs on, and 146 isn't one.
import { MAINNET_DEMO_BALANCE_ENDPOINTS, MAINNET_DEMO_BALANCE_ORIGINS, MAINNET_DEMO_EVM_CHAINS, MAINNET_DEMO_SONIC_BALANCE_PAIR } from '@hana-id/core/demo-config';
import { MAINNET_DEMO, type DemoDecoded, demoNetworkOf, fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import { describe, expect, it } from 'vitest';
import { DEMO_BALANCE_SONIC_MAX_BLOCK_GAP, DEMO_BALANCE_SONIC_MAX_BYTES, readDemoBalance } from '../../src/auth/demo-balance.ts';

const SONIC = { chain: 'evm', chainId: 146 } as const;
const ADDRESS = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const WORD = ADDRESS.slice(2).toLowerCase().padStart(64, '0');
const [LABS, PUBLICNODE] = ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'];
const WS = '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38';
const USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
const USDT = '0x6047828dc181963ba44974801FF68e538dA5eaF9';
const WETH = '0x50c42dEAcD8Fc9773493ED674b675bE577f2634b';

/**
 * At the fixed table (the bands' ceilings: S $0.15, USDC and USDT $1.05, ETH $8,000): 10 S $1.50, 2 wS $0.30,
 * 3 USDC $3.15, 1 USDT $1.05, 0.0005 WETH $4.00. $10.00 in all.
 */
const HOLDINGS = {
  native: 10n * 10n ** 18n,
  [WS]: 2n * 10n ** 18n,
  [USDC]: 3_000_000n,
  [USDT]: 1_000_000n,
  [WETH]: 5n * 10n ** 14n,
} as Record<string, bigint>;
const TOTAL = 10_000_000n;

const hex = (n: bigint) => `0x${n.toString(16)}`;
const word = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
const answer = (result: unknown, id = 1) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 });

type Provider = {
  head?: bigint;
  chainId?: string;
  holdings?: Record<string, bigint>;
  /** Replace one method's answer (by method, or by token address for `eth_call`). */
  override?: Record<string, () => Response | Promise<Response>>;
};
type Call = {
  url: string;
  init: RequestInit;
  body: { jsonrpc: string; id: number; method: string; params: unknown[] };
};

/** Two providers that answer from their tables, and every request as it was sent. */
function fake(providers: Record<string, Provider> = {}) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(init.body as string) as Call['body'];
    calls.push({ url, init, body });
    const p: Provider = providers[url] ?? {};
    const holdings = p.holdings ?? HOLDINGS;
    const to = body.method === 'eth_call' ? (body.params[0] as { to: string }).to : undefined;
    const special = p.override?.[to ?? body.method];
    if (special) return special();
    switch (body.method) {
      case 'eth_chainId':
        return answer(p.chainId ?? '0x92');
      case 'eth_blockNumber':
        return answer(hex(p.head ?? 1000n));
      case 'eth_getBalance':
        return answer(hex(holdings.native ?? 0n));
      case 'eth_call':
        return answer(word(holdings[to as string] ?? 0n));
      default:
        return new Response('no', { status: 400 });
    }
  };
  return { calls, fetchFn };
}

const read = (fetchFn: ReturnType<typeof fake>['fetchFn'], timeoutMs?: number) => readDemoBalance(SONIC, ADDRESS, fetchFn, fixedMainnetDemoPrices(), timeoutMs);

describe('readDemoBalance on Sonic mainnet: two providers at one block', () => {
  it('both agree: the USD sum over S, wS, USDC, USDT and WETH', async () => {
    const { calls, fetchFn } = fake();
    expect(await read(fetchFn)).toEqual({ kind: 'known', usdMicros: TOTAL });
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set([LABS, PUBLICNODE]));
    for (const url of [LABS, PUBLICNODE]) {
      const mine = calls.filter((c) => c.url === url);
      expect(mine.map((c) => c.body.method).sort()).toEqual(['eth_blockNumber', 'eth_call', 'eth_call', 'eth_call', 'eth_call', 'eth_chainId', 'eth_getBalance']);
      expect(
        mine
          .filter((c) => c.body.method === 'eth_call')
          .map((c) => (c.body.params[0] as { to: string }).to)
          .sort(),
      ).toEqual([WS, USDC, USDT, WETH].sort());
    }
  });

  it('both are read at the lower of their latest blocks, never "latest"', async () => {
    const { calls, fetchFn } = fake({
      [LABS]: { head: 5000n },
      [PUBLICNODE]: { head: 4990n },
    });
    expect(await read(fetchFn)).toEqual({ kind: 'known', usdMicros: TOTAL });
    const reads = calls.filter((c) => c.body.method === 'eth_getBalance' || c.body.method === 'eth_call');
    expect(reads).toHaveLength(10);
    for (const c of reads) expect(c.body.params[1]).toBe(hex(4990n));
  });

  it('nothing but the address goes out: the exact requests, no credentials, no referrer', async () => {
    const { calls, fetchFn } = fake({
      [LABS]: { head: 0x3e8n },
      [PUBLICNODE]: { head: 0x3e9n },
    });
    await read(fetchFn);
    const expected = new Set([
      '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
      '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}',
      `{"jsonrpc":"2.0","id":1,"method":"eth_getBalance","params":["${ADDRESS}","0x3e8"]}`,
      ...[WS, USDC, USDT, WETH].map((to) => `{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"${to}","data":"0x70a08231${WORD}"},"0x3e8"]}`),
    ]);
    expect(new Set(calls.map((c) => c.init.body))).toEqual(expected);
    for (const { url, init } of calls) {
      expect([LABS, PUBLICNODE]).toContain(url);
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ 'content-type': 'application/json' });
      expect(init.credentials).toBe('omit');
      expect(init.referrerPolicy).toBe('no-referrer');
      expect(init.redirect).toBe('error');
    }
  });

  it('they differ on any one asset: unknown', async () => {
    for (const key of Object.keys(HOLDINGS)) {
      const { fetchFn } = fake({
        [PUBLICNODE]: { holdings: { ...HOLDINGS, [key]: HOLDINGS[key]! + 1n } },
      });
      expect(await read(fetchFn), key).toEqual({ kind: 'unknown' });
    }
  });

  it('one fails: an HTTP error, a JSON-RPC error, a redirect refused, or another id: unknown', async () => {
    const failures: (() => Response | Promise<Response>)[] = [
      () => new Response('down', { status: 503 }),
      () =>
        new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32000, message: 'missing trie node' },
          }),
          { status: 200 },
        ),
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => answer(word(1n), 2),
      () => new Response('not json', { status: 200 }),
    ];
    for (const [i, fail] of failures.entries()) {
      for (const method of ['eth_chainId', 'eth_blockNumber', 'eth_getBalance', USDT]) {
        const { fetchFn } = fake({ [LABS]: { override: { [method]: fail } } });
        expect(await read(fetchFn), `${i} ${method}`).toEqual({
          kind: 'unknown',
        });
      }
    }
  });

  it('one times out: unknown, at the limit', async () => {
    const { fetchFn } = fake({
      [PUBLICNODE]: {
        override: { [WETH]: () => new Promise<Response>(() => undefined) },
      },
    });
    const started = Date.now();
    expect(await read(fetchFn, 50)).toEqual({ kind: 'unknown' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('a malformed quantity or word, even from both providers alike: unknown', async () => {
    const bad: Record<string, unknown[]> = {
      eth_blockNumber: ['0x', '1000', '0xZZ', 1000, null, `0x${'f'.repeat(65)}`],
      eth_chainId: ['0x', '146', 146],
      eth_getBalance: ['0x', '-0x1', '0x1.5', '', `0x${'1'.repeat(65)}`],
      [USDC]: ['0x', '0x1', word(1n).slice(0, -2), `${word(1n)}00`, '0x' + 'g'.repeat(64)],
    };
    for (const [method, results] of Object.entries(bad)) {
      for (const result of results) {
        const both = { override: { [method]: () => answer(result) } };
        const { fetchFn } = fake({ [LABS]: both, [PUBLICNODE]: both });
        expect(await read(fetchFn), `${method} ${String(result)}`).toEqual({
          kind: 'unknown',
        });
      }
    }
  });

  it('a block gap past the limit: unknown, and no balance is read', async () => {
    const { calls, fetchFn } = fake({
      [LABS]: { head: 1000n + DEMO_BALANCE_SONIC_MAX_BLOCK_GAP + 1n },
      [PUBLICNODE]: { head: 1000n },
    });
    expect(await read(fetchFn)).toEqual({ kind: 'unknown' });
    expect(calls.filter((c) => c.body.method === 'eth_getBalance' || c.body.method === 'eth_call')).toEqual([]);
    // At the limit it still reads, at the lower block.
    const atLimit = fake({
      [LABS]: { head: 1000n },
      [PUBLICNODE]: { head: 1000n + DEMO_BALANCE_SONIC_MAX_BLOCK_GAP },
    });
    expect(await read(atLimit.fetchFn)).toEqual({
      kind: 'known',
      usdMicros: TOTAL,
    });
  });

  it('either provider on another chain: unknown', async () => {
    for (const url of [LABS, PUBLICNODE]) {
      const { fetchFn } = fake({ [url]: { chainId: '0xfa' } });
      expect(await read(fetchFn), url).toEqual({ kind: 'unknown' });
    }
  });

  /** The right value in a JSON-RPC answer padded to exactly `bytes` long. */
  const padded = (result: string, bytes: number) => {
    const bare = JSON.stringify({ jsonrpc: '2.0', id: 1, result, pad: '' });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result, pad: 'x'.repeat(bytes - bare.length) }), { status: 200 });
  };

  it('an answer past the 4 KiB cap is unknown, even with the right value from both; one at the cap is read', async () => {
    // The cap is pinned here, not read from the constant: a looser one fails this test.
    const CAP = 4 * 1024;
    expect(DEMO_BALANCE_SONIC_MAX_BYTES).toBe(CAP);
    const native = hex(HOLDINGS.native!);
    const over = { override: { eth_getBalance: () => padded(native, CAP + 1) } };
    expect(await read(fake({ [LABS]: over, [PUBLICNODE]: over }).fetchFn)).toEqual({ kind: 'unknown' });
    const under = { override: { eth_getBalance: () => padded(native, CAP) } };
    expect(await read(fake({ [LABS]: under, [PUBLICNODE]: under }).fetchFn)).toEqual({ kind: 'known', usdMicros: TOTAL });
  });

  it('the right value in a wrong envelope from one provider: unknown (another id, another version, an error beside it)', async () => {
    const value = word(HOLDINGS[USDT]!);
    const envelopes = [
      { jsonrpc: '2.0', id: 2, result: value },
      { jsonrpc: '1.0', id: 1, result: value },
      { jsonrpc: '2.0', id: 1, result: value, error: { code: -32000, message: 'odd' } },
    ];
    for (const e of envelopes) {
      for (const url of [LABS, PUBLICNODE]) {
        const { fetchFn } = fake({ [url]: { override: { [USDT]: () => new Response(JSON.stringify(e), { status: 200 }) } } });
        expect(await read(fetchFn), `${url} ${JSON.stringify(e)}`).toEqual({ kind: 'unknown' });
      }
    }
    // The same value in the right envelope is read.
    const { fetchFn } = fake({ [LABS]: { override: { [USDT]: () => answer(value) } } });
    expect(await read(fetchFn)).toEqual({ kind: 'known', usdMicros: TOTAL });
  });

  it('an address that is not one: unknown, and nothing is read', async () => {
    const { calls, fetchFn } = fake();
    expect(await readDemoBalance(SONIC, 'GABC', fetchFn)).toEqual({
      kind: 'unknown',
    });
    expect(calls).toEqual([]);
  });
});

describe('Sonic’s pair in the demo config', () => {
  it('names Sonic Labs and PublicNode for 146, and never dRPC; Base and Arbitrum keep one endpoint each', () => {
    expect(MAINNET_DEMO_SONIC_BALANCE_PAIR).toEqual([LABS, PUBLICNODE]);
    expect(MAINNET_DEMO_BALANCE_ENDPOINTS.evm).toEqual({
      8453: 'https://mainnet.base.org',
      42161: 'https://arb1.arbitrum.io/rpc',
      146: [LABS, PUBLICNODE],
    });
    expect(MAINNET_DEMO_BALANCE_ORIGINS).toEqual([LABS, PUBLICNODE, 'https://mainnet.base.org', 'https://arb1.arbitrum.io', 'https://horizon.stellar.org']);
    expect(MAINNET_DEMO_BALANCE_ORIGINS.join(' ')).not.toContain('drpc');
  });

  it('switches nothing on: 146 is not a demo network, so the popup never reads its balance', () => {
    expect(MAINNET_DEMO_EVM_CHAINS).not.toContain(146);
    expect(Object.hasOwn(MAINNET_DEMO.evm, 146)).toBe(false);
    expect(demoNetworkOf({ kind: 'evm_tx', chainId: 146 } as unknown as DemoDecoded)).toBeNull();
  });
});
