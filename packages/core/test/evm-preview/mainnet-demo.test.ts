// The staff mainnet demo's table (limits.ts PREVIEW_MAINNET_DEMO_CHAINS): Base mainnet (8453; Sonic mainnet, 146, has
// its own file, sonic-mainnet.test.ts), which the engine runs on
// only when the demo's window or the probe asks for it by name (`previewSource`'s `mainnetDemo`). To the engine it is
// Base Sepolia again (Ethereum's family, the `time` override honoured, 2^24 gas a transaction; a simulated block 1 s on, since blocks come about 0.2 s apart; a 25-block gap), so a
// scripted Base node (fake-node.ts `world`, as chain 8453, with Base mainnet's 40,000,000 block gas limit) runs the
// same checks, each failing closed when one thing is a lie. And the test-network paths still refuse it: PREVIEW_CHAINS,
// `isPreviewChain`, the window's `previewWanted` and a source made without `mainnetDemo`. Nothing here touches a network.
import { describe, expect, it } from 'vitest';
import { KNOWN_EVM_MAINNETS, TEST_EVM_CHAINS } from '../../src/networks.ts';
import {
  LOWEST_PROVIDER_GAS_CAP,
  MAX_TX_GAS,
  PREVIEW_CANDIDATE_CHAINS,
  PREVIEW_CHAINS,
  PREVIEW_MAINNET_DEMO_CHAINS,
  PROVIDER_GAS_CAPS,
  isPreviewCandidateChain,
  isPreviewChain,
  isPreviewMainnetDemoChain,
  MAX_BLOCK_GAP,
  MAX_BLOCK_GAPS,
  maxBlockGap,
  blockGapFrom,
  maxReaderGas,
  roundFitsProviders,
} from '../../src/evm-preview/limits.ts';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '../../src/evm-preview/permit2-pins.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { type FakeEndpoint, TO, USER, fakeEndpoint, header, seededRandom, transferLog, txOf, world, type World } from './fake-node.ts';

const BASE = 8453;
const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const BASE_EURC = '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42';
const BASE_USDT = '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2';
/** Base mainnet's block gas limit (measured 2026-12-21 on both providers). */
const BASE_BLOCK_GAS = 40_000_000n;
const signal = () => new AbortController().signal;
const w = (n: bigint) => n.toString(16).padStart(64, '0');
const MALFORMED = { kind: 'unavailable', why: 'malformed' } as const;

const baseHeader = (n: bigint, salt = 'a') => ({ ...header(n, salt), gasLimit: BASE_BLOCK_GAS });
const baseHeaders = (latest = 1000n, salt = 'a') => new Map(Array.from({ length: 20 }, (_, i) => [latest - BigInt(i), baseHeader(latest - BigInt(i), salt)]));
const baseWorld = (over: Partial<World> = {}): World => world({ chainId: BASE, headers: baseHeaders(over.latest ?? 1000n), before: { native: 10n ** 18n, [BASE_USDC]: 50_000_000n, [BASE_EURC]: 0n }, ...over });
function pair(a: Partial<World> = {}, b: Partial<World> = a): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://mainnet.base.example', baseWorld(a)), fakeEndpoint('https://base-rpc.other.example', baseWorld(b))];
}
const tx = (over: Parameters<typeof txOf>[0] = {}) => txOf({ chainId: BigInt(BASE), ...over });
const source = (eps: [FakeEndpoint, FakeEndpoint]) => previewSource({ chainId: BASE, endpoints: eps, randomBytes: seededRandom(), mainnetDemo: true });
const run = (eps: [FakeEndpoint, FakeEndpoint], t = tx()): Promise<PreviewRun> => source(eps).run({ chainId: BASE, from: USER, tx: t }, signal());

type Sim = { method: string; params: [{ blockStateCalls: { blockOverrides: Record<string, string>; calls: { gas: string }[] }[] }, string] };
const sims = (e: FakeEndpoint): Sim[] => e.bodies.map((b) => JSON.parse(b) as Sim).filter((b) => b.method === 'eth_simulateV1');

describe('the mainnet demo’s table', () => {
  it('Base and Sonic mainnet; Base: Ethereum’s family, a simulated block 1 s on, 2^24 gas a transaction, a 25-block gap; each a known mainnet, never a test network', () => {
    expect(Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)).toEqual(['146', '8453']);
    expect(PREVIEW_MAINNET_DEMO_CHAINS[BASE]).toEqual({ blockSeconds: 1, maxTxGas: 16_777_216n, family: 'ethereum' });
    expect(MAX_TX_GAS[BASE]).toBe(1n << 24n);
    expect(Object.isFrozen(PREVIEW_MAINNET_DEMO_CHAINS)).toBe(true);
    expect(Object.isFrozen(PREVIEW_MAINNET_DEMO_CHAINS[BASE])).toBe(true);
    // As Base Sepolia's profile, the chain id apart.
    // As Base Sepolia's profile but for the simulated block's time (Base Sepolia's +2 s is unchanged, being live).
    expect({ ...PREVIEW_MAINNET_DEMO_CHAINS[BASE], blockSeconds: 2 }).toEqual(PREVIEW_CHAINS[84532]);
    // The gap: 25 blocks on Base mainnet (about 5 s at 0.2 s a block), 3 on Sonic mainnet (about 5 s at about 1.7 s a
    // block), the shared 8 everywhere else.
    expect(MAX_BLOCK_GAPS).toEqual({ [BASE]: 25n, 146: 3n });
    expect(Object.isFrozen(MAX_BLOCK_GAPS)).toBe(true);
    expect(maxBlockGap(BASE)).toBe(25n);
    for (const id of [84532, 11155111, 11155420, 421614, 14601, 42161, 1]) expect(maxBlockGap(id), String(id)).toBe(MAX_BLOCK_GAP);
    // A bad entry can never switch the stale check off: only a positive bigint counts.
    for (const bad of [undefined, null, 0n, -1n, 25, '25', Number.NaN]) expect(blockGapFrom({ 7: bad }, 7), String(bad)).toBe(MAX_BLOCK_GAP);
    expect(blockGapFrom({ 7: 3n }, 7)).toBe(3n);
    expect(MAX_BLOCK_GAP).toBe(8n);
    for (const id of Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)) {
      expect(Object.hasOwn(KNOWN_EVM_MAINNETS, id), id).toBe(true);
      expect(Object.hasOwn(TEST_EVM_CHAINS, id), id).toBe(false);
      expect(Object.hasOwn(PREVIEW_CHAINS, id), id).toBe(false);
      expect(Object.hasOwn(PREVIEW_CANDIDATE_CHAINS, id), id).toBe(false);
    }
    expect(isPreviewMainnetDemoChain(BASE)).toBe(true);
    expect(isPreviewMainnetDemoChain(146)).toBe(true);
    // No test network is here, nor any other mainnet.
    for (const id of [84532, 11155111, 14601, 1, 10, 42161]) expect(isPreviewMainnetDemoChain(id), String(id)).toBe(false);
    // `__proto__` and friends are not chains.
    for (const k of ['__proto__', 'constructor', 'toString']) expect(isPreviewMainnetDemoChain(k as unknown as number)).toBe(false);
  });

  it('the test networks’ lists stay test networks only: neither Base nor Sonic mainnet is a preview chain or a candidate', () => {
    for (const id of [BASE, 146]) {
      expect(isPreviewChain(id), String(id)).toBe(false);
      expect(isPreviewCandidateChain(id), String(id)).toBe(false);
    }
    for (const id of [...Object.keys(PREVIEW_CHAINS), ...Object.keys(PREVIEW_CANDIDATE_CHAINS)]) expect(Object.hasOwn(KNOWN_EVM_MAINNETS, id), id).toBe(false);
  });

  it('a round fits: the engine’s 50,000,000 lowest cap (no lower one measured on Base mainnet), and the block’s 40,000,000', () => {
    const p = PREVIEW_MAINNET_DEMO_CHAINS[BASE]!;
    expect(Object.hasOwn(PROVIDER_GAS_CAPS, BASE)).toBe(false);
    expect(roundFitsProviders(BASE, p)).toBe(true);
    const round = p.maxTxGas + 2n * maxReaderGas('ethereum');
    expect(round).toBeLessThanOrEqual(LOWEST_PROVIDER_GAS_CAP);
    expect(round).toBeLessThanOrEqual(BASE_BLOCK_GAS);
  });

  it('both Permit2 pins (Base and Sonic mainnet) are set, lowercase keccak-256, and re-derived by the Tech Lead (off the awaiting list)', () => {
    for (const id of [BASE, 146]) {
      expect(PERMIT2_CODE_HASHES[id], String(id)).toMatch(/^0x[0-9a-f]{64}$/u);
      expect(PERMIT2_PINS_AWAITING_TECH_LEAD, String(id)).not.toContain(id);
    }
    expect(PERMIT2_CODE_HASHES[BASE]).toBe('0xa67739abc3ede9dbdc0491636c67d6a14ac07fab9030c3f509b1eb7b11dff8ed');
    expect(PERMIT2_CODE_HASHES[146]).toBe('0x74b76c112eda0d9e10fa57d9d57f0fc726fab1819c778f10bc2253ed69b89a0c');
  });
});

describe('only the mainnet demo’s caller gets a mainnet source', () => {
  it('without `mainnetDemo` (the window today, any other caller), and as a probe candidate, Base and Sonic mainnet are refused when the source is made, before any call', () => {
    const eps = pair();
    for (const id of [BASE, 146]) {
      expect(() => previewSource({ chainId: id, endpoints: eps }), String(id)).toThrow('chain not covered');
      expect(() => previewSource({ chainId: id, endpoints: eps, mainnetDemo: false }), String(id)).toThrow('chain not covered');
      expect(() => previewSource({ chainId: id, endpoints: eps, probeCandidate: true }), String(id)).toThrow('chain not covered');
    }
    // Any other mainnet, even asked for by name.
    for (const id of Object.keys(KNOWN_EVM_MAINNETS).map(Number).filter((id) => id !== BASE && id !== 146)) expect(() => previewSource({ chainId: id, endpoints: eps, mainnetDemo: true, probeCandidate: true }), String(id)).toThrow('chain not covered');
    // A candidate isn't reached through `mainnetDemo`.
    expect(() => previewSource({ chainId: 11155420, endpoints: eps, mainnetDemo: true })).toThrow('chain not covered');
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
    expect(() => previewSource({ chainId: BASE, endpoints: eps, mainnetDemo: true })).not.toThrow();
    expect(() => previewSource({ chainId: 146, endpoints: eps, mainnetDemo: true })).not.toThrow();
  });

  it('`mainnetDemo` and `probeCandidate` count only as the options’ own fields: a polluted Object.prototype makes no source', () => {
    const eps = pair();
    const proto = Object.prototype as Record<string, unknown>;
    try {
      proto.mainnetDemo = true;
      proto.probeCandidate = true;
      expect(() => previewSource({ chainId: BASE, endpoints: eps })).toThrow('chain not covered');
      expect(() => previewSource({ chainId: 11155420, endpoints: eps })).toThrow('chain not covered');
      expect(() => previewSource(Object.create({ mainnetDemo: true }, { chainId: { value: BASE, enumerable: true }, endpoints: { value: eps, enumerable: true } }))).toThrow('chain not covered');
    } finally {
      delete proto.mainnetDemo;
      delete proto.probeCandidate;
    }
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
  });

  it('a source answers only for its own chain: a Base Sepolia source gets no Base mainnet run, and the reverse', async () => {
    const eps = pair();
    const testnet = previewSource({ chainId: 84532, endpoints: eps, randomBytes: seededRandom(), mainnetDemo: true });
    expect(await testnet.run({ chainId: BASE, from: USER, tx: tx() }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await source(eps).run({ chainId: 84532, from: USER, tx: txOf({ chainId: 84532n }) }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    // The transaction's own chain id must match too.
    expect(await source(eps).run({ chainId: BASE, from: USER, tx: txOf({ chainId: 84532n }) }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
  });
});

describe('a run on a scripted Base mainnet node', () => {
  it('is complete: the coin and the listed tokens read, the fee gas × price, the base block plus 1 s, the block’s gas limit as sent', async () => {
    const swap: Partial<World> = {
      change: { native: -5n, [BASE_USDC]: -25_000_000n },
      user: { kind: 'ok', gasUsed: 120_000n, logs: [transferLog(BASE_USDC, USER, TO, 25_000_000n)] },
    };
    const eps = pair(swap);
    const r = await run(eps);
    if (r.kind !== 'ok') throw new Error(JSON.stringify(r));
    expect(r.baseBlock).toBe(1000n);
    expect(r.gasUsed).toBe(120_000n);
    // EIP-1559 at the base fee (1,000,000) plus the tip, under the cap: gas used × the price, no unused-gas charge.
    const t = tx();
    const price = 1_000_000n + t.maxPriorityFeePerGas < t.maxFeePerGas ? 1_000_000n + t.maxPriorityFeePerGas : t.maxFeePerGas;
    expect(r.feePaidWei).toBe(120_000n * price);
    const by = Object.fromEntries(r.deltas.map((d) => [d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase(), d.after - d.before]));
    // Every token listed on Base is read: USDC, EURC and (listed since the Tech Lead's check) USDT.
    expect(by).toEqual({ native: -5n - 120_000n * price, [BASE_USDC]: -25_000_000n, [BASE_EURC]: 0n, [BASE_USDT]: 0n });
    for (const e of eps) {
      const [first] = sims(e);
      const o = first!.params[0].blockStateCalls[0]!.blockOverrides;
      // Ethereum's family: the time override is sent (Base honours it), as the base block's + 1.
      expect(BigInt(o.time!)).toBe(baseHeader(1000n).timestamp + 1n);
      expect(BigInt(o.number!)).toBe(1001n);
      expect(BigInt(o.gasLimit!)).toBe(BASE_BLOCK_GAS);
      expect(first!.params[1]).toBe('0x3e8');
    }
  });

  it('at MAX_TX_GAS runs; one gas over is the transaction’s doing, and nothing is sent', async () => {
    const at = await run(pair(), tx({ gasLimit: 16_777_216n }));
    expect(at.kind).toBe('ok');
    const eps = pair();
    expect(await run(eps, tx({ gasLimit: 16_777_217n }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
  });

  it('a block whose gas limit leaves no room for both reads beside the call: the transaction’s doing, and no round is sent', async () => {
    const small = new Map([...baseHeaders()].map(([n, h]) => [n, { ...h, gasLimit: 16_777_216n + 2n * maxReaderGas('ethereum') - 1n }]));
    const eps = pair({ headers: small });
    expect(await run(eps, tx({ gasLimit: 16_777_216n }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(eps.flatMap(sims)).toEqual([]);
  });

  it.each([
    ['the parent hash is not the base block’s', 1, () => 'cd'.repeat(32)],
    ['NUMBER is not N + 1', 2, (x: string) => w(BigInt(`0x${x}`) + 1n)],
    ['TIMESTAMP is not the base block’s + 1', 3, (x: string) => w(BigInt(`0x${x}`) + 1n)],
    ['COINBASE is not the base block’s miner', 5, () => w(1n)],
    ['PREVRANDAO is not the randomness sent', 6, () => w(1n)],
    ['the block gas limit is not the one sent', 7, (x: string) => w(BigInt(`0x${x}`) - 1n)],
  ] as const)('%s, before or after the call: unavailable (malformed)', async (_name, i, lie) => {
    for (const side of [false, true]) {
      const eps = pair({}, { readingWords: (words, after) => void (after === side && (words[i] = lie(words[i] as string))) });
      expect(await run(eps)).toEqual(MALFORMED);
    }
  });

  it('a provider that ignores the time override (a simulated block at another time): unavailable (malformed)', async () => {
    const eps = pair();
    eps[1].tamper = (a) => {
      const b = (a.result as { timestamp: string }[] | undefined)?.[0];
      if (b) b.timestamp = `0x${(BigInt(b.timestamp) + 10n).toString(16)}`;
      return a;
    };
    expect(await run(eps)).toEqual(MALFORMED);
  });

  it('the two providers disagreeing on a balance: no result', async () => {
    expect(await run(pair({ change: { native: -5n } }, { change: { native: -6n } }))).toEqual({ kind: 'disagree' });
  });

  it('latest blocks up to 25 apart run on the lower; 26 apart: stale; a different block N (another chain view): stale', async () => {
    const wide = (latest: bigint) => new Map(Array.from({ length: 40 }, (_, i) => [latest - BigInt(i), baseHeader(latest - BigInt(i))]));
    const ok = await run(pair({ headers: wide(1025n) }, { latest: 1025n, headers: wide(1025n) }));
    expect(ok.kind).toBe('ok');
    if (ok.kind === 'ok') expect(ok.baseBlock).toBe(1000n);
    expect(await run(pair({ headers: wide(1026n) }, { latest: 1026n, headers: wide(1026n) }))).toEqual({ kind: 'unavailable', why: 'stale' });
    // Base Sepolia keeps the shared 8: 9 apart is stale there.
    const sepolia = (latest: bigint) => new Map(Array.from({ length: 20 }, (_, i) => [latest - BigInt(i), header(latest - BigInt(i))]));
    const eps: [FakeEndpoint, FakeEndpoint] = [fakeEndpoint('https://a.example', world({ headers: sepolia(1009n) })), fakeEndpoint('https://b.example', world({ latest: 1009n, headers: sepolia(1009n) }))];
    expect(await previewSource({ chainId: 84532, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: 84532, from: USER, tx: txOf() }, signal())).toEqual({ kind: 'unavailable', why: 'stale' });
    expect(await run(pair({}, { headers: baseHeaders(1000n, 'c') }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('a provider answering for another chain (its reading’s chain id): unavailable (chain)', async () => {
    for (const side of [false, true]) {
      const eps = pair({}, { readingWords: (words, after) => void (after === side && (words[0] = w(84532n))) });
      expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'chain' });
    }
  });
});
