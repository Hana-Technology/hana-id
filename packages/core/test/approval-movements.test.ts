// D974 (phase 0): what a request moves or allows, read exactly from the decoded bytes (`summary.movements`), beside the
// summary's text, which is unchanged; the window's short title (`summaryTitle`); a "can't check" line's reason as its
// own field. Every kind the phase covers gets its rows; every other kind gets none.
import { Asset, Operation } from '@stellar/stellar-base';
import { describe, expect, it } from 'vitest';
import { CIRCLE_STELLAR_ISSUERS, evmTxSigningPayload, parseEvmTxRequest } from '../src/index.ts';
import { type ApprovalSummary, type DecodedApproval, type SummaryText, decodeApprovalRequest, isRealTokenLine, parseFunctionSignature, summarizeApproval, summaryString, summaryTitle, UNEXPLAINED_SUMMARY } from '../src/decode/index.ts';
import { NEAR_USER, functionCall, nearTxBytes, transfer } from './near-fixtures.ts';
import { OTHER, PASSPHRASE, USER, addSignerOp, txBytes } from './stellar-fixtures.ts';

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
    const unlisted = sum(evm({ to: UNLISTED, data: call('transfer(address,uint256)', TO, 5n) }), ME);
    expect(unlisted.movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'unlisted', id: UNLISTED }, amount: '5', unit: 'units', counterparty: TO, basis: 'exact' }]);
    expect(sum(evm({ to: UNLISTED, data: call('transfer(address,uint256)', TO, 1n) }), ME).movements?.[0]?.unit).toBe('unit');
    // Zero, or to the user's own account: no row.
    expect(sum(evm({ to: UNLISTED, data: call('transfer(address,uint256)', TO, 0n) }), ME).movements).toBeUndefined();
    expect(sum(evm({ to: UNLISTED, data: call('transfer(address,uint256)', ME, 5n) }), ME).movements).toBeUndefined();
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
    expect(sum(evm({ value: '0x2386f26fc10000', data: '0xdeadbeef' }), ME).movements).toEqual([{ direction: 'out', chain: 'evm', token: { kind: 'native', symbol: 'ETH' }, amount: '0.01', unit: 'ETH', counterparty: TO, basis: 'exact', maybeMore: true }]);
    expect(sum(evm({ data: '0xdeadbeef' }), ME).movements).toBeUndefined();
  });

  it('NEAR: transfers summed; one standard ft_transfer (listed or units); NEAR attached to a call Journear can’t read, "and maybe more"', () => {
    expect(sum(near([transfer(10n ** 24n), transfer(10n ** 24n)]), NEAR_USER).movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'native', symbol: 'NEAR' }, amount: '2', unit: 'NEAR', counterparty: 'bob.testnet', basis: 'exact' }]);
    const ft = (receiver: string) => sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '2500000000000000000000000' }, 30_000_000_000_000n, 1n)], receiver), NEAR_USER);
    expect(ft('wrap.testnet').movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'listed', symbol: 'wNEAR', id: 'wrap.testnet' }, amount: '2.5', unit: 'wNEAR', counterparty: 'carol.testnet', basis: 'exact' }]);
    expect(ft('usdc.testnet').movements).toEqual([{ direction: 'out', chain: 'near', token: { kind: 'unlisted', id: 'usdc.testnet' }, amount: '2,500,000,000,000,000,000,000,000', unit: 'units', counterparty: 'carol.testnet', basis: 'exact' }]);
    // A larger deposit than the standard's one yoctoNEAR is a row of its own.
    const both = sum(near([functionCall('ft_transfer', { receiver_id: 'carol.testnet', amount: '5' }, 30_000_000_000_000n, 10n ** 24n)], 'usdc.testnet'), NEAR_USER);
    expect(both.movements?.map((m) => [m.direction, m.unit, m.amount, m.counterparty])).toEqual([
      ['out', 'units', '5', 'carol.testnet'],
      ['out', 'NEAR', '1', 'usdc.testnet'],
    ]);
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
    // To someone else: what they receive isn't a row the card has, so no card (its sentence says it).
    expect(strictReceive.movements).toBeUndefined();
    const toMe = sum(stellar([Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '12', destination: USER, destAsset: TEST_USDC, destAmount: '5', path: [] })]), USER);
    expect(toMe.movements?.map((m) => [m.direction, m.bound ?? null, m.amount, m.unit])).toEqual([
      ['out', 'at_most', '12', 'XLM'],
      ['in', null, '5', 'USDC'],
    ]);
    // More than one operation, or an account-control one: no row.
    expect(sum(stellar([Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' }), Operation.payment({ destination: OTHER, asset: Asset.native(), amount: '1' })]), USER).movements).toBeUndefined();
    expect(sum(stellar([addSignerOp()]), USER).movements).toBeUndefined();
  });

  it('the review’s four cases (M1): a call Journear reads that moves something else gets no card, never only its dust', () => {
    // NEAR ft_transfer_call of 1,000 wNEAR to carol with the standard 1 yoctoNEAR.
    const ftCall = sum(near([functionCall('ft_transfer_call', { receiver_id: 'carol.testnet', amount: (1000n * 10n ** 24n).toString(), msg: '' }, 30_000_000_000_000n, 1n)], 'wrap.testnet'), NEAR_USER);
    expect(summaryString(ftCall.headline, 'A')).toContain('1,000 wNEAR');
    expect(ftCall.movements).toBeUndefined();
    // NEAR nft_transfer with 1 yoctoNEAR.
    const nft = sum(near([functionCall('nft_transfer', { receiver_id: 'carol.testnet', token_id: '7' }, 30_000_000_000_000n, 1n)], 'nft.testnet'), NEAR_USER);
    expect(summaryString(nft.headline, 'A')).toContain('collectible');
    expect(nft.movements).toBeUndefined();
    // EVM transferFrom(me, attacker, 25 USDC) on the real USDC, with 1 wei.
    const from = sum(evm({ to: BASE_SEPOLIA_USDC, value: '0x1', data: call('transferFrom(address,address,uint256)', ME, SPENDER, 25_000_000n) }), ME);
    expect(summaryString(from.headline, 'A')).toContain('25 USDC');
    expect(from.movements).toBeUndefined();
    // EVM setApprovalForAll(attacker, true) with 1 wei: its red line, and no card.
    const all = sum(evm({ to: UNLISTED, value: '0x1', data: call('setApprovalForAll(address,bool)', SPENDER, 1n) }), ME);
    expect(all.warnings.map((w) => w.code)).toContain('collection_operator');
    expect(all.movements).toBeUndefined();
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
