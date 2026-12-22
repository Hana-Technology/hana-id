// Sonic mainnet (146) in the staff mainnet demo's table (limits.ts PREVIEW_MAINNET_DEMO_CHAINS): the engine runs on it
// only when the demo's window or the probe asks for it by name (`previewSource`'s `mainnetDemo`). To the engine it is
// Sonic testnet again (Sonic's family, measured on its two keyless providers on 2026-12-21): no `time` is sent and the
// simulated block must be exactly the base block's + 12 s; a call is charged its real use plus a tenth of the gas it
// left unused, so the fee is that charge at the price; the blocks' miner is the zero address; 2^24 gas a transaction,
// and a whole round under Sonic Labs' 40,000,000 a simulated call. A scripted Sonic node (fake-node.ts `sonicWorld`, as
// chain 146, with mainnet's 50 gwei base fee) lies about one thing at a time, and each lie fails closed. Nothing
// switches it on: the test-network paths, the probe-candidate path and every checked-in manifest still refuse 146
// (its Permit2 pin is re-derived by the Tech Lead). Nothing here touches a network.
import { describe, expect, it } from 'vitest';
import { KNOWN_EVM_MAINNETS, TEST_EVM_CHAINS } from '../../src/networks.ts';
import {
  LOWEST_PROVIDER_GAS_CAP,
  MAX_BLOCK_GAP,
  MAX_TX_GAS,
  PREVIEW_CANDIDATE_CHAINS,
  PREVIEW_CHAINS,
  PREVIEW_MAINNET_DEMO_CHAINS,
  PROVIDER_GAS_CAPS,
  SONIC_SIMULATED_BLOCK_SECONDS,
  chargedGas,
  isPreviewCandidateChain,
  isPreviewChain,
  isPreviewMainnetDemoChain,
  maxBlockGap,
  maxReaderGas,
  providerGasCap,
  roundFitsProviders,
} from '../../src/evm-preview/limits.ts';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '../../src/evm-preview/permit2-pins.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { type FakeEndpoint, SONIC_STEP, TO, USER, fakeEndpoint, seededRandom, sonicHeader, sonicWorld, transferLog, txOf, type World } from './fake-node.ts';

const SONIC = 146;
const GWEI = 1_000_000_000n;
/** Sonic mainnet's base fee (both providers' headers, 2026-12-21). */
const BASE_FEE = 50n * GWEI;
/** Sonic's USDC (core known-tokens.ts, a row awaiting the Tech Lead: not listed, so given here as the source's list). */
const SONIC_USDC = '0x29219dd400f2bf60e5a23d13be72b486d4038894';
const ZERO = `0x${'00'.repeat(20)}`;
const signal = () => new AbortController().signal;
const w = (n: bigint) => n.toString(16).padStart(64, '0');
const MALFORMED = { kind: 'unavailable', why: 'malformed' } as const;
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

const mainnetHeader = (n: bigint, salt = 'a') => ({ ...sonicHeader(n, salt), baseFee: BASE_FEE });
const mainnetHeaders = (latest = 1000n, salt = 'a', count = 20) => new Map(Array.from({ length: count }, (_, i) => [latest - BigInt(i), mainnetHeader(latest - BigInt(i), salt)]));
const mainnetWorld = (over: Partial<World> = {}): World => sonicWorld({ chainId: SONIC, headers: mainnetHeaders(over.latest ?? 1000n), ...over });
function pair(a: Partial<World> = {}, b: Partial<World> = a): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://rpc.sonic.example', mainnetWorld(a)), fakeEndpoint('https://sonic-rpc.other.example', mainnetWorld(b))];
}
const tx = (over: Parameters<typeof txOf>[0] = {}) => txOf({ chainId: BigInt(SONIC), maxFeePerGas: 60n * GWEI, maxPriorityFeePerGas: 0n, ...over });
const source = (eps: [FakeEndpoint, FakeEndpoint], tokens?: { evm: Record<number, Record<string, { kind: 'token'; symbol: string; decimals: number }>> }) =>
  previewSource({ chainId: SONIC, endpoints: eps, randomBytes: seededRandom(), mainnetDemo: true, ...(tokens ? { tokens: tokens as never } : {}) });
const run = (eps: [FakeEndpoint, FakeEndpoint], t = tx()): Promise<PreviewRun> => source(eps).run({ chainId: SONIC, from: USER, tx: t }, signal());

type Sim = { method: string; params: [{ blockStateCalls: { blockOverrides: Record<string, string>; calls: { gas: string }[] }[] }, string] };
const sims = (e: FakeEndpoint): Sim[] => e.bodies.map((b) => JSON.parse(b) as Sim).filter((b) => b.method === 'eth_simulateV1');

describe('Sonic mainnet in the mainnet demo’s table', () => {
  it('Sonic’s family, the simulation’s fixed 12 s, 2^24 gas a transaction, its own 3-block gap; a known mainnet, never a test network or a candidate', () => {
    expect(Object.keys(PREVIEW_MAINNET_DEMO_CHAINS)).toEqual(['146', '8453']);
    expect(PREVIEW_MAINNET_DEMO_CHAINS[SONIC]).toEqual({ blockSeconds: 12, maxTxGas: 16_777_216n, family: 'sonic' });
    expect(PREVIEW_MAINNET_DEMO_CHAINS[SONIC]!.blockSeconds).toBe(SONIC_SIMULATED_BLOCK_SECONDS);
    expect(Object.isFrozen(PREVIEW_MAINNET_DEMO_CHAINS[SONIC])).toBe(true);
    expect(MAX_TX_GAS[SONIC]).toBe(1n << 24n);
    // As Sonic testnet's profile.
    expect(PREVIEW_MAINNET_DEMO_CHAINS[SONIC]).toEqual(PREVIEW_CANDIDATE_CHAINS[14601]);
    // About 5 s of Sonic mainnet's real blocks (about 1.7 s each), not of the simulation's fixed 12 s: tighter than the shared 8.
    expect(maxBlockGap(SONIC)).toBe(3n);
    expect(maxBlockGap(SONIC)).toBeLessThan(MAX_BLOCK_GAP);
    expect(maxBlockGap(14601)).toBe(MAX_BLOCK_GAP);
    expect(isPreviewMainnetDemoChain(SONIC)).toBe(true);
    expect(Object.hasOwn(KNOWN_EVM_MAINNETS, SONIC)).toBe(true);
    expect(Object.hasOwn(TEST_EVM_CHAINS, SONIC)).toBe(false);
    // The two Sonic chains are the only ones of Sonic's family, each in its own table.
    const all = { ...PREVIEW_CHAINS, ...PREVIEW_CANDIDATE_CHAINS, ...PREVIEW_MAINNET_DEMO_CHAINS };
    expect(Object.entries(all).filter(([, p]) => p.family === 'sonic').map(([id]) => Number(id))).toEqual([SONIC, 14601]);
  });

  it('isPreviewChain(146) is still false: not a preview chain, not a candidate; the window’s source and the probe-candidate source refuse it before any call', () => {
    expect(isPreviewChain(SONIC)).toBe(false);
    expect(isPreviewCandidateChain(SONIC)).toBe(false);
    expect(Object.hasOwn(PREVIEW_CHAINS, SONIC)).toBe(false);
    expect(Object.hasOwn(PREVIEW_CANDIDATE_CHAINS, SONIC)).toBe(false);
    const eps = pair();
    expect(() => previewSource({ chainId: SONIC, endpoints: eps })).toThrow('chain not covered');
    expect(() => previewSource({ chainId: SONIC, endpoints: eps, mainnetDemo: false })).toThrow('chain not covered');
    expect(() => previewSource({ chainId: SONIC, endpoints: eps, probeCandidate: true })).toThrow('chain not covered');
    // A polluted Object.prototype can't ask for it either.
    const proto = Object.prototype as Record<string, unknown>;
    try {
      proto.mainnetDemo = true;
      expect(() => previewSource({ chainId: SONIC, endpoints: eps })).toThrow('chain not covered');
    } finally {
      delete proto.mainnetDemo;
    }
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
    expect(() => previewSource({ chainId: SONIC, endpoints: eps, mainnetDemo: true })).not.toThrow();
  });

  it('its Permit2 pin is set and re-derived by the Tech Lead (off the awaiting list); no manifest names 146, so nothing switches on', () => {
    expect(PERMIT2_CODE_HASHES[SONIC]).toBe('0x74b76c112eda0d9e10fa57d9d57f0fc726fab1819c778f10bc2253ed69b89a0c');
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(SONIC);
  });

  it('a round fits under Sonic Labs’ 40,000,000 a simulated call (PublicNode’s 50,000,000): 30,177,216 at most; a limit that would not is refused on 146', () => {
    expect(PROVIDER_GAS_CAPS[SONIC]).toBe(40_000_000n);
    expect(providerGasCap(SONIC)).toBe(40_000_000n);
    const p = PREVIEW_MAINNET_DEMO_CHAINS[SONIC]!;
    expect(roundFitsProviders(SONIC, p)).toBe(true);
    expect(p.maxTxGas + 2n * maxReaderGas('sonic')).toBe(30_177_216n);
    // The edge: a round of exactly 40,000,000 fits, one more doesn't, though it would under the shared 50,000,000.
    const edge = 40_000_000n - 2n * maxReaderGas('sonic');
    expect(roundFitsProviders(SONIC, { ...p, maxTxGas: edge })).toBe(true);
    expect(roundFitsProviders(SONIC, { ...p, maxTxGas: edge + 1n })).toBe(false);
    expect(edge + 1n + 2n * maxReaderGas('sonic')).toBeLessThanOrEqual(LOWEST_PROVIDER_GAS_CAP);
    expect(roundFitsProviders(8453, { ...p, maxTxGas: edge + 1n })).toBe(true);
  });
});

describe('a run on a scripted Sonic mainnet node, as 146', () => {
  it('is complete: the coin and the listed tokens read, the base block’s 50 gwei, no `time` sent, the block’s gas limit and the zero-address miner as sent', async () => {
    const eps = pair({ change: { native: -5n } });
    const r = await run(eps);
    if (r.kind !== 'ok') throw new Error(json(r));
    expect(r.baseBlock).toBe(1000n);
    // The coin, then Sonic's four listed tokens (wS, USDC, USDT, WETH; listed since the Tech Lead's check), unchanged.
    expect(r.deltas.map((d) => d.asset.kind)).toEqual(['native', 'erc20', 'erc20', 'erc20', 'erc20']);
    expect(r.deltas.filter((d) => d.asset.kind === 'erc20').every((d) => d.after === d.before)).toBe(true);
    for (const e of eps) {
      expect(sims(e).length).toBeGreaterThan(0);
      for (const s of sims(e)) {
        const o = s.params[0].blockStateCalls[0]!.blockOverrides;
        expect(o).not.toHaveProperty('time');
        expect(BigInt(o.number!)).toBe(1001n);
        expect(BigInt(o.gasLimit!)).toBe(5_000_000_000n);
        expect(BigInt(o.baseFeePerGas!)).toBe(BASE_FEE);
        expect(o.feeRecipient).toBe(ZERO);
        expect(s.params[1]).toBe('0x3e8');
      }
    }
  });

  it('a token named by the source’s list is read beside the coin', async () => {
    const tokens = { evm: { [SONIC]: { [SONIC_USDC]: { kind: 'token' as const, symbol: 'USDC', decimals: 6 } } } };
    const eps = pair({
      before: { native: 10n ** 18n, [SONIC_USDC]: 7_000_000n },
      change: { [SONIC_USDC]: -2_000_000n },
      user: { kind: 'ok', gasUsed: 50_000n, logs: [transferLog(SONIC_USDC, USER, TO, 2_000_000n)] },
    });
    const r = await source(eps, tokens).run({ chainId: SONIC, from: USER, tx: tx() }, signal());
    if (r.kind !== 'ok') throw new Error(json(r));
    const usdc = r.deltas.find((d) => d.asset.kind === 'erc20');
    expect(usdc && usdc.asset.kind === 'erc20' ? usdc.asset.token.toLowerCase() : null).toBe(SONIC_USDC);
    expect(usdc ? usdc.after - usdc.before : null).toBe(-2_000_000n);
  });

  it('the fee is the gas used × the price, the tenth of the unused gas in: 50,000 used of 200,000 is 65,000 charged', async () => {
    const r = await run(pair());
    if (r.kind !== 'ok') throw new Error(json(r));
    expect(r.gasUsed).toBe(65_000n);
    expect(r.gasUsed).toBe(chargedGas('sonic', 50_000n, 200_000n));
    expect(r.feePaidWei).toBe(65_000n * BASE_FEE);
    // The coin's change is that fee and nothing else.
    const coin = r.deltas.find((d) => d.asset.kind === 'native')!;
    expect(coin.before - coin.after).toBe(65_000n * BASE_FEE);
    // With a tip: the base fee plus the tip, on the same charge.
    const tipped = await run(pair(), tx({ maxPriorityFeePerGas: GWEI }));
    if (tipped.kind !== 'ok') throw new Error(json(tipped));
    expect(tipped.feePaidWei).toBe(65_000n * (BASE_FEE + GWEI));
    // Under a cap: the cap.
    const capped = await run(pair(), tx({ maxFeePerGas: BASE_FEE + 1n, maxPriorityFeePerGas: GWEI }));
    if (capped.kind !== 'ok') throw new Error(json(capped));
    expect(capped.feePaidWei).toBe(65_000n * (BASE_FEE + 1n));
  });

  it('one provider charging only the real use (no tenth of the unused gas) disagrees with the other: no result', async () => {
    const eps = pair();
    eps[1].tamper = (a) => {
      const calls = (a.result as { calls: { gasUsed: string }[] }[] | undefined)?.[0]?.calls;
      if (calls?.[1]) calls[1].gasUsed = `0x${(50_000n).toString(16)}`;
      return a;
    };
    expect(await run(eps)).toEqual({ kind: 'disagree' });
  });

  it('both providers dropping the tenth of the unused gas (agreeing on a fee too low): unavailable (malformed); at the floor, a plain call’s charge, complete', async () => {
    const limit = 1_000_000n;
    const floor = chargedGas('sonic', 21_000n, limit);
    expect(floor).toBe(118_900n);
    const setGas = (g: bigint) => (a: Record<string, unknown>) => {
      const calls = (a.result as { calls: { gasUsed: string }[] }[] | undefined)?.[0]?.calls;
      if (calls?.[1]) calls[1].gasUsed = `0x${g.toString(16)}`;
      return a;
    };
    for (const g of [50_000n, floor - 1n]) {
      const eps = pair();
      for (const e of eps) e.tamper = setGas(g);
      expect(await run(eps, tx({ gasLimit: limit })), String(g)).toEqual(MALFORMED);
    }
    // One provider alone so: malformed on its side, so no result either.
    const one = pair();
    one[1].tamper = setGas(50_000n);
    expect((await run(one, tx({ gasLimit: limit }))).kind).not.toBe('ok');
    // A call that really used only 21,000 is charged exactly the floor: complete.
    const plain = await run(pair({ user: { kind: 'ok', gasUsed: 21_000n, logs: [] } }), tx({ gasLimit: limit }));
    if (plain.kind !== 'ok') throw new Error(json(plain));
    expect(plain.gasUsed).toBe(floor);
    expect(plain.feePaidWei).toBe(floor * BASE_FEE);
  });

  it('a provider that would honour a `time` override changes nothing: none is sent', async () => {
    expect((await run(pair({}, { honoursTime: true }))).kind).toBe('ok');
  });

  // A provider that took the time from an override or its own clock: its simulated block lands at any other time.
  it.each([
    ['+ 1 s (Base mainnet’s step)', 1n],
    ['the base block’s own time', 0n],
    ['+ 6 s', 6n],
    ['+ 11 s', 11n],
    ['+ 13 s', 13n],
  ] as const)('a provider honouring `time`, its simulated block at %s: unavailable (malformed)', async (_name, step) => {
    const eps = pair();
    eps[1].tamper = (a) => {
      const b = (a.result as { timestamp: string }[] | undefined)?.[0];
      if (b) b.timestamp = `0x${(BigInt(b.timestamp) - SONIC_STEP + step).toString(16)}`;
      return a;
    };
    expect(await run(eps)).toEqual(MALFORMED);
    // TIMESTAMP inside the EVM alone, before or after the call.
    for (const side of [false, true]) {
      const inside = pair({}, { readingWords: (words, after) => void (after === side && (words[3] = w(BigInt(`0x${words[3]}`) - SONIC_STEP + step))) });
      expect(await run(inside)).toEqual(MALFORMED);
    }
  });

  it.each([
    ['the parent hash is not the base block’s', 1, () => 'cd'.repeat(32)],
    ['NUMBER is not N + 1', 2, (x: string) => w(BigInt(`0x${x}`) + 1n)],
    ['COINBASE is not the zero-address miner', 5, () => w(BigInt('0x4200000000000000000000000000000000000011'))],
    ['PREVRANDAO is not the randomness sent', 6, () => w(1n)],
    ['the block gas limit is not the one sent', 7, (x: string) => w(BigInt(`0x${x}`) - 1n)],
    ['BLOBBASEFEE reads 0', 8, () => w(0n)],
  ] as const)('%s, before or after the call: unavailable (malformed)', async (_name, i, lie) => {
    for (const side of [false, true]) {
      const eps = pair({}, { readingWords: (words, after) => void (after === side && (words[i] = lie(words[i] as string))) });
      expect(await run(eps)).toEqual(MALFORMED);
    }
  });

  it('over MAX_TX_GAS (2^24) is unavailable, the transaction’s doing, and nothing is sent; at it, complete, charged its use plus a tenth of the rest', async () => {
    const eps = pair();
    expect(await run(eps, tx({ gasLimit: 16_777_217n }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
    const at = await run(pair(), tx({ gasLimit: 16_777_216n }));
    if (at.kind !== 'ok') throw new Error(json(at));
    expect(at.gasUsed).toBe(50_000n + (16_777_216n - 50_000n) / 10n);
    expect(at.feePaidWei).toBe(at.gasUsed * BASE_FEE);
  });

  it('the chain id: a provider answering for Sonic testnet, a request or transaction for another chain, a source for another chain: no result', async () => {
    for (const side of [false, true]) {
      const eps = pair({}, { readingWords: (words, after) => void (after === side && (words[0] = w(14601n))) });
      expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'chain' });
    }
    const eps = pair();
    // The transaction signed for Sonic testnet, or for Base mainnet, on a 146 source.
    expect(await run(eps, txOf({ chainId: 14601n }))).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(await run(eps, txOf({ chainId: 8453n }))).toEqual({ kind: 'unavailable', why: 'chain' });
    // A request for another chain on a 146 source, and a 146 request on a Sonic testnet or Base mainnet source.
    expect(await source(eps).run({ chainId: 14601, from: USER, tx: txOf({ chainId: 14601n }) }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    const testnet = previewSource({ chainId: 14601, endpoints: eps, randomBytes: seededRandom(), probeCandidate: true, mainnetDemo: true });
    expect(await testnet.run({ chainId: SONIC, from: USER, tx: tx() }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    const base = previewSource({ chainId: 8453, endpoints: eps, randomBytes: seededRandom(), mainnetDemo: true });
    expect(await base.run({ chainId: SONIC, from: USER, tx: tx() }, signal())).toEqual({ kind: 'unavailable', why: 'chain' });
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
  });

  it('the two providers disagreeing on a balance: no result; on the base block: stale; latest blocks 3 apart run on the lower, 4 apart are stale (Sonic mainnet’s own gap), as are 9', async () => {
    expect(await run(pair({ change: { native: -5n } }, { change: { native: -6n } }))).toEqual({ kind: 'disagree' });
    expect(await run(pair({}, { headers: mainnetHeaders(1000n, 'f') }))).toEqual({ kind: 'unavailable', why: 'stale' });
    const ok = await run(pair({ headers: mainnetHeaders(1003n, 'a', 30) }, { latest: 1003n, headers: mainnetHeaders(1003n, 'a', 30) }));
    if (ok.kind !== 'ok') throw new Error(json(ok));
    expect(ok.baseBlock).toBe(1000n);
    for (const ahead of [1004n, 1008n, 1009n]) expect(await run(pair({ headers: mainnetHeaders(ahead, 'a', 30) }, { latest: ahead, headers: mainnetHeaders(ahead, 'a', 30) })), String(ahead)).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('out of gas is still found: a call that used all its gas is charged all of it; one that reverted earlier is a revert', async () => {
    expect(await run(pair({ user: { kind: 'revert', gasUsed: 200_000n, returnData: '0x', message: 'execution reverted' } }))).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    expect(await run(pair({ user: { kind: 'revert', gasUsed: 50_000n, returnData: '0x', message: 'execution reverted' } }))).toMatchObject({ kind: 'reverted', why: 'revert' });
  });
});
