// D974 (phase 0): what a request moves or allows, read exactly from the decoded bytes (`summary.movements`), beside the
// summary's text, which is unchanged; the window's short title (`summaryTitle`); a "can't check" line's reason as its
// own field. Every kind the phase covers gets its rows; every other kind gets none.
import { Asset, Operation, xdr } from '@stellar/stellar-base';
import { describe, expect, it, vi } from 'vitest';
import { CIRCLE_STELLAR_ISSUERS, evmTxSigningPayload, parseEvmTxRequest } from '../src/index.ts';
import { type ApprovalSummary, type DecodedApproval, type SummaryText, decodeApprovalRequest, isRealTokenLine, parseFunctionSignature, summarizeApproval, summaryString, summaryTitle, UNEXPLAINED_SUMMARY } from '../src/decode/index.ts';
import { KeyPair } from '@near-js/crypto';
import { NEAR_USER, addKey, fullAccessKey, functionCall, nearTxBytes, transfer } from './near-fixtures.ts';
import { ATTACKER, OTHER, PASSPHRASE, TOKEN as SOROBAN_UNLISTED, USER, addSignerOp, addr, i128, invocation, invokeOp, sourceAuth, txBytes } from './stellar-fixtures.ts';
import { CHECK_IN, CHECK_IN_DATA, SPONSOR_CHAINS, SPONSOR_ME, SPONSOR_NOW_MS, TOKEN as SPONSOR_TOKEN, calldata, sponsorSubject, sponsoredApproval, sponsoredCall } from './evm-sponsored-fixture.ts';
import { KNOWN_EVM } from './known-for-tests.ts';

// D978: rows only for a contract whose code Journear knows. KNOWN_EVM (verified on Base Sepolia), the sponsored
// fixtures' token (verified on 31337) and nft.testnet (a listed NEAR collection) stand in for such contracts here, so
// the rows' mechanics stay tested; UNLISTED and the other unlisted ids are contracts Journear doesn't know.
vi.mock('../src/verified-contracts.ts', async (importOriginal) => (await import('./known-for-tests.ts')).withTestVerified(importOriginal));
vi.mock('../src/known-tokens.ts', async (importOriginal) => (await import('./known-for-tests.ts')).withTestCollection(importOriginal));

const APP = { kind: 'app' } as const;
const ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TO = '0x4444444444444444444444444444444444444444';
const SPENDER = '0x3333333333333333333333333333333333333333';
const UNLISTED = '0x1111111111111111111111111111111111111111';
const BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const TX = { chainId: '0x14a34', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: TO, value: '0x0', data: '0x' };
const evm = (over: Record<string, string>): DecodedApproval =>
  decodeApprovalRequest({ kind: 'evm_tx', chain: 'evm', address: ME, context: { chainId: 84532 }, bytes: evmTxSigningPayload(parseEvmTxRequest({ ...TX, ...over })) });
const near = (actions: Parameters<typeof nearTxBytes>[0], receiver = 'bob.testnet'): DecodedApproval =>
  decodeApprovalRequest({ kind: 'near_tx', chain: 'near', address: NEAR_USER, context: { nearNetwork: 'testnet' }, bytes: nearTxBytes(actions, { receiver }) });
const stellar = (ops: Parameters<typeof txBytes>[0]): DecodedApproval => decodeApprovalRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, context: { networkPassphrase: PASSPHRASE }, bytes: txBytes(ops) });
const sum = (d: DecodedApproval, address: string): ApprovalSummary => summarizeApproval(d, { address });
const TEST_USDC = new Asset('USDC', CIRCLE_STELLAR_ISSUERS.testnet.USDC);

describe('movements (D974): exact rows for the phase-0 kinds', () => {
  it('an EVM send of the coin: out, native, the amount, the recipient', () => {
    expect(sum(evm({ value: '0xde0b6b3a7640000' }), ME).movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'native', symbol: 'ETH' }, amount: '1', unit: 'ETH', counterparty: TO, basis: 'exact' }]);
    // To the user's own account, or nothing sent: no row.
    expect(sum(evm({ to: ME, value: '0x1' }), ME).movements).toBeUndefined();
    expect(sum(evm({ value: '0x0' }), ME).movements).toBeUndefined();
  });

  it('an ERC-20 transfer: a listed token by its symbol and decimals; any other as units, never a symbol', () => {
    const listed = sum(evm({ to: BASE_SEPOLIA_USDC, data: call('transfer(address,uint256)', TO, 25_000_000n) }), ME);
    expect(listed.movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'listed', symbol: 'USDC', id: BASE_SEPOLIA_USDC }, amount: '25', unit: 'USDC', counterparty: TO, basis: 'exact' }]);
    // The summary's text is unchanged: the real-token line is still there (the page folds it).
    expect(listed.lines.map((l) => summaryString(l, 'A'))).toEqual([`This is the real USDC token (${BASE_SEPOLIA_USDC}).`]);
    // A contract Journear knows that isn't on the token list (a verified contract): units.
    const unlisted = sum(evm({ to: KNOWN_EVM, data: call('transfer(address,uint256)', TO, 5n) }), ME);
    expect(unlisted.movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'unlisted', id: KNOWN_EVM }, amount: '5', unit: 'units', counterparty: TO, basis: 'exact' }]);
    expect(sum(evm({ to: KNOWN_EVM, data: call('transfer(address,uint256)', TO, 1n) }), ME).movements?.[0]?.unit).toBe('unit');
    // Zero, or to the user's own account: no row.
    expect(sum(evm({ to: KNOWN_EVM, data: call('transfer(address,uint256)', TO, 0n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: KNOWN_EVM, data: call('transfer(address,uint256)', ME, 5n) }), ME).movements).toBeUndefined();
    // D978: a contract whose code Journear doesn't know: no card (its "transfer" is only its claim), the red line.
    const unknown = sum(evm({ to: UNLISTED, data: call('transfer(address,uint256)', TO, 5n) }), ME);
    expect(unknown.movements).toBeUndefined();
    expect(unknown.warnings.map((w) => [w.level, w.code])).toEqual([['danger', 'cannot_explain']]);
  });

  it('an ERC-20 approve of a listed token: "allow", up to the amount or with no limit; never for an unlisted one (it may be a collectible)', () => {
    const bounded = sum(evm({ to: BASE_SEPOLIA_USDC, data: call('approve(address,uint256)', SPENDER, 100_000_000n) }), ME);
    expect(bounded.movements).toEqual([{ direction: 'allow', chain: 'evm', token: { kind: 'listed', symbol: 'USDC', id: BASE_SEPOLIA_USDC }, amount: '100', unit: 'USDC', counterparty: SPENDER, basis: 'exact' }]);
    const all = sum(evm({ to: BASE_SEPOLIA_USDC, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }), ME);
    expect(all.movements).toEqual([{ direction: 'allow', chain: 'evm', token: { kind: 'listed', symbol: 'USDC', id: BASE_SEPOLIA_USDC }, amount: null, unit: 'USDC', counterparty: SPENDER, basis: 'exact', noLimit: true }]);
    // Its red warning is unchanged.
    expect(all.warnings.map((w) => w.code)).toEqual(['unlimited_spend']);
    expect(sum(evm({ to: UNLISTED, data: call('approve(address,uint256)', SPENDER, 5n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('approve(address,uint256)', SPENDER, 0n) }), ME).movements).toBeUndefined();
  });

  it('a program call that sends coin: that coin out, "and maybe more"; one that sends none: no row', () => {
    expect(sum(evm({ value: '0x2386f26fc10000', data: '0xdeadbeef' }), ME).movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'native', symbol: 'ETH' }, amount: '0.01', unit: 'ETH', counterparty: TO, basis: 'exact', maybeMore: true, program: true }]);
    expect(sum(evm({ data: '0xdeadbeef' }), ME).movements).toBeUndefined();
  });

  it('NEAR: transfers summed; one standard ft_transfer (listed or units); NEAR attached to a call Journear can’t read, "and maybe more"', () => {
    expect(sum(near([transfer(10n ** 24n), transfer(10n ** 24n)]), NEAR_USER).movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'native', symbol: 'NEAR' }, amount: '2', unit: 'NEAR', counterparty: 'bob.testnet', basis: 'exact' }]);
    const ft = (receiver: string) => sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '2500000000000000000000000' }, 30_000_000_000_000n, 1n)], receiver), NEAR_USER);
    expect(ft('wrap.testnet').movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'listed', symbol: 'wNEAR', id: 'wrap.testnet' }, amount: '2.5', unit: 'wNEAR', counterparty: 'carol.testnet', basis: 'exact' }]);
    // D978: a token contract not on Journear's list: no card (the amber "may move tokens" line instead).
    expect(ft('usdc.testnet').movements).toBeUndefined();
    expect(ft('usdc.testnet').warnings.map((w) => [w.level, w.code])).toEqual([['warning', 'may_move_tokens']]);
    // A larger deposit than the standard's one yoctoNEAR is a row of its own.
    const both = sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: (5n * 10n ** 24n).toString() }, 30_000_000_000_000n, 10n ** 24n)], 'wrap.testnet'), NEAR_USER);
    expect(both.movements?.map((m) => [m.direction, m.unit, m.amount, m.counterparty])).toEqual([
      ['out', 'wNEAR', '5', 'carol.testnet'],
      ['out', 'NEAR', '1', 'wrap.testnet'],
    ]);
    expect(sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 10n ** 24n)], 'usdc.testnet'), NEAR_USER).movements).toBeUndefined();
    // A call Journear reads (no "can't check" line): no card, whatever it attaches; the window reads as before.
    const call = sum(near([functionCall('add_message', { text: 'gm' }, 30_000_000_000_000n, 10n ** 23n)]), NEAR_USER);
    expect(call.warnings.some((w) => w.code === 'cannot_explain')).toBe(false);
    expect(call.movements).toBeUndefined();
    expect(sum(near([functionCall('add_message', { text: 'gm' }, 30_000_000_000_000n, 0n)]), NEAR_USER).movements).toBeUndefined();
    // A non-standard ft_transfer (an extra key): the red line says Journear can't check it; with the standard one
    // yoctoNEAR, no row at all; with more, that NEAR "and maybe more", under the red line.
    const odd = (deposit: bigint) => sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5', extra: 1 }, 30_000_000_000_000n, deposit)], 'usdc.testnet'), NEAR_USER);
    expect(odd(1n).warnings.some((w) => w.level === 'danger' && w.code === 'cannot_explain')).toBe(true);
    expect(odd(1n).movements).toBeUndefined();
    expect(odd(10n ** 24n).movements?.map((m) => [m.unit, m.amount, m.maybeMore ?? false])).toEqual([['NEAR', '1', true]]);
  });

  it('Stellar: a payment (XLM, a listed asset, any other); path payments with "at most" and "at least"', () => {
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' })]), USER).movements).toEqual([{ direction: 'out', chain: 'stellar', token: { kind: 'native', symbol: 'XLM' }, amount: '1', unit: 'XLM', counterparty: OTHER, basis: 'exact' }]);
    const usdcId = `USDC:${CIRCLE_STELLAR_ISSUERS.testnet.USDC}`;
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: TEST_USDC, amount: '5' })]), USER).movements).toEqual([{ direction: 'out', chain: 'stellar', token: { kind: 'listed', symbol: 'USDC', id: usdcId }, amount: '5', unit: 'USDC', counterparty: OTHER, basis: 'exact' }]);
    const strictSend = sum(stellar([Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: USER, destAsset: TEST_USDC, destMin: '4.9', path: [] })]), USER);
    expect(strictSend.movements?.map((m) => [m.direction, m.bound ?? null, m.amount, m.unit])).toEqual([
      ['out', null, '10', 'XLM'],
      ['in', 'at_least', '4.9', 'USDC'],
    ]);
    const strictReceive = sum(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER);
    // To someone else (the second pass): both sides, what leaves the user and what reaches them.
    expect(strictReceive.movements?.map((m) => [m.direction, m.bound ?? null, m.amount, m.unit, m.counterparty])).toEqual([
      ['out', 'at_most', '12', 'XLM', OTHER],
      ['arrive', null, '5', 'USDC', OTHER],
    ]);
    const strictSendOther = sum(stellar([Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: OTHER, destAsset: TEST_USDC, destMin: '4.9', path: [] })]), USER);
    expect(strictSendOther.movements?.map((m) => [m.direction, m.bound ?? null, m.amount, m.unit])).toEqual([
      ['out', null, '10', 'XLM'],
      ['arrive', 'at_least', '4.9', 'USDC'],
    ]);
    const toMe = sum(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: USER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER);
    expect(toMe.movements?.map((m) => [m.direction, m.bound ?? null, m.amount, m.unit])).toEqual([
      ['out', 'at_most', '12', 'XLM'],
      ['in', null, '5', 'USDC'],
    ]);
    // Several operations, each modelled (the second pass): each one's rows; one that isn't (an account-control change):
    // no card at all.
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '2' })]), USER).movements?.map((m) => m.amount)).toEqual(['1', '2']);
    expect(sum(stellar([addSignerOp()]), USER).movements).toBeUndefined();
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), addSignerOp()]), USER).movements).toBeUndefined();
  });

  it('the review’s four cases (M1), as the second pass reads them: a card only where it is complete', () => {
    // NEAR ft_transfer_call of 1,000 wNEAR to carol with the standard 1 yoctoNEAR: the wNEAR, and no row for the yocto.
    const ftCall = sum(near([functionCall('ft_transfer_call', { receiver_id: 'carol.testnet', amount: (1000n * 10n ** 24n).toString(), msg: '' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER);
    expect(ftCall.movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'listed', symbol: 'wNEAR', id: 'wrap.testnet' }, amount: '1,000', unit: 'wNEAR', counterparty: 'carol.testnet', basis: 'exact', program: true }]);
    // NEAR nft_transfer with 1 yoctoNEAR: the collectible.
    const nft = sum(near([functionCall('nft_transfer', { receiver_id: 'carol.testnet', token_id: '7' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER);
    expect(nft.movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'collectible', id: 'nft.testnet', item: '7' }, amount: '1', unit: 'item', counterparty: 'carol.testnet', basis: 'exact' }]);
    // EVM transferFrom(me, attacker, 25 USDC) with 1 wei, and setApprovalForAll with 1 wei: a call Journear reads that
    // also sends coin has no card (the coin goes to the token's program, a row the card doesn't model with the call).
    const from = sum(evm({ to: BASE_SEPOLIA_USDC, value: '0x1', data: call('transferFrom(address,address,uint256)', ME, SPENDER, 25_000_000n) }), ME);
    expect(summaryString(from.headline, 'A')).toContain('25 USDC');
    expect(from.movements).toBeUndefined();
    const all = sum(evm({ to: KNOWN_EVM, value: '0x1', data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME);
    expect(all.warnings.map((w) => w.code)).toContain('collection_operator');
    expect(all.movements).toBeUndefined();
    // D978: on a collection Journear doesn't know, an unknown call's card: the coin it sends, "and maybe more".
    const unknown = sum(evm({ to: UNLISTED, value: '0x1', data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME);
    expect(unknown.warnings.map((w) => w.code)).toEqual(['collection_operator', 'cannot_explain']);
    expect(unknown.movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'native', symbol: 'ETH' }, amount: 'less than 0.000001', unit: 'ETH', counterparty: UNLISTED, basis: 'exact', maybeMore: true, program: true }]);
  });

  it('typed data, messages, raw signing: never a row', () => {
    expect(sum(decodeApprovalRequest({ kind: 'personal_sign', chain: 'evm', address: ME, context: {}, bytes: new TextEncoder().encode('hello') }), ME).movements).toBeUndefined();
    expect(sum(decodeApprovalRequest({ kind: 'raw', chain: 'evm', address: ME, context: {}, bytes: new Uint8Array(32).fill(1) }), ME).movements).toBeUndefined();
    expect(UNEXPLAINED_SUMMARY.movements).toBeUndefined();
  });
});

describe('isRealTokenLine (D974): only that token’s own line', () => {
  it('matches the listed token’s exact line, never another token’s', () => {
    const line = sum(evm({ to: BASE_SEPOLIA_USDC, data: call('transfer(address,uint256)', TO, 1n) }), ME).lines[0]!;
    expect(isRealTokenLine(line, BASE_SEPOLIA_USDC)).toBe(true);
    expect(isRealTokenLine(line, '0x808456652fdb597867f38412077A9182bf77359F')).toBe(false);
    expect(isRealTokenLine(['This is the real USDC token (', { kind: 'code', text: BASE_SEPOLIA_USDC }, ').'], BASE_SEPOLIA_USDC)).toBe(false);
    expect(isRealTokenLine(['Journear doesn’t know this token (', { kind: 'code', text: BASE_SEPOLIA_USDC, role: 'token' }, ').'], BASE_SEPOLIA_USDC)).toBe(false);
  });
});

describe('summaryTitle (D974): the headline without "{App} wants (you) to"', () => {
  const t = (h: SummaryText) => summaryString(summaryTitle(h), 'App');
  it('drops the app and the verb, a capital first; every value kept', () => {
    expect(t([APP, ' wants to send ', { kind: 'strong', text: '1 ETH' }, ' to ', { kind: 'code', text: TO, role: 'to' }])).toBe(`Send 1 ETH to ${TO}`);
    expect(t([APP, ' wants you to sign a message'])).toBe('Sign a message');
    expect(t([APP, ' wants to check you in'])).toBe('Check in');
    expect(summaryTitle([APP, ' wants to send ', { kind: 'code', text: TO, role: 'to' }])[1]).toEqual({ kind: 'code', text: TO, role: 'to' });
  });
  it('leaves any other shape as it is', () => {
    expect(t(['Something else'])).toBe('Something else');
    expect(t([APP, ' signs'])).toBe('App signs');
  });
});

describe('a "can’t check" line’s reason (D974, amends D810)', () => {
  it('the text is unchanged; `lead` is it without the bracket; `reason` is the bracket’s words', () => {
    const w = sum(evm({ data: '0xdeadbeef' }), ME).warnings.find((x) => x.code === 'cannot_explain');
    expect(summaryString(w!.text, 'A')).toBe('Journear can’t check what this does (it asks for an action Journear doesn’t know). It could take your money or tokens. If you’re not sure, reject it.');
    expect(summaryString(w!.lead!, 'A')).toBe('Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.');
    expect(summaryString(w!.reason!, 'A')).toBe('it asks for an action Journear doesn’t know');
  });
});

// ---- D974's second pass: the kinds that gain rows, each only where its rows are the whole of what it moves or allows ----

const utf8 = (t: string) => new TextEncoder().encode(t);
// The page's clock: before the fixtures' deadlines (1,900,000,000 s). Permit2 rows need it (an expired one has none).
const NOW_MS = 1_800_000_000_000;
const typedDecoded = (json: unknown): DecodedApproval => decodeApprovalRequest({ kind: 'eip712', chain: 'evm', address: ME, context: {}, bytes: utf8(JSON.stringify(json)) });
const typed = (json: unknown, nowMs: number | null = NOW_MS): ApprovalSummary => summarizeApproval(typedDecoded(json), { address: ME, ...(nowMs === null ? {} : { nowMs }) });
const DOMAIN = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];
const PERMIT_TYPES = [
  { name: 'owner', type: 'address' },
  { name: 'spender', type: 'address' },
  { name: 'value', type: 'uint256' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
];
const permit = (value: string, over: { owner?: string; token?: string; chainId?: number | null } = {}) => ({
  types: { EIP712Domain: over.chainId === null ? DOMAIN.filter((f) => f.name !== 'chainId') : DOMAIN, Permit: PERMIT_TYPES },
  primaryType: 'Permit',
  domain: { name: 'USDC', version: '2', ...(over.chainId === null ? {} : { chainId: over.chainId ?? 84532 }), verifyingContract: over.token ?? BASE_SEPOLIA_USDC },
  message: { owner: over.owner ?? ME, spender: SPENDER, value, nonce: '0', deadline: '1900000000' },
});
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const permit2Single = (amount: string, token = BASE_SEPOLIA_USDC) => ({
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
  domain: { name: 'Permit2', chainId: 84532, verifyingContract: PERMIT2 },
  message: { details: { token, amount, expiration: '1900000000', nonce: '0' }, spender: SPENDER, sigDeadline: '1900000000' },
});
const sponsored = (calls: ReturnType<typeof sponsoredCall>[], over: Parameters<typeof sponsorSubject>[0] = {}) =>
  sum(decodeApprovalRequest(sponsoredApproval(sponsorSubject({ calls, ...over })), { sponsorChains: SPONSOR_CHAINS, nowMs: SPONSOR_NOW_MS }), SPONSOR_ME);
const TEST_USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const USDC_ROW = { kind: 'listed', symbol: 'USDC', id: BASE_SEPOLIA_USDC } as const;

describe('movements, the second pass (D974): more kinds, each complete or none', () => {
  it('EVM transferFrom: a listed token from the user’s own account; never from someone else’s, nor an unlisted token (it may be a collectible)', () => {
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('transferFrom(address,address,uint256)', ME, TO, 25_000_000n) }), ME).movements).toEqual([{ direction: 'out', chain: 'evm', token: USDC_ROW, amount: '25', unit: 'USDC', counterparty: TO, basis: 'exact' }]);
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('transferFrom(address,address,uint256)', TO, SPENDER, 25_000_000n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('transferFrom(address,address,uint256)', TO, ME, 25_000_000n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: UNLISTED, data: call('transferFrom(address,address,uint256)', ME, TO, 7n) }), ME).movements).toBeUndefined();
  });

  it('EVM increaseAllowance of a listed token: "a further" amount, or no limit; none for an unlisted one or 0', () => {
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('increaseAllowance(address,uint256)', SPENDER, 5_000_000n) }), ME).movements).toEqual([{ direction: 'allow', chain: 'evm', token: USDC_ROW, amount: '5', unit: 'USDC', counterparty: SPENDER, basis: 'exact', further: true }]);
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('increaseAllowance(address,uint256)', SPENDER, 2n ** 256n - 1n) }), ME).movements).toEqual([{ direction: 'allow', chain: 'evm', token: USDC_ROW, amount: null, unit: 'USDC', counterparty: SPENDER, basis: 'exact', noLimit: true, further: true }]);
    expect(sum(evm({ to: UNLISTED, data: call('increaseAllowance(address,uint256)', SPENDER, 5n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: BASE_SEPOLIA_USDC, data: call('increaseAllowance(address,uint256)', SPENDER, 0n) }), ME).movements).toBeUndefined();
  });

  it('EVM setApprovalForAll(true): every collectible of the collection, no limit; (false), a cancel: none', () => {
    const on = sum(evm({ to: KNOWN_EVM, data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME);
    expect(on.movements).toEqual([{ direction: 'allow', chain: 'evm', token: { kind: 'collectible', id: KNOWN_EVM, item: null }, amount: null, unit: 'items', counterparty: SPENDER, basis: 'exact', noLimit: true }]);
    expect(on.warnings.map((w) => [w.level, w.code])).toEqual([['danger', 'collection_operator']]);
    expect(sum(evm({ to: KNOWN_EVM, data: call('setApprovalForAll(address,bool)', SPENDER, 0n) }), ME).movements).toBeUndefined();
    // D978: no collection is on Journear's list, so a real one gets no card (the red line), whatever the call.
    expect(sum(evm({ to: UNLISTED, data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME).movements).toBeUndefined();
  });

  it('EVM collectible transfers from the user’s own account: ERC-721, ERC-1155 (how many) and a batch of up to five', () => {
    const one = sum(evm({ to: KNOWN_EVM, data: call('safeTransferFrom(address,address,uint256)', ME, TO, 7n) }), ME);
    expect(one.movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'collectible', id: KNOWN_EVM, item: '7' }, amount: '1', unit: 'item', counterparty: TO, basis: 'exact' }]);
    // ERC-1155: from, to, id, amount, then the bytes (an offset of five words, then length 0).
    const some = sum(evm({ to: KNOWN_EVM, data: call('safeTransferFrom(address,address,uint256,uint256,bytes)', ME, TO, 7n, 3n, 160n, 0n) }), ME);
    expect(some.movements?.map((m) => [m.token, m.amount, m.unit])).toEqual([[{ kind: 'collectible', id: KNOWN_EVM, item: '7' }, '3', 'items']]);
    const batch = sum(evm({ to: KNOWN_EVM, data: call('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', ME, TO, 160n, 256n, 352n, 2n, 7n, 8n, 2n, 1n, 2n, 0n) }), ME);
    expect(batch.movements?.map((m) => [m.token.kind === 'collectible' ? m.token.item : null, m.amount])).toEqual([
      ['7', '1'],
      ['8', '2'],
    ]);
    // From someone else's account, or to the user's own: none.
    expect(sum(evm({ to: KNOWN_EVM, data: call('safeTransferFrom(address,address,uint256)', TO, ME, 7n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: KNOWN_EVM, data: call('safeTransferFrom(address,address,uint256)', ME, ME, 7n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: UNLISTED, data: call('safeTransferFrom(address,address,uint256)', ME, TO, 7n) }), ME).movements).toBeUndefined();
  });

  it('typed data: an EIP-2612 permit or Permit2 allowance of a listed token, for the user’s own tokens on a named network; else none', () => {
    expect(typed(permit('2500000')).movements).toEqual([{ direction: 'allow', chain: 'evm', token: USDC_ROW, amount: '2.5', unit: 'USDC', counterparty: SPENDER, basis: 'exact' }]);
    expect(typed(permit((2n ** 256n - 1n).toString())).movements?.[0]).toMatchObject({ amount: null, noLimit: true });
    expect(typed(permit('0')).movements).toBeUndefined();
    expect(typed(permit('5', { owner: TO })).movements).toBeUndefined();
    expect(typed(permit('5', { token: UNLISTED })).movements).toBeUndefined();
    expect(typed(permit('5', { chainId: null })).movements).toBeUndefined();
    expect(typed(permit2Single('2500000')).movements).toEqual([{ direction: 'allow', chain: 'evm', token: USDC_ROW, amount: '2.5', unit: 'USDC', counterparty: SPENDER, basis: 'exact' }]);
    expect(typed(permit2Single('5', UNLISTED)).movements).toBeUndefined();
  });

  it('a sponsored batch: every call modelled (the check-in moves nothing), never with the account’s one-time setup', () => {
    const s = sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(CHECK_IN, CHECK_IN_DATA)]);
    expect(s.movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'unlisted', id: SPONSOR_TOKEN }, amount: '5', unit: 'units', counterparty: TO, basis: 'exact' }]);
    expect(sponsored([sponsoredCall(CHECK_IN, CHECK_IN_DATA)]).movements).toBeUndefined();
    expect(sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(SPONSOR_TOKEN, calldata('approve(address,uint256)', SPENDER, 5n))]).movements).toBeUndefined();
    expect(sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n))], { authNonce: 0n }).movements).toBeUndefined();
  });

  it('NEAR: nft_approve (that one collectible) with its storage NEAR; several modelled actions; any other action: none', () => {
    const approve = sum(near([functionCall('nft_approve', { token_id: '7', account_id: 'market.testnet' }, 30_000_000_000_000n, 10n ** 22n)], 'nft.testnet'), NEAR_USER);
    expect(approve.movements).toEqual([
      { direction: 'allow', chain: 'near', token: { kind: 'collectible', id: 'nft.testnet', item: '7' }, amount: '1', unit: 'item', counterparty: 'market.testnet', basis: 'exact' },
      { direction: 'out', chain: 'near', token: { kind: 'native', symbol: 'NEAR' }, amount: '0.01', unit: 'NEAR', counterparty: 'nft.testnet', basis: 'exact', program: true },
    ]);
    const two = sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: (5n * 10n ** 24n).toString() }, 30_000_000_000_000n, 1n), functionCall('ft_transfer', { receiver_id: 'dave.testnet', amount: (6n * 10n ** 24n).toString() }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER);
    expect(two.movements?.map((m) => [m.amount, m.counterparty])).toEqual([
      ['5', 'carol.testnet'],
      ['6', 'dave.testnet'],
    ]);
    expect(sum(near([functionCall('storage_deposit', {}, 30_000_000_000_000n, 1_250_000_000_000_000_000_000n), functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 1n)], 'usdc.testnet'), NEAR_USER).movements).toBeUndefined();
  });

  it('Stellar: an account creation; a Soroban token transfer or approve (listed; D978: none for a contract Journear doesn’t know), its authorizations exactly that call; one unit is "unit"', () => {
    expect(sum(stellar([Operation.createAccount({ destination: OTHER, startingBalance: '2' })]), USER).movements).toEqual([{ direction: 'out', chain: 'stellar', token: { kind: 'native', symbol: 'XLM' }, amount: '2', unit: 'XLM', counterparty: OTHER, basis: 'exact' }]);
    const transfer = sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', [addr(USER), addr(OTHER), i128(25_000_000n)])]), USER);
    expect(transfer.movements).toEqual([{ direction: 'out', chain: 'stellar', token: { kind: 'listed', symbol: 'USDC', id: TEST_USDC_SAC }, amount: '2.5', unit: 'USDC', counterparty: OTHER, basis: 'exact' }]);
    // D978: a contract Journear doesn't know: no card, the red line.
    const unknown = sum(stellar([invokeOp(SOROBAN_UNLISTED, 'transfer', [addr(USER), addr(OTHER), i128(1n)])]), USER);
    expect(unknown.movements).toBeUndefined();
    expect(unknown.warnings.map((w) => [w.level, w.code])).toEqual([['danger', 'cannot_explain']]);
    const approve = sum(stellar([invokeOp(TEST_USDC_SAC, 'approve', [addr(USER), addr(OTHER), i128(25_000_000n), xdr.ScVal.scvU32(5000)])]), USER);
    expect(approve.movements).toEqual([{ direction: 'allow', chain: 'stellar', token: { kind: 'listed', symbol: 'USDC', id: TEST_USDC_SAC }, amount: '2.5', unit: 'USDC', counterparty: OTHER, basis: 'exact' }]);
    expect(sum(stellar([invokeOp(SOROBAN_UNLISTED, 'approve', [addr(USER), addr(OTHER), i128(5n), xdr.ScVal.scvU32(5000)])]), USER).movements).toBeUndefined();
    // An authorization that holds more than the call: none.
    const args = [addr(USER), addr(OTHER), i128(1n)];
    const more = sourceAuth(invocation(TEST_USDC_SAC, 'transfer', args, [invocation(SOROBAN_UNLISTED, 'transfer', args)]));
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', args, [more])]), USER).movements).toBeUndefined();
    // An unlisted classic asset: exactly one is "1 unit".
    const odd = new Asset('ODD', OTHER);
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: odd, amount: '1' })]), USER).movements?.[0]?.unit).toBe('unit');
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: odd, amount: '2' })]), USER).movements?.[0]?.unit).toBe('units');
  });
});

const permit2Transfer = (amount: string, over: { token?: string; deadline?: string } = {}) => ({
  types: {
    EIP712Domain: permit2Single('1').types.EIP712Domain,
    PermitTransferFrom: [
      { name: 'permitted', type: 'TokenPermissions' },
      { name: 'spender', type: 'address' },
      { name: 'nonce', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
    TokenPermissions: [
      { name: 'token', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
  },
  primaryType: 'PermitTransferFrom',
  domain: { name: 'Permit2', chainId: 84532, verifyingContract: PERMIT2 },
  message: { permitted: { token: over.token ?? BASE_SEPOLIA_USDC, amount }, spender: SPENDER, nonce: '0', deadline: over.deadline ?? '1900000000' },
});
const permit2Batch = (tokens: readonly string[]) => {
  const one = permit2Single('1');
  return {
    ...one,
    types: { EIP712Domain: one.types.EIP712Domain, PermitDetails: one.types.PermitDetails, PermitBatch: [{ name: 'details', type: 'PermitDetails[]' }, ...one.types.PermitSingle.slice(1)] },
    primaryType: 'PermitBatch',
    message: { details: tokens.map((token) => ({ token, amount: '2500000', expiration: '1900000000', nonce: '0' })), spender: SPENDER, sigDeadline: '1900000000' },
  };
};
const DAI_BASE_SEPOLIA = BASE_SEPOLIA_USDC;
const daiPermit = (allowed: boolean) => ({
  types: {
    EIP712Domain: DOMAIN,
    Permit: [
      { name: 'holder', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'nonce', type: 'uint256' },
      { name: 'expiry', type: 'uint256' },
      { name: 'allowed', type: 'bool' },
    ],
  },
  primaryType: 'Permit',
  domain: { name: 'Dai', version: '1', chainId: 84532, verifyingContract: DAI_BASE_SEPOLIA },
  message: { holder: ME, spender: SPENDER, nonce: '0', expiry: '1900000000', allowed },
});

describe('movements, the review of PR 225: who each row goes to, programs, one-time and expired permits, the edges', () => {
  it('Permit2: a one-time transfer is "once"; an expired signature or allowance, or no clock, gives no rows', () => {
    expect(typed(permit2Transfer('2500000')).movements).toEqual([{ direction: 'allow', chain: 'evm', token: USDC_ROW, amount: '2.5', unit: 'USDC', counterparty: SPENDER, basis: 'exact', once: true }]);
    expect(typed(permit2Transfer((2n ** 256n - 1n).toString())).movements).toEqual([{ direction: 'allow', chain: 'evm', token: USDC_ROW, amount: null, unit: 'USDC', counterparty: SPENDER, basis: 'exact', noLimit: true, once: true }]);
    expect(typed(permit2Transfer('2500000', { deadline: '1700000000' })).movements).toBeUndefined();
    const expired = permit2Single('2500000');
    expect(typed({ ...expired, message: { ...expired.message, details: { ...expired.message.details, expiration: '1700000000' } } }).movements).toBeUndefined();
    expect(typed({ ...expired, message: { ...expired.message, sigDeadline: '1700000000' } }).movements).toBeUndefined();
    // Permit2's expiration 0 is "this block": not yet expired.
    expect(typed({ ...expired, message: { ...expired.message, details: { ...expired.message.details, expiration: '0' } } }).movements).toHaveLength(1);
    expect(typed(permit2Single('2500000'), null).movements).toBeUndefined();
  });

  it('Permit2 batch: every entry listed, or none (never a partial card)', () => {
    expect(typed(permit2Batch([BASE_SEPOLIA_USDC, BASE_SEPOLIA_USDC])).movements).toHaveLength(2);
    expect(typed(permit2Batch([BASE_SEPOLIA_USDC, UNLISTED])).movements).toBeUndefined();
  });

  it('DAI permit: allowed=true is no limit; allowed=false (a cancel) has no "No limit" row', () => {
    // (The DAI shape on a listed contract's address: what is checked is the shape and the address, not the name.)
    expect(typed(daiPermit(true)).movements).toEqual([expect.objectContaining({ direction: 'allow', noLimit: true, amount: null })]);
    expect(typed(daiPermit(false)).movements).toBeUndefined();
  });

  it('typed data: one type too many or too few, and the shape isn’t recognised: none', () => {
    const extra = permit('2500000');
    expect(typed({ ...extra, types: { ...extra.types, Extra: [{ name: 'x', type: 'uint256' }] } }).movements).toBeUndefined();
    const p2 = permit2Single('2500000');
    expect(typed({ ...p2, types: { ...p2.types, Extra: [{ name: 'x', type: 'uint256' }] } }).movements).toBeUndefined();
  });

  it('a program gets it: NEAR attached to a call, ft_transfer_call and nft_transfer_call; plain transfers go to an account', () => {
    const ftWithNear = sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: (5n * 10n ** 24n).toString() }, 30_000_000_000_000n, 5n * 10n ** 24n)], 'wrap.testnet'), NEAR_USER).movements;
    expect(ftWithNear?.map((m) => [m.amount, m.unit, m.counterparty, m.program ?? false])).toEqual([
      ['5', 'wNEAR', 'carol.testnet', false],
      ['5', 'NEAR', 'wrap.testnet', true],
    ]);
    const call = sum(near([functionCall('ft_transfer_call', { receiver_id: 'pool.testnet', amount: '5', msg: '' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER).movements;
    expect(call?.map((m) => [m.counterparty, m.program])).toEqual([['pool.testnet', true]]);
    const nft = sum(near([functionCall('nft_transfer_call', { receiver_id: 'market.testnet', token_id: '7', msg: '' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER).movements;
    expect(nft?.map((m) => [m.counterparty, m.program])).toEqual([['market.testnet', true]]);
    expect(sum(near([transfer(10n ** 24n)]), NEAR_USER).movements?.[0]?.program).toBeUndefined();
  });

  it('NEAR: a non-call action (a new key) drops the card; nft_transfer to yourself: none; "and maybe more" only for a single action', () => {
    expect(sum(near([transfer(10n ** 24n), addKey(KeyPair.fromRandom('ed25519').getPublicKey(), fullAccessKey())]), NEAR_USER).movements).toBeUndefined();
    expect(sum(near([functionCall('nft_transfer', { receiver_id: NEAR_USER, token_id: '7' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER).movements).toBeUndefined();
    // A call Journear can't check (a non-standard ft_transfer) with 1 NEAR: that NEAR "and maybe more", alone; with
    // another action beside it, no card.
    const odd = functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5', extra: 1 }, 30_000_000_000_000n, 10n ** 24n);
    expect(sum(near([odd], 'usdc.testnet'), NEAR_USER).movements?.[0]).toMatchObject({ maybeMore: true, program: true });
    expect(sum(near([odd, transfer(1n)], 'usdc.testnet'), NEAR_USER).movements).toBeUndefined();
    expect(sum(near([transfer(1n), odd], 'usdc.testnet'), NEAR_USER).movements).toBeUndefined();
  });

  it('EVM collectible batch: more than five items, or a zero count: none', () => {
    const six = call('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', ME, TO, 160n, 384n, 608n, 6n, 1n, 2n, 3n, 4n, 5n, 6n, 6n, 1n, 1n, 1n, 1n, 1n, 1n, 0n);
    expect(sum(evm({ to: KNOWN_EVM, data: six }), ME).movements).toBeUndefined();
    const five = call('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', ME, TO, 160n, 352n, 544n, 5n, 1n, 2n, 3n, 4n, 5n, 5n, 1n, 1n, 1n, 1n, 1n, 0n);
    expect(sum(evm({ to: KNOWN_EVM, data: five }), ME).movements).toHaveLength(5);
    const zero = call('safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)', ME, TO, 160n, 256n, 352n, 2n, 7n, 8n, 2n, 1n, 0n, 0n);
    expect(sum(evm({ to: KNOWN_EVM, data: zero }), ME).movements).toBeUndefined();
  });

  it('Stellar: an operation from another account isn’t "You send"; Soroban from someone else’s account, or authorized for another call: none', () => {
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1', source: OTHER })]), USER).movements).toBeUndefined();
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', [addr(OTHER), addr(USER), i128(5n)])]), USER).movements).toBeUndefined();
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', [addr(OTHER), addr(ATTACKER), i128(5n)])]), USER).movements).toBeUndefined();
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'approve', [addr(OTHER), addr(USER), i128(5n), xdr.ScVal.scvU32(5000)])]), USER).movements).toBeUndefined();
    const args = [addr(USER), addr(OTHER), i128(5n)];
    // Authorized for another contract, or for other arguments: refused.
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', args, [sourceAuth(invocation(SOROBAN_UNLISTED, 'transfer', args))])]), USER).movements).toBeUndefined();
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', args, [sourceAuth(invocation(TEST_USDC_SAC, 'transfer', [addr(USER), addr(OTHER), i128(6n)]))])]), USER).movements).toBeUndefined();
    expect(sum(stellar([invokeOp(TEST_USDC_SAC, 'transfer', args, [sourceAuth(invocation(TEST_USDC_SAC, 'transfer', args))])]), USER).movements).toHaveLength(1);
  });

  it('several recipients: each row keeps its own (two payments, two path payments, two transfers in a sponsored batch)', () => {
    const two = sum(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), Operation.payment({ destination: ATTACKER, asset: TEST_USDC, amount: '1000' })]), USER).movements;
    expect(two?.map((m) => [m.amount, m.unit, m.counterparty])).toEqual([
      ['1', 'XLM', OTHER],
      ['1,000', 'USDC', ATTACKER],
    ]);
    const paths = sum(
      stellar([
        Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: OTHER, destAsset: TEST_USDC, destAmount: '5', path: [] }),
        Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '30', destination: ATTACKER, destAsset: TEST_USDC, destAmount: '10', path: [] }),
      ]),
      USER,
    ).movements;
    expect(paths?.map((m) => [m.direction, m.amount, m.counterparty])).toEqual([
      ['out', '12', OTHER],
      ['arrive', '5', OTHER],
      ['out', '30', ATTACKER],
      ['arrive', '10', ATTACKER],
    ]);
    const batch = sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', TO, 5n)), sponsoredCall(SPONSOR_TOKEN, calldata('transfer(address,uint256)', SPENDER, 1000n))]).movements;
    expect(batch?.map((m) => [m.amount, m.counterparty])).toEqual([
      ['5', TO],
      ['1,000', SPENDER],
    ]);
  });
});
