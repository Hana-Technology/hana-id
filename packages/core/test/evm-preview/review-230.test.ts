// The independent security review of PR 230 (2026-12-08): each finding as a test, written against the code the review
// read before it was fixed (D976's dated block "After the security review of PR 230"), and the re-review's at 9f941774
// (its dated block; finding 1a is replaced by the re-review's item 1). The anvil lane has the same cases on a real EVM
// (test-anvil/evm-preview/engine.test.ts, "after the security review of PR 230").
import { encodeFunctionData, hexToBytes, parseAbiItem, serializeTransaction } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { decodeEvmTransaction } from '../../src/decode/evm.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import { type ApprovalSummary, summarizeApproval } from '../../src/decode/summary.ts';
import { classifyError } from '../../src/evm-preview/measure.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { type CompleteEstimatedMovement, type CompletePreviewView, NO_PREVIEW, type PreviewView, previewKind, previewView, previewWanted } from '../../src/evm-preview/view.ts';
import { keccak_256 } from '@noble/hashes/sha3';
import { CHAIN, type FakeEndpoint, LISTED_USDC, type Log, UNLISTED, USER, type World, fakeEndpoint, header, seededRandom, transferLog, txOf, word, world } from './fake-node.ts';
import { KNOWN_EVM } from '../known-for-tests.ts';

// D978: a collectible's exact card needs a contract whose code Journear knows; KNOWN_EVM is one (verified on CHAIN) here.
vi.mock('../../src/verified-contracts.ts', async (importOriginal) => (await import('../known-for-tests.ts')).withTestVerified(importOriginal));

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
const NOTHING: PreviewRun = { kind: 'ok', permissions: [], items: [], counts: [], baseBlock: 1n, gasUsed: 30_000n, feePaidWei: 30_000n, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - 30_000n }] };

describe('finding 1a, as amended by the re-review: calls whose effect isn\'t only a balance get the preview, always partial', () => {
  const zeroWords = (n: number) => '00'.repeat(32 * n);
  const cases: [string, string][] = [
    ['approve, unlimited, of an unlisted token', enc('approve(address,uint256)', [SPENDER, MAX])],
    ['increaseAllowance', enc('increaseAllowance(address,uint256)', [SPENDER, 5n])],
    ['decreaseAllowance', enc('decreaseAllowance(address,uint256)', [SPENDER, 5n])],
    ['ERC-2612 permit', enc('permit(address,address,uint256,uint256,uint8,bytes32,bytes32)', [USER, SPENDER, MAX, MAX, 27, `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`])],
    ['DAI-style permit', enc('permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)', [USER, SPENDER, 0n, MAX, true, 27, `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`])],
    ['Permit2 approve', enc('approve(address,address,uint160,uint48)', [LISTED_USDC, SPENDER, (1n << 160n) - 1n, 0])],
    ['Permit2 permit (single)', `0x2b67b570${zeroWords(8)}`],
    ['Permit2 permit (batch)', `0x2a2d80d1${zeroWords(8)}`],
    ['transferFrom of an unlisted contract (an NFT, a token, or a drainer named so)', enc('transferFrom(address,address,uint256)', [USER, SPENDER, 1n])],
  ];
  for (const [what, data] of cases) {
    it(`${what}: wanted; a run that found no change says "not measured", never "nothing found"`, () => {
      const d = decodedOf(data);
      const s = summaryOf(d);
      expect(previewWanted(s, d, [CHAIN])).toBe(true);
      const v = previewView(s, d, NOTHING);
      expect(v.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
      expect(v.complete).toBe(false);
    });
  }
  it('the drainer named transferFrom: the USDC it takes is shown, as a partial run (no opting out by a name)', () => {
    const d = decodedOf(enc('transferFrom(address,address,uint256)', [USER, SPENDER, 1n]));
    const s = summaryOf(d);
    expect(s.movements).toBeUndefined();
    expect(previewWanted(s, d, [CHAIN])).toBe(true);
    const drained: PreviewRun = { ...NOTHING, deltas: [...NOTHING.deltas, { asset: { kind: 'erc20', token: LISTED_USDC }, before: 1000n, after: 0n }] };
    const v = previewView(s, d, drained);
    expect(v.rows.map((r) => [r.direction, r.token.kind, r.units])).toEqual([['out', 'listed', 1000n]]);
    expect(v.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
    expect(v.complete).toBe(false);
  });
  it('beside a "maybe more" card (coin sent with the call), the red "more leaving" line stays, first', () => {
    // The decoder gives transferFrom with coin no card today (its own lines say what it can); the card of an unknown
    // call with the same coin stands in, so the rule is pinned whatever card the decoder gives later.
    const d = decodedOf(enc('transferFrom(address,address,uint256)', [USER, SPENDER, 1n]), 10n ** 15n);
    const s = summaryOf(decodedOf('0xdeadbeef', 10n ** 15n));
    expect(s.movements?.[0]?.maybeMore).toBe(true);
    const drained: PreviewRun = { ...NOTHING, deltas: [{ asset: { kind: 'native' }, before: 10n ** 18n, after: 10n ** 18n - 10n ** 15n - 30_000n }, { asset: { kind: 'erc20', token: LISTED_USDC }, before: 1000n, after: 0n }] };
    expect(previewView(s, d, drained).lines).toEqual([{ level: 'danger', code: 'more_leaving' }, { level: 'warning', code: 'not_measured' }]);
  });
  it('forms the decoder gives an exact card: since phase 5 double-checked in silence (a listed token\'s approve and transferFrom, setApprovalForAll, the collectible transfers)', () => {
    const exact: [string, DecodedApproval][] = [
      ['listed approve', decodedOf(enc('approve(address,uint256)', [SPENDER, MAX]), 0n, LISTED_USDC)],
      ['listed transferFrom', decodedOf(enc('transferFrom(address,address,uint256)', [USER, SPENDER, 1n]), 0n, LISTED_USDC)],
      ['setApprovalForAll', decodedOf(enc('setApprovalForAll(address,bool)', [SPENDER, true]), 0n, KNOWN_EVM)],
      ['ERC-721 safeTransferFrom', decodedOf(enc('safeTransferFrom(address,address,uint256)', [USER, SPENDER, 1n]), 0n, KNOWN_EVM)],
      ['ERC-721 safeTransferFrom with data', decodedOf(enc('safeTransferFrom(address,address,uint256,bytes)', [USER, SPENDER, 1n, '0x']), 0n, KNOWN_EVM)],
      ['ERC-1155 safeTransferFrom', decodedOf(enc('safeTransferFrom(address,address,uint256,uint256,bytes)', [USER, SPENDER, 1n, 1n, '0x']), 0n, KNOWN_EVM)],
      ['ERC-1155 safeBatchTransferFrom', decodedOf(enc('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', [USER, SPENDER, [1n], [1n], '0x']), 0n, KNOWN_EVM)],
    ];
    for (const [what, d] of exact) {
      const s = summaryOf(d);
      expect(s.movements?.length, what).toBeGreaterThan(0);
      expect(previewKind(s, d, [CHAIN]), what).toBe('check');
      // A run that does only what the card says: nothing to show, not even "not measured" or "nothing found".
      expect(previewView(s, d, NOTHING), what).toEqual({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [] });
    }
  });
  it('D978: the same forms on a contract Journear doesn\'t know have no card, so they are previewed like an unknown call', () => {
    for (const data of [enc('setApprovalForAll(address,bool)', [SPENDER, true]), enc('safeTransferFrom(address,address,uint256)', [USER, SPENDER, 1n]), enc('transfer(address,uint256)', [SPENDER, 1n])]) {
      const d = decodedOf(data);
      const s = summaryOf(d);
      expect(s.movements ?? [], data.slice(0, 10)).toEqual([]);
      expect(s.warnings.some((w) => w.level === 'danger' && w.code === 'cannot_explain'), data.slice(0, 10)).toBe(true);
      expect(previewWanted(s, d, [CHAIN]), data.slice(0, 10)).toBe(true);
    }
  });
  it('control: an unknown call gets one, complete when nothing is found', () => {
    for (const d of [decodedOf('0xdeadbeef'), decodedOf('0xdeadbeef', 10n ** 15n)]) expect(previewWanted(summaryOf(d), d, [CHAIN]), d.kind).toBe(true);
    const d = decodedOf('0xdeadbeef');
    expect(previewView(summaryOf(d), d, NOTHING)).toMatchObject({ complete: true, lines: [{ level: 'muted', code: 'nothing_found' }] });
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
  // Since the security review of PR 419 (D1076): an ERC-1155 log moving the user's items that can't be read item by item
  // (here, no data at all) shows nothing: unavailable, never rows beside a send it couldn't read.
  for (const [what, l] of [
    ['a TransferSingle from the user, its data not 2 words', log([TOPIC.transferSingle, word(OTHER), word(USER), word(OTHER)])],
    ['a TransferSingle to the user, its data not 2 words', log([TOPIC.transferSingle, word(OTHER), word(OTHER), word(USER)])],
    ['a TransferBatch from the user, its data not canonical', log([TOPIC.transferBatch, word(OTHER), word(USER), word(OTHER)])],
    ['a TransferBatch naming the user with 3 topics', log([TOPIC.transferBatch, word(OTHER), word(USER)])],
  ] as [string, Log][]) {
    it(what, async () => {
      expect(await run(pair(okWith([l, transferLog(UNLISTED, OTHER, USER, 7n)], { change: { [UNLISTED]: 7n } })))).toEqual({ kind: 'unavailable', why: 'malformed', cause: 'transaction' });
    });
  }
  it('logs that don\'t name the user, and ERC-20 Transfers, leave the run complete', async () => {
    for (const l of [log([TOPIC.approval, word(OTHER), word(SPENDER)]), log([TOPIC.approvalForAll, word(OTHER), word(SPENDER)]), log([TOPIC.transfer, word(OTHER), word(SPENDER), one]), log([TOPIC.transferSingle, word(OTHER), word(OTHER), word(SPENDER)]), transferLog(LISTED_USDC, USER, OTHER, 0n)]) {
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
  it('a message without the address, or naming another: not "would fail" on its own (phase 3: the user\'s coin decides, source.ts); naming the user: would fail', () => {
    for (const [code, message] of [[-38014, 'Insufficient funds to pay for gas fees and value for a transaction'], [-32003, 'Insufficient funds for gas * price + value'], [-32000, `insufficient funds for gas * price + value: address ${OTHER} have 0 want 1`]] as const) {
      expect(classifyError({ code, message }, USER), message).toEqual({ kind: 'maybe_short' });
    }
    // geth names the sender, checksummed; the engine compares without case.
    const geth = `err: insufficient funds for gas * price + value: address ${SPENDER} have 0 want 1 (supplied gas 200000)`;
    expect(classifyError({ code: -38014, message: geth }, SPENDER.toLowerCase())).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    expect(classifyError({ code: -32000, message: geth }, SPENDER.toLowerCase())).toEqual({ kind: 'failed', why: 'insufficient_funds' });
    expect(classifyError({ code: -32603, message: geth }, SPENDER.toLowerCase())).toEqual({ kind: 'unavailable', why: 'refused' });
    // The address must stand alone: not inside a longer hex string.
    expect(classifyError({ code: -38014, message: `insufficient funds: 0x${'1'.repeat(64)}` }, USER)).toEqual({ kind: 'maybe_short' });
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

// The re-review of PR 230 at 9f941774.
const sig = (signature: string): string => `0x${Buffer.from(keccak_256(new TextEncoder().encode(signature))).toString('hex')}`;
const WETH_LIKE = '0x5555555555555555555555555555555555555555';

describe('re-review item 2: any log naming the user, but an ERC-20 Transfer, makes the run partial', () => {
  const cases: [string, Log][] = [
    ['ERC-777 AuthorizedOperator(attacker, user)', log([sig('AuthorizedOperator(address,address)'), word(SPENDER), word(USER)])],
    ['Ownable OwnershipTransferred(user, attacker)', log([sig('OwnershipTransferred(address,address)'), word(USER), word(SPENDER)])],
    ['ERC-6909 OperatorSet(user, attacker, true)', log([sig('OperatorSet(address,address,bool)'), word(USER), word(SPENDER)])],
    ['ERC-6909 Transfer(caller, user, attacker, id, amount)', log([sig('Transfer(address,address,address,uint256,uint256)'), word(USER), word(SPENDER), one])],
    ['AccessControl RoleGranted(role, account, sender)', log([sig('RoleGranted(bytes32,address,address)'), one, word(SPENDER), word(USER)])],
    ['an anonymous event whose first topic is the user', log([word(USER)])],
    ['an ERC-20 Approval naming the user as the spender', log([TOPIC.approval, word(OTHER), word(USER)])],
  ];
  for (const [what, l] of cases) {
    it(what, async () => {
      const r = await run(pair(okWith([l])));
      expect(r.kind).toBe('partial');
      const d = decodedOf('0xdeadbeef');
      const v = previewView(summaryOf(d), d, r);
      expect(v.lines.map((x) => x.code)).toEqual(['not_measured']);
      expect(v.complete).toBe(false);
    });
  }
  it('a WETH-style Withdrawal(user): its emitter is read too, so the token that left is a row beside the coin that arrived', async () => {
    const withdrawal = log([sig('Withdrawal(address,uint256)'), word(USER)], WETH_LIKE);
    const w = okWith([withdrawal], { before: { native: 10n ** 18n, [LISTED_USDC]: 50n, [WETH_LIKE]: 9n }, change: { native: 5n, [WETH_LIKE]: -5n } });
    const eps = pair(w);
    const r = await run(eps);
    expect(r.kind).toBe('partial');
    if (r.kind !== 'partial') return;
    expect(r.deltas.find((x) => x.asset.kind === 'erc20' && x.asset.token.toLowerCase() === WETH_LIKE)).toMatchObject({ before: 9n, after: 4n });
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
    const d = decodedOf('0xdeadbeef');
    expect(previewView(summaryOf(d), d, r).rows.map((x) => [x.direction, x.token.kind])).toEqual([['out', 'unlisted'], ['in', 'native']]);
  });
  it('an emitter naming the user whose balance can\'t be read is dropped, the run stays partial (not unavailable)', async () => {
    const owned = log([sig('OwnershipTransferred(address,address)'), word(USER), word(SPENDER)], WETH_LIKE);
    const r = await run(pair(okWith([owned], { unreadable: new Set([WETH_LIKE]) })));
    expect(r.kind).toBe('partial');
    if (r.kind === 'partial') expect(r.deltas.some((x) => x.asset.kind === 'erc20' && x.asset.token.toLowerCase() === WETH_LIKE)).toBe(false);
  });
  it('a token a Transfer nominates that can\'t be read still makes the run unavailable', async () => {
    expect(await run(pair(okWith([transferLog(WETH_LIKE, OTHER, USER, 1n)], { unreadable: new Set([WETH_LIKE]) })))).toEqual({ kind: 'unavailable', why: 'unsupported', cause: 'transaction' });
  });
  it('a log that doesn\'t name the user nominates nothing: no second round', async () => {
    const eps = pair(okWith([log([sig('OwnershipTransferred(address,address)'), word(OTHER), word(SPENDER)], WETH_LIKE)]));
    expect((await run(eps)).kind).toBe('ok');
    expect(eps.map((e) => e.bodies.length)).toEqual([2, 2]);
  });
  it('an emitter only provider B reports is read from both and shown, as Transfer-nominated tokens are', async () => {
    const NOT_A_TOKEN = '0x6666666666666666666666666666666666666666';
    const over = { before: { native: 10n ** 18n, [LISTED_USDC]: 50n, [WETH_LIKE]: 9n }, change: { [WETH_LIKE]: -5n }, unreadable: new Set([NOT_A_TOKEN]) };
    const eps = pair(okWith([log([sig('Ping(address)'), word(USER)], NOT_A_TOKEN)], over), okWith([log([sig('Withdrawal(address,uint256)'), word(USER)], WETH_LIKE)], over));
    const r = await run(eps);
    expect(r.kind).toBe('partial');
    if (r.kind === 'partial') expect(r.deltas.find((x) => x.asset.kind === 'erc20' && x.asset.token.toLowerCase() === WETH_LIKE)).toMatchObject({ before: 9n, after: 4n });
  });
  it('a contract one provider nominates by a Transfer and the other only as an emitter is read strictly: unreadable is unavailable', async () => {
    const approval = log([TOPIC.approval, word(USER), word(SPENDER)], WETH_LIKE);
    const r = await run(pair(okWith([approval], { unreadable: new Set([WETH_LIKE]) }), okWith([approval, transferLog(WETH_LIKE, USER, OTHER, 1n)], { unreadable: new Set([WETH_LIKE]) })));
    expect(r).toEqual({ kind: 'unavailable', why: 'unsupported' });
  });
  it('round 2 that names the user from a contract not read, or nominates by Transfer what round 1 only saw as an emitter: malformed', async () => {
    const approval = log([TOPIC.approval, word(USER), word(SPENDER)], WETH_LIKE);
    const fresh = log([sig('Ping(address)'), word(USER)], '0x7777777777777777777777777777777777777777');
    for (const second of [[approval, fresh], [approval, transferLog(WETH_LIKE, USER, OTHER, 1n)]]) {
      let n = 0;
      const eps = pair(okWith([approval]), okWith([approval]), (a, body) => {
        if (!body.includes('eth_simulateV1') || ++n < 2) return a;
        const calls = ((a.result as Record<string, unknown>[])[0] as { calls: Record<string, unknown>[] }).calls;
        (calls[1] as { logs: unknown[] }).logs = second.map((l, i) => ({ ...l, blockNumber: '0x3e9', logIndex: `0x${i.toString(16)}`, transactionIndex: '0x1', removed: false }));
        return a;
      });
      expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
    }
  });
  it('the emitters count against the token cap, per provider', async () => {
    const many = Array.from({ length: 19 }, (_, i) => log([sig('Ping(address)'), word(USER)], `0x${(i + 1).toString(16).padStart(40, '9')}`));
    expect(await run(pair(okWith(many)))).toEqual({ kind: 'too_many', baseBlock: 1000n });
  });
});

describe('re-review item 3: a view says whether it is complete, and the types keep partial rows out of a complete view', () => {
  it('complete only for a complete successful run', () => {
    const d = decodedOf('0xdeadbeef');
    const s = summaryOf(d);
    expect(previewView(s, d, NOTHING).complete).toBe(true);
    expect(previewView(s, d, { ...NOTHING, kind: 'partial' }).complete).toBe(false);
    for (const r of [{ kind: 'disagree' } as const, { kind: 'unavailable', why: 'network' } as const, { kind: 'too_many', baseBlock: 1n } as const, { kind: 'reverted', baseBlock: 1n, why: 'revert' } as const]) expect(previewView(s, d, r).complete).toBe(false);
    expect(previewView(s, d, 'loading').complete).toBe(false);
    expect(NO_PREVIEW.complete).toBe(false);
  });
  it('types: a partial view, or its rows, can\'t be passed where a complete one is required', () => {
    const d = decodedOf('0xdeadbeef');
    const v: PreviewView = previewView(summaryOf(d), d, { ...NOTHING, kind: 'partial' });
    const needsComplete = (x: CompletePreviewView): number => x.rows.length;
    const needsCompleteRows = (rows: readonly CompleteEstimatedMovement[]): number => rows.length;
    // @ts-expect-error: a view of unknown completeness is not a complete view
    needsComplete(v);
    // @ts-expect-error: nor are its rows
    needsCompleteRows(v.rows);
    if (v.complete) {
      expect(needsComplete(v)).toBeGreaterThanOrEqual(0);
      expect(needsCompleteRows(v.rows)).toBeGreaterThanOrEqual(0);
    }
  });
});
