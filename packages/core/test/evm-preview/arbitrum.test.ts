// Arbitrum Sepolia (421614), a candidate chain (probe only): Nitro defines three of the reader's words otherwise, so
// the engine runs a second reader program there and checks what it reads against Arbitrum's own values: the base
// block's hash from ArbSys's `arbBlockHash`, the simulated block's number from ArbSys's `arbBlockNumber`, NUMBER (the
// L1 block number) against the base block's `l1BlockNumber`, PREVRANDAO the constant 1, the fee recipient always the
// sequencer. Each check fails closed (unavailable, malformed): a scripted Nitro node (fake-node.ts `arbWorld`) lies
// about one value at a time. What these can't show (Nitro's real semantics) rests on the probe's real answers; the
// anvil lane runs the program's bytes on a real EVM. Nothing here touches a network.
import { describe, expect, it } from 'vitest';
import { KNOWN_EVM_MAINNETS } from '../../src/networks.ts';
import {
  ARBITRUM_READER_EXTRA_GAS,
  ARBITRUM_SEQUENCER,
  ARBSYS_CALL_GAS,
  LOWEST_PROVIDER_GAS_CAP,
  MAX_READER_GAS,
  MAX_TX_GAS,
  PREVIEW_CANDIDATE_CHAINS,
  PREVIEW_CHAINS,
  isPreviewCandidateChain,
  isPreviewChain,
  maxReaderGas,
  readerGas,
  readerGasOn,
} from '../../src/evm-preview/limits.ts';
import { parseHeader } from '../../src/evm-preview/parse.ts';
import { PERMIT2_CODE_HASHES, PERMIT2_PINS_AWAITING_TECH_LEAD } from '../../src/evm-preview/permit2-pins.ts';
import { ARBITRUM_READER_CODE, ARBSYS_ADDRESS, ARBSYS_SELECTORS, READER_CODE, assemble, parseReading, readerCode } from '../../src/evm-preview/reader.ts';
import { ARBITRUM_PREVRANDAO, type RoundPlan, roundBody, roundGasLimits, simulatedBlock } from '../../src/evm-preview/request.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun } from '../../src/evm-preview/types.ts';
import { ARBITRUM_CHAIN, type FakeEndpoint, LISTED_USDC, SEQUENCER, TO, USER, arbHeader, arbWorld, fakeEndpoint, header, seededRandom, txOf, type World, world } from './fake-node.ts';
import { keccak256, toHex } from 'viem';

const signal = () => new AbortController().signal;
const w = (n: bigint) => n.toString(16).padStart(64, '0');
/** Arbitrum Sepolia's listed USDC (known-tokens.ts), lowercase. */
const ARB_USDC = '0x75faf114eafb1bdbe2f0316df893fd58ce46aa4d';
const tx = (over: Parameters<typeof txOf>[0] = {}) => txOf({ chainId: BigInt(ARBITRUM_CHAIN), maxFeePerGas: 40_000_000n, maxPriorityFeePerGas: 0n, ...over });

function pair(a: Partial<World> = {}, b: Partial<World> = a): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', arbWorld(a)), fakeEndpoint('https://b.example', arbWorld(b))];
}

const run = (eps: [FakeEndpoint, FakeEndpoint], t = tx()): Promise<PreviewRun> =>
  previewSource({ chainId: ARBITRUM_CHAIN, endpoints: eps, randomBytes: seededRandom(), probeCandidate: true }).run({ chainId: ARBITRUM_CHAIN, from: USER, tx: t }, signal());

const MALFORMED = { kind: 'unavailable', why: 'malformed' } as const;

type Sim = { method: string; params: [{ blockStateCalls: { blockOverrides: Record<string, string>; stateOverrides: Record<string, { code?: string; balance?: string }>; calls: { gas: string; to: string }[] }[] }, string] };
const sims = (e: FakeEndpoint): Sim[] => e.bodies.map((b) => JSON.parse(b) as Sim).filter((b) => b.method === 'eth_simulateV1');

describe('the chain profile', () => {
  it('Arbitrum Sepolia is a candidate of the Arbitrum family: 1 s blocks, 32,000,000 gas a transaction; not a chain the window runs on; no mainnet', () => {
    expect(PREVIEW_CANDIDATE_CHAINS[ARBITRUM_CHAIN]).toEqual({ blockSeconds: 1, maxTxGas: 32_000_000n, family: 'arbitrum' });
    expect(MAX_TX_GAS[ARBITRUM_CHAIN]).toBe(32_000_000n);
    expect(Object.isFrozen(PREVIEW_CANDIDATE_CHAINS[ARBITRUM_CHAIN])).toBe(true);
    expect(isPreviewCandidateChain(ARBITRUM_CHAIN)).toBe(true);
    expect(isPreviewChain(ARBITRUM_CHAIN)).toBe(false);
    expect(Object.hasOwn(KNOWN_EVM_MAINNETS, ARBITRUM_CHAIN)).toBe(false);
    // Arbitrum One is no candidate.
    expect(isPreviewCandidateChain(42161)).toBe(false);
    for (const p of Object.values(PREVIEW_CHAINS)) expect(p.family).toBe('ethereum');
    expect(PREVIEW_CANDIDATE_CHAINS[11155420]?.family).toBe('ethereum');
    // The window can't ask for it: only the probe, by name.
    expect(() => previewSource({ chainId: ARBITRUM_CHAIN, endpoints: pair() })).toThrow('chain not covered');
  });

  it('the reads get more gas there (ArbSys and the L1 data fee), and a whole round at the chain’s limit still fits in the lowest provider cap', () => {
    expect(ARBSYS_CALL_GAS).toBe(50_000);
    expect(ARBITRUM_READER_EXTRA_GAS).toBe(2_100_000n);
    for (const n of [0, 1, 7, 60]) {
      expect(readerGasOn('arbitrum', n)).toBe(readerGas(n) + 2_100_000n);
      expect(readerGasOn('ethereum', n)).toBe(readerGas(n));
    }
    expect(maxReaderGas('ethereum')).toBe(MAX_READER_GAS);
    expect(maxReaderGas('arbitrum')).toBe(8_800_000n);
    const max = MAX_TX_GAS[ARBITRUM_CHAIN] as bigint;
    expect(max + 2n * maxReaderGas('arbitrum')).toBeLessThanOrEqual(LOWEST_PROVIDER_GAS_CAP);
  });
});

describe('the Permit2 pin awaiting the Tech Lead', () => {
  it('Arbitrum Sepolia’s pin is on the list (and the staff mainnet demo’s Base and Sonic mainnet; Sonic testnet’s left it, re-derived); no chain the engine covers is; each listed chain has a pin', () => {
    expect(PERMIT2_PINS_AWAITING_TECH_LEAD).toEqual([ARBITRUM_CHAIN, 8453, 146]);
    expect(Object.isFrozen(PERMIT2_PINS_AWAITING_TECH_LEAD)).toBe(true);
    for (const id of PERMIT2_PINS_AWAITING_TECH_LEAD) {
      expect(isPreviewChain(id), String(id)).toBe(false);
      expect(Object.hasOwn(PERMIT2_CODE_HASHES, id), String(id)).toBe(true);
    }
  });
});

describe('the Arbitrum reader', () => {
  it('is the reviewed code: ArbSys’s arbBlockNumber() into word 8, arbBlockHash(that − 1) into word 1, each checked, then NUMBER and the rest as on every chain, the same query loop', () => {
    // `cast disassemble` of it is the listing in reader.ts (checked 2026-12-16).
    expect(ARBITRUM_READER_CODE).toBe(
      '0x4660805263a3b1b31d60e01b60005260206101806004600060646200c350fa3d602014161560d957632b407a8260e01b600052600161' +
        '0180510360045260206100a06024600060646200c350fa3d602014161560d9574360c0524260e0524861010052416101205244610140' +
        '524561016052600035316101a0526101c060205b8036111560d057806020013560005280608001356004528060a00135602452806' +
        '0c00135604452606082602001826040013560008435620186a0fa81606001353d14168252906080019060e001607f565b5060809003' +
        '6080f35b60006000fd',
    );
    expect(readerCode('arbitrum')).toBe(ARBITRUM_READER_CODE);
    expect(readerCode('ethereum')).toBe(READER_CODE);
    // No BLOBBASEFEE (0x4a) and no BLOCKHASH (0x40) in it: an opcode at a position that is not push data.
    const ops: number[] = [];
    const bytes = ARBITRUM_READER_CODE.slice(2).match(/../gu)?.map((h) => Number.parseInt(h, 16)) ?? [];
    for (let i = 0; i < bytes.length; i++) {
      const op = bytes[i] as number;
      ops.push(op);
      if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
    }
    expect(ops).not.toContain(0x4a);
    expect(ops).not.toContain(0x40);
    // The query loop is the Ethereum reader's, byte for byte, but for its two jump targets.
    const loop = (code: string) => code.slice(code.indexOf('600035316101a052'), code.indexOf('5b50608090036080f3') + 18).replace(/60(?:8b|d0|3a|7f)(?=57|56)/gu, '60__');
    expect(loop(ARBITRUM_READER_CODE)).toBe(loop(READER_CODE));
  });

  it('its selectors are ArbSys’s, at 0x64', () => {
    expect(ARBSYS_ADDRESS).toBe(`0x${'00'.repeat(19)}64`);
    expect(ARBSYS_SELECTORS.arbBlockNumber).toBe(keccak256(toHex('arbBlockNumber()')).slice(0, 10));
    expect(ARBSYS_SELECTORS.arbBlockHash).toBe(keccak256(toHex('arbBlockHash(uint256)')).slice(0, 10));
    expect(ARBITRUM_READER_CODE).toContain(`63${ARBSYS_SELECTORS.arbBlockNumber.slice(2)}60e01b`);
    expect(ARBITRUM_READER_CODE).toContain(`63${ARBSYS_SELECTORS.arbBlockHash.slice(2)}60e01b`);
  });

  it('jumps only to JUMPDESTs; a program past 255 bytes gets two-byte jump targets', () => {
    const bytes = ARBITRUM_READER_CODE.slice(2).match(/../gu)?.map((h) => Number.parseInt(h, 16)) ?? [];
    const dests = new Set<number>();
    const targets: number[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const op = bytes[i] as number;
      if (op === 0x5b) dests.add(i);
      if (op === 0x60 && (bytes[i + 2] === 0x56 || bytes[i + 2] === 0x57)) targets.push(bytes[i + 1] as number);
      if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
    }
    // Two to `fail` (each ArbSys check), the loop's exit and its return.
    expect(targets.length).toBe(4);
    for (const t of targets) expect(dests.has(t)).toBe(true);
    const long = assemble([{ to: 'x' }, 'JUMP', ...Array.from({ length: 300 }, () => 'POP' as const), { label: 'x' }, 'JUMPDEST']);
    expect([...long.slice(0, 4)]).toEqual([0x61, 0x01, 0x30, 0x56]);
    expect(long[0x130]).toBe(0x5b);
  });

  it('its output: word 8 is arbBlockNumber, never read as a blob base fee; the Ethereum reading keeps its word 8 as the blob base fee', () => {
    const head = [421614n, 0xabn, 9_000_025n, 3n, 4n, BigInt(SEQUENCER), 1n, 7n, 1001n, 8n];
    const hex = `0x${head.map(w).join('')}`;
    expect(parseReading(hex, [], 'arbitrum')).toMatchObject({ number: 9_000_025n, arbBlockNumber: 1001n, blobBaseFee: null, coinbase: SEQUENCER, prevRandao: `0x${w(1n)}` });
    expect(parseReading(hex, [])).toMatchObject({ blobBaseFee: 1001n, arbBlockNumber: null });
  });
});

describe('the request on Arbitrum', () => {
  const plan = (over: Partial<RoundPlan> = {}): RoundPlan => ({
    chainId: ARBITRUM_CHAIN,
    family: 'arbitrum',
    user: USER,
    tx: { ...tx(), to: TO },
    base: arbHeader(1000n),
    blockSeconds: 1,
    prevRandao: `0x${'5e'.repeat(32)}`,
    readers: [`0x${'a1'.repeat(20)}`, `0x${'c3'.repeat(20)}`],
    helper: `0x${'b2'.repeat(20)}`,
    ...over,
  });

  it('the Arbitrum reader with its gas, no prevRandao sent, the sequencer as fee recipient even when the base block’s miner is another', () => {
    const delayed = { ...arbHeader(1000n), miner: '0x5555555555555555555555555555555555555555' };
    for (const base of [arbHeader(1000n), delayed]) {
      const p = plan({ base });
      const body = JSON.parse(roundBody(3, p, [{ kind: 'balance', token: LISTED_USDC }])) as Sim;
      const block = body.params[0].blockStateCalls[0];
      expect(block?.blockOverrides).toEqual({ number: '0x3e9', time: `0x${(base.timestamp + 1n).toString(16)}`, gasLimit: `0x${(1n << 50n).toString(16)}`, feeRecipient: ARBITRUM_SEQUENCER, baseFeePerGas: `0x${(20_000_000n).toString(16)}` });
      expect(block?.stateOverrides[p.helper]).toEqual({ code: ARBITRUM_READER_CODE });
      const gas = `0x${readerGasOn('arbitrum', 1).toString(16)}`;
      expect([block?.calls[0]?.gas, block?.calls[2]?.gas]).toEqual([gas, gas]);
      expect(roundGasLimits(p, [{ kind: 'balance', token: LISTED_USDC }])).toEqual([readerGasOn('arbitrum', 1), p.tx.gasLimit, readerGasOn('arbitrum', 1)]);
      expect(simulatedBlock(p)).toMatchObject({ feeRecipient: SEQUENCER, prevRandao: ARBITRUM_PREVRANDAO, number: 1001n });
    }
    expect(ARBITRUM_PREVRANDAO).toBe(`0x${w(1n)}`);
    expect(ARBITRUM_SEQUENCER).toBe(SEQUENCER);
  });

  it('on every other chain, unchanged: the base block’s miner, the random prevRandao, the first reader', () => {
    const p = plan({ chainId: 84532, family: 'ethereum', base: header(1000n), blockSeconds: 2 });
    const block = (JSON.parse(roundBody(3, p, [])) as Sim).params[0].blockStateCalls[0];
    expect(block?.blockOverrides.feeRecipient).toBe(header(1000n).miner);
    expect(block?.blockOverrides.prevRandao).toBe(p.prevRandao);
    expect(block?.stateOverrides[p.helper]).toEqual({ code: READER_CODE });
  });
});

describe('the header’s l1BlockNumber', () => {
  const json = (over: Record<string, unknown> = {}) => ({ number: '0x3e8', hash: `0x${'ab'.repeat(32)}`, timestamp: '0x10', gasLimit: '0x4000000000000', miner: SEQUENCER, baseFeePerGas: '0x1312d00', l1BlockNumber: '0x895440', ...over });
  it('read strictly on Arbitrum (refused when absent or not a quantity), ignored elsewhere', () => {
    expect(parseHeader(json() as never, 'arbitrum').l1BlockNumber).toBe(0x895440n);
    for (const bad of [undefined, null, '0x', '0x01', 5, '895440']) {
      const o = json({ l1BlockNumber: bad });
      if (bad === undefined) delete (o as Record<string, unknown>).l1BlockNumber;
      expect(() => parseHeader(o as never, 'arbitrum')).toThrow(/l1BlockNumber/u);
    }
    expect(parseHeader(json() as never)).not.toHaveProperty('l1BlockNumber');
    expect(parseHeader(json() as never, 'ethereum')).not.toHaveProperty('l1BlockNumber');
  });
});

describe('a run on a Nitro node (scripted)', () => {
  it('honest: the coin and the listed token read, the fee counted, the reads checked against Arbitrum’s own values', async () => {
    const eps = pair({ before: { native: 10n ** 18n, [ARB_USDC]: 7n }, change: { native: -5n } });
    const r = await run(eps);
    expect(r.kind, JSON.stringify(r, (_, v) => (typeof v === 'bigint' ? v.toString() : v))).toBe('ok');
    if (r.kind !== 'ok') return;
    // The simulated base fee is the header's 20,000,000 (under the cap), no tip.
    expect(r.feePaidWei).toBe(50_000n * 20_000_000n);
    expect(r.deltas.map((d) => (d.asset.kind === 'native' ? 'native' : d.asset.token.toLowerCase()))).toEqual(['native', ARB_USDC]);
    for (const e of eps) {
      for (const s of sims(e)) {
        const block = s.params[0].blockStateCalls[0];
        expect(block?.blockOverrides.feeRecipient).toBe(SEQUENCER);
        expect(block?.blockOverrides).not.toHaveProperty('prevRandao');
        expect(block?.stateOverrides).toSatisfy((o: Record<string, { code?: string }>) => Object.values(o).some((v) => v.code === ARBITRUM_READER_CODE));
      }
    }
  });

  it('a base block made from a delayed message (its miner not the sequencer): the run still sends the sequencer, and passes', async () => {
    const headers = new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...arbHeader(1000n - BigInt(i)), miner: '0x5555555555555555555555555555555555555555' }]));
    const eps = pair({ headers });
    expect((await run(eps)).kind).toBe('ok');
    for (const s of sims(eps[0])) expect(s.params[0].blockStateCalls[0]?.blockOverrides.feeRecipient).toBe(SEQUENCER);
  });

  // Each lie on one provider (word index into the 10 header words), the other honest: no result.
  it.each([
    ['arbBlockNumber is not N + 1', 8, (x: string) => w(BigInt(`0x${x}`) + 1n)],
    ['arbBlockNumber is N (the base block itself)', 8, (x: string) => w(BigInt(`0x${x}`) - 1n)],
    ['arbBlockHash is not the base block’s hash', 1, () => 'cd'.repeat(32)],
    ['NUMBER is not the base block’s l1BlockNumber', 2, (x: string) => w(BigInt(`0x${x}`) + 1n)],
    ['NUMBER is the L2 number (an Ethereum-style simulator)', 2, () => w(1001n)],
    ['PREVRANDAO is not 1', 6, () => w(2n)],
    ['PREVRANDAO is 0', 6, () => w(0n)],
    ['COINBASE is not the sequencer', 5, () => w(BigInt('0x4200000000000000000000000000000000000011'))],
  ] as const)('%s, before or after the call: unavailable (malformed)', async (_name, i, lie) => {
    for (const side of [false, true]) {
      const eps = pair({}, { readingWords: (words, after) => void (after === side && (words[i] = lie(words[i] as string))) });
      expect(await run(eps)).toEqual(MALFORMED);
    }
  });

  it('a node that leaves the fee recipient as the base block’s miner (the simulated block or COINBASE): malformed', async () => {
    const delayed = '0x5555555555555555555555555555555555555555';
    const headers = new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...arbHeader(1000n - BigInt(i)), miner: delayed }]));
    const coinbase = pair({ headers }, { headers, readingWords: (words) => void (words[5] = w(BigInt(delayed))) });
    expect(await run(coinbase)).toEqual(MALFORMED);
    const block = pair({ headers });
    block[1].tamper = (a) => {
      const r = a.result as { miner: string }[] | undefined;
      if (Array.isArray(r) && r[0]) r[0].miner = delayed;
      return a;
    };
    expect(await run(block)).toEqual(MALFORMED);
  });

  it('a header without l1BlockNumber (from either provider): unavailable (malformed); two providers whose l1BlockNumber differ: stale', async () => {
    const without = new Map(Array.from({ length: 20 }, (_, i) => {
      const { l1BlockNumber: _l1, ...h } = arbHeader(1000n - BigInt(i));
      return [1000n - BigInt(i), h];
    }));
    expect(await run(pair({}, { headers: without }))).toEqual(MALFORMED);
    expect(await run(pair({ headers: without }))).toEqual(MALFORMED);
    const other = new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...arbHeader(1000n - BigInt(i)), l1BlockNumber: 1n }]));
    expect(await run(pair({}, { headers: other }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });

  it('an Ethereum-style node on the Arbitrum chain (BLOCKHASH’s and NUMBER’s answers, the randomness sent back): malformed; and the Arbitrum reading is never accepted on an Ethereum chain', async () => {
    // A node that answers the reader as geth would: NUMBER = N + 1, word 8 a blob base fee, PREVRANDAO as sent (none).
    const eth = pair({}, { family: 'ethereum' });
    // The fake geth node echoes the prevRandao override, which isn't sent on Arbitrum: it can't even answer.
    expect((await run(eth)).kind).toBe('unavailable');
    // A Nitro node's answers on an Ethereum-family chain (Base Sepolia): NUMBER is not N + 1.
    const nitroOnBase = [fakeEndpoint('https://a.example', world()), fakeEndpoint('https://b.example', world({ family: 'arbitrum', headers: new Map(Array.from({ length: 20 }, (_, i) => [1000n - BigInt(i), { ...header(1000n - BigInt(i)), l1BlockNumber: 5n }])) }))] as [FakeEndpoint, FakeEndpoint];
    expect(await previewSource({ chainId: 84532, endpoints: nitroOnBase, randomBytes: seededRandom() }).run({ chainId: 84532, from: USER, tx: txOf() }, signal())).toEqual(MALFORMED);
  });

  it('the reader call reverting (an ArbSys call that failed or answered another size): malformed', async () => {
    const eps = pair();
    eps[1].tamper = (a) => {
      const calls = (a.result as { calls: Record<string, unknown>[] }[] | undefined)?.[0]?.calls;
      if (calls?.[0]) Object.assign(calls[0], { status: '0x0', returnData: '0x', error: { code: 3, message: 'execution reverted' } });
      return a;
    };
    expect(await run(eps)).toEqual(MALFORMED);
  });

  it('the per-transaction limit is 32,000,000 there: one gas more is not tried (the transaction’s doing, no call)', async () => {
    const eps = pair();
    expect(await run(eps, tx({ gasLimit: 32_000_001n }))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(eps.flatMap((e) => e.bodies)).toEqual([]);
    expect((await run(pair(), tx({ gasLimit: 32_000_000n }))).kind).toBe('ok');
  });
});
