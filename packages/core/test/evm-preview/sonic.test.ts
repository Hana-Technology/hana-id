// Sonic testnet (14601), a candidate chain (probe only): inside the EVM it reads as Ethereum does (the same reader and
// checks), with Sonic's own rules (limits.ts `ChainFamily` 'sonic'): a simulation ignores the `time` override and its
// block is always the base block's time + 12, so no `time` is sent and exactly + 12 is required; a call is charged its
// real use plus a tenth of the gas it left unused, so a run's fee is that charge at the price; the blocks' miner is
// the zero address; one provider gives simulated calls a pool of 31,000,000 a request (on the gas charged), at most
// 31,000,000 a call. Each check fails closed: a scripted Sonic
// node (fake-node.ts `sonicWorld`) lies about one thing at a time. What these can't show (Sonic's real semantics:
// anvil honours `time` and has no unused-gas charge, so no local lane can act as Sonic) rests on the probe's recorded
// real answers. Nothing here touches a network.
import { describe, expect, it } from 'vitest';
import { KNOWN_EVM_MAINNETS, TEST_EVM_CHAINS } from '../../src/networks.ts';
import {
  LOWEST_PROVIDER_GAS_CAP,
  MAX_TX_GAS,
  PREVIEW_CANDIDATE_CHAINS,
  PREVIEW_CHAINS,
  PROVIDER_GAS_CAPS,
  SONIC_SIMULATED_BLOCK_SECONDS,
  SONIC_UNUSED_GAS_DIVISOR,
  chargedGas,
  isPreviewCandidateChain,
  isPreviewChain,
  maxReaderGas,
  previewChain,
  providerGasCap,
  readerGasOn,
  roundFitsProviders,
} from '../../src/evm-preview/limits.ts';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '../../src/evm-preview/permit2-pins.ts';
import { READER_CODE, parseReading, readerCode } from '../../src/evm-preview/reader.ts';
import { type RoundPlan, roundBody, simulatedBlock } from '../../src/evm-preview/request.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { type FakeEndpoint, LISTED_USDC, SONIC_CHAIN, SONIC_STEP, TO, USER, fakeEndpoint, header, seededRandom, sonicHeader, sonicWorld, txOf, type World } from './fake-node.ts';

const signal = () => new AbortController().signal;
const w = (n: bigint) => n.toString(16).padStart(64, '0');
const ZERO = `0x${'00'.repeat(20)}`;
const GWEI = 1_000_000_000n;
const tx = (over: Parameters<typeof txOf>[0] = {}) => txOf({ chainId: BigInt(SONIC_CHAIN), maxFeePerGas: 3n * GWEI, maxPriorityFeePerGas: 0n, ...over });

function pair(a: Partial<World> = {}, b: Partial<World> = a): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', sonicWorld(a)), fakeEndpoint('https://b.example', sonicWorld(b))];
}

const run = (eps: [FakeEndpoint, FakeEndpoint], t = tx()): Promise<PreviewRun> =>
  previewSource({ chainId: SONIC_CHAIN, endpoints: eps, randomBytes: seededRandom(), probeCandidate: true }).run({ chainId: SONIC_CHAIN, from: USER, tx: t }, signal());

const MALFORMED = { kind: 'unavailable', why: 'malformed' } as const;
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

type Sim = { method: string; params: [{ blockStateCalls: { blockOverrides: Record<string, string>; stateOverrides: Record<string, { code?: string }>; calls: { gas: string }[] }[] }, string] };
const sims = (e: FakeEndpoint): Sim[] => e.bodies.map((b) => JSON.parse(b) as Sim).filter((b) => b.method === 'eth_simulateV1');

describe('the chain profile', () => {
  it('Sonic testnet is a candidate of the Sonic family: 12 s simulated blocks, 2^24 gas a transaction; not a chain the window runs on; Sonic mainnet is no candidate', () => {
    expect(PREVIEW_CANDIDATE_CHAINS[SONIC_CHAIN]).toEqual({ blockSeconds: 12, maxTxGas: 16_777_216n, family: 'sonic' });
    expect(MAX_TX_GAS[SONIC_CHAIN]).toBe(1n << 24n);
    expect(Object.isFrozen(PREVIEW_CANDIDATE_CHAINS[SONIC_CHAIN])).toBe(true);
    expect(isPreviewCandidateChain(SONIC_CHAIN)).toBe(true);
    expect(isPreviewChain(SONIC_CHAIN)).toBe(false);
    expect(Object.hasOwn(TEST_EVM_CHAINS, SONIC_CHAIN)).toBe(true);
    expect(Object.hasOwn(KNOWN_EVM_MAINNETS, SONIC_CHAIN)).toBe(false);
    // Sonic mainnet: no candidate, no preview chain (the mainnet demo's table only: sonic-mainnet.test.ts).
    expect(Object.hasOwn(KNOWN_EVM_MAINNETS, 146)).toBe(true);
    expect(isPreviewCandidateChain(146)).toBe(false);
    expect(isPreviewChain(146)).toBe(false);
    // No other chain is of the Sonic family.
    const profiles = { ...PREVIEW_CHAINS, ...PREVIEW_CANDIDATE_CHAINS };
    expect(Object.entries(profiles).filter(([, p]) => p.family === 'sonic').map(([id]) => Number(id))).toEqual([SONIC_CHAIN]);
    // The window can't ask for it: only the probe, by name.
    expect(() => previewSource({ chainId: SONIC_CHAIN, endpoints: pair() })).toThrow('chain not covered');
    expect(() => previewSource({ chainId: SONIC_CHAIN, endpoints: pair(), probeCandidate: false })).toThrow('chain not covered');
    expect(() => previewSource({ chainId: SONIC_CHAIN, endpoints: pair(), probeCandidate: true })).not.toThrow();
  });

  it('a Sonic chain’s block time can only be the simulation’s fixed 12 s', () => {
    expect(SONIC_SIMULATED_BLOCK_SECONDS).toBe(12);
    expect(previewChain(12, SONIC_CHAIN, 'sonic')).toEqual({ blockSeconds: 12, maxTxGas: 16_777_216n, family: 'sonic' });
    for (const s of [1, 2, 6, 11, 13]) expect(() => previewChain(s, SONIC_CHAIN, 'sonic')).toThrow('its block time is 12');
    // Other families keep their own block time; a chain with no MAX_TX_GAS has no profile.
    expect(previewChain(2, 84532).blockSeconds).toBe(2);
    expect(() => previewChain(12, 999, 'sonic')).toThrow('no MAX_TX_GAS');
    for (const s of [1, 2, 13]) expect(() => previewChain(s, 146, 'sonic'), String(s)).toThrow('its block time is 12');
  });

  it('its Permit2 pin is re-derived by the Tech Lead (off the awaiting list), yet it is still no preview chain: the window refuses it', () => {
    expect(PERMIT2_CODE_HASHES[SONIC_CHAIN]).toBe('0x87480a3e373d1c2f4029c4a51f60206bd2113b2c18d437ce0a3047ca599cdfc7');
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).not.toContain(SONIC_CHAIN);
    expect(isPreviewChain(SONIC_CHAIN)).toBe(false);
    expect(() => previewSource({ chainId: SONIC_CHAIN, endpoints: pair() })).toThrow('chain not covered');
  });
});

describe('the gas rule: a tenth of the unused gas is charged', () => {
  it('matches every number measured on Sonic testnet (both providers), rounding down', () => {
    expect(SONIC_UNUSED_GAS_DIVISOR).toBe(10n);
    // A call using 24,070: with a 1,000,000 limit reported 121,663; with 30,000, 24,663.
    expect(chargedGas('sonic', 24_070n, 1_000_000n)).toBe(121_663n);
    expect(chargedGas('sonic', 24_070n, 30_000n)).toBe(24_663n);
    // A call using 21,017 (the gas-left code): 30,000 to 30,006 charged 21,915, 30,009 and 30,010 charged 21,916.
    for (const limit of [30_000n, 30_001n, 30_004n, 30_005n, 30_006n]) expect(chargedGas('sonic', 21_017n, limit), String(limit)).toBe(21_915n);
    for (const limit of [30_009n, 30_010n]) expect(chargedGas('sonic', 21_017n, limit), String(limit)).toBe(21_916n);
    expect(chargedGas('sonic', 21_017n, 16_777_216n)).toBe(1_696_636n);
    // A plain transfer with a 21,000 limit is charged 21,000; with 30,000, 21,900.
    expect(chargedGas('sonic', 21_000n, 21_000n)).toBe(21_000n);
    expect(chargedGas('sonic', 21_000n, 30_000n)).toBe(21_900n);
  });

  it('a call that used all its gas is charged all of it; elsewhere the charge is the real use; out of range refused', () => {
    for (const g of [21_000n, 200_000n, 16_777_216n]) expect(chargedGas('sonic', g, g)).toBe(g);
    expect(chargedGas('ethereum', 24_070n, 1_000_000n)).toBe(24_070n);
    expect(chargedGas('arbitrum', 24_070n, 1_000_000n)).toBe(24_070n);
    expect(() => chargedGas('sonic', 30_001n, 30_000n)).toThrow(RangeError);
    expect(() => chargedGas('ethereum', -1n, 30_000n)).toThrow(RangeError);
  });
});

describe('the room for a round: Sonic Labs’ 31,000,000 a request and a call', () => {
  it('the chain’s own provider cap is the lower one; a whole round at the chain’s limit fits under it', () => {
    expect(PROVIDER_GAS_CAPS).toEqual({ [SONIC_CHAIN]: 31_000_000n, 146: 40_000_000n });
    expect(Object.isFrozen(PROVIDER_GAS_CAPS)).toBe(true);
    expect(providerGasCap(SONIC_CHAIN)).toBe(31_000_000n);
    expect(providerGasCap(84532)).toBe(LOWEST_PROVIDER_GAS_CAP);
    expect(providerGasCap(146)).toBe(40_000_000n);
    expect(providerGasCap(8453)).toBe(LOWEST_PROVIDER_GAS_CAP);
    // The reads are Ethereum's: 6.7 million each at most.
    expect(maxReaderGas('sonic')).toBe(maxReaderGas('ethereum'));
    for (const n of [0, 1, 60]) expect(readerGasOn('sonic', n)).toBe(readerGasOn('ethereum', n));
    // 16,777,216 + 2 × 6,700,000 = 30,177,216.
    expect(16_777_216n + 2n * maxReaderGas('sonic')).toBe(30_177_216n);
    for (const [id, p] of Object.entries({ ...PREVIEW_CHAINS, ...PREVIEW_CANDIDATE_CHAINS })) expect(roundFitsProviders(Number(id), p), id).toBe(true);
  });

  it('a limit that would not fit under 31,000,000 is refused on Sonic testnet, though it would fit under 50,000,000 elsewhere', () => {
    const big = { blockSeconds: 12, maxTxGas: 17_700_000n, family: 'sonic' as const };
    expect(roundFitsProviders(SONIC_CHAIN, big)).toBe(false);
    expect(roundFitsProviders(84532, big)).toBe(true);
    // The edge: exactly 31,000,000 fits, one more doesn't.
    const edge = 31_000_000n - 2n * maxReaderGas('sonic');
    expect(roundFitsProviders(SONIC_CHAIN, { ...big, maxTxGas: edge })).toBe(true);
    expect(roundFitsProviders(SONIC_CHAIN, { ...big, maxTxGas: edge + 1n })).toBe(false);
  });
});

describe('the reader and the request on Sonic', () => {
  const plan = (over: Partial<RoundPlan> = {}): RoundPlan => ({
    chainId: SONIC_CHAIN,
    family: 'sonic',
    user: USER,
    tx: { ...tx(), to: TO },
    base: sonicHeader(1000n),
    blockSeconds: 12,
    prevRandao: `0x${'5e'.repeat(32)}`,
    readers: [`0x${'a1'.repeat(20)}`, `0x${'c3'.repeat(20)}`],
    helper: `0x${'b2'.repeat(20)}`,
    ...over,
  });

  it('the reader is the Ethereum program, byte for byte, and its reading keeps word 8 as the blob base fee', () => {
    expect(readerCode('sonic')).toBe(READER_CODE);
    expect(readerCode('sonic')).toBe(readerCode('ethereum'));
    const head = [14601n, 0xabn, 1001n, 3n, 4n, 0n, 5n, 7n, 1n, 8n];
    const hex = `0x${head.map(w).join('')}`;
    expect(parseReading(hex, [], 'sonic')).toEqual(parseReading(hex, [], 'ethereum'));
    expect(parseReading(hex, [], 'sonic')).toMatchObject({ blobBaseFee: 1n, arbBlockNumber: null, coinbase: ZERO });
  });

  it('no `time` is sent; the rest as on Ethereum (the zero-address miner as fee recipient, the random prevRandao, the Ethereum reader)', () => {
    const p = plan();
    const block = (JSON.parse(roundBody(3, p, [{ kind: 'balance', token: LISTED_USDC }])) as Sim).params[0].blockStateCalls[0];
    expect(block?.blockOverrides).toEqual({ number: '0x3e9', gasLimit: `0x${(5_000_000_000n).toString(16)}`, feeRecipient: ZERO, prevRandao: p.prevRandao, baseFeePerGas: `0x${GWEI.toString(16)}` });
    expect(block?.blockOverrides).not.toHaveProperty('time');
    expect(block?.stateOverrides[p.helper]).toEqual({ code: READER_CODE });
  });

  it('the simulated block the engine requires is the base block’s time + 12, whatever the plan’s block time says', () => {
    const base = sonicHeader(1000n);
    for (const blockSeconds of [12, 1, 6]) expect(simulatedBlock(plan({ blockSeconds })).timestamp).toBe(base.timestamp + 12n);
    expect(simulatedBlock(plan())).toMatchObject({ number: 1001n, feeRecipient: ZERO, prevRandao: `0x${'5e'.repeat(32)}`, baseFee: GWEI });
  });

  it('on every other family, unchanged: `time` is sent, at the plan’s block time', () => {
    const p = plan({ chainId: 84532, family: 'ethereum', base: header(1000n), blockSeconds: 2 });
    const block = (JSON.parse(roundBody(3, p, [])) as Sim).params[0].blockStateCalls[0];
    expect(block?.blockOverrides.time).toBe(`0x${(header(1000n).timestamp + 2n).toString(16)}`);
    expect(simulatedBlock(p).timestamp).toBe(header(1000n).timestamp + 2n);
  });
});

describe('a run on a Sonic node (scripted)', () => {
  it('honest: complete; the fee is the gas charged (the real use plus a tenth of the rest) at the price; no `time` in any request', async () => {
    const eps = pair({ before: { native: 10n ** 18n }, change: { native: -5n } });
    const r = await run(eps);
    expect(r.kind, json(r)).toBe('ok');
    if (r.kind !== 'ok') return;
    // 50,000 used of 200,000: 50,000 + 15,000 charged, at the base fee of 1 gwei (no tip).
    expect(r.gasUsed).toBe(65_000n);
    expect(r.gasUsed).toBe(chargedGas('sonic', 50_000n, 200_000n));
    expect(r.feePaidWei).toBe(65_000n * GWEI);
    expect(r.deltas.map((d) => d.asset.kind)).toEqual(['native']);
    for (const e of eps) {
      expect(sims(e).length).toBeGreaterThan(0);
      for (const s of sims(e)) expect(s.params[0].blockStateCalls[0]?.blockOverrides).not.toHaveProperty('time');
    }
  });

  it('with a tip: the fee is the gas charged at the base fee plus the tip', async () => {
    const r = await run(pair(), tx({ maxPriorityFeePerGas: GWEI }));
    expect(r.kind, json(r)).toBe('ok');
    if (r.kind === 'ok') expect(r.feePaidWei).toBe(65_000n * 2n * GWEI);
  });

  it('a provider that honours a `time` override changes nothing: none is sent', async () => {
    expect((await run(pair({}, { honoursTime: true }))).kind).toBe('ok');
  });

  // A provider whose simulated block takes another time (it changed its rule, or follows its own clock): no result.
  it.each([
    ['the real pace, + 1', 1n],
    ['+ 6', 6n],
    ['the base block’s own time', 0n],
    ['+ 13', 13n],
  ] as const)('a simulated block at %s, from one provider: unavailable (malformed)', async (_name, step) => {
    const eps = pair();
    const lie = (a: Record<string, unknown>) => {
      const b = (a.result as { timestamp: string }[] | undefined)?.[0];
      if (b) b.timestamp = `0x${(BigInt(b.timestamp) - SONIC_STEP + step).toString(16)}`;
      return a;
    };
    eps[1].tamper = lie;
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
    ['BLOBBASEFEE reads 0', 8, () => w(0n)],
  ] as const)('%s, before or after the call: unavailable (malformed)', async (_name, i, lie) => {
    for (const side of [false, true]) {
      const eps = pair({}, { readingWords: (words, after) => void (after === side && (words[i] = lie(words[i] as string))) });
      expect(await run(eps)).toEqual(MALFORMED);
    }
  });

  it('the two providers disagreeing: on the gas charged (one without the unused-gas charge), on a balance, or on the base block: no result', async () => {
    // One provider charges only the real use (an Ethereum-style gas rule): the gas used, and so the fee, differs.
    const gasOff = pair();
    gasOff[1].tamper = (a) => {
      const calls = (a.result as { calls: { gasUsed: string }[] }[] | undefined)?.[0]?.calls;
      if (calls?.[1]) calls[1].gasUsed = `0x${(50_000n).toString(16)}`;
      return a;
    };
    expect(await run(gasOff)).toEqual({ kind: 'disagree' });
    // A balance change seen by one only.
    expect(await run(pair({ change: { native: -5n } }, { change: { native: -6n } }))).toEqual({ kind: 'disagree' });
    // Different base blocks (another hash for every block on one provider): stale.
    const other = new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), sonicHeader(1000n - BigInt(i), 'f')]));
    expect(await run(pair({}, { headers: other }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('over MAX_TX_GAS (2^24) is not tried (the transaction’s doing, no call); at it, a complete run', async () => {
    const eps = pair();
    expect(await run(eps, tx({ gasLimit: 16_777_217n }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
    const at = await run(pair(), tx({ gasLimit: 16_777_216n }));
    expect(at.kind, json(at)).toBe('ok');
    if (at.kind === 'ok') expect(at.gasUsed).toBe(chargedGas('sonic', 50_000n, 16_777_216n));
  });

  it('out of gas is still found: a call that used all its gas is charged all of it; one that reverted earlier is a revert', async () => {
    const all = await run(pair({ user: { kind: 'revert', gasUsed: 200_000n, returnData: '0x', message: 'out of gas' } }));
    expect(all).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    // The same without the node's words: gas used equal to the limit and nothing returned.
    const quiet = await run(pair({ user: { kind: 'revert', gasUsed: 200_000n, returnData: '0x', message: 'execution reverted' } }));
    expect(quiet).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    // A revert after 50,000 is charged 65,000 of 200,000: not taken for out of gas.
    const early = await run(pair({ user: { kind: 'revert', gasUsed: 50_000n, returnData: '0x', message: 'execution reverted' } }));
    expect(early).toMatchObject({ kind: 'reverted', why: 'revert' });
  });
});
