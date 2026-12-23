// Message schemas (docs/batch-b-spec.md "Protocol"): v === 1, allow-listed types and methods, exact field sets and
// types, size caps (192 KiB sign, 8 KiB other). Includes a small fuzz pass: mutated messages never throw and are
// either refused or still valid.
import { describe, expect, it } from 'vitest';
import { base64Encode, toHex } from '../src/bytes.ts';
import { suiAddress } from '../src/addresses.ts';
import { type ApprovalDigestInput, approvalContextString, approvalDigest } from '../src/approval.ts';
import {
  APPROVAL_KIND,
  APPROVAL_LABELS_MAX,
  APPROVAL_LABELS_MAX_BYTES,
  APPROVAL_MESSAGE_MAX_BYTES,
  APPROVE_REQUEST_MAX_BYTES,
  APPROVAL_POPUP_METHODS,
  ErrorCode,
  REJECT_REASON_SDK_MIN,
  USER_REJECTED_REASONS,
  isUserRejectedReason,
  MESSAGE_MAX_BYTES,
  PORT_METHODS,
  type PortRequest,
  SIGN_MESSAGE_MAX_BYTES,
  SIGN_METHODS,
  type WindowMessageType,
  approvalChain,
  approvalContent,
  isOrigin,
  messageSize,
  newRequestId,
  parsePortEvent,
  parsePortReply,
  parsePortRequest,
  parseVaultBroadcast,
  parseWindowMessage,
  unsupportedMethodId,
} from '../src/protocol.ts';
import { evmTxSigningPayload, parseEvmTxRequest } from '../src/signers/evm.ts';
import { NEAR_PARAMS } from './near-fixtures.ts';
import { PLAIN_LEGACY, USER_ADDRESS as SOLANA_USER } from './solana-fixtures.ts';
import { PLAIN_BYTES as SUI_PLAIN } from './sui-fixtures.ts';

const G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const XDR = base64Encode(new Uint8Array([0, 0, 0, 2, 1, 2, 3, 4]));
const TX = { chainId: '0xaa36a7', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: EVM, value: '0x0', data: '0x' };
const TESTNET = 'Test SDF Network ; September 2015';

const req = (method: string, params?: unknown, id = 'r1') => (params === undefined ? { v: 1, id, method } : { v: 1, id, method, params });

const VALID_PARAMS: Record<(typeof PORT_METHODS)[number], unknown> = {
  hana_status: undefined,
  hana_login: { popupBlocked: true },
  hana_cancelLogin: undefined,
  hana_signinNudge: undefined,
  hana_logout: undefined,
  hana_export: { chain: 'evm' },
  hana_revokeOtherDevices: undefined,
  stellar_getAddress: undefined,
  stellar_signTransaction: { xdr: XDR, networkPassphrase: TESTNET, address: G },
  stellar_signAuthEntry: { preimageXdr: XDR, networkPassphrase: TESTNET },
  stellar_signMessage: { message: new Uint8Array([1, 2]) },
  eth_accounts: [],
  eth_signTransaction: { tx: TX },
  personal_sign: ['0x68656c6c6f', EVM],
  eth_signTypedData_v4: [EVM, '{"types":{}}'],
  hana_signRaw: { chain: 'evm', digest: new Uint8Array(32) },
  hana_requestAutoApprove: undefined,
  hana_autoApproveStatus: undefined,
  hana_revokeAutoApprove: undefined,
  hana_identityToken: { maxAgeMs: 60_000 },
  hana_account: undefined,
  hana_linkAccount: { method: 'email' },
  hana_requestEmailSharing: { popupBlocked: true },
  hana_unconfirmedAddresses: { mode: 'read-only' },
  hana_signEarly: { method: 'stellar_signMessage', params: { message: 'hello' } },
  ...NEAR_PARAMS,
  evm_sendSponsored: { chainId: 84532, calls: [{ to: EVM, value: '0x0', data: '0x183ff085' }] },
  solana_signTransaction: { network: 'devnet', transaction: base64Encode(PLAIN_LEGACY()) },
  sui_signTransaction: { network: 'testnet', transaction: base64Encode(SUI_PLAIN()) },
  solana_signMessage: { message: base64Encode(new TextEncoder().encode('Hello from Solana')) },
  sui_signPersonalMessage: { message: base64Encode(new TextEncoder().encode('Hello from Sui')) },
};

describe('port requests', () => {
  it.each(PORT_METHODS)('accepts a valid %s', (method) => {
    const parsed = parsePortRequest(req(method, VALID_PARAMS[method]));
    expect(parsed).not.toBeNull();
    expect(parsed!.method).toBe(method);
  });

  it('normalises no-params methods ([] or absent) to undefined, and refuses {} or other values', () => {
    expect(parsePortRequest(req('eth_accounts', []))!.params).toBeUndefined();
    expect(parsePortRequest(req('hana_status'))!.params).toBeUndefined();
    expect(parsePortRequest(req('hana_status', {}))).toBeNull();
    expect(parsePortRequest(req('hana_logout', [1]))).toBeNull();
    expect(parsePortRequest(req('hana_login'))!.params).toBeUndefined();
    // D1009: the nudge carries nothing.
    expect(parsePortRequest(req('hana_signinNudge'))!.params).toBeUndefined();
    expect(parsePortRequest(req('hana_signinNudge', { loading: true }))).toBeNull();
  });

  it('hana_login takes a method and, unless it is Google, an email hint (batch 8a)', () => {
    for (const p of [{ method: 'email' }, { method: 'google' }, { method: 'email', emailHint: 'ada@example.com' }, { emailHint: 'ada@example.com' }, { popupBlocked: true, method: 'email' }]) {
      expect(parsePortRequest(req('hana_login', p))!.params, JSON.stringify(p)).toEqual(p);
    }
  });

  it.each([
    ['v 2', { v: 2, id: 'a', method: 'hana_status' }],
    ['no id', { v: 1, method: 'hana_status' }],
    ['an empty id', { v: 1, id: '', method: 'hana_status' }],
    ['a 65-char id', { v: 1, id: 'x'.repeat(65), method: 'hana_status' }],
    ['a numeric id', { v: 1, id: 1, method: 'hana_status' }],
    ['an extra field', { v: 1, id: 'a', method: 'hana_status', extra: 1 }],
    ['an undefined params key with another', { v: 1, id: 'a', method: 'hana_export', params: { chain: 'evm', key: new Uint8Array(32) } }],
    ['an unknown method', { v: 1, id: 'a', method: 'eth_sign', params: [] }],
    ['an array', [1, 'a']],
    ['null', null],
    ['a string', 'hana_status'],
    ['a class instance', Object.assign(new (class X {})(), { v: 1, id: 'a', method: 'hana_status' })],
  ])('refuses %s', (_, data) => {
    expect(parsePortRequest(data)).toBeNull();
  });

  it.each([
    ['hana_export', { chain: 'aptos' }],
    ['solana_signTransaction', { network: 'mainnet-beta', transaction: base64Encode(PLAIN_LEGACY()) }],
    ['solana_signTransaction', { network: 'testnet', transaction: base64Encode(PLAIN_LEGACY()) }],
    ['solana_signTransaction', { transaction: base64Encode(PLAIN_LEGACY()) }],
    ['solana_signTransaction', { network: 'devnet', transaction: 'not base64' }],
    ['solana_signTransaction', { network: 'devnet', transaction: base64Encode(new Uint8Array(1233)) }],
    ['solana_signTransaction', { network: 'devnet', transaction: base64Encode(PLAIN_LEGACY()), address: SOLANA_USER }],
    ['solana_signTransaction', { network: 'devnet', transaction: PLAIN_LEGACY() }],
    ['solana_signMessage', {}],
    ['solana_signMessage', { message: 'not base64' }],
    ['solana_signMessage', { message: new Uint8Array([104, 105]) }],
    ['solana_signMessage', { message: base64Encode(new Uint8Array([104, 105])), address: SOLANA_USER }],
    ['solana_signMessage', { message: base64Encode(new Uint8Array([104, 105])), network: 'devnet' }],
    ['stellar_signTransaction', { xdr: 'not base64', networkPassphrase: TESTNET }],
    ['stellar_signTransaction', { xdr: XDR, networkPassphrase: '' }],
    ['stellar_signTransaction', { xdr: XDR, networkPassphrase: TESTNET, address: EVM }],
    ['stellar_signAuthEntry', { preimageXdr: XDR }],
    ['stellar_signMessage', { message: 42 }],
    ['eth_signTransaction', { tx: { ...TX, gasLimit: '0x1' } }],
    ['eth_signTransaction', { tx: { ...TX, nonce: 1 } }],
    ['personal_sign', ['hello', EVM]],
    ['personal_sign', ['0x68', G]],
    ['eth_signTypedData_v4', [EVM, { types: {} }]],
    ['hana_signRaw', { chain: 'evm', digest: new Uint8Array(31) }],
    ['hana_signRaw', { chain: 'evm', bytes: new Uint8Array(32) }],
    ['hana_signRaw', { chain: 'stellar', bytes: new Uint8Array(4097) }],
    ['hana_signRaw', { chain: 'stellar', bytes: [1, 2, 3] }],
    ['hana_login', { popupBlocked: 'yes' }],
    ['hana_login', { method: 'apple' }],
    ['hana_login', { method: 'google', emailHint: 'ada@example.com' }],
    ['hana_login', { method: 'email', emailHint: 'not-an-address' }],
    ['hana_login', { method: 'email', emailHint: 'a\nb@example.com' }],
    ['hana_login', { method: 'email', extra: 1 }],
  ])('refuses %s with bad params %j', (method, params) => {
    expect(parsePortRequest(req(method, params))).toBeNull();
  });

  it.each(APPROVAL_POPUP_METHODS)('accepts popupOpened: true on %s and keeps it (D99)', (method) => {
    const parsed = parsePortRequest({ ...req(method, VALID_PARAMS[method]), popupOpened: true });
    expect(parsed).not.toBeNull();
    expect(parsed!.popupOpened).toBe(true);
    expect(parsePortRequest(req(method, VALID_PARAMS[method]))!.popupOpened).toBeUndefined();
  });

  it('refuses popupOpened on methods that never show the approval popup, and any value but true', () => {
    for (const method of PORT_METHODS.filter((m) => !(APPROVAL_POPUP_METHODS as readonly string[]).includes(m))) {
      expect(parsePortRequest({ ...req(method, VALID_PARAMS[method]), popupOpened: true })).toBeNull();
    }
    for (const value of [false, 1, 'true', null, {}]) expect(parsePortRequest({ ...req('personal_sign', VALID_PARAMS.personal_sign), popupOpened: value })).toBeNull();
  });

  it('answers 4200 only to well-formed requests for unknown methods', () => {
    expect(unsupportedMethodId({ v: 1, id: 'q', method: 'eth_sign', params: [] })).toBe('q');
    expect(unsupportedMethodId({ v: 1, id: 'q', method: 'hana_status' })).toBeNull();
    expect(unsupportedMethodId({ v: 2, id: 'q', method: 'eth_sign' })).toBeNull();
    expect(unsupportedMethodId({ v: 1, id: 'q', method: 'eth_sign', junk: 1 })).toBeNull();
  });

  it('caps sign requests at 192 KiB and the rest at 8 KiB', () => {
    const big = new Uint8Array(SIGN_MESSAGE_MAX_BYTES - 200);
    expect(parsePortRequest(req('stellar_signMessage', { message: big }))).not.toBeNull();
    expect(parsePortRequest(req('stellar_signMessage', { message: new Uint8Array(SIGN_MESSAGE_MAX_BYTES + 1) }))).toBeNull();
    expect(parsePortRequest({ v: 1, id: 'x'.repeat(64), method: 'hana_export', params: { chain: 'evm' } })).not.toBeNull();
    expect(parsePortRequest(req('hana_login', { popupBlocked: true }, 'y'.repeat(64)))).not.toBeNull();
    expect(messageSize({ a: 'x'.repeat(MESSAGE_MAX_BYTES) }, MESSAGE_MAX_BYTES)).toBe(Number.POSITIVE_INFINITY);
    // A maximum-size Soroban transaction (132 096 bytes, ~176 K base64 characters) fits the sign cap.
    const sorobanMax = base64Encode(new Uint8Array(132_096));
    expect(parsePortRequest(req('stellar_signTransaction', { xdr: sorobanMax, networkPassphrase: TESTNET }))).not.toBeNull();
    // Strings count as UTF-8.
    expect(messageSize('é'.repeat(10), 100)).toBe(20);
    expect(messageSize('€', 100)).toBe(3);
  });

  it('messageSize refuses cycles, deep nesting and non-cloneable-plain values', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(messageSize(cyclic, 1e6)).toBe(Number.POSITIVE_INFINITY);
    let deep: unknown = 1;
    for (let i = 0; i < 30; i++) deep = [deep];
    expect(messageSize(deep, 1e6)).toBe(Number.POSITIVE_INFINITY);
    for (const v of [new Map(), new Date(), new ArrayBuffer(4), () => 1, Symbol('x'), 1n]) expect(messageSize({ v }, 1e6)).toBe(Number.POSITIVE_INFINITY);
    expect(messageSize({ a: new Uint8Array(10), b: [1, 'ab'] }, 1e6)).toBeLessThan(100);
  });
});

describe('port replies', () => {
  const addresses = { stellar: G, evm: EVM };

  it.each([
    ['hana_status', { status: 'logged_in', addresses, expiresAtMs: 1, persistence: 'session' }],
    ['hana_status', { status: 'logged_out', persistence: 'none' }],
    ['hana_login', { addresses, expiresAtMs: 5, persistence: 'none', warning: 'storage_unavailable', timings: { chainMs: 4 } }],
    ['hana_logout', null],
    ['hana_signinNudge', { loading: true }],
    ['hana_signinNudge', { loading: false }],
    ['hana_revokeOtherDevices', { revoked: 2 }],
    ['stellar_getAddress', { address: G }],
    ['stellar_signTransaction', { signedTxXdr: XDR, signerAddress: G }],
    ['stellar_signAuthEntry', { signedAuthEntry: base64Encode(new Uint8Array(64)), signerAddress: G }],
    ['stellar_signMessage', { signedMessage: base64Encode(new Uint8Array(64)), signerAddress: G }],
    ['eth_accounts', [EVM]],
    ['eth_accounts', []],
    ['eth_signTransaction', '0x02f8'],
    ['personal_sign', `0x${'ab'.repeat(65)}`],
    ['eth_signTypedData_v4', `0x${'ab'.repeat(65)}`],
    ['hana_signRaw', { signature: new Uint8Array(64) }],
    ['hana_signRaw', { signature: Uint8Array.from({ length: 65 }, (_, i) => (i === 64 ? 28 : 1)) }],
    ['hana_requestAutoApprove', { granted: true, policyId: 'a'.repeat(64), expiresAtMs: 9 }],
    ['hana_autoApproveStatus', null],
    ['hana_autoApproveStatus', { policyId: 'b'.repeat(64), label: 'Swaps', expiresAtMs: 1, used: { count: 3, native: '1000' } }],
  ] as const)('accepts a %s result', (method, result) => {
    expect(parsePortReply({ v: 1, id: 'a', result }, method)).toEqual({ v: 1, id: 'a', result });
  });

  it.each([
    ['hana_status', { status: 'logged_in', persistence: 'session' }],
    ['hana_status', { status: 'logged_out', persistence: 'session', addresses }],
    ['hana_login', { addresses: { stellar: EVM, evm: G }, expiresAtMs: 5, persistence: 'none' }],
    ['hana_login', { addresses, expiresAtMs: 5, persistence: 'none', prk: new Uint8Array(32) }],
    ['stellar_signAuthEntry', { signedAuthEntry: base64Encode(new Uint8Array(63)), signerAddress: G }],
    ['personal_sign', '0x1234'],
    ['hana_signRaw', { signature: Uint8Array.from({ length: 65 }, () => 1) }],
    ['eth_accounts', [EVM, EVM]],
    ['hana_logout', undefined],
    ['hana_signinNudge', null],
    ['hana_signinNudge', { loading: 1 }],
    ['hana_signinNudge', { loading: true, addresses }],
  ] as const)('refuses a bad %s result', (method, result) => {
    expect(parsePortReply({ v: 1, id: 'a', result }, method)).toBeNull();
  });

  it('takes the Sui public key only beside the Sui address it hashes to, as canonical base64 of 32 bytes', () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const sui = suiAddress(key);
    const other = suiAddress(Uint8Array.from({ length: 32 }, (_, i) => i + 2));
    const ok = (a: Record<string, unknown>) => parsePortReply({ v: 1, id: 'a', result: { addresses: { stellar: G, evm: EVM, ...a }, expiresAtMs: 5, persistence: 'none' } }, 'hana_login') !== null;
    expect(ok({ sui })).toBe(true);
    expect(ok({ sui, suiPublicKey: base64Encode(key) })).toBe(true);
    // Without the address, beside another address, of another length, not canonical, not base64, not a string.
    expect(ok({ suiPublicKey: base64Encode(key) })).toBe(false);
    expect(ok({ sui: other, suiPublicKey: base64Encode(key) })).toBe(false);
    expect(ok({ sui, suiPublicKey: base64Encode(key.subarray(1)) })).toBe(false);
    expect(ok({ sui, suiPublicKey: base64Encode(new Uint8Array([...key, 0])) })).toBe(false);
    const canonical = base64Encode(key);
    const last = canonical.at(-2) as string;
    const sibling = String.fromCharCode(last.charCodeAt(0) + 1);
    expect(ok({ sui, suiPublicKey: `${canonical.slice(0, -2)}${sibling}=` })).toBe(false);
    expect(ok({ sui, suiPublicKey: toHex(key) })).toBe(false);
    expect(ok({ sui, suiPublicKey: Array.from(key) })).toBe(false);
    const changed = (a: Record<string, unknown>) => parsePortEvent({ v: 1, event: 'accountsChanged', data: { addresses: { stellar: G, evm: EVM, ...a } } }) !== null;
    expect(changed({ sui, suiPublicKey: base64Encode(key) })).toBe(true);
    expect(changed({ sui: other, suiPublicKey: base64Encode(key) })).toBe(false);
  });

  it('accepts known error codes only, with an exact error shape', () => {
    expect(parsePortReply({ v: 1, id: 'a', error: { code: 4001, message: 'User rejected' } }, 'personal_sign')).toMatchObject({ error: { code: ErrorCode.userRejected } });
    expect(parsePortReply({ v: 1, id: 'a', error: { code: 'token_has_pii', message: 'x', data: { claim: 'email' } } }, 'hana_login')).not.toBeNull();
    expect(parsePortReply({ v: 1, id: 'a', error: { code: 4321, message: 'x' } }, 'hana_login')).toBeNull();
    expect(parsePortReply({ v: 1, id: 'a', error: { code: 'nope', message: 'x' } }, 'hana_login')).toBeNull();
    expect(parsePortReply({ v: 1, id: 'a', error: { code: 4001 } }, 'hana_login')).toBeNull();
    expect(parsePortReply({ v: 1, id: 'a', result: null, error: { code: 4001, message: '' } }, 'hana_logout')).toBeNull();
  });

  it('D1156: a 4001 carries data.reason on every sign method (rejected, window_closed, timed_out), and goes without one as before', () => {
    expect(USER_REJECTED_REASONS).toEqual(['rejected', 'window_closed', 'timed_out']);
    expect(REJECT_REASON_SDK_MIN).toBe('0.9.0');
    for (const r of USER_REJECTED_REASONS) expect(isUserRejectedReason(r)).toBe(true);
    for (const r of ['Rejected', 'cancelled', 'unmatched', 'popup_closed', '', null, undefined, 1, ['rejected']]) expect(isUserRejectedReason(r)).toBe(false);
    for (const method of SIGN_METHODS) {
      for (const reason of USER_REJECTED_REASONS) {
        const error = { code: 4001, message: 'The user rejected the request', data: { reason } };
        expect(parsePortReply({ v: 1, id: 'a', error }, method), `${method} ${reason}`).toEqual({ v: 1, id: 'a', error });
      }
      // From an older vault: no data, read as before.
      expect(parsePortReply({ v: 1, id: 'a', error: { code: 4001, message: 'The user rejected the request' } }, method)).toEqual({ v: 1, id: 'a', error: { code: 4001, message: 'The user rejected the request' } });
    }
  });
});

describe('port events', () => {
  it.each([
    [{ v: 1, event: 'ready', data: { status: 'logged_out', persistence: 'none', warning: 'storage_unavailable' } }],
    [{ v: 1, event: 'accountsChanged', data: { addresses: null } }],
    [{ v: 1, event: 'disconnect', data: { code: 4900 } }],
    [{ v: 1, event: 'sessionExpired', data: null }],
    [{ v: 1, event: 'sessionExpired' }],
    [{ v: 1, event: 'connected', data: null }],
    [{ v: 1, event: 'connected' }],
    [{ v: 1, event: 'loginProgress', data: { stage: 'chain' } }],
    [{ v: 1, event: 'loginProgress', data: { stage: 'key_pending' } }],
    [{ v: 1, event: 'loginProgress', data: { stage: 'wallet_found' } }],
    [{ v: 1, event: 'loginProgress', data: { stage: 'wallet_new' } }],
    [{ v: 1, event: 'ui', data: { launcher: 'show', label: 'Review in Hana' } }],
    [{ v: 1, event: 'autoApproved', data: { kind: 'eth_signTransaction', chain: 'evm', contract: EVM, function: 'swap' } }],
    [{ v: 1, event: 'persistenceChanged', data: { persistence: 'none' } }],
    [{ v: 1, event: 'approvalWindow', data: { open: true } }],
    [{ v: 1, event: 'approvalWindow', data: { open: false } }],
    [{ v: 1, event: 'approvalWaiting', data: null }],
    [{ v: 1, event: 'approvalWaiting' }],
  ])('accepts %j', (data) => {
    expect(parsePortEvent(data)).not.toBeNull();
  });

  it.each([
    [{ v: 1, event: 'connect', data: null }],
    [{ v: 1, event: 'toString', data: null }],
    [{ v: 1, event: 'loginProgress', data: { stage: 'nope' } }],
    [{ v: 1, event: 'loginProgress', data: { stage: 'wallet_found', addresses: {} } }],
    [{ v: 1, event: 'ui', data: { launcher: 'show' } }],
    [{ v: 1, event: 'ready', data: { status: 'logged_in', persistence: 'none' } }],
    [{ v: 1, event: 'disconnect', data: { code: 4900, reason: 'x' } }],
    [{ v: 1, event: 'autoApproved', data: { kind: 'hana_logout', chain: 'evm', contract: EVM, function: 'swap' } }],
    [{ v: 1, event: 'persistenceChanged', data: { persistence: 'forever' } }],
    [{ v: 1, event: 'persistenceChanged', data: { persistence: 'none', reason: 'share' } }],
    [{ v: 1, event: 'persistenceChanged', data: null }],
    [{ v: 1, event: 'approvalWindow', data: { open: 'yes' } }],
    [{ v: 1, event: 'approvalWindow', data: { open: true, name: 'hana-approve-x' } }],
    [{ v: 1, event: 'approvalWindow', data: null }],
    [{ v: 1, event: 'approvalWaiting', data: {} }],
    [{ v: 1, event: 'approvalWaiting', data: { id: 'x' } }],
    [{ v: 1, event: 'connected', data: {} }],
    [{ v: 1, event: 'connected', data: { status: 'logged_out' } }],
  ])('refuses %j', (data) => {
    expect(parsePortEvent(data)).toBeNull();
  });
});

const AUTH_PARAMS = {
  v: 1,
  t: 'hana:auth-params',
  pk: 'pk_test_3yZe7d5AqbgrQ8LzVc3qbQ4bHkZ',
  appName: 'Partner',
  parentOrigin: 'https://partner.example',
  scopeId: 's1',
  signer: 'hana-signer.testnet',
  clientId: 'hana-shared.apps.googleusercontent.com',
  mode: 'shared',
  sessionPublicKey: new Uint8Array(32),
  expiresAtMs: 1_800_000_000_000,
  salt: new Uint8Array(32),
  keyIndex: 0,
  maxUses: 1,
  nonce: 'n'.repeat(43),
  relayId: 'r'.repeat(43),
  relayKey: new Uint8Array(32),
};

const APPROVE_REQUEST = {
  v: 1,
  t: 'hana:approve-request',
  id: newRequestId(),
  appName: 'Partner',
  parentOrigin: 'https://partner.example',
  kind: 'stellar_tx',
  chain: 'stellar',
  address: G,
  bytes: new Uint8Array([1, 2, 3]),
  context: { networkPassphrase: TESTNET },
  position: 1,
  queued: 2,
};

const VALID_WINDOW: Record<WindowMessageType, Record<string, unknown>> = {
  'hana:hello': { v: 1, t: 'hana:hello', sdk: '0.0.0' },
  'hana:auth-hello': { v: 1, t: 'hana:auth-hello' },
  'hana:auth-params': AUTH_PARAMS,
  'hana:home-params': {
    v: 1,
    t: 'hana:home-params',
    signer: 'hana-signer.testnet',
    clientId: 'shared.apps.googleusercontent.com',
    homePublicKey: new Uint8Array(32),
    expiresAtMs: 1_800_000_000_000,
    salt: new Uint8Array(32),
    nonce: 'A'.repeat(43),
    relayId: AUTH_PARAMS.relayId,
    relayKey: new Uint8Array(32),
  },
  'hana:home-derive-params': {
    v: 1,
    t: 'hana:home-derive-params',
    signer: 'hana-signer.testnet',
    clientId: 'shared.apps.googleusercontent.com',
    scopeId: 's1',
    sessionPublicKey: new Uint8Array(32),
    expiresAtMs: 1_800_000_000_000,
    salt: new Uint8Array(32),
    nonce: 'A'.repeat(43),
    relayId: AUTH_PARAMS.relayId,
    relayKey: new Uint8Array(32),
  },
  'hana:home-cancel-params': {
    v: 1,
    t: 'hana:home-cancel-params',
    signer: 'hana-signer.testnet',
    clientId: 'shared.apps.googleusercontent.com',
    scopeId: 's1',
    rootKey: 'a'.repeat(64),
    memberKey: 'b'.repeat(64),
    epoch: 3,
    salt: new Uint8Array(32),
    nonce: 'A'.repeat(43),
    relayId: AUTH_PARAMS.relayId,
    relayKey: new Uint8Array(32),
  },
  'hana:home-retire-params': {
    v: 1,
    t: 'hana:home-retire-params',
    signer: 'hana-signer.testnet',
    clientId: 'shared.apps.googleusercontent.com',
    scopeId: 's1',
    rootKey: 'a'.repeat(64),
    actorKey: 'b'.repeat(64),
    epoch: 3,
    salt: new Uint8Array(32),
    nonce: 'A'.repeat(43),
    relayId: AUTH_PARAMS.relayId,
    relayKey: new Uint8Array(32),
  },
  'hana:auth-progress': { v: 1, t: 'hana:auth-progress', stage: 'email_code' },
  'hana:auth-progress-ack': { v: 1, t: 'hana:auth-progress-ack', stage: 'google' },
  'hana:approve-takes': { v: 1, t: 'hana:approve-takes', own: 2 },
  'hana:approve-hello': { v: 1, t: 'hana:approve-hello' },
  'hana:approve-request': APPROVE_REQUEST,
  'hana:approve-result': { v: 1, t: 'hana:approve-result', id: newRequestId(), approved: true, digest: new Uint8Array(32) },
  'hana:approve-bye': { v: 1, t: 'hana:approve-bye' },
  'hana:approve-close': { v: 1, t: 'hana:approve-close' },
  'hana:approve-confirms': { v: 1, t: 'hana:approve-confirms' },
  'hana:approve-answered': { v: 1, t: 'hana:approve-answered', id: newRequestId(), outcome: 'approved' },
  'hana:approve-wait': { v: 1, t: 'hana:approve-wait', state: 'loading' },
  'hana:approve-waiting': { v: 1, t: 'hana:approve-waiting' },
  'hana:approve-app': { v: 1, t: 'hana:approve-app', appName: 'Partner', parentOrigin: 'https://partner.example' },
  'hana:approve-early': { v: 1, t: 'hana:approve-early', id: newRequestId(), kind: 'personal_sign', bytes: new Uint8Array([104, 105]) },
  'hana:approve-cancel': { v: 1, t: 'hana:approve-cancel' },
  'hana:export-hello': { v: 1, t: 'hana:export-hello' },
  'hana:export-end': { v: 1, t: 'hana:export-end' },
  'hana:export-context': {
    v: 1,
    t: 'hana:export-context',
    pk: AUTH_PARAMS.pk,
    appName: 'Partner',
    parentOrigin: 'https://partner.example',
    scopeId: 's1',
    signer: 'hana-signer.testnet',
    keyIndex: 0,
    chain: 'evm',
    address: EVM,
  },
  'hana:consent-request': {
    v: 1,
    t: 'hana:consent-request',
    id: newRequestId(),
    appName: 'Partner',
    parentOrigin: 'https://partner.example',
    policy: { v: 1, label: 'Swaps' },
    policyId: 'a'.repeat(64),
    expiresAtMs: 1_800_000_000_000,
    position: 1,
    queued: 1,
  },
  'hana:consent-result': { v: 1, t: 'hana:consent-result', id: newRequestId(), allowed: true, digest: new Uint8Array(32) },
  'hana:auto-approve-stop': { v: 1, t: 'hana:auto-approve-stop' },
  'hana:email-share-hello': { v: 1, t: 'hana:email-share-hello' },
  'hana:email-share-request': {
    v: 1,
    t: 'hana:email-share-request',
    pk: 'pk_test_1111111111111111',
    appName: 'Partner',
    parentOrigin: 'https://partner.example',
    ownGoogleClient: false,
    state: 'not_asked',
    sealedEmail: `se1.${'A'.repeat(40)}`,
    proof: { sessionPublicKey: new Uint8Array(32), issuedAtMs: 1, nonce: new Uint8Array(16), signature: new Uint8Array(64) },
  },
  'hana:email-share-close': { v: 1, t: 'hana:email-share-close' },
  'hana:email-share-answer': { v: 1, t: 'hana:email-share-answer', answer: 'declined' },
  'hana:email-share-done': { v: 1, t: 'hana:email-share-done', state: 'granted' },
  'hana:email-revoke': { v: 1, t: 'hana:email-revoke' },
  'hana:email-revoked': { v: 1, t: 'hana:email-revoked', ok: true },
};
const TYPES = Object.keys(VALID_WINDOW) as WindowMessageType[];

describe('window messages', () => {
  it.each(TYPES)('accepts a valid %s when allowed, and refuses it otherwise', (t) => {
    expect(parseWindowMessage(VALID_WINDOW[t], [t])).not.toBeNull();
    expect(parseWindowMessage(VALID_WINDOW[t], TYPES.filter((x) => x !== t))).toBeNull();
  });

  it.each(TYPES)('%s: refuses v 2, an extra field (including key-like ones) and a missing field', (t) => {
    const m = VALID_WINDOW[t];
    expect(parseWindowMessage({ ...m, v: 2 }, [t])).toBeNull();
    for (const extra of ['prk', 'seed', 'idToken', 'secret', 'x']) expect(parseWindowMessage({ ...m, [extra]: new Uint8Array(32) }, [t])).toBeNull();
    const keys = Object.keys(m).filter((k) => k !== 'v' && k !== 't');
    for (const k of keys) {
      const { [k]: _, ...rest } = m;
      expect(parseWindowMessage(rest, [t])).toBeNull();
    }
  });

  it.each([
    ['a 31-byte relayKey', { relayKey: new Uint8Array(31) }],
    ['a relayKey as number array', { relayKey: Array.from(new Uint8Array(32)) }],
    ['a short nonce', { nonce: 'n'.repeat(42) }],
    ['a bad relayId', { relayId: `${'r'.repeat(42)}=` }],
    ['key_index ≥ 2^31', { keyIndex: 0x80000000 }],
    ['max_uses 0', { maxUses: 0 }],
    ['a 15-byte salt', { salt: new Uint8Array(15) }],
    ['a path-like origin', { parentOrigin: 'https://partner.example/' }],
    ['an unknown mode', { mode: 'partner' }],
    ['a bad signer', { signer: 'Hana Signer' }],
    ['a bad pk', { pk: 'sk_live_abc' }],
    ['an over-long appName', { appName: 'x'.repeat(201) }],
  ])('auth-params refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...AUTH_PARAMS, ...change }, ['hana:auth-params'])).toBeNull();
  });

  // Hana Home's sign-in child: the Home key and salt are exactly 32 bytes, and no app or session field rides along.
  it.each([
    ['a 31-byte Home key', { homePublicKey: new Uint8Array(31) }],
    ['a 16-byte salt', { salt: new Uint8Array(16) }],
    ['a 31-byte relayKey', { relayKey: new Uint8Array(31) }],
    ['a short nonce', { nonce: 'n'.repeat(42) }],
    ['a bad signer', { signer: 'Hana Signer' }],
    ['an empty client', { clientId: '' }],
    ['a session field', { scopeId: 's1' }],
    ['an app name', { appName: 'Partner' }],
  ])('home-params refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:home-params'], ...change }, ['hana:home-params'])).toBeNull();
  });

  // Hana Home's per-app sign-in: one scope and one session key, nothing an app or a link could ride on.
  it.each([
    ['a 31-byte session key', { sessionPublicKey: new Uint8Array(31) }],
    ['a 3-byte salt', { salt: new Uint8Array(3) }],
    ['a bad scope', { scopeId: 'S 1' }],
    ['a short nonce', { nonce: 'n'.repeat(42) }],
    ['a key index', { keyIndex: 1 }],
    ['a use count', { maxUses: 3 }],
    ['an app name', { appName: 'Partner' }],
    ['a login hint', { loginHint: '123' }],
    ['a Home key', { homePublicKey: new Uint8Array(32) }],
  ])('home-derive-params refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:home-derive-params'], ...change }, ['hana:home-derive-params'])).toBeNull();
  });

  // D902: Home's cancel of one waiting link: one scope, one root, one member, one epoch; the shared client only.
  it.each([
    ['an upper-case key', { memberKey: 'B'.repeat(64) }],
    ['a short key', { rootKey: 'a'.repeat(63) }],
    ['the root as the member', { memberKey: 'a'.repeat(64) }],
    ['a negative epoch', { epoch: -1 }],
    ['a fractional epoch', { epoch: 1.5 }],
    ['an epoch as text', { epoch: '3' }],
    ['a 3-byte salt', { salt: new Uint8Array(3) }],
    ['a bad scope', { scopeId: 'S 1' }],
    ['a short nonce', { nonce: 'n'.repeat(42) }],
    ['the exit client', { exit: true }],
    ['a session key', { sessionPublicKey: new Uint8Array(32) }],
    ['an app name', { appName: 'Partner' }],
    ['a login hint', { loginHint: '123' }],
  ])('home-cancel-params refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:home-cancel-params'], ...change }, ['hana:home-cancel-params'])).toBeNull();
  });

  // D1042: Home's request to remove a wallet's passkey: one scope, one root, one actor, one epoch; the shared client only.
  it.each([
    ['an upper-case key', { actorKey: 'B'.repeat(64) }],
    ['a short key', { rootKey: 'a'.repeat(63) }],
    ['the root as the actor', { actorKey: 'a'.repeat(64) }],
    ['a negative epoch', { epoch: -1 }],
    ['a fractional epoch', { epoch: 1.5 }],
    ['a 3-byte salt', { salt: new Uint8Array(3) }],
    ['a bad scope', { scopeId: 'S 1' }],
    ['a short nonce', { nonce: 'n'.repeat(42) }],
    ['the exit client', { exit: true }],
    ['an action', { action: 'cancel' }],
    ['a member key (the cancel message’s field)', { memberKey: 'c'.repeat(64) }],
    ['an app name', { appName: 'Partner' }],
    ['a login hint', { loginHint: '123' }],
  ])('home-retire-params refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:home-retire-params'], ...change }, ['hana:home-retire-params'])).toBeNull();
  });

  it('a retire message is never read as a cancel message, nor a cancel message as a retire one', () => {
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:home-retire-params'], t: 'hana:home-cancel-params' }, ['hana:home-cancel-params'])).toBeNull();
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:home-cancel-params'], t: 'hana:home-retire-params' }, ['hana:home-retire-params'])).toBeNull();
    expect(parseWindowMessage(VALID_WINDOW['hana:home-retire-params'], ['hana:home-cancel-params'])).toBeNull();
  });

  // H10: either message may name Hana Home's exit client (`exit: true`, answered at /home/callback); nothing else.
  it.each(['hana:home-params', 'hana:home-derive-params'] as const)('%s takes `exit: true` and only that', (t) => {
    expect(parseWindowMessage({ ...VALID_WINDOW[t], exit: true }, [t])).toMatchObject({ exit: true });
    for (const exit of [false, 1, 'true', null]) expect(parseWindowMessage({ ...VALID_WINDOW[t], exit }, [t]), String(exit)).toBeNull();
  });

  // Email login (batch 8a): the offered methods ride only when email is among them; a Google-only message is batch B's.
  it('auth-params takes the email methods, a preselected method and an email hint', () => {
    for (const extra of [
      { methods: ['google', 'email'] },
      { methods: ['google', 'email'], method: 'email' },
      { methods: ['google', 'email'], method: 'google' },
      { methods: ['google', 'email'], method: 'email', emailHint: 'ada@example.com' },
      { methods: ['google', 'email'], emailHint: 'ada@example.com' },
    ]) {
      expect(parseWindowMessage({ ...AUTH_PARAMS, ...extra }, ['hana:auth-params']), JSON.stringify(extra)).not.toBeNull();
    }
  });

  it.each([
    ['Google alone as the offered methods', { methods: ['google'] }],
    ['methods out of order', { methods: ['email', 'google'] }],
    ['a repeated method', { methods: ['google', 'email', 'email'] }],
    ['an unknown method', { methods: ['google', 'apple'] }],
    ['a method without methods', { method: 'email' }],
    ['a method not offered', { methods: ['email'], method: 'google' }],
    ['a hint without methods', { emailHint: 'ada@example.com' }],
    ['a hint with Google preselected', { methods: ['google', 'email'], method: 'google', emailHint: 'ada@example.com' }],
    ['a hint with no @', { methods: ['google', 'email'], emailHint: 'ada.example.com' }],
    ['a hint with a space', { methods: ['google', 'email'], emailHint: 'ada @example.com' }],
    ['a hint with a bidi control', { methods: ['google', 'email'], emailHint: 'ada\u202e@example.com' }],
    ['an over-long hint', { methods: ['google', 'email'], emailHint: `${'a'.repeat(250)}@b.co` }],
  ])('auth-params refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...AUTH_PARAMS, ...change }, ['hana:auth-params'])).toBeNull();
  });

  it('auth-progress carries only the google, email_code, relayed, back and left (D990) stages', () => {
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'left' }, ['hana:auth-progress'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'email_code' }, ['hana:auth-progress'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'google' }, ['hana:auth-progress'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'relayed' }, ['hana:auth-progress'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'back' }, ['hana:auth-progress'])).not.toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'done' }, ['hana:auth-progress'])).toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress', stage: 'email_code', code: '123456' }, ['hana:auth-progress'])).toBeNull();
  });

  it('auth-progress-ack (D400) carries only a stage, the same five, and is no auth-progress', () => {
    for (const stage of ['google', 'email_code', 'relayed', 'back', 'left']) expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress-ack', stage }, ['hana:auth-progress-ack'])).toEqual({ v: 1, t: 'hana:auth-progress-ack', stage });
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress-ack', stage: 'done' }, ['hana:auth-progress-ack'])).toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress-ack' }, ['hana:auth-progress-ack'])).toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress-ack', stage: 'google', extra: 1 }, ['hana:auth-progress-ack'])).toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:auth-progress-ack', stage: 'google' }, ['hana:auth-progress'])).toBeNull();
  });

  it.each([
    ['a kind on the wrong chain', { kind: 'evm_tx' }],
    ['an address of the other chain', { address: EVM }],
    ['position over queued', { position: 3 }],
    ['a non-hex id', { id: 'z'.repeat(32) }],
    ['an unknown kind', { kind: 'hana_logout' }],
    ['a sign method as the kind', { kind: 'stellar_signTransaction' }],
    ['a context with two keys', { context: { networkPassphrase: TESTNET, chainId: 1 } }],
    ['a transaction without its context', { context: {} }],
    ['a message with a context', { kind: 'stellar_message' }],
    ['a raw EVM request that is not a 32-byte digest', { kind: 'raw', chain: 'evm', address: EVM, context: {} }],
    ['bytes over 192 KiB', { bytes: new Uint8Array(SIGN_MESSAGE_MAX_BYTES + 1) }],
  ])('approve-request refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...APPROVE_REQUEST, ...change }, ['hana:approve-request'])).toBeNull();
  });

  it('approve-request takes an optional auto-approve note, strictly shaped', () => {
    const ok = (autoApprove: unknown) => parseWindowMessage({ ...APPROVE_REQUEST, autoApprove }, ['hana:approve-request']);
    expect(ok({ label: 'Swaps', active: true, reason: 'contract_not_listed' })).not.toBeNull();
    expect(ok({ label: 'Swaps', active: false })).not.toBeNull();
    expect(ok({ label: '', active: true })).toBeNull();
    expect(ok({ label: 'x'.repeat(81), active: true })).toBeNull();
    expect(ok({ label: 'Swaps', active: 'yes' })).toBeNull();
    expect(ok({ label: 'Swaps', active: true, reason: 'Not Listed' })).toBeNull();
    expect(ok({ label: 'Swaps', active: true, extra: 1 })).toBeNull();
  });

  it('approve-request takes an optional "auto-approve is paused" flag: `true` only, and never beside an auto-approve note', () => {
    const ok = (over: Record<string, unknown>) => parseWindowMessage({ ...APPROVE_REQUEST, ...over }, ['hana:approve-request']);
    expect(ok({ autoApprovePaused: true })).toMatchObject({ autoApprovePaused: true });
    expect(ok({})).not.toBeNull();
    expect(ok({})).not.toHaveProperty('autoApprovePaused');
    for (const bad of [false, 'true', 1, null, {}]) expect(ok({ autoApprovePaused: bad }), String(bad)).toBeNull();
    expect(ok({ autoApprovePaused: true, autoApprove: { label: 'Swaps', active: true } })).toBeNull();
    expect(ok({ autoApprovePaused: true, autoApprove: { label: 'Swaps', active: true, reason: 'contract_not_listed' } })).toBeNull();
    // Only an approval request has it: a consent screen with the key is refused.
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:consent-request'], autoApprovePaused: true }, ['hana:consent-request'])).toBeNull();
  });

  it('auth-params, approve-request, consent-request and export-context take an optional logo URL of the logo shape only (C11)', () => {
    const logo = `https://files.example/logos/app_abc/${'0f'.repeat(32)}.png`;
    for (const t of ['hana:auth-params', 'hana:approve-request', 'hana:consent-request', 'hana:export-context', 'hana:approve-app'] as const) {
      const base = VALID_WINDOW[t];
      expect(parseWindowMessage({ ...base, logoUrl: logo }, [t]), t).not.toBeNull();
      expect(parseWindowMessage({ ...base }, [t]), t).not.toBeNull();
      for (const bad of [null, '', 'https://files.example/logo.png', `${logo}?x=1`, `${logo}#x`, `javascript:alert(1)//${logo}`, `https://u:p@files.example/logos/app_abc/${'0f'.repeat(32)}.png`, `https://files.example/logos/app_abc/${'0F'.repeat(32)}.png`, `data:image/png;base64,AAAA`, 1]) {
        expect(parseWindowMessage({ ...base, logoUrl: bad }, [t]), `${t} ${String(bad)}`).toBeNull();
      }
    }
  });

  it('export-context takes an optional passkeySub of exactly 64 lowercase hex characters (a passkey’s wallet, D1041)', () => {
    const base = VALID_WINDOW['hana:export-context'];
    expect(parseWindowMessage({ ...base, passkeySub: 'a1'.repeat(32) }, ['hana:export-context'])).toEqual({ ...base, passkeySub: 'a1'.repeat(32) });
    for (const bad of [null, '', 'a1'.repeat(31), 'a1'.repeat(33), 'A1'.repeat(32), `${'a1'.repeat(31)}zz`, 1, ['a1'.repeat(32)], { sub: 'a1'.repeat(32) }]) {
      expect(parseWindowMessage({ ...base, passkeySub: bad }, ['hana:export-context']), String(bad)).toBeNull();
    }
    // No other word for it is taken.
    for (const key of ['passkey', 'method', 'sub', 'cred']) expect(parseWindowMessage({ ...base, [key]: 'a1'.repeat(32) }, ['hana:export-context']), key).toBeNull();
  });

  it('approve-request and consent-request take an optional testApp flag that is only ever true (D39)', () => {
    for (const [t, base] of [['hana:approve-request', APPROVE_REQUEST], ['hana:consent-request', VALID_WINDOW['hana:consent-request']]] as const) {
      const ok = (testApp: unknown) => parseWindowMessage({ ...base, testApp }, [t]);
      expect(ok(true)).not.toBeNull();
      expect(parseWindowMessage({ ...base }, [t])).not.toBeNull();
      expect(ok(false)).toBeNull();
      expect(ok('yes')).toBeNull();
    }
  });

  it('`disconnect` takes exactly `{code}` (an SDK that shipped drops anything else); `disconnectReason` is its own event (D695)', () => {
    expect(parsePortEvent({ v: 1, event: 'disconnect', data: { code: 4900, reason: 'signed_out' } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'disconnectReason', data: { reason: 'signed_out' } })).toEqual({ v: 1, event: 'disconnectReason', data: { reason: 'signed_out' } });
    for (const bad of [{ reason: 'logged_out' }, { reason: 'signed_out', code: 4900 }, {}, null, 'signed_out']) expect(parsePortEvent({ v: 1, event: 'disconnectReason', data: bad })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'disconnectReason' })).toBeNull();
  });

  it('`ui` takes exactly its two fields (an SDK that shipped drops anything else); `launcherKind` is its own event', () => {
    expect(parsePortEvent({ v: 1, event: 'ui', data: { launcher: 'show', label: 'Review in Hana' } })).not.toBeNull();
    expect(parsePortEvent({ v: 1, event: 'ui', data: { launcher: 'show', label: 'Review in Hana', clickable: true } })).toBeNull();
    expect(parsePortEvent({ v: 1, event: 'launcherKind', data: { clickable: false } })).toEqual({ v: 1, event: 'launcherKind', data: { clickable: false } });
    for (const bad of [{ clickable: 'no' }, {}, { clickable: true, label: 'x' }, null]) expect(parsePortEvent({ v: 1, event: 'launcherKind', data: bad })).toBeNull();
  });

  it('approve-request and consent-request take an optional mainnetDemo flag: only true, and only with testApp', () => {
    for (const [t, base] of [['hana:approve-request', APPROVE_REQUEST], ['hana:consent-request', VALID_WINDOW['hana:consent-request']]] as const) {
      expect(parseWindowMessage({ ...base, testApp: true, mainnetDemo: true }, [t])).not.toBeNull();
      expect(parseWindowMessage({ ...base, mainnetDemo: true }, [t])).toBeNull();
      expect(parseWindowMessage({ ...base, testApp: true, mainnetDemo: false }, [t])).toBeNull();
      expect(parseWindowMessage({ ...base, testApp: true, mainnetDemo: 'on' }, [t])).toBeNull();
    }
  });

  it('approve-request and consent-request take an optional mainnetDemoSonic flag: only true, and only with mainnetDemo', () => {
    for (const [t, base] of [['hana:approve-request', APPROVE_REQUEST], ['hana:consent-request', VALID_WINDOW['hana:consent-request']]] as const) {
      const demo = { ...base, testApp: true, mainnetDemo: true };
      expect(parseWindowMessage({ ...demo, mainnetDemoSonic: true }, [t])).not.toBeNull();
      expect(parseWindowMessage({ ...base, testApp: true, mainnetDemoSonic: true }, [t])).toBeNull();
      expect(parseWindowMessage({ ...base, mainnetDemoSonic: true }, [t])).toBeNull();
      for (const bad of [false, 'on', 1, null]) expect(parseWindowMessage({ ...demo, mainnetDemoSonic: bad }, [t]), String(bad)).toBeNull();
    }
  });

  it.each([
    ['a short policyId', { policyId: 'a'.repeat(63) }],
    ['an uppercase policyId', { policyId: 'A'.repeat(64) }],
    ['a policy that is not an object', { policy: 'policy' }],
    ['a policy array', { policy: [] }],
    ['position over queued', { position: 2 }],
    ['a negative expiry', { expiresAtMs: -1 }],
  ])('consent-request refuses %s', (_, change) => {
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:consent-request'], ...change }, ['hana:consent-request'])).toBeNull();
  });

  it('consent-request carries a policy up to the 192 KiB approval cap', () => {
    const big = { ...VALID_WINDOW['hana:consent-request'], policy: { label: 'x'.repeat(20_000) } };
    expect(parseWindowMessage(big, ['hana:consent-request'])).not.toBeNull();
  });

  it('D896: approve-request takes optional partner label texts: 1 to 16 non-empty strings, at most 32 KiB together', () => {
    const ok = (partnerLabels: unknown) => parseWindowMessage({ ...APPROVE_REQUEST, partnerLabels }, ['hana:approve-request']) !== null;
    expect(ok(['{}'])).toBe(true);
    expect(ok(Array.from({ length: APPROVAL_LABELS_MAX }, () => '{}'))).toBe(true);
    expect(ok(['x'.repeat(APPROVAL_LABELS_MAX_BYTES)])).toBe(true);
    for (const bad of [[], [''], [7], ['{}', null], 'x', {}, Array.from({ length: APPROVAL_LABELS_MAX + 1 }, () => '{}'), ['x'.repeat(APPROVAL_LABELS_MAX_BYTES + 1)], ['x'.repeat(APPROVAL_LABELS_MAX_BYTES / 2), 'x'.repeat(APPROVAL_LABELS_MAX_BYTES / 2 + 1)], ['é'.repeat(APPROVAL_LABELS_MAX_BYTES / 2 + 1)]]) {
      expect(ok(bad), JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
    // A request at the approval cap without labels is still taken with the most labels it can carry.
    const big = { ...APPROVE_REQUEST, bytes: new Uint8Array(SIGN_MESSAGE_MAX_BYTES) };
    expect(parseWindowMessage(big, ['hana:approve-request'])).not.toBeNull();
    expect(parseWindowMessage({ ...big, partnerLabels: ['x'.repeat(APPROVAL_LABELS_MAX_BYTES)] }, ['hana:approve-request'])).not.toBeNull();
    expect(APPROVE_REQUEST_MAX_BYTES).toBe(APPROVAL_MESSAGE_MAX_BYTES + APPROVAL_LABELS_MAX_BYTES + 1024);
    // The consent request keeps its own cap.
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:consent-request'], partnerLabels: ['{}'] }, ['hana:consent-request'])).toBeNull();
  });

  it('D900: approve-request takes `partnerLabelFacts` only beside labels: {near: {account, codeHash}}, a canonical hash', () => {
    const H = 'GKot5hBsd81kMupNCXHaqbhv3huEbxAFMLnpcX2hniwn';
    const ok = (partnerLabelFacts: unknown, partnerLabels: unknown = ['{}']) => parseWindowMessage({ ...APPROVE_REQUEST, ...(partnerLabels ? { partnerLabels } : {}), partnerLabelFacts }, ['hana:approve-request']) !== null;
    expect(ok({ near: { account: 'club.testnet', codeHash: H } })).toBe(true);
    expect(ok({ near: { account: 'club.testnet', codeHash: H } }, null)).toBe(false);
    for (const bad of [
      {},
      { near: { account: 'club.testnet' } },
      { near: { account: 'club.testnet', codeHash: H, extra: 1 } },
      { near: { account: 'club.testnet', codeHash: H }, soroban: {} },
      { near: { account: 'Club.testnet', codeHash: H } },
      { near: { account: 'club.testnet', codeHash: `${H}1` } },
      { near: { account: 'club.testnet', codeHash: `1${H}` } },
      { near: { account: 'club.testnet', codeHash: '0OIl' } },
      { near: { account: 'club.testnet', codeHash: 7 } },
      { near: [] },
      'x',
      null,
    ]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
    // The largest request with the most labels still fits with the facts.
    const big = { ...APPROVE_REQUEST, bytes: new Uint8Array(SIGN_MESSAGE_MAX_BYTES), partnerLabels: ['x'.repeat(APPROVAL_LABELS_MAX_BYTES)] };
    expect(parseWindowMessage({ ...big, partnerLabelFacts: { near: { account: `${'a'.repeat(56)}.testnet`, codeHash: H } } }, ['hana:approve-request'])).not.toBeNull();
  });

  it('approve-request carries up to 192 KiB, other messages only 8 KiB', () => {
    expect(parseWindowMessage({ ...APPROVE_REQUEST, bytes: new Uint8Array(150_000) }, ['hana:approve-request'])).not.toBeNull();
    expect(parseWindowMessage({ ...AUTH_PARAMS, appName: 'x'.repeat(200) }, ['hana:auth-params'])).not.toBeNull();
    expect(parseWindowMessage({ ...VALID_WINDOW['hana:hello'], sdk: '1'.repeat(33) }, ['hana:hello'])).toBeNull();
  });

  it('approve-request allows raw on either chain, and an empty context for messages, typed data and raw', () => {
    const ok = (change: Record<string, unknown>) => parseWindowMessage({ ...APPROVE_REQUEST, ...change }, ['hana:approve-request']);
    expect(ok({ kind: 'raw', chain: 'evm', address: EVM, context: {}, bytes: new Uint8Array(32) })).not.toBeNull();
    expect(ok({ kind: 'raw', context: {} })).not.toBeNull();
    expect(ok({ kind: 'stellar_message', context: {} })).not.toBeNull();
    expect(ok({ kind: 'personal_sign', chain: 'evm', address: EVM, context: {} })).not.toBeNull();
    expect(ok({ kind: 'eip712', chain: 'evm', address: EVM, context: {} })).not.toBeNull();
    expect(ok({ kind: 'evm_tx', chain: 'evm', address: EVM, context: { chainId: 1 } })).not.toBeNull();
    expect(ok({ kind: 'eip712', chain: 'evm', address: EVM, context: { chainId: 1 } })).toBeNull();
  });

  it('origins are exact URL origins', () => {
    expect(isOrigin('https://a.example')).toBe(true);
    expect(isOrigin('http://localhost:5173')).toBe(true);
    expect(isOrigin('https://A.example')).toBe(false);
    expect(isOrigin('https://a.example:443')).toBe(false);
    expect(isOrigin('javascript:alert(1)')).toBe(false);
    expect(isOrigin('null')).toBe(false);
  });

  it('fuzz: random mutations never throw and never produce an invalid accepted message', () => {
    const values: unknown[] = [null, undefined, 0, -1, 1.5, 2 ** 53, '', 'x', [], {}, new Uint8Array(0), new Uint8Array(32), new Uint8Array(33), true, '0x', G, EVM];
    let seed = 12345;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 3000; i++) {
      const t = TYPES[rand(TYPES.length)]!;
      const m: Record<string, unknown> = { ...VALID_WINDOW[t] };
      const keys = Object.keys(m);
      const k = rand(3) === 0 ? `k${rand(5)}` : keys[rand(keys.length)]!;
      m[k] = values[rand(values.length)];
      const out = parseWindowMessage(m, TYPES);
      if (out !== null) expect(parseWindowMessage(out, [out.t])).toEqual(out);
      expect(() => parsePortRequest({ v: 1, id: 'f', method: PORT_METHODS[rand(PORT_METHODS.length)], params: m })).not.toThrow();
    }
  });
});

describe('approval content', () => {
  const parsed = (method: (typeof PORT_METHODS)[number]) => parsePortRequest(req(method, VALID_PARAMS[method])) as Extract<PortRequest, { method: 'hana_signRaw' }>;

  it('Stellar tx: the envelope bytes with the passphrase as context', () => {
    const r = parsePortRequest(req('stellar_signTransaction', VALID_PARAMS.stellar_signTransaction))!;
    const c = approvalContent(r as never);
    expect(toHex(c.bytes)).toBe('0000000201020304');
    expect(c.context).toEqual({ networkPassphrase: TESTNET });
    expect(approvalChain(r as never)).toBe('stellar');
  });

  it('EVM tx: the unsigned signing payload with the chain id as context', () => {
    const r = parsePortRequest(req('eth_signTransaction', { tx: TX }))!;
    const c = approvalContent(r as never);
    expect(toHex(c.bytes)).toBe(toHex(evmTxSigningPayload(parseEvmTxRequest(TX))));
    expect(c.context).toEqual({ chainId: 11155111 });
    expect(approvalContextString('evm', c.context)).toBe('11155111');
  });

  it('messages, typed data and raw: their bytes, no context', () => {
    expect(toHex(approvalContent(parsePortRequest(req('personal_sign', ['0x6869', EVM]))! as never).bytes)).toBe('6869');
    expect(new TextDecoder().decode(approvalContent(parsePortRequest(req('eth_signTypedData_v4', [EVM, '{"a":1}']))! as never).bytes)).toBe('{"a":1}');
    expect(toHex(approvalContent(parsePortRequest(req('stellar_signMessage', { message: 'hi' }))! as never).bytes)).toBe('6869');
    const raw = parsed('hana_signRaw');
    expect(approvalContent(raw)).toEqual({ bytes: new Uint8Array(32), context: {} });
    expect(approvalChain(raw)).toBe('evm');
  });

  it('the digest binds the content: popup and vault compute the same one', () => {
    const r = parsePortRequest(req('stellar_signTransaction', VALID_PARAMS.stellar_signTransaction))!;
    const { bytes, context } = approvalContent(r as never);
    const input: ApprovalDigestInput = { id: newRequestId(), kind: APPROVAL_KIND[r.method as 'stellar_signTransaction'], chain: 'stellar', address: G, parentOrigin: 'https://partner.example', context, bytes };
    expect(toHex(approvalDigest(input))).toBe(toHex(approvalDigest({ ...input, bytes: Uint8Array.from(bytes) })));
    expect(toHex(approvalDigest({ ...input, context: { networkPassphrase: 'Public Global Stellar Network ; September 2015' } }))).not.toBe(toHex(approvalDigest(input)));
  });

  it('refuses an eth_signTransaction chainId over Number.MAX_SAFE_INTEGER at parse time', () => {
    const tx = (chainId: string) => parsePortRequest(req('eth_signTransaction', { tx: { ...TX, chainId } }));
    expect(tx('0xffffffffffffff')).toBeNull();
    expect(tx(`0x${(BigInt(Number.MAX_SAFE_INTEGER) + 1n).toString(16)}`)).toBeNull();
    const max = tx(`0x${Number.MAX_SAFE_INTEGER.toString(16)}`);
    expect(max).not.toBeNull();
    expect(approvalContent(max as never).context).toEqual({ chainId: Number.MAX_SAFE_INTEGER });
  });

  describe('the largest sign request of each method still fits what it turns into', () => {
    // The largest n for which build(n) passes parsePortRequest (accepted sizes are a prefix: binary search).
    const largest = (build: (n: number) => unknown): Extract<PortRequest, { method: 'hana_signRaw' }> => {
      let lo = 0;
      let hi = SIGN_MESSAGE_MAX_BYTES * 2;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (parsePortRequest(build(mid)) !== null) lo = mid;
        else hi = mid - 1;
      }
      const r = parsePortRequest(build(lo));
      expect(r).not.toBeNull();
      expect(parsePortRequest(build(lo + 4))).toBeNull();
      return r as never;
    };
    const b64 = (n: number) => base64Encode(new Uint8Array(Math.floor((n * 3) / 4)));
    const id = 'i'.repeat(64);

    it.each([
      ['stellar_signTransaction', (n: number) => req('stellar_signTransaction', { xdr: b64(n), networkPassphrase: TESTNET, address: G }, id)],
      ['stellar_signAuthEntry', (n: number) => req('stellar_signAuthEntry', { preimageXdr: b64(n), networkPassphrase: TESTNET, address: G }, id)],
      ['stellar_signMessage (bytes)', (n: number) => req('stellar_signMessage', { message: new Uint8Array(n), address: G }, id)],
      ['stellar_signMessage (multi-byte text)', (n: number) => req('stellar_signMessage', { message: '€'.repeat(n), address: G }, id)],
      ['personal_sign', (n: number) => req('personal_sign', [`0x${'ab'.repeat(n)}`, EVM], id)],
      ['eth_signTypedData_v4', (n: number) => req('eth_signTypedData_v4', [EVM, '€'.repeat(n)], id)],
      ['eth_signTransaction', (n: number) => req('eth_signTransaction', { tx: { ...TX, data: `0x${'ab'.repeat(n)}` } }, id)],
    ] as const)('%s → hana:approve-request with the longest app name and origin', (_, build) => {
      const r = largest(build);
      const { bytes, context } = approvalContent(r);
      const chain = approvalChain(r);
      const msg = {
        ...APPROVE_REQUEST,
        appName: '€'.repeat(200),
        parentOrigin: `https://${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.example:65535`,
        kind: APPROVAL_KIND[r.method],
        chain,
        address: chain === 'evm' ? EVM : G,
        bytes,
        context,
        position: 1000,
        queued: 1000,
      };
      expect(parseWindowMessage(msg, ['hana:approve-request'])).not.toBeNull();
    });

    it('the signed envelope of the largest stellar_signTransaction fits the reply cap', () => {
      const r = largest((n) => req('stellar_signTransaction', { xdr: b64(n), networkPassphrase: TESTNET, address: G }, id));
      // The signed envelope is the input plus one DecoratedSignature (4-byte hint, 4-byte length, 64-byte signature).
      const signed = base64Encode(new Uint8Array(approvalContent(r).bytes.length + 72));
      expect(parsePortReply({ v: 1, id, result: { signedTxXdr: signed, signerAddress: G } }, 'stellar_signTransaction')).not.toBeNull();
    });
  });

  it('request ids are 128-bit random hex', () => {
    const a = newRequestId();
    expect(a).toMatch(/^[0-9a-f]{32}$/u);
    expect(newRequestId()).not.toBe(a);
  });
});

describe('vault BroadcastChannel', () => {
  it('accepts counter, logout and revoked outcomes only', () => {
    expect(parseVaultBroadcast({ v: 1, t: 'counter', shareId: new Uint8Array(16), counter: 4 })).not.toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'logout' })).not.toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'revoked', shareId: new Uint8Array(16) })).not.toBeNull();
    // A revocation names the share it ends (tabs holding another share keep theirs).
    expect(parseVaultBroadcast({ v: 1, t: 'revoked' })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'revoked', shareId: new Uint8Array(15) })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'revoked', shareId: new Uint8Array(16), counter: 1 })).toBeNull();
    // D695: a revocation (not an expiry) is announced as `signedOut` first, in the same shape; `revoked` keeps its own.
    expect(parseVaultBroadcast({ v: 1, t: 'signedOut', shareId: new Uint8Array(16) })).toEqual({ v: 1, t: 'signedOut', shareId: new Uint8Array(16) });
    expect(parseVaultBroadcast({ v: 1, t: 'signedOut' })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'signedOut', shareId: new Uint8Array(15) })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'revoked', shareId: new Uint8Array(16), reason: 'signed_out' })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'logout', shareId: new Uint8Array(16) })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'counter', shareId: new Uint8Array(15), counter: 4 })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'logout', prk: new Uint8Array(32) })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'unlocked', ks: new Uint8Array(32) })).toBeNull();
    expect(parseVaultBroadcast({ t: 'logout' })).toBeNull();
  });

  it('`links` (a tab relayed a link change) carries nothing: any data with it is refused', () => {
    expect(parseVaultBroadcast({ v: 1, t: 'links' })).toEqual({ v: 1, t: 'links' });
    expect(parseVaultBroadcast({ v: 1, t: 'links', methods: [] })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'links', path: 's#google#1#0' })).toBeNull();
    expect(parseVaultBroadcast({ v: 1, t: 'links', shareId: new Uint8Array(16) })).toBeNull();
    expect(parseVaultBroadcast({ v: 2, t: 'links' })).toBeNull();
    expect(parseVaultBroadcast({ t: 'links' })).toBeNull();
  });
});

describe('hana:approve-answered and hana:approve-confirms (D1054)', () => {
  const id = newRequestId();
  it.each(['approved', 'rejected', 'not_recorded'])('accepts outcome %s (D1064: not_recorded)', (outcome) => {
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-answered', id, outcome }, ['hana:approve-answered'])).not.toBeNull();
  });
  it.each([
    [{ v: 1, t: 'hana:approve-answered', id }],
    [{ v: 1, t: 'hana:approve-answered', id, outcome: 'cancelled' }],
    [{ v: 1, t: 'hana:approve-answered', id, outcome: 'not_saved' }],
    [{ v: 1, t: 'hana:approve-answered', id, outcome: true }],
    [{ v: 1, t: 'hana:approve-answered', id: 'x', outcome: 'approved' }],
    [{ v: 1, t: 'hana:approve-answered', id, outcome: 'approved', extra: 1 }],
    [{ v: 1, t: 'hana:approve-confirms', id }],
  ])('refuses %j', (m) => {
    expect(parseWindowMessage(m, ['hana:approve-answered', 'hana:approve-confirms'])).toBeNull();
  });
  it('a receiver that does not list them (an older page) drops them', () => {
    const older = ['hana:approve-request', 'hana:consent-request', 'hana:approve-close', 'hana:approve-wait', 'hana:email-revoked'] as const;
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-answered', id, outcome: 'approved' }, older)).toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-confirms' }, older)).toBeNull();
  });
});

describe('hana:approve-wait (quiet sign-in piece 2, D1009)', () => {
  it.each(['loading', 'slow', 'done'])('accepts state %s', (state) => {
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-wait', state }, ['hana:approve-wait'])).not.toBeNull();
  });
  it.each([
    [{ v: 1, t: 'hana:approve-wait' }],
    [{ v: 1, t: 'hana:approve-wait', state: 'failed' }],
    [{ v: 1, t: 'hana:approve-wait', state: 'loading', id: 'x' }],
    [{ v: 1, t: 'hana:approve-wait', state: 'loading', bytes: new Uint8Array(1) }],
    [{ v: 1, t: 'hana:approve-waiting', state: 'loading' }],
  ])('refuses %j', (m) => {
    expect(parseWindowMessage(m, ['hana:approve-wait', 'hana:approve-waiting'])).toBeNull();
  });
  it('is not taken where a receiver does not list it', () => {
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-wait', state: 'loading' }, ['hana:approve-request', 'hana:approve-close'])).toBeNull();
  });
});

describe('hana:approve-app and hana:approve-cancel (the waiting window’s layout, D1245)', () => {
  const app = { v: 1, t: 'hana:approve-app', appName: 'Partner', parentOrigin: 'https://partner.example' };
  const types = ['hana:approve-app', 'hana:approve-cancel'] as const;
  it.each([
    [{}],
    [{ testApp: true }],
    [{ testApp: true, mainnetDemo: true }],
    [{ logoUrl: `https://files.example/logos/app_abc/${'0f'.repeat(32)}.png` }],
    [{ frame: { top: null } }],
  ])('accepts who is asking with %j', (more) => {
    expect(parseWindowMessage({ ...app, ...more }, types)).not.toBeNull();
  });
  it.each([
    [{ ...app, appName: undefined }],
    [{ ...app, parentOrigin: 'partner.example' }],
    [{ ...app, parentOrigin: 'https://partner.example/path' }],
    [{ ...app, testApp: false }],
    [{ ...app, mainnetDemo: true }],
    [{ ...app, logoUrl: 'javascript:alert(1)' }],
    [{ ...app, frame: { top: 'nowhere' } }],
    // Nothing of a request, and no address, fits in it.
    [{ ...app, address: '0x0000000000000000000000000000000000000001' }],
    [{ ...app, id: newRequestId() }],
    [{ ...app, bytes: new Uint8Array(1) }],
    [{ v: 1, t: 'hana:approve-cancel', id: newRequestId() }],
  ])('refuses %j', (m) => {
    expect(parseWindowMessage(m, types)).toBeNull();
  });
  it('a receiver that does not list them (an older page or vault) drops them', () => {
    expect(parseWindowMessage(app, ['hana:approve-request', 'hana:approve-wait', 'hana:approve-close'])).toBeNull();
    expect(parseWindowMessage({ v: 1, t: 'hana:approve-cancel' }, ['hana:approve-hello', 'hana:approve-bye', 'hana:approve-waiting'])).toBeNull();
  });
});

describe('hana_signEarly and hana:approve-early (a message while the wallet loads, D1245)', () => {
  const near = { message: 'hello', recipient: 'app.example', nonce: base64Encode(new Uint8Array(32)) };
  it.each([
    [{ method: 'personal_sign', params: ['0x6869'] }],
    [{ method: 'stellar_signMessage', params: { message: 'hi' } }],
    [{ method: 'stellar_signMessage', params: { message: new Uint8Array([1]), address: G } }],
    [{ method: 'near_signMessage', params: near }],
  ])('takes %j', (p) => {
    expect(parsePortRequest(req('hana_signEarly', p))?.params).toEqual(p);
  });
  it.each([
    [{ method: 'personal_sign', params: ['0x6869', EVM] }],
    [{ method: 'personal_sign', params: ['hi'] }],
    [{ method: 'eth_signTypedData_v4', params: [EVM, '{}'] }],
    [{ method: 'eth_signTransaction', params: { tx: TX } }],
    [{ method: 'hana_signRaw', params: { chain: 'evm', digest: new Uint8Array(32) } }],
    [{ method: 'stellar_signMessage', params: { message: 'hi', kind: 'x' } }],
    [{ method: 'near_signMessage', params: { ...near, nonce: 'AAAA' } }],
    [{ method: 'stellar_signMessage', params: { message: 'hi' }, popupOpened: true }],
    [{ method: 'constructor', params: {} }],
    [undefined],
  ])('refuses %j', (p) => {
    expect(parsePortRequest(req('hana_signEarly', p))).toBeNull();
  });
  it('never carries popupOpened, and has the ordinary size limit: one that is too long is refused here, before it is sent', () => {
    const p = { method: 'stellar_signMessage', params: { message: 'hi' } };
    expect(parsePortRequest({ ...req('hana_signEarly', p), popupOpened: true })).toBeNull();
    expect(parsePortRequest(req('hana_signEarly', { method: 'stellar_signMessage', params: { message: 'x'.repeat(9000) } }))).toBeNull();
  });
  it('its answer: wait, or that method’s own answer', () => {
    const ok = (result: unknown) => parsePortReply({ v: 1, id: 'a', result }, 'hana_signEarly') !== null;
    const sig = `0x${'ab'.repeat(65)}`;
    expect([ok({ wait: true }), ok({ method: 'personal_sign', result: sig }), ok({ method: 'stellar_signMessage', result: { signedMessage: base64Encode(new Uint8Array(64)), signerAddress: G } })]).toEqual([true, true, true]);
    expect([ok({ wait: false }), ok({ wait: true, method: 'personal_sign', result: sig }), ok({ method: 'stellar_signMessage', result: sig }), ok({ method: 'hana_logout', result: null }), ok(null)]).toEqual([false, false, false, false, false]);
  });
  const m = { v: 1, t: 'hana:approve-early', id: newRequestId(), kind: 'personal_sign', bytes: new Uint8Array([1]) };
  it.each([
    [{ ...m, kind: 'evm_tx' }],
    [{ ...m, kind: 'raw' }],
    [{ ...m, kind: 'solana_message' }],
    [{ ...m, bytes: new Uint8Array(0) }],
    [{ ...m, bytes: new Uint8Array(4097) }],
    [{ ...m, bytes: 'hello' }],
    [{ ...m, id: 'x' }],
    // No address and nothing else of a request fits in it.
    [{ ...m, address: EVM }],
    [{ ...m, context: {} }],
  ])('the window’s message refuses %j', (bad) => {
    expect(parseWindowMessage(m, ['hana:approve-early'])).not.toBeNull();
    expect(parseWindowMessage(bad, ['hana:approve-early'])).toBeNull();
  });
  it('a page that does not list it (an older one) drops it', () => {
    expect(parseWindowMessage(m, ['hana:approve-request', 'hana:approve-wait', 'hana:approve-close'])).toBeNull();
  });
});
