// Sodax rows piece B: the vault tells the approval window the user's own addresses (`ownAddresses` on
// hana:approve-request). When the vault sends them (src/sodax-own-addresses.ts `sodaxOwnAddresses`: only beside a
// request the shared reader's full checks read as a Sodax swap or bridge to the user's own wallets), what the window's
// validator takes (src/protocol.ts `isOwnAddresses`: canonical, exact keys, an EVM or Stellar transaction, the signing
// chain's address equal to the request's), the window's reader (`ownAddressesOf`), and the deploy mixes: an older
// window refuses a message that carries the field (fail closed), and an older vault's message is still taken.
import { readFileSync } from 'node:fs';
import { Address, Keypair, Operation, StrKey, xdr } from '@stellar/stellar-base';
import { type Hex, encodeFunctionData, parseAbi, serializeTransaction } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ApprovalSubject } from '../src/approval.ts';
import { approvalDigest } from '../src/approval.ts';
import { MAINNET_DEMO, sodaxOwnAddresses } from '../src/mainnet-demo.ts';
import { STELLAR_MAINNET_PASSPHRASE } from '../src/networks.ts';
import { type OwnAddresses, isOwnAddresses, newRequestId, ownAddressesOf, parseWindowMessage } from '../src/protocol.ts';
import { SODAX } from '../src/sodax-deposit.ts';
import { OTHER, USER, i128, invocation, sorobanData, sourceAuth, txBytes } from './stellar-fixtures.ts';
import { baseSwapWith } from './sodax-subjects.ts';

interface EvmTx {
  readonly to: Hex;
  readonly value: string;
  readonly data: Hex;
}
interface StellarCall {
  readonly to: string;
  readonly args: readonly string[];
}
interface Captured {
  readonly name: string;
  readonly chain: 'base' | 'stellar';
  readonly tx: EvmTx | StellarCall;
  readonly fee?: 'none' | 'percentage' | 'amount';
}
const FIXTURES = JSON.parse(readFileSync(new URL('./fixtures/sodax-sdk-requests.json', import.meta.url), 'utf8')) as { swaps: Captured[]; bridges: Captured[] };

// The fixtures' clock and users (sodax-deposit.test.ts pins them against the capture).
const NOW = Date.UTC(2026, 10, 6, 12);
const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
const OTHER_EVM = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
const WALLETS: OwnAddresses = { evm: EVM_USER, stellar: USER };
const AM_BASE = SODAX.assetManagers.evm[8453] as Hex;
const AM_STELLAR = SODAX.assetManagers.stellar;
const BASE_HUB_WALLET = '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B' as Hex;
const OPTIONS = { listing: MAINNET_DEMO, nowMs: NOW };

const evmSubject = (tx: EvmTx, chainId = 8453, address = EVM_USER): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, gas: 21_000n, to: tx.to, value: BigInt(tx.value), data: tx.data }).slice(2), 'hex'),
});
const scArgs = (call: StellarCall) => call.args.map((a) => xdr.ScVal.fromXDR(a, 'base64'));
const amountOf = (v: xdr.ScVal) => BigInt(v.u128().lo().toString()) + (BigInt(v.u128().hi().toString()) << 64n);
function depositOp(args: xdr.ScVal[]): xdr.Operation {
  const token = Address.fromScVal(args[1]!).toString();
  const root = invocation(AM_STELLAR, 'transfer', args, [invocation(token, 'transfer', [args[0]!, new Address(AM_STELLAR).toScVal(), i128(amountOf(args[2]!))])]);
  return Operation.invokeContractFunction({ contract: AM_STELLAR, function: 'transfer', args, auth: [sourceAuth(root)] });
}
const stellarSubject = (call: StellarCall, passphrase = STELLAR_MAINNET_PASSPHRASE): ApprovalSubject => ({
  kind: 'stellar_tx',
  chain: 'stellar',
  address: USER,
  context: { networkPassphrase: passphrase },
  bytes: txBytes([depositOp(scArgs(call))], { soroban: sorobanData(), fee: '100000' }),
});
const subjectOf = (c: Captured): ApprovalSubject => (c.chain === 'base' ? evmSubject(c.tx as EvmTx) : stellarSubject(c.tx as StellarCall));
const swap = (name: string, fee = 'none') => FIXTURES.swaps.find((s) => s.name === name && s.fee === fee)!;
const bridge = (name: string) => FIXTURES.bridges.find((s) => s.name === name)!;
const spoke = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
/** A plain ETH deposit to the user's own hub wallet: no hub calls. */
const plainDeposit = (): EvmTx => ({ to: AM_BASE, value: '1000', data: encodeFunctionData({ abi: spoke, functionName: 'transfer', args: ['0x0000000000000000000000000000000000000000', BASE_HUB_WALLET, 1000n, '0x'] }) });

describe('the vault sends ownAddresses (sodaxOwnAddresses)', () => {
  it('beside every Sodax swap the SDK builds with no fee, both ways, and both bridges: the session’s own two addresses', () => {
    const read = [...FIXTURES.swaps.filter((s) => s.fee === 'none'), ...FIXTURES.bridges];
    expect(read).toHaveLength(20);
    for (const c of read) expect(sodaxOwnAddresses(subjectOf(c), WALLETS, OPTIONS), c.name).toEqual(WALLETS);
  });

  it('returns a fresh object, never the caller’s, with exactly the two keys', () => {
    const own = sodaxOwnAddresses(subjectOf(swap('Base USDC → Stellar XLM')), WALLETS, OPTIONS);
    expect(own).not.toBe(WALLETS);
    expect(Object.keys(own!).sort()).toEqual(['evm', 'stellar']);
  });

  it('beside every partner-fee swap the SDK builds (one fee entry, read whole: piece D), both ways', () => {
    const fees = FIXTURES.swaps.filter((s) => s.fee !== 'none');
    expect(fees).toHaveLength(36);
    for (const c of fees) expect(sodaxOwnAddresses(subjectOf(c), WALLETS, OPTIONS), `${c.name} ${c.fee}`).toEqual(WALLETS);
  });

  it('not beside a Sodax deposit with no hub calls, or a swap whose intent data is anything but one fee entry', () => {
    expect(sodaxOwnAddresses(evmSubject(plainDeposit()), WALLETS, OPTIONS)).toBeNull();
    const c = FIXTURES.swaps.find((s) => s.name === 'Base USDC → Stellar XLM' && s.fee === 'amount')!;
    const entry = (fee: bigint, receiver: string) => `0x01${fee.toString(16).padStart(64, '0')}${receiver.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
    const fee = entry(1000n, '0x3333333333333333333333333333333333333333');
    // The control: the capture's own fee entry, re-encoded, is read.
    expect(sodaxOwnAddresses(evmSubject(baseSwapWith(c as never, (i) => ({ ...i, data: fee }))), WALLETS, OPTIONS)).toEqual(WALLETS);
    for (const data of [`0x00${fee.slice(4)}`, `0x02${fee.slice(4)}`, `0x03${fee.slice(4)}`, `0x07${fee.slice(4)}`, `${fee}00`, fee.slice(0, -2), entry(0n, '0x3333333333333333333333333333333333333333'), entry(1000n, '0x0000000000000000000000000000000000000000')] as Hex[]) {
      expect(sodaxOwnAddresses(evmSubject(baseSwapWith(c as never, (i) => ({ ...i, data }))), WALLETS, OPTIONS), data).toBeNull();
    }
  });

  it('not when what comes out goes to someone else, or the deposit lands in another hub wallet', () => {
    // The Base → Stellar swap pays the capture's Stellar user: for a session whose Stellar account is another, not its own.
    expect(sodaxOwnAddresses(subjectOf(swap('Base USDC → Stellar XLM')), { evm: EVM_USER, stellar: OTHER }, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses(subjectOf(bridge('Base USDC → Stellar USDC')), { evm: EVM_USER, stellar: OTHER }, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses(subjectOf(swap('Stellar XLM → Base USDC')), { evm: OTHER_EVM, stellar: USER }, OPTIONS)).toBeNull();
    // Signed by another EVM account (its own hub wallet differs from the deposit's `to`).
    expect(sodaxOwnAddresses(evmSubject((swap('Base USDC → Stellar XLM').tx as EvmTx), 8453, OTHER_EVM), { evm: OTHER_EVM, stellar: USER }, OPTIONS)).toBeNull();
  });

  it('not when the signing address isn’t the session’s own on that chain (the digest-bound address must agree)', () => {
    expect(sodaxOwnAddresses(subjectOf(swap('Base USDC → Stellar XLM')), { evm: OTHER_EVM, stellar: USER }, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses(subjectOf(swap('Stellar XLM → Base USDC')), { evm: EVM_USER, stellar: OTHER }, OPTIONS)).toBeNull();
    // The same address in another spelling isn't the same string: nothing is sent (the window would refuse it).
    expect(sodaxOwnAddresses(subjectOf(swap('Base USDC → Stellar XLM')), { evm: EVM_USER.toLowerCase(), stellar: USER }, OPTIONS)).toBeNull();
  });

  it('not for a swap whose deadline is more than an hour from the vault’s clock (the full checks, not the display mode)', () => {
    expect(sodaxOwnAddresses(subjectOf(swap('Base USDC → Stellar XLM')), WALLETS, { ...OPTIONS, nowMs: NOW - 2 * 3_600_000 })).toBeNull();
  });

  it('not for anything else: another contract, another network, Stellar’s test network, other kinds, bytes that don’t decode', () => {
    const tx = swap('Base USDC → Stellar XLM').tx as EvmTx;
    expect(sodaxOwnAddresses(evmSubject({ ...tx, to: OTHER_EVM as Hex }), WALLETS, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses(evmSubject(tx, 10), WALLETS, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses(stellarSubject(swap('Stellar XLM → Base USDC').tx as StellarCall, 'Test SDF Network ; September 2015'), WALLETS, OPTIONS)).toBeNull();
    const base = subjectOf(swap('Base USDC → Stellar XLM'));
    expect(sodaxOwnAddresses({ ...base, kind: 'personal_sign', context: {} } as ApprovalSubject, WALLETS, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses({ ...base, kind: 'raw', context: {} } as ApprovalSubject, WALLETS, OPTIONS)).toBeNull();
    expect(sodaxOwnAddresses({ ...base, bytes: new Uint8Array([1, 2, 3]) }, WALLETS, OPTIONS)).toBeNull();
  });
});

// ---- the window's validator ----

const evmRequest = (over: Record<string, unknown> = {}) => {
  const s = subjectOf(swap('Base USDC → Stellar XLM'));
  return { v: 1, t: 'hana:approve-request', id: newRequestId(), appName: 'Partner', parentOrigin: 'https://partner.example', kind: s.kind, chain: s.chain, address: s.address, bytes: s.bytes, context: s.context, position: 1, queued: 1, ...over };
};
const stellarRequest = (over: Record<string, unknown> = {}) => {
  const s = subjectOf(swap('Stellar XLM → Base USDC'));
  return evmRequest({ kind: s.kind, chain: s.chain, address: s.address, bytes: s.bytes, context: s.context, ...over });
};
const takes = (m: Record<string, unknown>) => parseWindowMessage(m, ['hana:approve-request']) !== null;
const muxed = StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(USER), Buffer.alloc(8, 1)]));
const contract = StrKey.encodeContract(Buffer.alloc(32, 7));

describe('the window takes ownAddresses only as the validator allows (isOwnAddresses)', () => {
  it('takes the exact pair on an EVM or a Stellar transaction whose address is the signing chain’s own', () => {
    expect(takes(evmRequest({ ownAddresses: WALLETS }))).toBe(true);
    expect(takes(stellarRequest({ ownAddresses: WALLETS }))).toBe(true);
    // An older vault sends none: still taken, as today.
    expect(takes(evmRequest())).toBe(true);
  });

  it.each([
    ['another EVM address than the request’s', { evm: OTHER_EVM, stellar: USER }, 'evm'],
    ['another Stellar account than the request’s', { evm: EVM_USER, stellar: OTHER }, 'stellar'],
    ['the EVM address in lowercase', { evm: EVM_USER.toLowerCase(), stellar: USER }, 'evm'],
    ['the EVM address in uppercase', { evm: `0x${EVM_USER.slice(2).toUpperCase()}`, stellar: USER }, 'evm'],
    ['a bad EIP-55 checksum', { evm: EVM_USER.replace('a', 'A'), stellar: USER }, 'stellar'],
    ['a muxed Stellar account', { evm: EVM_USER, stellar: muxed }, 'evm'],
    ['a Stellar contract', { evm: EVM_USER, stellar: contract }, 'evm'],
    ['a Stellar secret seed', { evm: EVM_USER, stellar: Keypair.random().secret() }, 'evm'],
    ['an extra key', { ...WALLETS, near: 'a'.repeat(64) }, 'evm'],
    ['a missing key', { evm: EVM_USER }, 'evm'],
    ['non-strings', { evm: 1, stellar: USER }, 'stellar'],
    ['an array', [EVM_USER, USER], 'evm'],
    ['null', null, 'evm'],
  ] as const)('refuses the whole message with %s', (_, own, chain) => {
    expect(takes((chain === 'evm' ? evmRequest : stellarRequest)({ ownAddresses: own }))).toBe(false);
  });

  it('refuses it on any kind but an EVM or Stellar transaction, and on the consent screen', () => {
    expect(isOwnAddresses(WALLETS, 'personal_sign', 'evm', EVM_USER)).toBe(false);
    expect(isOwnAddresses(WALLETS, 'eip712', 'evm', EVM_USER)).toBe(false);
    expect(isOwnAddresses(WALLETS, 'evm_sponsored', 'evm', EVM_USER)).toBe(false);
    expect(isOwnAddresses(WALLETS, 'stellar_auth_entry', 'stellar', USER)).toBe(false);
    expect(isOwnAddresses(WALLETS, 'evm_tx', 'stellar', USER)).toBe(false);
    expect(takes(evmRequest({ kind: 'personal_sign', bytes: new Uint8Array([104, 105]), context: {}, ownAddresses: WALLETS }))).toBe(false);
    expect(takes(evmRequest({ kind: 'personal_sign', bytes: new Uint8Array([104, 105]), context: {} }))).toBe(true);
    const consent = { v: 1, t: 'hana:consent-request', id: newRequestId(), appName: 'Partner', parentOrigin: 'https://partner.example', policy: {}, policyId: 'x', expiresAtMs: 1, position: 1, queued: 1, ownAddresses: WALLETS };
    expect(parseWindowMessage(consent, ['hana:consent-request'])).toBeNull();
  });

  it('every address the vault would send is one the window takes (sodaxOwnAddresses checks with the same validator)', () => {
    for (const c of [...FIXTURES.swaps.filter((s) => s.fee === 'none'), ...FIXTURES.bridges]) {
      const s = subjectOf(c);
      const own = sodaxOwnAddresses(s, WALLETS, OPTIONS);
      expect(takes(evmRequest({ kind: s.kind, chain: s.chain, address: s.address, bytes: s.bytes, context: s.context, ownAddresses: own })), c.name).toBe(true);
    }
  });

  it('is no part of the approval digest: the same with it or without it', () => {
    const m = parseWindowMessage(evmRequest({ ownAddresses: WALLETS }), ['hana:approve-request'])!;
    const { ownAddresses: _, ...without } = m as typeof m & { ownAddresses?: OwnAddresses };
    expect(approvalDigest(m as never)).toEqual(approvalDigest(without as never));
  });
});

describe('the window reads it through ownAddressesOf', () => {
  it('a copy of a taken pair; null when the vault sent none or the pair disagrees with the address', () => {
    const m = parseWindowMessage(evmRequest({ ownAddresses: WALLETS }), ['hana:approve-request']);
    if (!m || m.t !== 'hana:approve-request') throw new Error('not taken');
    const own = ownAddressesOf(m);
    expect(own).toEqual(WALLETS);
    expect(own).not.toBe(m.ownAddresses);
    expect(ownAddressesOf({ kind: 'evm_tx', chain: 'evm', address: EVM_USER })).toBeNull();
    expect(ownAddressesOf({ kind: 'evm_tx', chain: 'evm', address: OTHER_EVM, ownAddresses: WALLETS })).toBeNull();
    expect(ownAddressesOf({ kind: 'personal_sign', chain: 'evm', address: EVM_USER, ownAddresses: WALLETS })).toBeNull();
  });
});

// ---- deploy mixes ----

/**
 * The approve request's optional keys as the windows deployed before this branch check them (protocol.ts on `next`
 * and on piece A's 7d97b2fc, frozen here): an older window refuses any key outside this list and the required ones.
 */
const OLDER_WINDOW_OPTIONAL = ['autoApprove', 'testApp', 'mainnetDemo', 'logoUrl', 'supportId', 'emailShared', 'demoPrices', 'partnerLabels', 'partnerLabelFacts', 'otherApps', 'otherAppsUnknown', 'frame', 'autoApprovePaused'];
const REQUIRED = ['v', 't', 'id', 'appName', 'parentOrigin', 'kind', 'chain', 'address', 'bytes', 'context', 'position', 'queued'];
const olderWindowTakesKeys = (m: Record<string, unknown>) => REQUIRED.every((k) => k in m) && Object.keys(m).every((k) => REQUIRED.includes(k) || OLDER_WINDOW_OPTIONAL.includes(k));

describe('older and newer bundles together fail closed', () => {
  it('a new vault with an older window: the field is outside its keys, so it drops the request and approves nothing', () => {
    expect(olderWindowTakesKeys(evmRequest({ ownAddresses: WALLETS }))).toBe(false);
    // Every other request is the message it takes, as before (the vault adds the field only beside a Sodax swap or bridge).
    expect(olderWindowTakesKeys(evmRequest())).toBe(true);
    expect(olderWindowTakesKeys(evmRequest({ testApp: true, mainnetDemo: true, demoPrices: {} }))).toBe(true);
  });

  it('an older vault with a new window: no field, taken as today, and the window reads no addresses', () => {
    const m = parseWindowMessage(evmRequest(), ['hana:approve-request']);
    if (!m || m.t !== 'hana:approve-request') throw new Error('not taken');
    expect(ownAddressesOf(m)).toBeNull();
  });
});
