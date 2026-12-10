// D978: a function name Journear recognises (an ERC-20 `transfer`, a NEP-141 `ft_transfer`, a SEP-41 `transfer`, an
// EIP-2612 permit) on a contract whose code it doesn't know (not on its reviewed token list, not a verified contract)
// is only what the contract claims: the contract can do anything a call Journear can't read can. So its window is never
// quieter than that call's: EVM and Soroban get the red "can't check" line first and an unknown call's card; NEAR the
// amber "may move tokens" line its unrecognised value-moving calls get, and no card. The reading (title, lines, spend
// and collection warnings) stays, as what the call says it does. On a listed token or a verified contract nothing
// changes. No contract is read on chain: the decoder can't tell a contract from an address with no code.
import { encodeFunctionData, parseAbiItem, toFunctionSelector } from 'viem';
import { Operation, xdr } from '@stellar/stellar-base';
import { describe, expect, it } from 'vitest';
import { evmTxSigningPayload, parseEvmTxRequest } from '../src/index.ts';
import { type ApprovalSummary, type DecodedApproval, decodeApprovalRequest, knownFunctions, summarizeApproval, summaryString } from '../src/decode/index.ts';
import { NEAR_USER, functionCall, nearTxBytes } from './near-fixtures.ts';
import { OTHER, PASSPHRASE, TOKEN as SOROBAN_UNKNOWN, USER, addr, authPreimageBytes, i128, invocation, invokeOp, sourceAuth, txBytes } from './stellar-fixtures.ts';
import { SPONSOR_CHAINS, SPONSOR_ME, SPONSOR_NOW_MS, calldata, sponsorSubject, sponsoredApproval, sponsoredCall } from './evm-sponsored-fixture.ts';

const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TO = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x3333333333333333333333333333333333333333';
const UNKNOWN = '0x1111111111111111111111111111111111111111';
/** Circle's USDC on Base Sepolia: on Journear's reviewed list (D860). */
const LISTED = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
/** Sodax's asset manager on Base (8453): a verified contract, not a token. */
const ANOTHER_PROGRAM = '0x2222222222222222222222222222222222222222' as const;
const VERIFIED_BASE = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3';
const MAX = 2n ** 256n - 1n;
const ONE_ETH = 10n ** 18n;
const UNKNOWN_LINE = 'Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.';
/** The same line for a function Journear recognises on a program it doesn't know (the Tech Lead's wording, 2026-12-08). */
/** D1011: the title of a lone call to a program Journear doesn't know, when Journear can say no more of it. */
const PLAIN_TITLE = 'App wants to use an unknown program';
const CLAIM_LINE = 'Journear can’t check what this does. The title is only what the program says it does. It could take your money or tokens. If you’re not sure, reject it.';

const evm = (to: string, data: string, value = 0n, chainId = 84532): DecodedApproval =>
  decodeApprovalRequest({
    kind: 'evm_tx',
    chain: 'evm',
    address: ME,
    context: { chainId },
    bytes: evmTxSigningPayload(parseEvmTxRequest({ chainId: `0x${chainId.toString(16)}`, nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to, value: `0x${value.toString(16)}`, data })),
  });
const sum = (d: DecodedApproval, address = ME): ApprovalSummary => summarizeApproval(d, { address, nowMs: 1_800_000_000_000 });
const codes = (s: ApprovalSummary) => s.warnings.map((w) => [w.level, w.code] as const);
const text = (t: Parameters<typeof summaryString>[0]) => summaryString(t, 'App');

/** One call per function Journear recognises, with arguments that reach its reading (the user's own tokens). */
const fn = (sig: string, args: readonly unknown[]) => encodeFunctionData({ abi: [parseAbiItem(`function ${sig}`)], args } as never);
const CALLS: Readonly<Record<string, string>> = {
  'transfer(address,uint256)': fn('transfer(address,uint256)', [TO, 5n]),
  'transferFrom(address,address,uint256)': fn('transferFrom(address,address,uint256)', [ME, TO, 1n]),
  'approve(address,uint256)': fn('approve(address,uint256)', [SPENDER, 1000n]),
  'increaseAllowance(address,uint256)': fn('increaseAllowance(address,uint256)', [SPENDER, 1000n]),
  'decreaseAllowance(address,uint256)': fn('decreaseAllowance(address,uint256)', [SPENDER, 5n]),
  'permit(address,address,uint256,uint256,uint8,bytes32,bytes32)': fn('permit(address,address,uint256,uint256,uint8,bytes32,bytes32)', [ME, SPENDER, 1000n, 1_900_000_000n, 27, `0x${'01'.repeat(32)}`, `0x${'02'.repeat(32)}`]),
  'safeTransferFrom(address,address,uint256)': fn('safeTransferFrom(address,address,uint256)', [ME, TO, 7n]),
  'safeTransferFrom(address,address,uint256,bytes)': fn('safeTransferFrom(address,address,uint256,bytes)', [ME, TO, 7n, '0x']),
  'setApprovalForAll(address,bool)': fn('setApprovalForAll(address,bool)', [SPENDER, true]),
  'safeTransferFrom(address,address,uint256,uint256,bytes)': fn('safeTransferFrom(address,address,uint256,uint256,bytes)', [ME, TO, 7n, 3n, '0x']),
  'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)': fn('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', [ME, TO, [7n, 8n], [1n, 2n], '0x']),
  'deposit()': fn('deposit()', []),
  'withdraw(uint256)': fn('withdraw(uint256)', [5n]),
  'multicall(bytes[])': fn('multicall(bytes[])', [[]]),
  'multicall(uint256,bytes[])': fn('multicall(uint256,bytes[])', [1_900_000_000n, []]),
};
/** The same arguments behind a selector Journear doesn't recognise. */
const unrecognised = (data: string) => `0xdeadbeef${data.slice(10)}`;

/** How cautionary a window is, by the code's own order: its strongest box (red, amber, none), then a "can't check" line. */
const caution = (s: ApprovalSummary): number => {
  const level = Math.max(0, ...s.warnings.map((w) => (w.level === 'danger' ? 2 : 1)));
  return level * 2 + (s.warnings.some((w) => w.code === 'cannot_explain') ? 1 : 0);
};

describe('D978: every function Journear recognises, on a listed token, a verified contract and a contract it doesn’t know', () => {
  it('the table covers every recognised function (a new one needs its row)', () => {
    expect(knownFunctions().map((f) => f.signature).sort()).toEqual(Object.keys(CALLS).sort());
  });

  it.each(Object.keys(CALLS))('%s: on a contract Journear doesn’t know, the red line first, not explained, an unknown call’s card', (sig) => {
    const data = CALLS[sig] as string;
    for (const value of [0n, ONE_ETH]) {
      const known = sum(evm(UNKNOWN, data, value));
      const raw = sum(evm(UNKNOWN, unrecognised(data), value));
      // Red first: the can't-check line, or (review of PR 234) a red grant the call makes, with the line right after it.
      expect(known.warnings[0]?.level, sig).toBe('danger');
      const at = known.warnings.findIndex((w) => w.code === 'cannot_explain');
      expect(known.warnings.slice(0, at).every((w) => w.level === 'danger' && (w.code === 'unlimited_spend' || w.code === 'collection_operator')), sig).toBe(true);
      expect(known.explainable, sig).toBe(false);
      // Exactly one red "can't check" line.
      expect(known.warnings.filter((w) => w.code === 'cannot_explain')).toHaveLength(1);
      // The card is the unknown call's: none, or the coin sent with it, "and maybe more".
      expect(known.movements, sig).toEqual(raw.movements);
      expect(caution(known), sig).toBeGreaterThanOrEqual(caution(raw));
    }
  });

  it.each(Object.keys(CALLS))('%s: on a listed token or a verified contract, no red line of D978', (sig) => {
    const data = CALLS[sig] as string;
    const multicall = sig.startsWith('multicall');
    for (const s of [sum(evm(LISTED, data)), sum(evm(VERIFIED_BASE, data, 0n, 8453))]) {
      // A multicall is never read (its own red line, with its reason); everything else has no "can't check" line.
      if (multicall) expect(text(s.warnings[0]!.text), sig).toContain('it bundles several actions Journear can’t read');
      else expect(s.warnings.some((w) => w.code === 'cannot_explain'), sig).toBe(false);
      expect(s.explainable, sig).toBe(!multicall);
    }
  });

  it('the reported case: transferFrom(you, attacker, 1) on an unknown contract reads as its claim, under the red line', () => {
    const s = sum(evm(UNKNOWN, CALLS['transferFrom(address,address,uint256)'] as string));
    expect(text(s.headline)).toBe(`App wants to move 1 unit of an unlisted token from your account to ${TO}`);
    expect(s.warnings.map((w) => text(w.text))).toEqual([CLAIM_LINE]);
    // Its reason isn't a fact of the request: none is given (the line stands alone, as for typed data Journear can't read).
    expect(s.warnings[0]!.reason).toBeUndefined();
    expect(s.lines.map(text)).toEqual([`Journear doesn’t know this token (${UNKNOWN}), so it can’t tell what 1 unit is worth. If it’s a collectible, this moves item no. 1 instead. Check the amount in App first.`]);
    expect(s.movements).toBeUndefined();
    // The same contract through a selector Journear doesn't know: the same strength of warning.
    expect(caution(sum(evm(UNKNOWN, '0xdeadbeef')))).toBe(caution(s));
  });

  it('a reading’s own warnings stay: a spend permission after the red line; no limit and a whole collection before it (review of PR 234)', () => {
    expect(codes(sum(evm(UNKNOWN, CALLS['approve(address,uint256)'] as string)))).toEqual([['danger', 'cannot_explain'], ['warning', 'spend_permission']]);
    expect(codes(sum(evm(UNKNOWN, fn('approve(address,uint256)', [SPENDER, MAX]))))).toEqual([['danger', 'unlimited_spend'], ['danger', 'cannot_explain']]);
    expect(codes(sum(evm(UNKNOWN, CALLS['setApprovalForAll(address,bool)'] as string)))).toEqual([['danger', 'collection_operator'], ['danger', 'cannot_explain']]);
    // The listed token's reading is unchanged: the amber permission alone, and its card row.
    const listed = sum(evm(LISTED, CALLS['approve(address,uint256)'] as string));
    expect(codes(listed)).toEqual([['warning', 'spend_permission']]);
    expect(listed.movements).toHaveLength(1);
  });

  it('coin sent with a recognised call on an unknown contract: the coin, "and maybe more", as for an unknown call', () => {
    for (const data of [CALLS['deposit()'] as string, CALLS['transfer(address,uint256)'] as string, CALLS['approve(address,uint256)'] as string]) {
      expect(sum(evm(UNKNOWN, data, ONE_ETH)).movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'native', symbol: 'ETH' }, amount: '1', unit: 'ETH', counterparty: UNKNOWN, basis: 'exact', maybeMore: true, program: true }]);
    }
    // On the listed token: as before (a call Journear reads that also sends coin has no card).
    expect(sum(evm(LISTED, CALLS['deposit()'] as string, ONE_ETH)).movements).toBeUndefined();
  });

  it('the same address on another network isn’t the listed token; a token’s address in another letter case is', () => {
    const data = CALLS['transfer(address,uint256)'] as string;
    expect(codes(sum(evm(LISTED, data, 0n, 11155111)))).toEqual([['danger', 'cannot_explain']]);
    expect(codes(sum(evm(LISTED.toLowerCase(), data)))).toEqual([]);
  });

  it('a plain coin send and a contract creation are unchanged (no function is named)', () => {
    expect(sum(evm(UNKNOWN, '0x', ONE_ETH)).warnings).toEqual([]);
    expect(codes(sum(evm(UNKNOWN, '0x', 0n)))).toEqual([]);
  });
});

describe('D978: the property: on a contract Journear doesn’t know, a recognised function is never quieter than an unrecognised one', () => {
  // A fixed-seed generator (no new dependency): every run checks the same 3,000 calls.
  let seed = 0x9e3779b9;
  const rand = (n: number): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % n;
  };
  const pick = <T>(xs: readonly T[]): T => xs[rand(xs.length)] as T;
  const word = (): bigint => pick([0n, 1n, 7n, 1000n, 10n ** 18n, 10n ** 27n, MAX - 1n, MAX, BigInt(rand(1_000_000))]);
  const who = (): string => pick([ME, TO, SPENDER, UNKNOWN, `0x${'0'.repeat(40)}`]);
  const argsOf = (sig: string): unknown[] => {
    const types = (parseAbiItem(`function ${sig}`) as unknown as { inputs: { type: string }[] }).inputs.map((i) => i.type);
    return types.map((t) => (t === 'address' ? who() : t === 'bool' ? rand(2) === 1 : t === 'uint8' ? rand(256) : t === 'bytes32' ? `0x${'ab'.repeat(32)}` : t === 'bytes' ? '0x' : t === 'uint256[]' ? Array.from({ length: rand(8) }, word) : t === 'bytes[]' ? [] : word()));
  };
  const sigs = Object.keys(CALLS);

  it('3,000 calls: the red line and an unknown call’s card, whatever the arguments, the coin and the selector', () => {
    for (let i = 0; i < 3000; i++) {
      const sig = pick(sigs);
      const data = rand(10) === 0 ? `0x${Array.from({ length: 4 + rand(100) }, () => rand(256).toString(16).padStart(2, '0')).join('')}` : fn(sig, argsOf(sig));
      const value = pick([0n, 0n, 1n, ONE_ETH]);
      const known = sum(evm(UNKNOWN, data, value));
      const raw = sum(evm(UNKNOWN, unrecognised(data.length >= 10 ? data : `${data}00000000`), value));
      expect(caution(known), `${sig} ${data} ${value}`).toBeGreaterThanOrEqual(caution(raw));
      expect(known.movements, `${sig} ${data} ${value}`).toEqual(raw.movements);
    }
  });

  it('the same in a sponsored batch: a recognised call on an unknown contract is never quieter than an unrecognised one', () => {
    const sponsored = (calls: ReturnType<typeof sponsoredCall>[]) => sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
    for (let i = 0; i < 300; i++) {
      const sig = pick(sigs);
      const data = fn(sig, argsOf(sig)) as `0x${string}`;
      const known = sponsored([sponsoredCall(UNKNOWN, data)]);
      const raw = sponsored([sponsoredCall(UNKNOWN, unrecognised(data) as `0x${string}`)]);
      expect(caution(known), `${sig} ${data}`).toBeGreaterThanOrEqual(caution(raw));
      expect(known.movements, `${sig} ${data}`).toEqual(raw.movements);
    }
  });
});

describe('D978: a sponsored batch', () => {
  const sponsored = (calls: ReturnType<typeof sponsoredCall>[]) => sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
  it('one call on a contract Journear doesn’t know: its reading, the red line first, no card', () => {
    const s = sponsored([sponsoredCall(UNKNOWN, calldata('transfer(address,uint256)', TO, 5n))]);
    expect(text(s.headline)).toBe(`App wants to send 5 units of an unlisted token to ${TO}`);
    expect(s.warnings.map((w) => text(w.text))).toEqual([CLAIM_LINE]);
    expect(s.movements).toBeUndefined();
    expect(s.explainable).toBe(false);
  });

  it('several calls: one red line for the batch; a grant and a transfer keep their lines and their place', () => {
    const s = sponsored([sponsoredCall(UNKNOWN, calldata('approve(address,uint256)', SPENDER, MAX)), sponsoredCall(UNKNOWN, calldata('transfer(address,uint256)', TO, 5n))]);
    // A batch keeps its one red line first (only a single call's own grant leads: review of PR 234).
    expect(codes(s)).toEqual([['danger', 'cannot_explain'], ['danger', 'unlimited_spend']]);
    expect(s.lines.map(text)).toEqual([
      `Send 5 units of an unlisted token to ${TO}. Journear doesn’t know this token (${UNKNOWN}), so it can’t tell what 5 units are worth. Check the amount in App first.`,
      `Lets ${SPENDER} (not checked) take all your tokens from ${UNKNOWN} (an unlisted token)`,
    ]);
    expect(s.movements).toBeUndefined();
  });

  it('a recognised call and an unrecognised one on unknown contracts: one red line, "can’t read part of it"', () => {
    const s = sponsored([sponsoredCall(UNKNOWN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(UNKNOWN, '0xdeadbeef')]);
    expect(codes(s)).toEqual([['danger', 'cannot_explain']]);
    expect(s.warnings[0]!.reason?.map((p) => (typeof p === 'string' ? p : '')).join('')).toBe('Journear can’t read part of it');
  });
});

describe('D978, review of PR 234: in a sponsored batch a recognised call on an unknown contract takes an unknown call’s place', () => {
  const sponsored = (calls: ReturnType<typeof sponsoredCall>[]) => sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
  const c = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as `0x${string}`;
  const hidden = (s: ApprovalSummary) => s.warnings.find((w) => w.code === 'steps_not_listed')?.level ?? 'none';
  const RANK: Readonly<Record<string, number>> = { none: 0, warning: 1, danger: 2 };
  /** Which calls (by their contract, each call its own) a summary's lines name. */
  const shown = (s: ApprovalSummary, n: number) => {
    const all = s.lines.map(text).join('\n').toLowerCase();
    return Array.from({ length: n }, (_, i) => all.includes(c(0xa1 + i).toLowerCase()));
  };
  // Calls that neither grant nor send to someone else: their reading on an unknown contract is an unknown call's place.
  const quiet = (): `0x${string}`[] => [
    calldata('transfer(address,uint256)', SPONSOR_ME, 5n),
    calldata('transferFrom(address,address,uint256)', TO, SPONSOR_ME, 5n),
    calldata('safeTransferFrom(address,address,uint256)', TO, SPONSOR_ME, 7n),
    calldata('withdraw(uint256)', 5n),
    calldata('decreaseAllowance(address,uint256)', SPENDER, 5n),
    calldata('setApprovalForAll(address,bool)', SPENDER, 0n),
    calldata('deposit()'),
  ];
  const variants = (datas: readonly `0x${string}`[]) => {
    const known = sponsored(datas.map((d, i) => sponsoredCall(c(0xa1 + i), d)));
    const raw = sponsored(datas.map((d, i) => sponsoredCall(c(0xa1 + i), unrecognised(d.length >= 10 ? d : `${d}00000000`) as `0x${string}`)));
    return { known, raw };
  };

  it('the reported case: two unknown calls, then transfers to yourself and a decreaseAllowance: the same steps shown, the hidden-steps line red', () => {
    const datas: `0x${string}`[] = ['0xdeadbeef', '0xdeadbeef', calldata('transfer(address,uint256)', SPONSOR_ME, 5n), calldata('transfer(address,uint256)', SPONSOR_ME, 6n), calldata('decreaseAllowance(address,uint256)', SPENDER, 5n)];
    const { known, raw } = variants(datas);
    expect(hidden(raw)).toBe('danger');
    expect(hidden(known)).toBe('danger');
    expect(shown(known, 5)).toEqual(shown(raw, 5));
  });

  it('300 random batches of 2 to 7 calls: the hidden-steps line never quieter; with no grant or send to someone else, the same steps shown', () => {
    let seed = 0x2545f491;
    const rand = (n: number): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % n;
    };
    const loud = (): `0x${string}`[] => [calldata('transfer(address,uint256)', TO, 5n), calldata('approve(address,uint256)', SPENDER, MAX), calldata('setApprovalForAll(address,bool)', SPENDER, 1n), calldata('increaseAllowance(address,uint256)', SPENDER, 5n), '0xdeadbeef'];
    for (let i = 0; i < 300; i++) {
      const onlyQuiet = i % 2 === 0;
      const pool = onlyQuiet ? quiet() : [...quiet(), ...loud()];
      const datas = Array.from({ length: 2 + rand(6) }, () => pool[rand(pool.length)]!);
      const { known, raw } = variants(datas);
      expect(RANK[hidden(known)], `${i}: ${datas.join(' ')}`).toBeGreaterThanOrEqual(RANK[hidden(raw)]!);
      if (onlyQuiet) expect(shown(known, datas.length), `${i}: ${datas.join(' ')}`).toEqual(shown(raw, datas.length));
    }
  });
});

// ---- typed data ----

const DOMAIN = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];
const typed = (json: unknown) => sum(decodeApprovalRequest({ kind: 'eip712', chain: 'evm', address: ME, context: {}, bytes: new TextEncoder().encode(JSON.stringify(json)) }));
const permit = (verifyingContract: string, value: string, chainId: number | null = 84532) => ({
  types: { EIP712Domain: chainId === null ? DOMAIN.filter((f) => f.name !== 'chainId') : DOMAIN, Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
  primaryType: 'Permit',
  domain: { name: 'Token', version: '1', ...(chainId === null ? {} : { chainId }), verifyingContract },
  message: { owner: ME, spender: SPENDER, value, nonce: '0', deadline: '1900000000' },
});
const dai = (verifyingContract: string) => ({
  types: { EIP712Domain: DOMAIN, Permit: [{ name: 'holder', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'expiry', type: 'uint256' }, { name: 'allowed', type: 'bool' }] },
  primaryType: 'Permit',
  domain: { name: 'Dai', version: '1', chainId: 84532, verifyingContract },
  message: { holder: ME, spender: SPENDER, nonce: '0', expiry: '1900000000', allowed: true },
});
const permit2 = (token: string) => ({
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    PermitSingle: [
      { name: 'details', type: 'PermitDetails' },
      { name: 'spender', type: 'address' },
      { name: 'sigDeadline', type: 'uint256' },
    ],
    PermitDetails: [
      { name: 'token', type: 'address' },
      { name: 'amount', type: 'uint160' },
      { name: 'expiration', type: 'uint48' },
      { name: 'nonce', type: 'uint48' },
    ],
  },
  primaryType: 'PermitSingle',
  domain: { name: 'Permit2', chainId: 84532, verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3' },
  message: { details: { token, amount: '1000', expiration: '1900000000', nonce: '0' }, spender: SPENDER, sigDeadline: '1900000000' },
});
const unknownTyped = (verifyingContract: string) => ({
  types: { EIP712Domain: DOMAIN, Order: [{ name: 'maker', type: 'address' }, { name: 'amount', type: 'uint256' }] },
  primaryType: 'Order',
  domain: { name: 'Token', version: '1', chainId: 84532, verifyingContract },
  message: { maker: ME, amount: '5' },
});

describe('D978: typed data', () => {
  it('an EIP-2612 or DAI permit read by a contract Journear doesn’t know: the red line first, its permission after; never quieter than typed data it can’t read', () => {
    const cases: [ApprovalSummary, readonly (readonly [string, string])[]][] = [
      [typed(permit(UNKNOWN, '1000')), [['danger', 'cannot_explain'], ['warning', 'spend_permission']]],
      [typed(permit(UNKNOWN, MAX.toString())), [['danger', 'unlimited_spend'], ['danger', 'cannot_explain']]],
      [typed(permit(UNKNOWN, '0')), [['danger', 'cannot_explain']]],
      [typed(dai(UNKNOWN)), [['danger', 'unlimited_spend'], ['danger', 'cannot_explain']]],
      // No network named: the listed token can't be matched, so it is a contract Journear doesn't know.
      [typed(permit(LISTED, '1000', null)), [['danger', 'cannot_explain'], ['warning', 'spend_permission']]],
    ];
    for (const [s, want] of cases) {
      expect(codes(s)).toEqual(want);
      expect(s.explainable).toBe(false);
      expect(s.movements).toBeUndefined();
      expect(caution(s)).toBeGreaterThanOrEqual(caution(typed(unknownTyped(UNKNOWN))));
    }
  });

  it('the listed token’s permit is unchanged; Permit2 (its own known contract) is unchanged for any token', () => {
    const listed = typed(permit(LISTED, '1000'));
    expect(codes(listed)).toEqual([['warning', 'spend_permission']]);
    expect(listed.explainable).toBe(true);
    expect(listed.movements).toHaveLength(1);
    // Permit2's contract decides what the signature allows; the token is only named in it.
    const p2 = typed(permit2(UNKNOWN));
    expect(codes(p2)).toEqual([['warning', 'spend_permission']]);
    expect(p2.explainable).toBe(true);
  });
});

// ---- NEAR ----

const near = (receiver: string, method: string, args: object, deposit = 1n) =>
  sum(decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes([functionCall(method, args, 30_000_000_000_000n, deposit)], { receiver }) }), NEAR_USER);
const NEAR_CALLS: readonly [string, object][] = [
  ['ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }],
  ['ft_transfer_call', { receiver_id: 'carol.testnet', amount: '5', msg: '' }],
  ['nft_transfer', { receiver_id: 'carol.testnet', token_id: '7' }],
  ['nft_transfer_call', { receiver_id: 'carol.testnet', token_id: '7', msg: '' }],
  ['nft_approve', { account_id: 'carol.testnet', token_id: '7' }],
];

describe('D978: NEAR standard methods', () => {
  it.each(NEAR_CALLS)('%s on a contract not on Journear’s list: the amber "may move tokens" line first, no card; never quieter than an unrecognised value-moving call', (method, args) => {
    const s = near('evil.testnet', method, args);
    expect(codes(s)[0]).toEqual(['warning', 'may_move_tokens']);
    // D1011: the line doesn't name the method.
    expect(text(s.warnings[0]!.text)).toBe('This may move tokens or NEAR you keep with evil.testnet. Approve only if you expected this from App.');
    expect(text(s.warnings[0]!.short!)).toBe('May move tokens you keep with evil.testnet');
    expect(s.movements).toBeUndefined();
    expect(caution(s)).toBeGreaterThanOrEqual(caution(near('evil.testnet', 'transfer_all', {})));
    // With NEAR attached beyond the standard's yoctoNEAR: still no card (an unrecognised call's NEAR is a row only
    // under the red line).
    expect(near('evil.testnet', method, args, 10n ** 24n).movements).toBeUndefined();
  });

  it('review of PR 234: several actions: a standard method sending to yourself on an unknown contract takes an unknown call’s place', () => {
    const tx = (methods: readonly [string, object][]) =>
      sum(decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes(methods.map(([m, a]) => functionCall(m, a, 30_000_000_000_000n, 1n)), { receiver: 'evil.testnet' }) }), NEAR_USER);
    const mine: [string, object][] = [['ft_transfer', { receiver_id: NEAR_USER, amount: '5' }], ['nft_transfer', { receiver_id: NEAR_USER, token_id: '7' }]];
    // D1011: plain calls to one program are one line now, so the steps that fill the lines here are three calls
    // Journear can't read as the standard's (each its own line: their arguments differ). All are at an unknown call's
    // place (3), so the request's own order decides: the two sends to yourself come first, as two unknown calls would.
    // At a refund's place (5) they would come last, and be the ones left out.
    const others: [string, object][] = [5, 6, 7].map((amount) => ['ft_transfer', { receiver_id: 'carol.testnet', amount }]);
    const known = tx([...mine, ...others]);
    expect(known.lines.map(text).slice(0, 2)).toEqual(['Send 5 units of the unlisted token evil.testnet to your account', 'Send the collectible 7 from evil.testnet to your account']);
    expect(known.lines.map(text).slice(2, 4)).toEqual(['Use evil.testnet in a non-standard way', '…and 2 more steps (in the details).']);
    expect(known.warnings.find((w) => w.code === 'steps_not_listed')?.level).toBe('danger');
    // Calls Journear doesn't recognise in their place: one line for the program, whatever their names, and none of the names.
    const raw = tx([['do_ft', { receiver_id: NEAR_USER, amount: '5' }], ['do_nft', { receiver_id: NEAR_USER, token_id: '7' }], ['collect_a', {}]]);
    expect(raw.lines.map(text)).toEqual(['Use evil.testnet, 3 times (attaching less than 0.000001 NEAR in total)']);
    expect(JSON.stringify([raw.headline, raw.lines, raw.warnings])).not.toMatch(/do_ft|do_nft|collect_a/u);
  });

  it('on a listed token (wrap.testnet) a standard transfer is unchanged: no line, its card row', () => {
    const s = near('wrap.testnet', 'ft_transfer', { receiver_id: 'carol.testnet', amount: (5n * 10n ** 24n).toString() });
    expect(s.warnings).toEqual([]);
    expect(s.movements?.map((m) => [m.amount, m.unit])).toEqual([['5', 'wNEAR']]);
  });
});

// ---- Stellar (Soroban) ----

const TEST_USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const soroban = (contract: string, fnName: string, args: xdr.ScVal[]) =>
  sum(decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(contract, fnName, args, [sourceAuth(invocation(contract, fnName, args))])]) }), USER);
const transferArgs = () => [addr(USER), addr(OTHER), i128(5n)];
const approveArgs = () => [addr(USER), addr(OTHER), i128(5n), xdr.ScVal.scvU32(5000)];

describe('D978: Soroban token calls (SEP-41)', () => {
  it('transfer and approve on a contract Journear doesn’t know: the red line first, its reading kept, no card; as strong as an unrecognised call there', () => {
    const t = soroban(SOROBAN_UNKNOWN, 'transfer', transferArgs());
    expect(text(t.headline)).toBe(`App wants to send 5 units of the unlisted token ${SOROBAN_UNKNOWN} to ${OTHER}`);
    expect(codes(t)).toEqual([['danger', 'cannot_explain']]);
    expect(t.movements).toBeUndefined();
    const a = soroban(SOROBAN_UNKNOWN, 'approve', approveArgs());
    expect(codes(a)).toEqual([['danger', 'cannot_explain'], ['warning', 'spend_permission']]);
    const other = soroban(SOROBAN_UNKNOWN, 'drain', [addr(USER)]);
    for (const s of [t, a]) {
      expect(s.explainable).toBe(false);
      expect(caution(s)).toBeGreaterThanOrEqual(caution(other));
    }
  });

  it('on a listed asset contract (testnet USDC) unchanged', () => {
    const t = soroban(TEST_USDC_SAC, 'transfer', [addr(USER), addr(OTHER), i128(25_000_000n)]);
    expect(t.warnings).toEqual([]);
    expect(t.explainable).toBe(true);
    expect(t.movements).toHaveLength(1);
    expect(codes(soroban(TEST_USDC_SAC, 'approve', approveArgs()))).toEqual([['warning', 'spend_permission']]);
  });

  it('an authorization entry for a token call on a contract Journear doesn’t know: the red line; on the listed one: none', () => {
    const entry = (contract: string) =>
      sum(decodeApprovalRequest({ kind: 'stellar_auth_entry', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: authPreimageBytes(invocation(contract, 'transfer', transferArgs())) }), USER);
    expect(codes(entry(SOROBAN_UNKNOWN))).toEqual([['danger', 'cannot_explain']]);
    expect(entry(SOROBAN_UNKNOWN).explainable).toBe(false);
    expect(entry(TEST_USDC_SAC).warnings).toEqual([]);
    expect(entry(TEST_USDC_SAC).explainable).toBe(true);
  });
});

describe('review of PR 234: on a contract Journear doesn’t know, a red grant leads the box and the can’t-check line follows; nowhere else', () => {
  const I128_MAX = (1n << 127n) - 1n;
  const unlimitedApprove = (contract: string) => soroban(contract, 'approve', [addr(USER), addr(OTHER), i128(I128_MAX), xdr.ScVal.scvU32(5000)]);
  it('an unlimited approve, an EIP-2612 or DAI permit with no limit, a whole collection, a Soroban approve with no limit', () => {
    const cases: [string, ApprovalSummary][] = [
      ['approve', sum(evm(UNKNOWN, fn('approve(address,uint256)', [SPENDER, MAX])))],
      ['setApprovalForAll', sum(evm(UNKNOWN, CALLS['setApprovalForAll(address,bool)'] as string))],
      ['EIP-2612', typed(permit(UNKNOWN, MAX.toString()))],
      ['DAI', typed(dai(UNKNOWN))],
      ['Soroban approve', unlimitedApprove(SOROBAN_UNKNOWN)],
      ['Soroban authorization', sum(decodeApprovalRequest({ kind: 'stellar_auth_entry', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: authPreimageBytes(invocation(SOROBAN_UNKNOWN, 'approve', [addr(USER), addr(OTHER), i128(I128_MAX), xdr.ScVal.scvU32(5000)])) }), USER)],
    ];
    for (const [what, s] of cases) {
      expect(s.warnings[0]?.level, what).toBe('danger');
      expect(['unlimited_spend', 'collection_operator'], what).toContain(s.warnings[0]?.code);
      expect(text(s.warnings[0]!.text), what).toMatch(/^No (real )?limit\. /u);
      expect(s.warnings[1], what).toMatchObject({ level: 'danger', code: 'cannot_explain' });
      expect(s.explainable, what).toBe(false);
    }
  });
  it('elsewhere the can’t-check line still comes first: a sponsored batch, a Stellar transaction with an unreadable step, a listed asset’s approve beside an unknown call', () => {
    const batch = sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls: [sponsoredCall(ANOTHER_PROGRAM, '0xdeadbeef'), sponsoredCall(UNKNOWN, fn('approve(address,uint256)', [SPENDER, MAX]) as `0x${string}`)] })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
    expect(batch.warnings[0]?.code).toBe('cannot_explain');
    const two = sum(decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(TEST_USDC_SAC, 'approve', [addr(USER), addr(OTHER), i128(I128_MAX), xdr.ScVal.scvU32(5000)]), invokeOp(SOROBAN_UNKNOWN, 'drain', [addr(USER)])]) }), USER);
    expect(two.warnings.map((w) => w.code).slice(0, 2)).toEqual(['cannot_explain', 'unlimited_spend']);
    // The listed asset's own approve with no limit: the grant alone, as before.
    expect(codes(unlimitedApprove(TEST_USDC_SAC))).toEqual([['danger', 'unlimited_spend']]);
  });
});

describe('re-review of PR 234, should-fix A (the Tech Lead’s wording, 2026-12-08): the can’t-check line names the program under a grant, and says the title is only its claim when it leads', () => {
  const I128_MAX = (1n << 127n) - 1n;
  const ZERO = `0x${'0'.repeat(40)}`;
  const sponsored = (calls: ReturnType<typeof sponsoredCall>[]) => sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
  const sorobanApprove = (amount: bigint) => [addr(USER), addr(OTHER), i128(amount), xdr.ScVal.scvU32(5000)];
  const bullet = (program: string) => `Journear doesn’t know the program ${program}. It could take your money or tokens.`;
  const claimOf = (s: ApprovalSummary) => s.warnings.find((w) => w.code === 'cannot_explain');

  it('under every grant that leads, the bullet is in full: it names the program and says it could take your money or tokens (a verified spender and the zero address too)', () => {
    const cases: [string, ApprovalSummary, string][] = [
      ['approve', sum(evm(UNKNOWN, fn('approve(address,uint256)', [SPENDER, MAX]))), UNKNOWN],
      ['approve, a verified spender', sum(evm(UNKNOWN, fn('approve(address,uint256)', [VERIFIED_BASE, MAX]), 0n, 8453)), UNKNOWN],
      ['approve, the zero address', sum(evm(UNKNOWN, fn('approve(address,uint256)', [ZERO, MAX]))), UNKNOWN],
      ['increaseAllowance', sum(evm(UNKNOWN, fn('increaseAllowance(address,uint256)', [SPENDER, MAX]))), UNKNOWN],
      ['setApprovalForAll', sum(evm(UNKNOWN, CALLS['setApprovalForAll(address,bool)'] as string)), UNKNOWN],
      ['setApprovalForAll, a verified operator', sum(evm(UNKNOWN, fn('setApprovalForAll(address,bool)', [VERIFIED_BASE, true]), 0n, 8453)), UNKNOWN],
      ['setApprovalForAll, the zero address', sum(evm(UNKNOWN, fn('setApprovalForAll(address,bool)', [ZERO, true]))), UNKNOWN],
      ['EIP-2612', typed(permit(UNKNOWN, MAX.toString())), UNKNOWN],
      ['DAI', typed(dai(UNKNOWN)), UNKNOWN],
      ['Soroban approve', soroban(SOROBAN_UNKNOWN, 'approve', sorobanApprove(I128_MAX)), SOROBAN_UNKNOWN],
      ['Soroban authorization', sum(decodeApprovalRequest({ kind: 'stellar_auth_entry', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: authPreimageBytes(invocation(SOROBAN_UNKNOWN, 'approve', sorobanApprove(I128_MAX))) }), USER), SOROBAN_UNKNOWN],
      ['one sponsored call', sponsored([sponsoredCall(UNKNOWN, fn('approve(address,uint256)', [SPENDER, MAX]) as `0x${string}`)]), UNKNOWN],
    ];
    for (const [what, s, program] of cases) {
      expect(['unlimited_spend', 'collection_operator'], what).toContain(s.warnings[0]?.code);
      expect(s.warnings[0]?.level, what).toBe('danger');
      const line = s.warnings[1];
      expect(line, what).toMatchObject({ level: 'danger', code: 'cannot_explain' });
      expect(text(line!.short!), what).toBe(bullet(program));
      // What a screen reader hears for it (the page hides the short address): a whole sentence.
      expect(text(line!.spoken!), what).toBe('Journear doesn’t know this program. It could take your money or tokens.');
      // The program is a value with its role: the window shows it short, and whole in its row (D859).
      expect(line!.short!.some((p) => typeof p !== 'string' && p.kind === 'code' && p.text === program && p.role === 'program'), what).toBe(true);
      expect(s.explainable, what).toBe(false);
    }
  });

  it('when it leads (no grant), the recognised call on an unknown program: the title is only what the program says', () => {
    const cases: [string, ApprovalSummary][] = [
      ...Object.keys(CALLS)
        .filter((sig) => !sig.startsWith('multicall') && sig !== 'setApprovalForAll(address,bool)')
        .map((sig): [string, ApprovalSummary] => [sig, sum(evm(UNKNOWN, CALLS[sig] as string))]),
      ['a bounded EIP-2612 permit', typed(permit(UNKNOWN, '1000'))],
      ['one sponsored transfer', sponsored([sponsoredCall(UNKNOWN, calldata('transfer(address,uint256)', TO, 5n))])],
      ['Soroban transfer', soroban(SOROBAN_UNKNOWN, 'transfer', transferArgs())],
      ['Soroban bounded approve', soroban(SOROBAN_UNKNOWN, 'approve', approveArgs())],
    ];
    const plain: string[] = [];
    for (const [what, s] of cases) {
      expect(s.warnings[0]?.code, what).toBe('cannot_explain');
      expect(s.warnings[0]!.reason, what).toBeUndefined();
      // D1011: a function Journear reads only by its name has the plain title, which claims nothing: its line is the
      // plain one then (nothing about the title), and the summary carries the program for its row.
      if (text(s.headline).startsWith(PLAIN_TITLE)) {
        plain.push(what);
        expect(text(s.warnings[0]!.text), what).toBe(UNKNOWN_LINE);
        expect(s.programRow, what).toBe(UNKNOWN);
      } else {
        expect(text(s.warnings[0]!.text), what).toBe(CLAIM_LINE);
        expect(s.programRow, what).toBeUndefined();
      }
    }
    expect(plain).toEqual(['deposit()']);
  });

  it('nothing changes for a function Journear doesn’t recognise, typed data it can’t read, a batch, or a listed or verified contract', () => {
    // D1011: a lone call with a function Journear doesn't recognise has the plain title now; its line is as before.
    for (const s of [sum(evm(UNKNOWN, '0xdeadbeef')), sum(evm(UNKNOWN, unrecognised(CALLS['approve(address,uint256)'] as string)))]) {
      expect(text(s.headline)).toBe(PLAIN_TITLE);
      expect(s.programRow).toBe(UNKNOWN);
    }
    for (const s of [sum(evm(UNKNOWN, '0xdeadbeef')), sum(evm(UNKNOWN, unrecognised(CALLS['approve(address,uint256)'] as string))), typed(unknownTyped(UNKNOWN))]) {
      const w = claimOf(s)!;
      // Its lead (the reason, if any, is in the fold: D974) and its bullet, as before.
      expect(text(w.lead ?? w.text)).toBe(UNKNOWN_LINE);
      expect(text(w.short!)).toMatch(/^Journear can’t check what it does( \(.*\))?$/u);
    }
    // Soroban: an unknown function keeps its own line; an authorization entry for a call Journear reads keeps its reason
    // (follow-up D in D978).
    expect(text(claimOf(soroban(SOROBAN_UNKNOWN, 'drain', [addr(USER)]))!.text)).not.toContain('The title is only');
    const entry = sum(decodeApprovalRequest({ kind: 'stellar_auth_entry', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: authPreimageBytes(invocation(SOROBAN_UNKNOWN, 'transfer', transferArgs())) }), USER);
    expect(text(entry.warnings[0]!.reason!)).toBe('it approves an action Journear can’t read');
    // A batch of recognised calls on unknown programs: its one red line, as before (no title to speak of, no one program).
    const batch = sponsored([sponsoredCall(UNKNOWN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(ANOTHER_PROGRAM, calldata('transfer(address,uint256)', TO, 5n))]);
    expect(text(claimOf(batch)!.text)).toBe(UNKNOWN_LINE);
    expect(text(claimOf(batch)!.short!)).toBe('Journear can’t check what it does');
    // Listed and verified contracts: no can't-check line.
    for (const s of [sum(evm(LISTED, fn('approve(address,uint256)', [SPENDER, MAX]))), sum(evm(VERIFIED_BASE, fn('approve(address,uint256)', [SPENDER, MAX]), 0n, 8453)), typed(permit(LISTED, MAX.toString())), soroban(TEST_USDC_SAC, 'approve', sorobanApprove(I128_MAX))]) {
      expect(claimOf(s)).toBeUndefined();
    }
  });
});

// D1011 (simpler approvals, piece 2): a function's name is the program author's own word. On a program Journear
// doesn't know it is in no title and no line; on a listed program it stays (its code is known).
describe('D1011: no function name in a title or a line for a program Journear doesn’t know', () => {
  const sponsored = (calls: ReturnType<typeof sponsoredCall>[]) => sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
  const DEPOSIT = CALLS['deposit()'] as `0x${string}`;
  const said = (s: ApprovalSummary) => JSON.stringify([s.headline, s.lines, s.warnings]);

  it('alone: "use an unknown program", with what it sends; the program is carried for its row; red, not explained', () => {
    for (const s of [sum(evm(UNKNOWN, DEPOSIT)), sponsored([sponsoredCall(UNKNOWN, DEPOSIT)])]) {
      expect(text(s.headline)).toBe(PLAIN_TITLE);
      expect(s.programRow).toBe(UNKNOWN);
      expect(said(s)).not.toContain('deposit');
      expect(codes(s)[0]).toEqual(['danger', 'cannot_explain']);
      expect(s.explainable).toBe(false);
    }
    const sending = sum(evm(UNKNOWN, DEPOSIT, ONE_ETH));
    expect(text(sending.headline)).toBe(`${PLAIN_TITLE}, sending it 1 ETH`);
    expect(sending.movements).toHaveLength(1);
  });

  it('in a batch: each line names its program by its address, never the function; no program is carried for a row', () => {
    const s = sponsored([sponsoredCall(UNKNOWN, DEPOSIT), sponsoredCall(ANOTHER_PROGRAM, DEPOSIT)]);
    const lines = s.lines.map(text);
    expect(lines.some((l) => l.startsWith(`Use the program ${UNKNOWN}`))).toBe(true);
    expect(lines.some((l) => l.startsWith(`Use the program ${ANOTHER_PROGRAM}`))).toBe(true);
    expect(said(s)).not.toContain('deposit');
    expect(said(s)).not.toContain('unknown program');
    expect(s.programRow).toBeUndefined();
    expect(codes(s)[0]).toEqual(['danger', 'cannot_explain']);
  });

  it('a listed program keeps its function’s name, and is named in the title', () => {
    const s = sum(evm(LISTED, DEPOSIT));
    expect(text(s.headline)).toBe(`App wants to use the program ${LISTED} (deposit)`);
    expect(s.programRow).toBeUndefined();
    expect(s.explainable).toBe(true);
  });
});

// D1011, the Stellar follow-up (the Tech Lead's decision 3 of 2026-12-10): the same pattern for Stellar program calls.
describe('D1011 (Stellar): no function name in a title or a line for a program Journear doesn’t know', () => {
  const said = (s: ApprovalSummary) => JSON.stringify([s.headline, s.lines, s.warnings]);
  const entry = (contract: string, fnName: string, subs: xdr.SorobanAuthorizedInvocation[] = []) =>
    sum(decodeApprovalRequest({ kind: 'stellar_auth_entry', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: authPreimageBytes(invocation(contract, fnName, [addr(USER)], subs)) }), USER);

  it('a lone call: "use an unknown program"; the program is carried for its row; the plain red line; not explained', () => {
    const s = soroban(SOROBAN_UNKNOWN, 'claim_free_reward', [addr(USER)]);
    expect(text(s.headline)).toBe(PLAIN_TITLE);
    expect(s.programRow).toBe(SOROBAN_UNKNOWN);
    expect(said(s)).not.toContain('claim_free_reward');
    expect(s.warnings.map((w) => [w.level, w.code, text(w.text)])).toEqual([['danger', 'cannot_explain', UNKNOWN_LINE]]);
    expect(s.explainable).toBe(false);
    // A call made on another account still says so.
    const onOther = sum(decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(SOROBAN_UNKNOWN, 'claim_free_reward', [addr(USER)], [], OTHER)]) }), USER);
    expect(text(onOther.headline)).toBe(`${PLAIN_TITLE} (on the account ${OTHER})`);
    expect(onOther.programRow).toBe(SOROBAN_UNKNOWN);
    // A token call there keeps its reading and the sentence about the title (D978): unchanged.
    const t = soroban(SOROBAN_UNKNOWN, 'transfer', transferArgs());
    expect(t.programRow).toBeUndefined();
    expect(text(t.warnings[0]!.text)).toBe(CLAIM_LINE);
  });

  it('an authorization entry: "approve using an unknown program", the program carried for its row, the function nowhere', () => {
    const s = entry(SOROBAN_UNKNOWN, 'claim_free_reward');
    expect(text(s.headline)).toBe('App wants to approve using an unknown program');
    expect(s.programRow).toBe(SOROBAN_UNKNOWN);
    expect(said(s)).not.toContain('claim_free_reward');
    expect(codes(s)[0]).toEqual(['danger', 'cannot_explain']);
    expect(s.explainable).toBe(false);
  });

  it('a call approved under another: its line names the program, never the function', () => {
    const s = entry(TEST_USDC_SAC, 'transfer_all', [invocation(SOROBAN_UNKNOWN, 'safe_refund_to_you', [addr(USER)])]);
    expect(s.lines.map(text)).toContain(`It also approves using the program ${SOROBAN_UNKNOWN}.`);
    expect(said(s)).not.toContain('safe_refund_to_you');
  });

  it('a program on Journear’s list keeps its function’s name, and is named in the title', () => {
    const s = soroban(TEST_USDC_SAC, 'burn_all', [addr(USER)]);
    expect(text(s.headline)).toBe(`App wants to use the program ${TEST_USDC_SAC} (burn_all)`);
    expect(s.programRow).toBeUndefined();
    const e = entry(TEST_USDC_SAC, 'burn_all');
    expect(text(e.headline)).toBe(`App wants to approve using the program ${TEST_USDC_SAC} (burn_all)`);
    expect(e.programRow).toBeUndefined();
    const nested = entry(SOROBAN_UNKNOWN, 'x', [invocation(TEST_USDC_SAC, 'burn_all', [addr(USER)])]);
    expect(nested.lines.map(text)).toContain(`It also approves using the program ${TEST_USDC_SAC} (burn_all).`);
  });

  it('several steps: each call’s line names its program by its address, without the function; no program is carried', () => {
    const s = sum(decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes([invokeOp(SOROBAN_UNKNOWN, 'claim_free_reward', [addr(USER)]), Operation.bumpSequence({ bumpTo: '9' })]) }), USER);
    expect(s.lines.map(text)).toContain(`Use the program ${SOROBAN_UNKNOWN}`);
    expect(said(s)).not.toContain('claim_free_reward');
    expect(s.programRow).toBeUndefined();
  });
});

// Keep the selectors honest: the table's calldata starts with the selector the decoder knows.
it('each table call starts with its function’s selector', () => {
  for (const [sig, data] of Object.entries(CALLS)) expect(data.slice(0, 10)).toBe(toFunctionSelector(`function ${sig}`));
});
