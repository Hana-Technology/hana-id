// D976 phase 3, permissions: the run reads the permissions its logs name (an ERC-20 allowance, a Permit2 allowance, a
// collection operator) from the contracts' own state, before and after the user's call, as it reads balances. Each
// behaviour as a test over the scripted node (fake-node.ts); the anvil lane runs the same on a real EVM
// (test-anvil/evm-preview/engine.test.ts, "D976 phase 3: permissions").
import { keccak256, toHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { samePermissions, agreeRuns } from '../../src/evm-preview/agree.ts';
import {
  APPROVAL_FOR_ALL_TOPIC,
  APPROVAL_TOPIC,
  PERMIT2_APPROVAL_TOPIC,
  PERMIT2_PERMIT_TOPIC,
  nominatePermissions,
  permissionOf,
  unmeasuredChange,
} from '../../src/evm-preview/discover.ts';
import { MAX_PERMISSIONS, PERMIT2_ADDRESS } from '../../src/evm-preview/limits.ts';
import { previewSource } from '../../src/evm-preview/source.ts';
import type { PermissionChange, PreviewRun, PreviewTransport } from '../../src/evm-preview/types.ts';
import { previewView } from '../../src/evm-preview/view.ts';
import { summarizeApproval } from '../../src/decode/summary.ts';
import type { DecodedApproval } from '../../src/decode/request.ts';
import {
  CHAIN,
  type FakeEndpoint,
  LISTED_USDC,
  type Log,
  PERMIT2,
  UNLISTED,
  USER,
  type World,
  approvalLog,
  fakeEndpoint,
  operatorLog,
  permKey,
  permit2Log,
  seededRandom,
  transferLog,
  txOf,
  word,
  world,
} from './fake-node.ts';

const signal = () => new AbortController().signal;
const SPENDER = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const SPENDER_CS = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const OTHER = '0x4444444444444444444444444444444444444444';
const COLLECTION = '0x5555555555555555555555555555555555555555';
const MAX = (1n << 256n) - 1n;
const MAX160 = (1n << 160n) - 1n;
const USDC_CS = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const UNLISTED_CS = '0x3333333333333333333333333333333333333333';

function pair(a: Partial<World> = {}, b: Partial<World> = a, tamperB?: FakeEndpoint['tamper']): [FakeEndpoint, FakeEndpoint] {
  return [fakeEndpoint('https://a.example', world(a)), fakeEndpoint('https://b.example', world(b), tamperB)];
}
const run = (eps: [PreviewTransport, PreviewTransport], tx = txOf()): Promise<PreviewRun> =>
  previewSource({ chainId: CHAIN, endpoints: eps, randomBytes: seededRandom() }).run({ chainId: CHAIN, from: USER, tx }, signal());
const okWith = (logs: Log[], over: Partial<World> = {}): Partial<World> => ({ user: { kind: 'ok', gasUsed: 50_000n, logs }, ...over });
const perms = (entries: [string, bigint[], bigint[]][]): Map<string, { before: bigint[]; after: bigint[] }> => new Map(entries.map(([k, before, after]) => [k, { before, after }]));
const sig = (s: string) => keccak256(toHex(s));

/** A decoded request to an unknown program (no exact card), and one sending coin with it (the "maybe more" card). */
const decodedOf = (value = 0n): DecodedApproval => ({ kind: 'evm_tx', chainId: CHAIN, tx: txOf({ value, data: '0xdeadbeef' }) });
const viewOf = (run: PreviewRun, value = 0n) => {
  const d = decodedOf(value);
  return previewView(summarizeApproval(d, { address: USER }), d, run);
};

describe('the event topics are keccak256 of their signatures', () => {
  it('Approval, ApprovalForAll, Permit2\'s Approval and Permit', () => {
    expect(APPROVAL_TOPIC).toBe(sig('Approval(address,address,uint256)'));
    expect(APPROVAL_FOR_ALL_TOPIC).toBe(sig('ApprovalForAll(address,address,bool)'));
    expect(PERMIT2_APPROVAL_TOPIC).toBe(sig('Approval(address,address,address,uint160,uint48)'));
    expect(PERMIT2_PERMIT_TOPIC).toBe(sig('Permit(address,address,address,uint160,uint48,uint48)'));
    expect(PERMIT2_ADDRESS).toBe(PERMIT2);
  });
});

describe('discovery: which permission a log names', () => {
  it('an ERC-20 Approval by the user: the token\'s allowance for the spender', () => {
    expect(permissionOf(approvalLog(UNLISTED, USER, SPENDER, 5n), USER)).toEqual({ kind: 'allowance', token: UNLISTED, spender: SPENDER });
  });
  it('ApprovalForAll by the user: the collection\'s operator', () => {
    expect(permissionOf(operatorLog(COLLECTION, USER, SPENDER), USER)).toEqual({ kind: 'operator', collection: COLLECTION, operator: SPENDER });
  });
  it('Permit2\'s own Approval or Permit by the user: Permit2\'s allowance for that token and spender', () => {
    for (const kind of ['approval', 'permit'] as const) expect(permissionOf(permit2Log(USER, LISTED_USDC, SPENDER, 5n, 9n, kind), USER)).toEqual({ kind: 'permit2', token: LISTED_USDC, spender: SPENDER });
  });
  it('none: another owner, the user as spender, a Permit2-shaped log from another contract, an ERC-721 Approval, a dirty address word', () => {
    expect(permissionOf(approvalLog(UNLISTED, OTHER, SPENDER, 5n), USER)).toBeNull();
    expect(permissionOf(approvalLog(UNLISTED, OTHER, USER, 5n), USER)).toBeNull();
    expect(permissionOf(permit2Log(USER, LISTED_USDC, SPENDER, 5n, 9n, 'approval', UNLISTED), USER)).toBeNull();
    expect(permissionOf({ address: UNLISTED, topics: [APPROVAL_TOPIC, word(USER), word(SPENDER), word(OTHER)], data: '0x' }, USER)).toBeNull();
    expect(permissionOf({ address: UNLISTED, topics: [APPROVAL_TOPIC, word(USER), `0x${'f'.repeat(24)}${SPENDER.slice(2)}`], data: '0x' }, USER)).toBeNull();
    expect(permissionOf({ address: PERMIT2, topics: [PERMIT2_PERMIT_TOPIC, word(USER), `0x01${'0'.repeat(22)}${UNLISTED.slice(2)}`, word(SPENDER)], data: '0x' }, USER)).toBeNull();
  });
  it('nominates each once, in first-seen order', () => {
    const logs = [approvalLog(UNLISTED, USER, SPENDER, 1n), operatorLog(COLLECTION, USER, SPENDER), approvalLog(UNLISTED, USER, SPENDER, 2n), permit2Log(USER, LISTED_USDC, SPENDER, 1n, 1n)];
    expect(nominatePermissions(logs, USER).map((q) => q.kind)).toEqual(['allowance', 'operator', 'permit2']);
  });
  it('a permission log is covered only once its permission was read; anything else naming the user still is not', () => {
    const l = approvalLog(UNLISTED, USER, SPENDER, 5n);
    expect(unmeasuredChange([l], USER)).toBe(true);
    expect(unmeasuredChange([l], USER, new Set([`allowance:${UNLISTED}:${SPENDER}`]))).toBe(false);
    expect(unmeasuredChange([l, { address: OTHER, topics: [sig('OwnershipTransferred(address,address)'), word(USER), word(SPENDER)], data: '0x' }], USER, new Set([`allowance:${UNLISTED}:${SPENDER}`]))).toBe(true);
  });
});

describe('the run reads the permissions its logs name', () => {
  it('an unlimited approval granted: read from state, the run complete (not "partial"), 3 calls per provider', async () => {
    const w = okWith([approvalLog(UNLISTED, USER, SPENDER, MAX)], { perms: perms([[permKey('allowance', UNLISTED, SPENDER), [0n], [MAX]]]) });
    const eps = pair(w);
    const r = await run(eps);
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.permissions).toEqual([{ kind: 'erc20_allowance', token: UNLISTED_CS, spender: SPENDER_CS, before: 0n, after: MAX }]);
    expect(eps.map((e) => e.bodies.length)).toEqual([3, 3]);
    const v = viewOf(r);
    expect(v.complete).toBe(true);
    expect(v.permissions).toEqual([{ basis: 'estimate', complete: true, direction: 'allow', chain: 'evm', via: 'token', token: { kind: 'unlisted', id: UNLISTED_CS }, spender: SPENDER_CS, units: null }]);
    expect(v.lines).toEqual([]);
  });

  it('the amount comes from state, never from the log (a log saying 1 for an allowance of 1,000)', async () => {
    const r = await run(pair(okWith([approvalLog(LISTED_USDC, USER, SPENDER, 1n)], { perms: perms([[permKey('allowance', LISTED_USDC, SPENDER), [0n], [1_000_000_000n]]]) })));
    expect(viewOf(r).permissions.map((p) => [p.token.kind, p.units])).toEqual([['listed', 1_000_000_000n]]);
  });

  it('an allowance that can\'t be read: left out, the run partial (never "nothing found")', async () => {
    const r = await run(pair(okWith([approvalLog(UNLISTED, USER, SPENDER, MAX)])));
    expect(r.kind).toBe('partial');
    if (r.kind === 'partial') expect(r.permissions).toEqual([]);
    expect(viewOf(r).lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
  });

  it('follow-up (a): a swap through a token that logs its allowance going down (OpenZeppelin v4): complete, no "You allow", no amber line', async () => {
    const w = okWith([transferLog(LISTED_USDC, USER, SPENDER, 30n), approvalLog(LISTED_USDC, USER, SPENDER, 70n), transferLog(UNLISTED, SPENDER, USER, 5n)], {
      change: { [LISTED_USDC]: -30n, [UNLISTED]: 5n },
      perms: perms([[permKey('allowance', LISTED_USDC, SPENDER), [100n], [70n]]]),
    });
    const r = await run(pair(w));
    expect(r.kind).toBe('ok');
    const v = viewOf(r);
    expect(v.complete).toBe(true);
    expect(v.permissions).toEqual([]);
    expect(v.rows.map((m) => [m.direction, m.units])).toEqual([['out', 30n], ['in', 5n]]);
    expect(v.lines).toEqual([]);
  });

  it('a Permit2 permit inside a swap (Universal Router style): the allowance through Permit2 is a "You allow" row, read from Permit2', async () => {
    const w = okWith([permit2Log(USER, LISTED_USDC, SPENDER, MAX160, 2_000_000_000n, 'permit'), transferLog(LISTED_USDC, USER, SPENDER, 30n)], {
      change: { [LISTED_USDC]: -30n },
      perms: perms([[permKey('permit2', LISTED_USDC, SPENDER), [0n, 0n, 0n], [MAX160, 2_000_000_000n, 1n]]]),
    });
    const r = await run(pair(w));
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.permissions).toEqual([{ kind: 'permit2_allowance', token: USDC_CS, spender: SPENDER_CS, before: { amount: 0n, expiration: 0n }, after: { amount: MAX160, expiration: 2_000_000_000n } }]);
    expect(viewOf(r).permissions).toEqual([{ basis: 'estimate', complete: true, direction: 'allow', chain: 'evm', via: 'permit2', token: { kind: 'listed', symbol: 'USDC', id: USDC_CS, decimals: 6 }, spender: SPENDER_CS, units: null }]);
  });

  it('Permit2\'s answer out of its types\' range (an amount over 160 bits, an expiration over 48): unread, partial', async () => {
    for (const after of [[1n << 160n, 1n, 0n], [1n, 1n << 48n, 0n], [1n, 1n, 1n << 48n]]) {
      const r = await run(pair(okWith([permit2Log(USER, LISTED_USDC, SPENDER, 1n, 1n)], { perms: perms([[permKey('permit2', LISTED_USDC, SPENDER), [0n, 0n, 0n], after]]) })));
      expect(r.kind).toBe('partial');
    }
  });

  it('a Permit2-shaped log from another contract: nothing read for it, partial', async () => {
    const w = okWith([permit2Log(USER, LISTED_USDC, SPENDER, 1n, 1n, 'approval', UNLISTED)], { perms: perms([[permKey('permit2', LISTED_USDC, SPENDER), [0n, 0n, 0n], [1n, 1n, 0n]]]) });
    const r = await run(pair(w));
    expect(r.kind).toBe('partial');
    if (r.kind === 'partial') expect(r.permissions).toEqual([]);
  });

  it('an operator switched on for a collection: a "You allow" row for every item; one already on: none (complete, nothing found)', async () => {
    const on = await run(pair(okWith([operatorLog(COLLECTION, USER, SPENDER)], { perms: perms([[permKey('operator', COLLECTION, SPENDER), [0n], [1n]]]) })));
    expect(viewOf(on).permissions).toEqual([{ basis: 'estimate', complete: true, direction: 'allow', chain: 'evm', via: 'collection', token: { kind: 'collection', id: '0x5555555555555555555555555555555555555555' }, spender: SPENDER_CS, units: null }]);
    const already = await run(pair(okWith([operatorLog(COLLECTION, USER, SPENDER)], { perms: perms([[permKey('operator', COLLECTION, SPENDER), [1n], [1n]]]) })));
    expect(viewOf(already).permissions).toEqual([]);
    expect(viewOf(already).lines).toEqual([{ level: 'muted', code: 'nothing_found' }]);
    // A "bool" that isn't 0 or 1: not read.
    const odd = await run(pair(okWith([operatorLog(COLLECTION, USER, SPENDER)], { perms: perms([[permKey('operator', COLLECTION, SPENDER), [0n], [2n]]]) })));
    expect(odd.kind).toBe('partial');
  });

  it('the two providers read different allowances: disagree, no rows', async () => {
    const w = (after: bigint) => okWith([approvalLog(UNLISTED, USER, SPENDER, MAX)], { perms: perms([[permKey('allowance', UNLISTED, SPENDER), [0n], [after]]]) });
    expect(await run(pair(w(MAX), w(MAX - 1n)))).toEqual({ kind: 'disagree' });
  });

  it('one provider reads a permission the other can\'t: disagree', async () => {
    const readable = okWith([approvalLog(UNLISTED, USER, SPENDER, 1n)], { perms: perms([[permKey('allowance', UNLISTED, SPENDER), [0n], [1n]]]) });
    expect(await run(pair(readable, okWith([approvalLog(UNLISTED, USER, SPENDER, 1n)])))).toEqual({ kind: 'disagree' });
  });

  it('more permissions than it reads: too many when each provider names more than the cap on its own; one alone can\'t force it', async () => {
    const many = Array.from({ length: MAX_PERMISSIONS + 1 }, (_, i) => approvalLog(`0x${(i + 1).toString(16).padStart(40, '7')}`, USER, SPENDER, 1n));
    expect(await run(pair(okWith(many)))).toEqual({ kind: 'too_many', baseBlock: 1000n });
    const eps = pair(okWith([]), okWith(many));
    expect(await run(eps)).toEqual({ kind: 'unavailable', why: 'malformed' });
    expect(eps.map((e) => e.bodies.length)).toEqual([2, 2]);
  });

  it('round 2 must name no permission round 1 didn\'t (the same call on the same state): unavailable', async () => {
    let rounds = 0;
    const tamper: FakeEndpoint['tamper'] = (answer, body) => {
      if (!body.includes('eth_simulateV1') || ++rounds < 2) return answer;
      const result = answer.result as { calls: { logs: unknown[] }[] }[];
      (result[0]?.calls[1]?.logs as unknown[]).push({ ...approvalLog(OTHER, USER, SPENDER, 1n), blockNumber: '0x3e9', logIndex: '0x9', transactionIndex: '0x1', removed: false });
      return answer;
    };
    const w = okWith([approvalLog(UNLISTED, USER, SPENDER, 1n)], { perms: perms([[permKey('allowance', UNLISTED, SPENDER), [0n], [1n]]]) });
    expect(await run(pair(w, w, tamper))).toEqual({ kind: 'unavailable', why: 'malformed' });
  });
});

describe('the view of permissions', () => {
  const base = { kind: 'ok' as const, baseBlock: 1n, gasUsed: 1n, feePaidWei: 0n, deltas: [{ asset: { kind: 'native' as const }, before: 1n, after: 1n }] };
  const withPerms = (permissions: PermissionChange[], kind: 'ok' | 'partial' = 'ok'): PreviewRun => ({ ...base, kind, permissions });
  const allowance = (before: bigint, after: bigint, token = UNLISTED_CS): PermissionChange => ({ kind: 'erc20_allowance', token, spender: SPENDER_CS, before, after });
  const p2 = (before: [bigint, bigint], after: [bigint, bigint]): PermissionChange => ({ kind: 'permit2_allowance', token: USDC_CS, spender: SPENDER_CS, before: { amount: before[0], expiration: before[1] }, after: { amount: after[0], expiration: after[1] } });

  it('only what is given or enlarged is a row: an allowance raised (to what it now is), a Permit2 one raised or lasting longer', () => {
    expect(viewOf(withPerms([allowance(5n, 9n)])).permissions.map((p) => p.units)).toEqual([9n]);
    expect(viewOf(withPerms([allowance(9n, 5n), allowance(9n, 9n), allowance(9n, 0n)])).permissions).toEqual([]);
    expect(viewOf(withPerms([p2([5n, 10n], [5n, 20n])])).permissions.map((p) => p.units)).toEqual([5n]);
    expect(viewOf(withPerms([p2([5n, 10n], [7n, 10n])])).permissions.map((p) => p.units)).toEqual([7n]);
    expect(viewOf(withPerms([p2([5n, 10n], [0n, 20n]), p2([5n, 10n], [4n, 10n]), p2([5n, 10n], [5n, 10n])])).permissions).toEqual([]);
  });

  it('no practical limit as the exact card judges it: from 10^27 units, or past a trillion whole tokens of a listed one', () => {
    expect(viewOf(withPerms([allowance(0n, 10n ** 27n - 1n)])).permissions[0]?.units).toBe(10n ** 27n - 1n);
    expect(viewOf(withPerms([allowance(0n, 10n ** 27n)])).permissions[0]?.units).toBeNull();
    expect(viewOf(withPerms([allowance(0n, 10n ** 18n + 1n, USDC_CS)])).permissions[0]?.units).toBeNull();
    expect(viewOf(withPerms([allowance(0n, 10n ** 18n, USDC_CS)])).permissions[0]?.units).toBe(10n ** 18n);
  });

  it('a permission given beside a "maybe more" card (which names none): the red line, first; nothing found never shows beside a permission', () => {
    const v = viewOf(withPerms([allowance(0n, 5n)]), 10n ** 15n);
    expect(v.lines).toEqual([{ level: 'danger', code: 'more_allowed' }]);
    expect(viewOf(withPerms([allowance(5n, 0n)]), 10n ** 15n).lines).toEqual([{ level: 'muted', code: 'nothing_found' }]);
    expect(viewOf(withPerms([allowance(0n, 5n)])).lines).toEqual([]);
    expect(viewOf(withPerms([allowance(5n, 0n)])).lines).toEqual([{ level: 'muted', code: 'nothing_found' }]);
  });

  it('a partial run\'s permissions are partial too; the order: listed, unlisted, collections', () => {
    const v = viewOf(withPerms([{ kind: 'operator', collection: COLLECTION, operator: SPENDER_CS, before: false, after: true }, allowance(0n, 1n), allowance(0n, 1n, USDC_CS)], 'partial'));
    expect(v.complete).toBe(false);
    expect(v.permissions.map((p) => [p.complete, p.token.kind])).toEqual([[false, 'listed'], [false, 'unlisted'], [false, 'collection']]);
    expect(v.lines).toEqual([{ level: 'warning', code: 'not_measured' }]);
  });
});

describe('agreement over permissions', () => {
  const a: PermissionChange = { kind: 'erc20_allowance', token: UNLISTED_CS, spender: SPENDER_CS, before: 0n, after: 1n };
  const b: PermissionChange = { kind: 'permit2_allowance', token: USDC_CS, spender: SPENDER_CS, before: { amount: 0n, expiration: 0n }, after: { amount: 1n, expiration: 2n } };
  const c: PermissionChange = { kind: 'operator', collection: COLLECTION, operator: SPENDER_CS, before: false, after: true };
  it('the same set and readings, order aside; anything else differs', () => {
    expect(samePermissions([a, b, c], [c, a, b])).toBe(true);
    expect(samePermissions([a], [{ ...a, after: 2n }])).toBe(false);
    expect(samePermissions([b], [{ ...b, after: { amount: 1n, expiration: 3n } }])).toBe(false);
    expect(samePermissions([c], [{ ...c, after: false }])).toBe(false);
    expect(samePermissions([a], [a, b])).toBe(false);
    expect(samePermissions([a, a], [a, b])).toBe(false);
    expect(samePermissions([a], [{ ...a, spender: OTHER }])).toBe(false);
    const run = (permissions: PermissionChange[]): PreviewRun => ({ kind: 'ok', baseBlock: 1n, gasUsed: 1n, feePaidWei: 0n, deltas: [], permissions });
    expect(agreeRuns(run([a]), run([{ ...a, after: 2n }]))).toEqual({ kind: 'disagree' });
  });
});

describe('follow-up (b): "insufficient funds" that names no one: the user\'s own coin decides', () => {
  const anvilStyle: Partial<World> = { user: { kind: 'error', code: -32003, message: 'Insufficient funds for gas * price + value' } };
  it('short of the value plus the gas limit at the fee cap: would fail, short of funds (one eth_getBalance each, 3 calls per provider)', async () => {
    const tx = txOf({ value: 10n ** 18n });
    const eps = pair({ ...anvilStyle, before: { native: 10n ** 18n } });
    expect(await run(eps, tx)).toEqual({ kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' });
    expect(eps.map((e) => e.bodies.map((b) => (JSON.parse(b) as { method: string }).method))).toEqual([['eth_getBlockByNumber', 'eth_simulateV1', 'eth_getBalance'], ['eth_getBlockByNumber', 'eth_simulateV1', 'eth_getBalance']]);
    expect(JSON.parse(eps[0].bodies[2] as string).params).toEqual([USER, '0x3e8']);
    const d: DecodedApproval = { kind: 'evm_tx', chainId: CHAIN, tx };
    expect(previewView(summarizeApproval(d, { address: USER }), d, await run(pair({ ...anvilStyle, before: { native: 10n ** 18n } }), tx)).lines).toEqual([{ level: 'warning', code: 'would_fail_funds' }]);
  });
  it('enough coin for it (the shortfall was someone else\'s, a read\'s say): nothing can be said', async () => {
    const tx = txOf({ value: 1n });
    const need = 1n + tx.gasLimit * tx.maxFeePerGas;
    expect(await run(pair({ ...anvilStyle, before: { native: need } }), tx)).toEqual({ kind: 'unavailable', why: 'refused' });
    expect(await run(pair({ ...anvilStyle, before: { native: need - 1n } }), tx)).toEqual({ kind: 'reverted', baseBlock: 1000n, why: 'insufficient_funds' });
  });
  it('the balance read refused, or one provider unavailable: nothing can be said', async () => {
    const refusing: FakeEndpoint['tamper'] = (answer, body) => (body.includes('eth_getBalance') ? { jsonrpc: '2.0', id: answer.id, error: { code: -32005, message: 'limit' } } : answer);
    expect(await run(pair({ ...anvilStyle, before: { native: 0n } }, { ...anvilStyle, before: { native: 0n } }, refusing), txOf({ value: 1n }))).toEqual({ kind: 'unavailable', why: 'refused' });
    const down = pair({ ...anvilStyle, before: { native: 0n } }, { user: { kind: 'error', code: -32005, message: 'rate limited' } });
    expect(await run(down, txOf({ value: 1n }))).toEqual({ kind: 'unavailable', why: 'refused' });
    expect(down.map((e) => e.bodies.length)).toEqual([2, 2]);
  });
});
