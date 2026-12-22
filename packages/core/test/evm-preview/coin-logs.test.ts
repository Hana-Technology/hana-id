// The logs that say the coin moved. A simulator adds synthetic ones from 0xeeee…eeee when asked (`traceTransfers`); a
// chain with EIP-7708 ("ETH transfers emit a log", live on Ethereum Sepolia since 2026-10-06) writes real ones from
// 0xffff…fffe. Neither is a token: the engine once took the second for one, couldn't read its balance, and an ordinary
// send on Sepolia got the amber "couldn't try this out first" line. The first half replays real Sepolia answers of two
// different clients (recordings-sepolia-coin-logs.json); the second scripts nodes (fake-node.ts). No network.
import { readFileSync } from 'node:fs';
import { hexToBytes, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { summarizeApproval } from '../../src/decode/summary.ts';
import { NATIVE_LOG_ADDRESS, SYSTEM_LOG_ADDRESS, TRANSFER_TOPIC, isCoinLog, nominateEmitters, nominateItems, nominatePermissions, nominateTokens, unmeasuredChange } from '../../src/evm-preview/discover.ts';
import type { SimLog } from '../../src/evm-preview/parse.ts';
import { PREVIEW_CHAINS } from '../../src/evm-preview/limits.ts';
import { SLOT_READER_CODE } from '../../src/evm-preview/reader.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { NO_PREVIEW, type PreviewView, previewKind, previewView } from '../../src/evm-preview/view.ts';
import { APPROVAL, CHAIN, LISTED_USDC, type Log, SYSTEM, UNLISTED, USER, type World, fakeEndpoint, seededRandom, transferLog, word, world } from './fake-node.ts';

const SEPOLIA = 11155111;
const DEAD = '0x000000000000000000000000000000000000dead';
const SENDER = `0x${'a'.repeat(40)}`;
const WETH = '0xfff9976782d46cc05630d1f6ebab18b2324d6b14';
const UNUSED = '0x9f1c3f0d5a7b2e4d6c8a0b1c2d3e4f5061728394';
const w = (n: bigint) => n.toString(16).padStart(64, '0');

interface Sent { from: string; to: string; value: bigint; gas: bigint; data: string }

/** The user's transaction as the window has it: unsigned bytes, read by the real decoder. */
function decodedOf(s: Sent, chainId = SEPOLIA, maxFeePerGas = 3_000_000_000n): DecodedApproval & { kind: 'evm_tx' } {
  const bytes = serializeTransaction({ type: 'eip1559', chainId, nonce: 7, gas: s.gas, to: s.to as `0x${string}`, value: s.value, data: s.data as `0x${string}`, maxFeePerGas, maxPriorityFeePerGas: 1_000_000n });
  return { kind: 'evm_tx', chainId, tx: decodeEvmTransaction(hexToBytes(bytes)) };
}
/** What the window's card for the transaction shows after `run`. */
function shown(s: Sent, run: PreviewRun, chainId = SEPOLIA): { kind: ReturnType<typeof previewKind>; view: PreviewView } {
  const d = decodedOf(s, chainId);
  const summary = summarizeApproval(d, { address: s.from });
  return { kind: previewKind(summary, d, Object.keys(PREVIEW_CHAINS).map(Number)), view: previewView(summary, d, run) };
}
const lines = (v: PreviewView) => v.lines.map((l) => l.code);
const rows = (v: PreviewView) => v.rows.map((r) => [r.direction, r.token.kind === 'native' ? 'coin' : r.token.id.toLowerCase(), r.units]);
const moved = (run: PreviewRun) => {
  if (run.kind !== 'ok' && run.kind !== 'partial') throw new Error(`no result: ${run.kind}`);
  return run.deltas.map((d) => [d.asset.kind === 'native' ? 'coin' : d.asset.token.toLowerCase(), d.after - d.before + (d.asset.kind === 'native' ? run.feePaidWei : 0n)] as const).filter(([, n]) => n !== 0n);
};

// ---- real Sepolia answers ----

interface Rec { url: string; asked: 'before' | 'after' | 'both'; request: { id: number; method: string; params: unknown[] }; answer: string }
const RECORDS = (JSON.parse(readFileSync(new URL('./recordings-sepolia-coin-logs.json', import.meta.url), 'utf8')) as { records: Rec[] }).records;
const URLS = [...new Set(RECORDS.map((r) => r.url))] as [string, string];

/**
 * A provider that answers exactly the recorded requests, byte for byte, and nothing else. The recordings are from before
 * the reads asked for the slot number too: that query is taken out of a simulation's request before the look-up, and its
 * answer, the one part not recorded, added after: the slot the recorded simulated block itself says. (Real answers to
 * that query: slot-number.test.ts.)
 */
const recorded = (url: string): PreviewTransport => ({
  name: url,
  async send(body) {
    const asked = JSON.parse(body) as { method: string; params: [{ blockStateCalls: { blockOverrides: { baseFeePerGas: string }; stateOverrides: Record<string, { code?: string; balance?: string }>; calls: { from: string; gas: string; input: string }[] }[] }] };
    const block = asked.method === 'eth_simulateV1' ? asked.params[0].blockStateCalls[0] : undefined;
    const slotReader = Object.entries(block?.stateOverrides ?? {}).find(([, o]) => o.code === SLOT_READER_CODE)?.[0];
    if (block && slotReader !== undefined) {
      delete block.stateOverrides[slotReader];
      for (const i of [0, 2]) {
        const read = block.calls[i] as { from: string; gas: string; input: string };
        const sender = block.stateOverrides[read.from] as { balance: string };
        expect(read.input.slice(-448, -384)).toBe(slotReader.slice(2).padStart(64, '0'));
        read.input = read.input.slice(0, -448);
        read.gas = `0x${(BigInt(read.gas) - 110_000n).toString(16)}`;
        sender.balance = `0x${(BigInt(sender.balance) - 110_000n * BigInt(block.blockOverrides.baseFeePerGas)).toString(16)}`;
      }
    }
    const hit = RECORDS.find((r) => r.url === url && JSON.stringify(r.request) === JSON.stringify(asked));
    if (!hit) throw new Error('not recorded');
    if (slotReader === undefined) return hit.answer;
    const answer = JSON.parse(hit.answer) as { result: { slotNumber: string; calls: { returnData: string }[] }[] };
    const [sim] = answer.result;
    if (!sim) throw new Error('no simulated block');
    for (const i of [0, 2]) (sim.calls[i] as { returnData: string }).returnData += [1n, BigInt(sim.slotNumber), 0n, 0n].map(w).join('');
    return JSON.stringify(answer);
  },
});
const replay = (s: Sent) => previewSource({ chainId: SEPOLIA, endpoints: [recorded(URLS[0]), recorded(URLS[1])], randomBytes: seededRandom(7708) }).run({ chainId: SEPOLIA, from: s.from, tx: decodedOf(s).tx }, new AbortController().signal);

const SEND: Sent = { from: SENDER, to: DEAD, value: 1n, gas: 21_000n, data: '0x' };

describe('real Sepolia answers (reth and Nethermind)', () => {
  type SimAnswer = { result: { calls: { status: string; returnData: string; logs: { address: string; topics: string[]; data: string }[] }[] }[] };
  const simulations = RECORDS.filter((r) => r.request.method === 'eth_simulateV1');
  const user = (r: Rec) => (JSON.parse(r.answer) as SimAnswer).result[0]?.calls[1];

  it('both clients log a coin move from EIP-7708\'s address only, in its one shape', () => {
    for (const url of URLS) {
      const coin = simulations.filter((r) => r.url === url).flatMap((r) => user(r)?.logs ?? []).filter((l) => l.topics[0] === TRANSFER_TOPIC);
      expect(coin.length, url).toBeGreaterThan(0);
      for (const l of coin) {
        expect(l.address.toLowerCase()).toBe(SYSTEM_LOG_ADDRESS);
        expect(isCoinLog({ ...l, address: l.address.toLowerCase() })).toBe(true);
      }
    }
  });

  it('what went wrong: asked for the balance of that address as a token, both answer nothing', () => {
    const asked = simulations.filter((r) => r.asked === 'before');
    expect(new Set(asked.map((r) => r.url)).size).toBe(2);
    for (const r of asked) {
      const read = (r.request.params[0] as { blockStateCalls: { calls: { input: string }[] }[] }).blockStateCalls[0]?.calls[0]?.input ?? '';
      const queries = (read.slice(2 + 64).match(/.{448}/gu) ?? []).map((x) => `0x${x.slice(24, 64)}`);
      const at = queries.indexOf(SYSTEM_LOG_ADDRESS);
      expect(at).toBeGreaterThanOrEqual(0);
      const out = (JSON.parse(r.answer) as SimAnswer).result[0]?.calls[0]?.returnData.slice(2) ?? '';
      // The reader's flag for that query (10 header words, 4 a query): the call didn't answer a balance.
      expect(out.slice(64 * (10 + 4 * at), 64 * (11 + 4 * at))).toBe(w(0n));
    }
  });

  it('a coin send: tried, exactly the amount leaves, and the exact card stays silent', async () => {
    const run = await replay(SEND);
    expect(run).toMatchObject({ kind: 'ok', gasUsed: 21_000n });
    expect(moved(run)).toEqual([['coin', -1n]]);
    expect(shown(SEND, run)).toEqual({ kind: 'check', view: NO_PREVIEW });
  });

  it('a send of nothing to oneself: no log, nothing moves', async () => {
    const s: Sent = { ...SEND, to: SENDER, value: 0n };
    const run = await replay(s);
    expect(run).toMatchObject({ kind: 'ok', gasUsed: 12_000n });
    expect(moved(run)).toEqual([]);
    const { kind, view } = shown(s, run);
    expect([kind, rows(view), lines(view)]).toEqual(['estimate', [], ['nothing_found']]);
  });

  it('a WETH9 deposit with enough gas: the coin out and the wrapped coin in, complete', async () => {
    const s: Sent = { ...SEND, to: WETH, gas: 200_000n, data: '0xd0e30db0' };
    const run = await replay(s);
    expect(run.kind).toBe('ok');
    expect(moved(run)).toEqual([['coin', -1n], [WETH, 1n]]);
    const { kind, view } = shown(s, run);
    expect([kind, view.complete, rows(view), lines(view)]).toEqual(['estimate', true, [['out', 'coin', 1n], ['in', WETH, 1n]], []]);
  });

  it('a WETH9 deposit with the gas it needed before (60,000): it would fail, and the window says so', async () => {
    const s: Sent = { ...SEND, to: WETH, gas: 60_000n, data: '0xd0e30db0' };
    const run = await replay(s);
    expect(run).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    expect(lines(shown(s, run).view)).toEqual(['would_fail']);
  });

  it('a send to a new address: fails with 21,000 gas, and says so; tried and silent with enough', async () => {
    const low: Sent = { ...SEND, to: UNUSED };
    const failed = await replay(low);
    expect(failed).toMatchObject({ kind: 'reverted', why: 'out_of_gas' });
    expect(lines(shown(low, failed).view)).toEqual(['would_fail']);
    const enough: Sent = { ...low, gas: 250_000n };
    const run = await replay(enough);
    expect(run).toMatchObject({ kind: 'ok', gasUsed: 204_600n });
    expect(moved(run)).toEqual([['coin', -1n]]);
    expect(shown(enough, run).view).toEqual(NO_PREVIEW);
  });

  it('coin arriving from a contract (a WETH9 withdraw): both sides read; its Withdrawal log still keeps the run partial', async () => {
    const s: Sent = { from: DEAD, to: WETH, value: 0n, gas: 100_000n, data: `0x2e1a7d4d${w(1n)}` };
    const run = await replay(s);
    expect(run.kind).toBe('partial');
    expect(moved(run)).toEqual([['coin', 1n], [WETH, -1n]]);
  });
});

// ---- exactly those logs, and nothing else ----

const systemLog = (from: string, to: string, value: bigint): Log => transferLog(SYSTEM, from, to, value);

describe('isCoinLog', () => {
  const log = systemLog(USER, DEAD, 5n);
  it('is EIP-7708\'s log from exactly its address, and any synthetic one from exactly 0xeeee…', () => {
    expect(SYSTEM).toBe(SYSTEM_LOG_ADDRESS);
    expect(isCoinLog(log)).toBe(true);
    expect(isCoinLog(transferLog(NATIVE_LOG_ADDRESS, USER, DEAD, 5n))).toBe(true);
  });

  it.each([
    ['one off', `0x${'f'.repeat(39)}d`],
    ['the all-ones address', `0x${'f'.repeat(40)}`],
    ['one digit short of it at the start', `0xe${'f'.repeat(38)}e`],
    ['one off the synthetic address', `0x${'e'.repeat(39)}f`],
    ['a listed token', LISTED_USDC],
    ['a token of anyone\'s', UNLISTED],
  ])('not the same log from another address: %s; it nominates that address', (_, address) => {
    const other = { ...log, address };
    expect(isCoinLog(other)).toBe(false);
    expect(nominateTokens([log, other], USER)).toEqual([address]);
  });

  const odd: [string, SimLog][] = [
    ['two topics', { ...log, topics: log.topics.slice(0, 2) }],
    ['four topics (an item\'s Transfer)', { ...log, topics: [...log.topics, `0x${w(1n)}`] }],
    ['another event', { ...log, topics: [APPROVAL, ...log.topics.slice(1)] }],
    ['a sender word that is no address', { ...log, topics: [TRANSFER_TOPIC, `0x${'1'.repeat(64)}`, word(USER)] }],
    ['no data', { ...log, data: '0x' }],
    ['two words of data', { ...log, data: `0x${w(5n)}${w(5n)}` }],
  ];
  it.each(odd)('not another log from the system address: %s; it is read as any contract\'s', (_, l) => {
    expect(isCoinLog(l)).toBe(false);
    const nominated = [...nominateTokens([l], USER), ...nominateItems([l], USER), ...nominatePermissions([l], USER), ...nominateEmitters([l], USER)];
    expect(nominated.length).toBeGreaterThan(0);
    // Its token can't be read (no result), or the run is partial.
    expect(nominateTokens([l], USER).length > 0 || unmeasuredChange([l], USER)).toBe(true);
  });
  it.each(odd)('end to end, such a log never gives a complete run: %s', async (_, l) => {
    const run = await runOn(world({ user: { kind: 'ok', gasUsed: 21_000n, logs: [l as Log] }, change: { native: -5n } }));
    expect(run.kind === 'partial' || (run.kind === 'unavailable' && run.cause === 'transaction')).toBe(true);
  });
});

const COIN: Sent = { from: USER, to: DEAD, value: 5n, gas: 21_000n, data: '0x' };
const CALL: Sent = { from: USER, to: '0x2222222222222222222222222222222222222222', value: 5n, gas: 200_000n, data: '0xdeadbeef' };
/** The transaction run by the scripted nodes `a` and `b` (one world for both by default). */
const runOn = (a: World, b: World = a, s: Sent = COIN): Promise<PreviewRun> =>
  previewSource({ chainId: CHAIN, endpoints: [fakeEndpoint('a', a), fakeEndpoint('b', b)], randomBytes: seededRandom(), harmlessNotes: {} }).run({ chainId: CHAIN, from: USER, tx: decodedOf(s, CHAIN).tx }, new AbortController().signal);
const ok = (logs: Log[], change: Record<string, bigint>): World => world({ user: { kind: 'ok', gasUsed: 21_000n, logs }, change });
const synthetic = transferLog(NATIVE_LOG_ADDRESS, USER, DEAD, 5n);
const real = systemLog(USER, DEAD, 5n);

describe('the coin\'s logs through the engine', () => {
  it('no log, either form, or both at once give the same run: nothing counts twice, whichever each node writes', async () => {
    const forms = [[], [synthetic], [real], [synthetic, real], [real, synthetic]];
    const first = await runOn(ok([], { native: -5n }));
    expect(moved(first)).toEqual([['coin', -5n]]);
    for (const a of forms) for (const b of forms) expect(await runOn(ok(a, { native: -5n }), ok(b, { native: -5n }))).toEqual(first);
    expect(shown(COIN, first, CHAIN).view).toEqual(NO_PREVIEW);
  });

  it('the amount is the balance\'s, never the log\'s: more leaving than the card says is still red', async () => {
    const run = await runOn(ok([real], { native: -500n }));
    expect(moved(run)).toEqual([['coin', -500n]]);
    expect(lines(shown(COIN, run, CHAIN).view)).toEqual(['more_leaving']);
  });

  it('a token leaving beside the coin is still read and shown', async () => {
    const drain = ok([real, transferLog(LISTED_USDC, USER, DEAD, 7n), transferLog(UNLISTED, USER, DEAD, 9n)], { native: -5n, [LISTED_USDC]: -7n, [UNLISTED]: -9n });
    drain.before[UNLISTED] = 100n;
    const run = await runOn(drain);
    expect(moved(run)).toEqual([['coin', -5n], [LISTED_USDC, -7n], [UNLISTED, -9n]]);
    expect(lines(shown(COIN, run, CHAIN).view)).toEqual(['more_leaving']);
  });

  it('a token that copies the log from its own address stays a token: unreadable, there is still no result', async () => {
    const w1 = ok([real, transferLog(UNLISTED, USER, DEAD, 5n)], { native: -5n });
    w1.unreadable.add(UNLISTED);
    const run = await runOn(w1);
    expect(run).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
    expect(lines(shown(COIN, run, CHAIN).view)).toEqual(['not_tried']);
  });

  it('an unmeasured change beside the coin still makes the run partial', async () => {
    const other: Log = { address: UNLISTED, topics: [`0x${'12'.repeat(32)}`, word(USER)], data: '0x' };
    expect((await runOn(ok([real, other], { native: -5n }), undefined, CALL)).kind).toBe('partial');
  });

  it('coin arriving from a contract is a row in, from the balance', async () => {
    const run = await runOn(ok([real, systemLog(CALL.to, USER, 50n)], { native: 45n }), undefined, CALL);
    expect(rows(shown(CALL, run, CHAIN).view)).toEqual([['in', 'coin', 45n]]);
  });
});
