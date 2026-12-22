// The slot number (EIP-7843, SLOTNUM): where either provider's base block has one, the simulated block each returns must
// carry the next slot's. Where neither has one, the run is what it always was. Scripted nodes
// (fake-node.ts) and the real answers the other tests replay; no network.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS } from '../../src/evm-preview/limits.ts';
import { parseHeader, parseSimulation } from '../../src/evm-preview/parse.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { CHAIN, type FakeEndpoint, SONIC_CHAIN, USER, fakeEndpoint, seededRandom, sonicWorld, txOf, world } from './fake-node.ts';

const SEPOLIA = 11155111;
const SLOT = 11_848_260n;
const q = (n: bigint) => `0x${n.toString(16)}`;

/** A node whose latest block says slot `base` and whose simulated block says `sim` (undefined: no such field). */
const slots = (base: unknown, sim: unknown): FakeEndpoint['tamper'] => (a, body) => {
  const simulated = (JSON.parse(body) as { method: string }).method === 'eth_simulateV1';
  const block = (simulated ? (a.result as Record<string, unknown>[])[0] : a.result) as Record<string, unknown>;
  const v = simulated ? sim : base;
  if (v !== undefined) block.slotNumber = v;
  return a;
};
const run = (a: FakeEndpoint['tamper'], b: FakeEndpoint['tamper'] = a, chainId = SEPOLIA): Promise<PreviewRun> => {
  const sonic = chainId === SONIC_CHAIN;
  const w = (sonic ? sonicWorld : world)({ chainId, change: { native: -5n } });
  return previewSource({ chainId, probeCandidate: sonic, endpoints: [fakeEndpoint('a', w, a), fakeEndpoint('b', w, b)], randomBytes: seededRandom(), harmlessNotes: {} }).run({ chainId, from: USER, tx: { ...txOf(), chainId: BigInt(chainId) } }, new AbortController().signal);
};
const refused = { kind: 'unavailable', why: 'malformed' };

describe('the simulated block\'s slot number', () => {
  it('the slot after the base block\'s: the same run as on a chain without slot numbers', async () => {
    const without = await run(undefined);
    expect(without.kind).toBe('ok');
    expect(await run(slots(q(SLOT), q(SLOT + 1n)))).toEqual(without);
  });

  it.each([
    ['zero', 0n],
    ['the base block\'s own', SLOT],
    ['two slots on', SLOT + 2n],
  ])('another slot is refused, from both providers or from one: %s', async (_, sim) => {
    const bad = slots(q(SLOT), q(sim));
    const good = slots(q(SLOT), q(SLOT + 1n));
    expect(await run(bad)).toEqual(refused);
    expect(await run(good, bad)).toEqual(refused);
    expect(await run(bad, good)).toEqual(refused);
  });

  it('a base block without one (no upgrade, or the last block before it; null counts as none): nothing to compare, the run as before', async () => {
    const without = await run(undefined);
    for (const base of [undefined, null]) for (const sim of [undefined, null, '0x0', q(SLOT)]) expect(await run(slots(base, sim))).toEqual(without);
  });

  it('a simulated block without one, when its base block has one, is refused, from both providers or from one', async () => {
    const good = slots(q(SLOT), q(SLOT + 1n));
    for (const sim of [undefined, null]) {
      const bad = slots(q(SLOT), sim);
      expect(await run(bad)).toEqual(refused);
      expect(await run(good, bad)).toEqual(refused);
      expect(await run(bad, good)).toEqual(refused);
    }
  });

  it('a provider leaving it out of its base block can\'t switch the check off: the other\'s counts for both, whichever comes first', async () => {
    const without = await run(undefined);
    const good = slots(q(SLOT), q(SLOT + 1n));
    const pairs = async (silent: FakeEndpoint['tamper']) => [await run(good, silent), await run(silent, good)];
    for (const base of [undefined, null]) {
      expect(await pairs(slots(base, q(SLOT + 1n)))).toEqual([without, without]);
      for (const sim of [undefined, '0x0', q(SLOT)]) expect(await pairs(slots(base, sim))).toEqual([refused, refused]);
    }
  });

  it('two providers with different slot numbers for one block: stale, as for any other difference in it', async () => {
    const other = slots(q(SLOT + 1n), q(SLOT + 2n));
    const good = slots(q(SLOT), q(SLOT + 1n));
    for (const [a, b] of [[good, other], [other, good]] as const) expect(await run(a, b)).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('one that is there but can\'t be read is refused, on either block', async () => {
    for (const odd of ['', '0x', '0x01', 'x', 7, true, {}]) {
      expect(await run(slots(odd, q(SLOT + 1n)))).toEqual(refused);
      expect(await run(slots(q(SLOT), odd))).toEqual(refused);
      expect(await run(slots(undefined, odd))).toEqual(refused);
    }
  });

  it('only Sepolia is marked as having slot numbers', () => {
    const marked = [PREVIEW_CHAINS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS].flatMap((t) => Object.entries(t).filter(([, p]) => p.slotNumbers !== undefined).map(([id]) => Number(id)));
    expect(marked).toEqual([SEPOLIA]);
    expect(PREVIEW_CHAINS[SEPOLIA]).toMatchObject({ slotNumbers: true, blockSeconds: 12 });
    expect(Object.isFrozen(PREVIEW_CHAINS[SEPOLIA])).toBe(true);
  });

  it.each([['Base Sepolia', CHAIN], ['Sonic, whose simulated block is 12 s on too', SONIC_CHAIN]])('another chain isn\'t held to the + 1: %s; two different numbers for one block are stale there too', async (_, chain) => {
    const without = await run(undefined, undefined, chain);
    expect(without.kind).toBe('ok');
    for (const sim of [undefined, '0x0', q(SLOT), q(SLOT + 1n)]) expect(await run(slots(q(SLOT), sim), undefined, chain)).toEqual(without);
    expect(await run(slots(q(SLOT), q(SLOT)), slots(q(SLOT + 1n), q(SLOT)), chain)).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('real Sepolia answers (reth, Nethermind and dRPC\'s): every simulated block is the slot after its base block', () => {
    type Rec = { url: string; request: { method: string; params: unknown[] }; answer: string };
    const seen = new Set<string>();
    for (const file of ['recordings-real.json', 'recordings-sepolia-coin-logs.json']) {
      const { records } = JSON.parse(readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')) as { records: Rec[] };
      const result = (r: Rec) => (JSON.parse(r.answer) as { result: never }).result;
      const bases = new Map(records.filter((r) => r.request.method === 'eth_getBlockByNumber').map((r) => parseHeader(result(r))).map((h) => [q(h.number), h]));
      for (const r of records.filter((x) => x.request.method === 'eth_simulateV1')) {
        const base = bases.get(r.request.params[1] as string);
        if (base?.slotNumber === undefined) continue;
        expect(parseSimulation(result(r), [30_000_000n, 30_000_000n, 30_000_000n]).slotNumber, r.url).toBe(base.slotNumber + 1n);
        seen.add(r.url);
      }
    }
    expect([...seen].sort()).toEqual(['https://ethereum-sepolia-rpc.publicnode.com', 'https://rpc.sepolia.ethpandaops.io', 'https://sepolia.drpc.org']);
  });
});
