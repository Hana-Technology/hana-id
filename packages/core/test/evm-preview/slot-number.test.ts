// The slot number (EIP-7843, SLOTNUM): where either provider's base block has one, the simulated block each returns must
// carry the next slot's, and a contract must read it there, before and after the user's call. Where neither has one, there
// is no result. Only on a marked chain. Scripted nodes (fake-node.ts) and real answers; no network.
import { readFileSync } from 'node:fs';
import { bytesToHex, hexToBytes } from 'viem';
import { describe, expect, it } from 'vitest';
import { MAX_READER_GAS, PREVIEW_CANDIDATE_CHAINS, PREVIEW_CHAINS, PREVIEW_MAINNET_DEMO_CHAINS, maxReaderGas, providerGasCap, readerGas, roundFitsProviders } from '../../src/evm-preview/limits.ts';
import { readRound } from '../../src/evm-preview/measure.ts';
import { parseHeader, parseSimulation } from '../../src/evm-preview/parse.ts';
import { READER_CODE, SLOT_READER_CODE, parseReading, readerInput } from '../../src/evm-preview/reader.ts';
import { listedTokens, previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { CHAIN, type FakeEndpoint, SONIC_CHAIN, UNLISTED, USER, type World, fakeEndpoint, header, seededRandom, sonicWorld, transferLog, txOf, world } from './fake-node.ts';

const SEPOLIA = 11155111;
const DEAD = '0x000000000000000000000000000000000000dead';
const SLOT = 11_848_260n;
const q = (n: bigint) => `0x${n.toString(16)}`;

/** A node whose latest block says slot `base` and whose simulated block says `sim` (undefined: no such field). */
const slots = (base: unknown, sim: unknown): FakeEndpoint['tamper'] => (a, body) => {
  const simulated = (JSON.parse(body) as { method: string }).method === 'eth_simulateV1';
  const block = (simulated ? (a.result as Record<string, unknown>[])[0] : a.result) as Record<string, unknown>;
  const v = simulated ? sim : base;
  if (v === undefined) delete block.slotNumber;
  else block.slotNumber = v;
  return a;
};
/** By default a contract reads the right slot, so that a refusal below is about the block. */
const run = (a: FakeEndpoint['tamper'], b: FakeEndpoint['tamper'] = a, chainId = SEPOLIA): Promise<PreviewRun> => {
  const sonic = chainId === SONIC_CHAIN;
  const w = (sonic ? sonicWorld : world)({ chainId, change: { native: -5n }, slotnum: { before: SLOT + 1n, after: SLOT + 1n } });
  return previewSource({ chainId, probeCandidate: sonic, endpoints: [fakeEndpoint('a', w, a), fakeEndpoint('b', w, b)], randomBytes: seededRandom(), harmlessNotes: {} }).run({ chainId, from: USER, tx: { ...txOf(), chainId: BigInt(chainId) } }, new AbortController().signal);
};
const refused = { kind: 'unavailable', why: 'malformed' };

describe('the simulated block\'s slot number', () => {
  it('the slot after the base block\'s: a run like any other', async () => {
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

  it('a base block without one from either provider (null counts as none): no result, whatever the simulated block says', async () => {
    for (const base of [undefined, null]) for (const sim of [undefined, null, '0x0', q(SLOT), q(SLOT + 1n)]) expect(await run(slots(base, sim))).toEqual(refused);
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
      expect(await run(slots(q(SLOT), q(SLOT + 1n)), slots(undefined, odd))).toEqual(refused);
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

describe('the slot number a contract reads', () => {
  const good = slots(q(SLOT), q(SLOT + 1n));
  const reads = (before: bigint | null, after = before, over: Partial<World> = {}): World => world({ chainId: SEPOLIA, change: { native: -5n }, slotnum: { before, after }, ...over });
  const right = (over: Partial<World> = {}) => reads(SLOT + 1n, SLOT + 1n, over);
  const start = (a: World, b: World, tamper: FakeEndpoint['tamper'], chainId = SEPOLIA) => {
    const eps = [fakeEndpoint('a', a, tamper), fakeEndpoint('b', b, tamper)] as const;
    const result = previewSource({ chainId, endpoints: [...eps], randomBytes: seededRandom(), harmlessNotes: {} }).run({ chainId, from: USER, tx: { ...txOf(), chainId: BigInt(chainId) } }, new AbortController().signal);
    return { eps, result };
  };
  const go = (a: World, b: World = a, tamper = good): Promise<PreviewRun> => start(a, b, tamper).result;
  type Sim = { blockStateCalls: { stateOverrides: Record<string, { code?: string }>; calls: { gas: string; input: string }[] }[] };
  /** The simulation requests of a run, with their ids and random addresses as they are. */
  const sims = (ep: FakeEndpoint) => ep.bodies.map((b) => JSON.parse(b) as { method: string; params: [Sim, string] }).filter((b) => b.method === 'eth_simulateV1').map((b) => b.params[0].blockStateCalls[0]!);

  it('the next slot, before and after: a complete run', async () => {
    expect(await go(right())).toMatchObject({ kind: 'ok', deltas: [{ asset: { kind: 'native' } }, {}, {}] });
  });

  it.each<[string, bigint | null]>([
    ['zero', 0n],
    ['the base block\'s own', SLOT],
    ['two slots on', SLOT + 2n],
    ['nothing: the opcode is missing', null],
  ])('anything else is refused though the returned block is right, from both providers or one, before or after: %s', async (_, v) => {
    for (const bad of [reads(v), reads(v, SLOT + 1n), reads(SLOT + 1n, v)]) {
      expect(await go(bad)).toEqual(refused);
      expect(await go(right(), bad)).toEqual(refused);
      expect(await go(bad, right())).toEqual(refused);
    }
  });

  it('it holds in the second round, and for a call that would fail', async () => {
    const logs = { user: { kind: 'ok' as const, gasUsed: 50_000n, logs: [transferLog(UNLISTED, UNLISTED, USER, 7n)] }, change: { native: -5n, [UNLISTED]: 7n } };
    const two = start(right(logs), right(logs), good);
    expect((await two.result).kind).toBe('ok');
    expect(sims(two.eps[0])).toHaveLength(2);
    // Right in round 1, wrong in round 2 (after the user's call).
    const late = (a: Parameters<NonNullable<FakeEndpoint['tamper']>>[0], body: string) => {
      const out = good!(a, body) as typeof a;
      if (body.includes(UNLISTED.slice(2)) && body.includes('eth_simulateV1')) {
        const calls = (out.result as { calls: { returnData: string }[] }[])[0]!.calls;
        calls[2]!.returnData = calls[2]!.returnData.replace(SLOT_WORD, (SLOT + 2n).toString(16).padStart(64, '0'));
      }
      return out;
    };
    const SLOT_WORD = (SLOT + 1n).toString(16).padStart(64, '0');
    expect(await go(right(logs), right(logs), late)).toEqual(refused);
    const fails = { user: { kind: 'revert' as const, gasUsed: 30_000n, returnData: '0x', message: 'execution reverted' } };
    expect(await go(right(fails))).toMatchObject({ kind: 'reverted' });
    expect(await go(reads(0n, 0n, fails))).toEqual(refused);
  });

  it('one query more and one placed contract more than the reader\'s own, the query last in each read', async () => {
    const r = start(right(), right(), good);
    expect((await r.result).kind).toBe('ok');
    const [sim] = sims(r.eps[0]);
    const placed = Object.entries(sim!.stateOverrides).filter(([, o]) => o.code !== undefined);
    expect(Object.keys(sim!.stateOverrides)).toHaveLength(5);
    expect(placed.map(([, o]) => o.code)).toEqual([READER_CODE, '0x4b60005260206000f3']);
    const listed = listedTokens(SEPOLIA).map((token) => ({ kind: 'balance' as const, token }));
    const word = (v: number) => v.toString(16).padStart(64, '0');
    const query = [placed[1]![0].slice(2).padStart(64, '0'), word(0), word(4), word(32), word(0), word(0), word(0)].join('');
    for (const i of [0, 2]) {
      expect(sim!.calls[i]!.input).toBe(readerInput(USER, listed) + query);
      expect(BigInt(sim!.calls[i]!.gas)).toBe(readerGas(listed.length + 1));
    }
  });

  it('the block must leave room for both reads with the slot query: exactly that much runs, one gas less is not tried', async () => {
    const tx = txOf();
    const need = tx.gasLimit + 2n * 6_810_000n;
    const at = (gasLimit: bigint) => {
      const w = () => right({ headers: new Map([[1000n, { ...header(1000n), gasLimit }]]) });
      return start(w(), w(), good);
    };
    expect((await at(need).result).kind).toBe('ok');
    const short = at(need - 1n);
    expect(await short.result).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(sims(short.eps[0])).toEqual([]);
  });

  it.each<[string, (drawn: string[]) => string]>([
    ['the before read\'s sender', (d) => d[0]!],
    ['the after read\'s sender', (d) => d[1]!],
    ['the reader', (d) => d[2]!],
    ['the user', () => USER],
    ['the contract called', () => txOf().to!],
    ['the block\'s fee recipient', () => header(1000n).miner],
  ])('its random address can\'t be another address of the run: %s', async (_, same) => {
    const go = async (repeat: boolean) => {
      const random = seededRandom();
      const drawn: string[] = [];
      const randomBytes = (n: number) => {
        // The fourth address is the slot reader's (the 32 bytes are the block's randomness).
        const b = repeat && n === 20 && drawn.length === 3 ? hexToBytes(same(drawn) as `0x${string}`) : random(n);
        if (n === 20) drawn.push(bytesToHex(b));
        return b;
      };
      const eps = [fakeEndpoint('a', right(), good), fakeEndpoint('b', right(), good)] as const;
      const run = await previewSource({ chainId: SEPOLIA, endpoints: [...eps], randomBytes, harmlessNotes: {} }).run({ chainId: SEPOLIA, from: USER, tx: { ...txOf(), chainId: BigInt(SEPOLIA) } }, new AbortController().signal);
      expect(drawn).toHaveLength(4);
      return { run, sims: sims(eps[0]).length };
    };
    expect(await go(false)).toMatchObject({ run: { kind: 'ok' }, sims: 1 });
    expect(await go(true)).toEqual({ run: { kind: 'unavailable', why: 'unsupported' }, sims: 0 });
  });

  it('a chain without the mark never asks: the same request, byte for byte, whatever slot its blocks say', async () => {
    const w = () => world({ change: { native: -5n } });
    const plain = start(w(), w(), undefined, CHAIN);
    const slotted = start(w(), w(), good, CHAIN);
    expect((await plain.result).kind).toBe('ok');
    expect(await slotted.result).toEqual(await plain.result);
    expect(slotted.eps.map((e) => e.bodies)).toEqual(plain.eps.map((e) => e.bodies));
    expect(sims(plain.eps[0]).some((s) => JSON.stringify(s).includes(SLOT_READER_CODE))).toBe(false);
  });

  it('a marked chain whose base block has none from either provider: no result, and nothing is run', async () => {
    for (const none of [undefined, null]) {
      const r = start(right(), right(), slots(none, q(SLOT + 1n)));
      expect(await r.result).toEqual(refused);
      expect(r.eps.map((e) => e.bodies.map((b) => (JSON.parse(b) as { method: string }).method))).toEqual([['eth_getBlockByNumber'], ['eth_getBlockByNumber']]);
    }
  });

  it('a round read without one in its plan is refused too', () => {
    const { records } = JSON.parse(readFileSync(new URL('./recordings-sepolia-slot.json', import.meta.url), 'utf8')) as { records: { answer: string }[] };
    const [base, , answer] = records.map((r) => (JSON.parse(r.answer) as { result: never }).result) as [never, never, never];
    const { slotNumber, ...bare } = parseHeader(base);
    const sim = parseSimulation(answer, [30_000_000n, 30_000_000n, 30_000_000n]);
    const plan = { chainId: SEPOLIA, family: 'ethereum' as const, user: DEAD, tx: { ...txOf({ maxFeePerGas: 0n, maxPriorityFeePerGas: 0n }), to: DEAD }, base: bare, blockSeconds: 12, slotNumbers: true, prevRandao: `0x${'11'.repeat(32)}`, readers: [UNLISTED, USER] as const, helper: UNLISTED };
    expect(slotNumber).toBeDefined();
    expect(() => readRound(sim, plan, [])).toThrow('no slot number');
    // With it, the slot itself is right: the refusal is a later one (this plan has no slot reader and no tokens).
    expect(() => readRound(sim, { ...plan, base: { ...bare, slotNumber: slotNumber! } }, [])).toThrow('reader output');
  });

  it('real Sepolia answers (reth and Nethermind): every read of the engine\'s own rounds gives the next slot', async () => {
    type Rec = { url: string; request: { method: string; params: unknown[] }; answer: string };
    const { records } = JSON.parse(readFileSync(new URL('./recordings-sepolia-slot.json', import.meta.url), 'utf8')) as { records: Rec[] };
    const result = <T>(r: Rec) => (JSON.parse(r.answer) as { result: T }).result;
    const bases = new Map(records.filter((r) => r.request.method === 'eth_getBlockByNumber').map((r) => parseHeader(result(r))).map((h) => [q(h.number), h]));
    const seen: string[] = [];
    for (const r of records.filter((x) => x.request.method === 'eth_simulateV1')) {
      const [sim, on] = r.request.params as [Sim, string];
      const slot = (bases.get(on)?.slotNumber as bigint) + 1n;
      const reader = Object.entries(sim.blockStateCalls[0]!.stateOverrides).find(([, o]) => o.code === SLOT_READER_CODE)![0];
      const queries = [...listedTokens(SEPOLIA).map((token) => ({ kind: 'balance' as const, token })), { kind: 'slot' as const, reader }];
      const calls = result<{ calls: { returnData: string }[] }[]>(r)[0]!.calls;
      for (const i of [0, 2]) {
        expect(sim.blockStateCalls[0]!.calls[i]!.input).toBe(readerInput(DEAD, queries));
        expect(parseReading(calls[i]!.returnData, queries)?.answers.at(-1), r.url).toEqual([slot]);
      }
      seen.push(new URL(r.url).host);
    }
    expect(seen.sort()).toEqual(['ethereum-sepolia-rpc.publicnode.com', 'ethereum-sepolia-rpc.publicnode.com', 'rpc.sepolia.ethpandaops.io', 'rpc.sepolia.ethpandaops.io']);
  });

  it('its code, its query and its gas: 9 bytes; 110,000 gas more a read on Sepolia, a round still under every cap', () => {
    expect(SLOT_READER_CODE).toBe('0x4b60005260206000f3');
    const query = { kind: 'slot' as const, reader: UNLISTED };
    expect(readerInput(USER, [query])).toHaveLength(2 + 64 * 8);
    // One word, or a failed read (whatever it left behind).
    const answer = (words: bigint[]) => `0x${[...Array<bigint>(10).fill(1n), ...words].map((x) => x.toString(16).padStart(64, '0')).join('')}`;
    expect(parseReading(answer([1n, SLOT, 0n, 0n]), [query])?.answers).toEqual([[SLOT]]);
    expect(parseReading(answer([0n, SLOT, 0n, 0n]), [query])?.answers).toEqual([null]);
    expect(maxReaderGas('ethereum')).toBe(MAX_READER_GAS);
    expect(maxReaderGas('ethereum', true)).toBe(6_810_000n);
    const p = PREVIEW_CHAINS[SEPOLIA]!;
    expect(roundFitsProviders(SEPOLIA, p)).toBe(true);
    expect(p.maxTxGas + 2n * 6_810_000n).toBe(30_397_216n);
    // The extra query counts in the room check: a limit that leaves room for the plain reads only is refused.
    const edge = providerGasCap(SEPOLIA) - 2n * 6_810_000n;
    expect(roundFitsProviders(SEPOLIA, { ...p, maxTxGas: edge })).toBe(true);
    expect(roundFitsProviders(SEPOLIA, { ...p, maxTxGas: edge + 1n })).toBe(false);
  });
});
