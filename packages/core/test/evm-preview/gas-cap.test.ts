// D1102: a transaction asking for more gas than one transaction may have on its chain (MAX_TX_GAS) is not tried: some
// providers silently give a simulated call less gas than it asked for (PublicNode and dRPC cap at 50,000,000 on Base
// Sepolia), and a contract reading `gasleft()` could then behave one way only in the test run. The refusal is the
// transaction's own doing (the amber line on a double-check window), made before any call; at or under the limit,
// no call of a round asks for more than it and the whole round fits in the lowest provider cap seen. Nothing here
// touches a network: scripted nodes (fake-node.ts) and the real decoder.
import { hexToBytes, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { summarizeApproval } from '../../src/decode/summary.ts';
import { LOWEST_PROVIDER_GAS_CAP, MAX_ITEMS, MAX_PERMISSIONS, MAX_READER_GAS, MAX_TOKENS, MAX_TX_GAS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS, readerGas } from '../../src/evm-preview/limits.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { previewKind, previewView } from '../../src/evm-preview/view.ts';
import { CHAIN, type FakeEndpoint, USER, fakeEndpoint, legacyTxOf, seededRandom, txOf, world } from './fake-node.ts';

const SEPOLIA = 11155111;
const BASE_SEPOLIA = 84532;
const OP_SEPOLIA = 11155420;
const ARBITRUM_SEPOLIA = 421614;
const SONIC_TESTNET = 14601;
const OTHER = '0x4444444444444444444444444444444444444444';
const REFUSED = { kind: 'unavailable', why: 'unsupported', cause: 'transaction' } as const;

const signal = () => new AbortController().signal;
const pair = (chainId = CHAIN): [FakeEndpoint, FakeEndpoint] => [fakeEndpoint('https://a.example', { ...world(), chainId }), fakeEndpoint('https://b.example', { ...world(), chainId })];
const runOn = (chainId: number, eps: [PreviewTransport, PreviewTransport], tx: ReturnType<typeof txOf> | ReturnType<typeof legacyTxOf>, probeCandidate = false): Promise<PreviewRun> =>
  previewSource({ chainId, endpoints: eps, randomBytes: seededRandom(), ...(probeCandidate ? { probeCandidate } : {}) }).run({ chainId, from: USER, tx: { ...tx, chainId: BigInt(chainId) } }, signal());
const maxOf = (chainId: number): bigint => MAX_TX_GAS[chainId] as bigint;

type SimCall = { gas: string; from: string };
const simCalls = (eps: readonly FakeEndpoint[]): SimCall[][] =>
  eps
    .flatMap((e) => e.bodies)
    .map((b) => JSON.parse(b) as { method: string; params: [{ blockStateCalls: { calls: SimCall[] }[] }] })
    .filter((b) => b.method === 'eth_simulateV1')
    .map((b) => b.params[0].blockStateCalls.flatMap((blk) => blk.calls));

describe('each chain’s per-transaction gas limit (MAX_TX_GAS)', () => {
  it('the values and their sources: Sepolia 2^24 (EIP-7825), Base Sepolia and OP Sepolia the same, Arbitrum Sepolia 32,000,000 (Nitro), Sonic testnet the engine’s own 2^24, Base mainnet (the mainnet demo’s) as Base Sepolia, Sonic mainnet (the mainnet demo’s) as Sonic testnet', () => {
    expect(MAX_TX_GAS).toEqual({ [SEPOLIA]: 16_777_216n, [BASE_SEPOLIA]: 16_777_216n, [OP_SEPOLIA]: 16_777_216n, [ARBITRUM_SEPOLIA]: 32_000_000n, [SONIC_TESTNET]: 16_777_216n, 8453: 16_777_216n, 146: 16_777_216n });
    expect(16_777_216n).toBe(1n << 24n);
    expect(Object.isFrozen(MAX_TX_GAS)).toBe(true);
  });

  it('every chain the engine runs on, and every candidate, carries its own value; Arbitrum Sepolia and Sonic testnet are candidates', () => {
    const profiles = { ...PREVIEW_CHAINS, ...PREVIEW_CANDIDATE_CHAINS };
    expect(Object.keys(profiles).map(Number).sort()).toEqual([BASE_SEPOLIA, SEPOLIA, OP_SEPOLIA, ARBITRUM_SEPOLIA, SONIC_TESTNET].sort());
    for (const [id, p] of Object.entries(profiles)) {
      expect(p.maxTxGas, id).toBe(MAX_TX_GAS[Number(id)]);
      expect(Object.isFrozen(p), id).toBe(true);
    }
    // The block times are unchanged.
    expect(PREVIEW_CHAINS[SEPOLIA]?.blockSeconds).toBe(12);
    expect(PREVIEW_CHAINS[BASE_SEPOLIA]?.blockSeconds).toBe(2);
    expect(PREVIEW_CANDIDATE_CHAINS[OP_SEPOLIA]?.blockSeconds).toBe(2);
    expect(PREVIEW_CANDIDATE_CHAINS[ARBITRUM_SEPOLIA]?.blockSeconds).toBe(1);
    expect(PREVIEW_CANDIDATE_CHAINS[SONIC_TESTNET]?.blockSeconds).toBe(12);
    expect(Object.hasOwn(PREVIEW_CHAINS, ARBITRUM_SEPOLIA)).toBe(false);
    expect(Object.hasOwn(PREVIEW_CHAINS, SONIC_TESTNET)).toBe(false);
  });

  it('every value leaves room: a read at its largest is under it, and a whole round (the user’s call at the limit, both reads at their largest) fits in the lowest provider cap seen', () => {
    expect(MAX_READER_GAS).toBe(readerGas(MAX_TOKENS + MAX_PERMISSIONS + MAX_ITEMS));
    expect(MAX_READER_GAS).toBe(6_700_000n);
    expect(LOWEST_PROVIDER_GAS_CAP).toBe(50_000_000n);
    for (const [id, max] of Object.entries(MAX_TX_GAS)) {
      expect(MAX_READER_GAS, id).toBeLessThanOrEqual(max);
      expect(max + 2n * MAX_READER_GAS, id).toBeLessThanOrEqual(LOWEST_PROVIDER_GAS_CAP);
    }
  });
});

describe('the engine refuses a transaction asking for more (the transaction’s doing, before any call)', () => {
  it.each([
    ['Sepolia', SEPOLIA, false],
    ['Base Sepolia', BASE_SEPOLIA, false],
    ['OP Sepolia (probe only)', OP_SEPOLIA, true],
    ['Arbitrum Sepolia (probe only)', ARBITRUM_SEPOLIA, true],
  ] as const)('%s: one gas over the limit, EIP-1559 or legacy, or far over it: unavailable, the transaction’s cause, no call made', async (_name, chainId, candidate) => {
    const max = maxOf(chainId);
    for (const tx of [txOf({ gasLimit: max + 1n }), legacyTxOf({ gasLimit: max + 1n }), txOf({ gasLimit: 1n << 63n })]) {
      const eps = pair(chainId);
      expect(await runOn(chainId, eps, tx, candidate)).toEqual(REFUSED);
      expect(eps.flatMap((e) => e.bodies)).toEqual([]);
    }
  });

  it('exactly the limit runs; every call of each round asks for at most the limit, the user’s call for exactly its own gas, the round in all at most the lowest provider cap', async () => {
    const max = maxOf(CHAIN);
    for (const tx of [txOf({ gasLimit: max }), legacyTxOf({ gasLimit: max })]) {
      const eps = pair();
      expect((await runOn(CHAIN, eps, tx)).kind).toBe('ok');
      const rounds = simCalls(eps);
      expect(rounds.length).toBeGreaterThan(0);
      for (const calls of rounds) {
        expect(calls).toHaveLength(3);
        const gas = calls.map((c) => BigInt(c.gas));
        expect(gas[1]).toBe(max);
        for (const g of gas) expect(g).toBeLessThanOrEqual(max);
        expect(gas.reduce((a, b) => a + b, 0n)).toBeLessThanOrEqual(LOWEST_PROVIDER_GAS_CAP);
      }
    }
  });

  it('a source builds on every chain listed (its constructor refuses a chain whose limit would leave no room for the reads)', () => {
    for (const id of [SEPOLIA, BASE_SEPOLIA]) expect(() => previewSource({ chainId: id, endpoints: pair(id) })).not.toThrow();
    expect(() => previewSource({ chainId: OP_SEPOLIA, endpoints: pair(OP_SEPOLIA), probeCandidate: true })).not.toThrow();
  });
});

describe('the window: the amber line on a double-check, the quiet line on an estimate (unchanged wording)', () => {
  const decoded = (gas: bigint, data = '0x', to = OTHER): DecodedApproval => {
    const bytes = serializeTransaction({ type: 'eip1559', chainId: CHAIN, nonce: 7, gas, to: to as `0x${string}`, value: data === '0x' ? 10n ** 15n : 0n, data: data as `0x${string}`, maxFeePerGas: 3_000_000n, maxPriorityFeePerGas: 100_000n });
    return { kind: 'evm_tx', chainId: CHAIN, tx: decodeEvmTransaction(hexToBytes(bytes)) };
  };
  const shown = async (d: DecodedApproval) => {
    if (d.kind !== 'evm_tx') throw new Error('evm_tx expected');
    const eps = pair();
    const r = await previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx: d.tx }, signal());
    return { r, view: previewView(Object.freeze(summarizeApproval(d, { address: USER })), d, r), calls: eps.flatMap((e) => e.bodies).length };
  };

  it('a coin send (an exact card: the double-check) asking for one gas over the limit: the amber `not_tried` line alone; at the limit, silence', async () => {
    const over = decoded(maxOf(CHAIN) + 1n);
    expect(previewKind(summarizeApproval(over, { address: USER }), over, [CHAIN])).toBe('check');
    const o = await shown(over);
    expect(o.r).toEqual(REFUSED);
    expect(o.calls).toBe(0);
    expect(o.view.lines).toEqual([{ level: 'warning', code: 'not_tried' }]);
    expect(o.view.rows).toEqual([]);
    const at = await shown(decoded(maxOf(CHAIN)));
    expect(at.r.kind).toBe('ok');
    expect(at.view.lines).toEqual([]);
  });

  it('an unknown call (the estimate) asking for more: the quiet "couldn’t try" line, as for its other causes', async () => {
    const d = decoded(maxOf(CHAIN) + 1n, '0xdeadbeef', '0x3333333333333333333333333333333333333333');
    expect(previewKind(summarizeApproval(d, { address: USER }), d, [CHAIN])).toBe('estimate');
    const o = await shown(d);
    expect(o.r).toEqual(REFUSED);
    expect(o.view.lines).toEqual([{ level: 'muted', code: 'unavailable' }]);
  });
});
