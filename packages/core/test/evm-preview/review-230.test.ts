// The independent security review of PR 230 (2026-12-08): each finding as a test, written against the code the review
// read before it was fixed (D976's dated block "After the security review of PR 230"). The anvil lane has the same
// cases on a real EVM (test-anvil/evm-preview/engine.test.ts, "after the review").
import { encodeFunctionData, hexToBytes, parseAbiItem, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { type ApprovalSummary, summarizeApproval } from '../../src/decode/summary.ts';
import { classifyError } from '../../src/evm-preview/measure.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { NO_PREVIEW, previewView, previewWanted } from '../../src/evm-preview/view.ts';
import { CHAIN, type FakeEndpoint, LISTED_USDC, type Log, UNLISTED, USER, type World, fakeEndpoint, header, seededRandom, transferLog, txOf, word, world } from './fake-node.ts';

const signal = () => new AbortController().signal;
const OTHER = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const MAX = (1n << 256n) - 1n;

function pair(a: Partial<World> = {}, b: Partial<World> = a, tamperB?: FakeEndpoint['tamper']): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', world(a)), fakeEndpoint('https://b.example', world(b), tamperB)];
}
const run = (eps: [PreviewTransport, PreviewTransport], s: AbortSignal = signal()): Promise<PreviewRun> =>
  previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx: txOf() }, s);
const okWith = (logs: Log[], over: Partial<World> = {}): Partial<World> => ({ user: { kind: 'ok', gasUsed: 50_000n, logs }, ...over });

/** Event topics (keccak256 of each signature; checked against the well-known values). */
const TOPIC = {
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  approval: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925',
  approvalForAll: '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31',
  transferSingle: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
  transferBatch: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
  permit2Approval: '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b',
  permit2Permit: '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec',
};
const one = `0x${'1'.padStart(64, '0')}`;
const log = (topics: string[], address = UNLISTED): Log => ({ address, topics, data: '0x' });

/** The user's transaction to `to` with `data`, signed bytes decoded by the real decoder, as the window has it. */
function decodedOf(data: string, value = 0n, to = UNLISTED): DecodedApproval {
  const bytes = serializeTransaction({ type: 'eip1559', chainId: CHAIN, nonce: 7, gas: 200_000n, to: to as `0x${string}`, value, data: data as `0x${string}`, maxFeePerGas: 3_000_000n, maxPriorityFeePerGas: 100_000n });
  return { kind: 'evm_tx', chainId: CHAIN, tx: decodeEvmTransaction(hexToBytes(bytes)) };
}
const enc = (signature: string, args: readonly unknown[]): string => encodeFunctionData({ abi: [parseAbiItem(`function ${signature}`)], args } as unknown as Parameters<typeof encodeFunctionData>[0]);
const summaryOf = (d: DecodedApproval): ApprovalSummary => summarizeApproval(d, { address: USER });
const NOTHING: PreviewRun = { kind: 'ok', baseBlock: 1n, gasUsed: 30_000n, feePaidWei: 30_000n, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - 30_000n }] };

describe('finding 1a: no preview beside calls whose effect isn\'t a balance (the engine reads only coin and ERC-20 balances)', () => {
  const zeroWords = (n: number) => '00'.repeat(32 * n);
  const cases: [string, string][] = [
    ['approve, unlimited, of an unlisted token', enc('approve(address,uint256)', [SPENDER, MAX])],
    ['increaseAllowance', enc('increaseAllowance(address,uint256)', [SPENDER, 5n])],
    ['decreaseAllowance', enc('decreaseAllowance(address,uint256)', [SPENDER, 5n])],
    ['setApprovalForAll', enc('setApprovalForAll(address,bool)', [SPENDER, true])],
    ['ERC-2612 permit', enc('permit(address,address,uint256,uint256,uint8,bytes32,bytes32)', [USER, SPENDER, MAX, MAX, 27, `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`])],
    ['DAI-style permit', enc('permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)', [USER, SPENDER, 0n, MAX, true, 27, `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`])],
    ['Permit2 approve', enc('approve(address,address,uint160,uint48)', [LISTED_USDC, SPENDER, (1n << 160n) - 1n, 0])],
    ['Permit2 permit (single)', `0x2b67b570${zeroWords(8)}`],
    ['Permit2 permit (batch)', `0x2a2d80d1${zeroWords(8)}`],
    ['transferFrom of an unlisted contract (an NFT, or a token)', enc('transferFrom(address,address,uint256)', [USER, SPENDER, 1n])],
    ['ERC-721 safeTransferFrom', enc('safeTransferFrom(address,address,uint256)', [USER, SPENDER, 1n])],
    ['ERC-721 safeTransferFrom with data', enc('safeTransferFrom(address,address,uint256,bytes)', [USER, SPENDER, 1n, '0x'])],
    ['ERC-1155 safeTransferFrom', enc('safeTransferFrom(address,address,uint256,uint256,bytes)', [USER, SPENDER, 1n, 1n, '0x'])],
    ['ERC-1155 safeBatchTransferFrom', enc('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', [USER, SPENDER, [1n], [1n], '0x'])],
  ];
  for (const [what, data] of cases) {
    it(what, () => {
      const d = decodedOf(data);
      const s = summaryOf(d);
      expect(previewWanted(s, d, [CHAIN])).toBe(false);
      expect(previewView(s, d, NOTHING)).toEqual(NO_PREVIEW);
      expect(previewView(s, d, 'loading')).toEqual(NO_PREVIEW);
    });
  }
  it('control: an unknown call still gets one, and a call sending coin with it', () => {
    for (const d of [decodedOf('0xdeadbeef'), decodedOf('0xdeadbeef', 10n ** 15n)]) expect(previewWanted(summaryOf(d), d, [CHAIN]), d.kind).toBe(true);
  });
  it('a one-row "maybe more" card of a token, or of coin arriving, gets none (only a coin row leaving)', () => {
    const d = decodedOf('0xdeadbeef', 10n ** 15n);
    const s = summaryOf(d);
    const only = s.movements?.[0];
    expect(only?.maybeMore).toBe(true);
    if (!only) return;
    for (const m of [{ ...only, direction: 'in' as const }, { ...only, token: { kind: 'token' as const, symbol: 'X', id: UNLISTED } }]) {
      const bent = { ...s, movements: [m] } as unknown as ApprovalSummary;
      expect(previewWanted(bent, d, [CHAIN])).toBe(false);
      expect(previewView(bent, d, NOTHING)).toEqual(NO_PREVIEW);
    }
  });
});

describe('finding 1b: logs of changes the engine doesn\'t measure make the run "partial", never "nothing found"', () => {
  const partialCases: [string, Log][] = [
    ['an ERC-20 Approval by the user', log([TOPIC.approval, word(USER), word(SPENDER)])],
    ['an ERC-721 Approval by the user', log([TOPIC.approval, word(USER), word(SPENDER), one])],
    ['an ApprovalForAll by the user', log([TOPIC.approvalForAll, word(USER), word(SPENDER)])],
    ['an ERC-721 Transfer from the user', log([TOPIC.transfer, word(USER), word(OTHER), one])],
    ['an ERC-721 Transfer to the user', log([TOPIC.transfer, word(OTHER), word(USER), one])],
    ['a TransferSingle from the user', log([TOPIC.transferSingle, word(OTHER), word(USER), word(OTHER)])],
    ['a TransferSingle to the user', log([TOPIC.transferSingle, word(OTHER), word(OTHER), word(USER)])],
    ['a TransferBatch from the user', log([TOPIC.transferBatch, word(OTHER), word(USER), word(OTHER)])],
    ['a Permit2 Approval by the user', log([TOPIC.permit2Approval, word(USER), word(LISTED_USDC), word(SPENDER)])],
    ['a Permit2 Permit by the user', log([TOPIC.permit2Permit, word(USER), word(LISTED_USDC), word(SPENDER)])],
    ['an Approval it can\'t attribute (2 topics)', log([TOPIC.approval, word(OTHER)])],
    ['a Transfer it can\'t attribute (1 topic)', log([TOPIC.transfer])],
    ['a TransferBatch it can\'t attribute (3 topics)', log([TOPIC.transferBatch, word(OTHER), word(OTHER)])],
  ];
  for (const [what, l] of partialCases) {
    it(what, async () => {
      const r = await run(pair(okWith([l])));
      expect(r.kind).toBe('partial');
      if (r.kind !== 'partial') return;
      expect(r.deltas.length).toBeGreaterThan(0);
      const d = decodedOf('0xdeadbeef');
      const v = previewView(summaryOf(d), d, r);
      expect(v.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
      expect(v.lines.map((x) => x.code)).not.toContain('nothing_found');
    });
  }
  it('others\' approvals and NFTs, and ERC-20 Transfers, leave the run complete', async () => {
    for (const l of [log([TOPIC.approval, word(OTHER), word(USER)]), log([TOPIC.approvalForAll, word(OTHER), word(USER)]), log([TOPIC.transfer, word(OTHER), word(SPENDER), one]), log([TOPIC.transferSingle, word(USER), word(OTHER), word(OTHER)])]) {
      expect((await run(pair(okWith([l])))).kind, l.topics[0]).toBe('ok');
    }
  });
  it('the two providers must still agree: one sees the log, one doesn\'t: disagree', async () => {
    expect(await run(pair(okWith([log([TOPIC.approvalForAll, word(USER), word(SPENDER)])]), okWith([])))).toEqual({ kind: 'disagree' });
  });
  it('round 2 whose logs differ from round 1 (now partial, or no longer): malformed', async () => {
    const swapLogs = [transferLog(UNLISTED, OTHER, USER, 7n)];
    const grant = log([TOPIC.approvalForAll, word(USER), word(SPENDER)]);
    for (const [first, second] of [[swapLogs, [...swapLogs, grant]], [[...swapLogs, grant], swapLogs]]) {
      let n = 0;
      const eps = pair(okWith(first as Log[]), okWith(first as Log[]), (a, body) => {
        if (!body.includes('eth_simulateV1') || ++n < 2) return a;
        const calls = ((a.result as Record<string, unknown>[])[0] as { calls: Record<string, unknown>[] }).calls;
        (calls[1] as { logs: unknown[] }).logs = (second as Log[]).map((l, i) => ({ ...l, blockNumber: '0x3e9', logIndex: `0x${i.toString(16)}`, transactionIndex: '0x1', removed: false }));
        return a;
      });
      expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
    }
  });
  it('a partial run keeps its rows and the red "more leaving" line; "not measured" follows it, and "nothing found" never shows', async () => {
    const r = await run(pair(okWith([log([TOPIC.approvalForAll, word(USER), word(SPENDER)]), transferLog(LISTED_USDC, USER, OTHER, 5n)], { change: { [LISTED_USDC]: -5n } })));
    expect(r.kind).toBe('partial');
    const d = decodedOf('0xdeadbeef', 10n ** 15n);
    const v = previewView(summaryOf(d), d, r);
    expect(v.lines).toEqual([{ level: 'danger', code: 'more_leaving' }, { level: 'warning', code: 'not_measured' }]);
    expect(v.rows.map((x) => [x.direction, x.token.kind])).toEqual([['out', 'listed']]);
  });
});

describe('finding 2: one provider alone can\'t force "too many"', () => {
  const swap = okWith([transferLog(LISTED_USDC, USER, OTHER, 5n), transferLog(UNLISTED, OTHER, USER, 7n)], { change: { [LISTED_USDC]: -5n, [UNLISTED]: 7n } });
  const fakes = Array.from({ length: 19 }, (_, i) => transferLog(`0x${(i + 1).toString(16).padStart(40, '9')}`, USER, OTHER, 1n));
  it('an honest provider and one inventing 19 Transfer logs: unavailable, not too many and not disagree', async () => {
    const liar = okWith([...(swap.user as { logs: Log[] }).logs, ...fakes], { change: swap.change as Record<string, bigint> });
    const eps = pair(swap, liar);
    expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
    expect(eps.map((e) => e.bodies.length)).toEqual([2, 2]);
  });
  it('both over the cap on their own: too many', async () => {
    const both = okWith(fakes.concat(fakes.slice(0, 1).map((l) => ({ ...l, address: OTHER }))));
    expect(await run(pair(both))).toEqual({ kind: 'too_many', baseBlock: 1000n });
  });
});

describe('finding 3: "short of funds" only when the error names the user', () => {
  it('a message without the address, or naming another: refused; naming the user: would fail', () => {
    for (const [code, message] of [[-38014, 'Insufficient funds to pay for gas fees and value for a transaction'], [-32003, 'Insufficient funds for gas * price + value'], [-32000, `insufficient funds for gas * price + value: address ${OTHER} have 0 want 1`]] as const) {
      expect(classifyError({ code, message }, USER), message).toEqual({ kind: 'unavailable', why: 'refused' });
    }
    // geth names the sender, checksummed; the engine compares without case.
    const geth = `err: insufficient funds for gas * price + value: address ${SPENDER} have 0 want 1 (supplied gas 200000)`;
    expect(classifyError({ code: -38014, message: geth }, SPENDER.toLowerCase())).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    expect(classifyError({ code: -32000, message: geth }, SPENDER.toLowerCase())).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    expect(classifyError({ code: -32603, message: geth }, SPENDER.toLowerCase())).toEqual({ kind: 'unavailable', why: 'refused' });
    // The address must stand alone: not inside a longer hex string.
    expect(classifyError({ code: -38014, message: `insufficient funds: 0x${'1'.repeat(64)}` }, USER)).toEqual({ kind: 'unavailable', why: 'refused' });
  });
});

describe('finding 6: the user is the base block\'s fee recipient', () => {
  it('unavailable: the fee the user pays would come back to them as a false coin "in" row', async () => {
    const headers = new Map([...world().headers].map(([n, h]) => [n, { ...h, miner: USER }]));
    expect(await run(pair({ headers }))).toEqual({ kind: 'unavailable', why: 'unsupported' });
  });
});

describe('finding 7: a transport that ignores the abort signal can\'t hang the run', () => {
  it('the run ends with timeout when the signal fires', async () => {
    const [a] = pair();
    const stuck: PreviewTransport = { name: 'https://stuck.example', send: () => new Promise<string>(() => undefined) };
    const started = Date.now();
    const r = await Promise.race([run([a, stuck], AbortSignal.timeout(50)), new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 2000))]);
    expect(r).toEqual({ kind: 'unavailable', why: 'timeout' });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe('finding 8: base blocks that differ are "stale", not the amber "disagree"', () => {
  it('another hash for block N (a reorg, or a lagging provider): unavailable, stale', async () => {
    const other = new Map([...world().headers].map(([n, h]) => [n, { ...h, hash: header(n, 'c').hash }]));
    expect(await run(pair({}, { headers: other }))).toEqual({ kind: 'unavailable', why: 'stale' });
  });
  it('the same block, different results: still disagree', async () => {
    expect(await run(pair({ change: { native: -5n } }, { change: { native: -6n } }))).toEqual({ kind: 'disagree' });
  });
});

describe('finding 10: gaps the review\'s mutations found', () => {
  it('a token only provider B nominates is read from both and shown', async () => {
    const swapLogs = [transferLog(UNLISTED, OTHER, USER, 7n)];
    const eps = pair(okWith([], { change: { [UNLISTED]: 7n } }), okWith(swapLogs, { change: { [UNLISTED]: 7n } }));
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.deltas.find((d) => d.asset.kind === 'erc20' && d.asset.token.toLowerCase() === UNLISTED)).toMatchObject({ before: 0n, after: 7n });
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
  });
  it('all the gas used but with return data (anvil\'s "execution failed"): a revert, not out of gas', async () => {
    const reverted = { kind: 'revert' as const, gasUsed: 200_000n, returnData: '0x4e487b710000000000000000000000000000000000000000000000000000000000000011', message: 'execution failed' };
    expect(await run(pair({ user: reverted, dialect: 'anvil' }))).toMatchObject({ kind: 'reverted', why: 'revert' });
  });
  it('a provider that answers another number for block N: malformed', async () => {
    const ahead = { latest: 1001n, headers: new Map([...world().headers, [1001n, header(1001n)]]) };
    const eps = pair({}, ahead, (a, body) => {
      if (!body.includes('"0x3e8",false')) return a;
      return { ...a, result: { ...(a.result as Record<string, unknown>), number: '0x3e7' } };
    });
    expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
  });
});
