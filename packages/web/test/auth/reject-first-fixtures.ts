// D1049 (simpler approvals, piece 3): one request of each kind the approval window shows, red and not red, as the vault
// posts them (`hana:approve-request`), for the reject-first tests (reject-first.test.ts). `red` is what the window must
// show for it: a red box in view (true) or not (false); the sweep checks the rendered page against it too.
import { encodeNearDelegateAction, encodeNearTransaction, encodeNep413Message, evmTxSigningPayload, nearImplicitPublicKey, newRequestId, parseEvmTxRequest, utf8 } from '@hana-id/core';
import { Asset, Operation } from '@stellar/stellar-base';
import { CHECK_IN, CHECK_IN_DATA, SPONSOR_CHAINS, SPONSOR_NOW_MS, TOKEN as SPONSOR_TOKEN, calldata, sponsorSubject, sponsoredApproval, sponsoredCall } from '../../../core/test/evm-sponsored-fixture.ts';
import { PAYMENT_DOC_JSON, PASSPHRASE as LABEL_PASSPHRASE, USER as LABEL_USER, paymentTx } from '../../../core/test/partner-labels-fixtures.ts';
import { ATTACKER, OTHER, PASSPHRASE, POOL, USER, addSignerOp, addr, authPreimageBytes, i128, invocation, paymentOp, txBytes } from '../../../core/test/stellar-fixtures.ts';
import { Keypair } from '@stellar/stellar-base';
import { PARTNER } from './helpers.ts';

export type Req = Record<string, unknown> & { id: string };

export const EVM_ME = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const TX = { chainId: '0xaa36a7', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: EVM_ME, value: '0xde0b6b3a7640000', data: '0x' };
const SPENDER = `0x${'33'.repeat(20)}`;
const UNLISTED = `0x${'11'.repeat(20)}`;
/** Circle's USDC on Sepolia (core known-tokens.ts). */
const USDC_SEPOLIA = '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const approveCall = (amount: bigint) => `0x095ea7b3${word(SPENDER)}${word(amount)}`;
const transferCall = (amount: bigint) => `0xa9059cbb${word(`0x${'44'.repeat(20)}`)}${word(amount)}`;

export function evmRequest(over: Record<string, unknown> = {}): Req {
  return {
    v: 1,
    t: 'hana:approve-request',
    id: newRequestId(),
    appName: 'Partner App',
    parentOrigin: PARTNER,
    kind: 'evm_tx',
    chain: 'evm',
    address: EVM_ME,
    bytes: evmTxSigningPayload(parseEvmTxRequest(TX)),
    context: { chainId: 11155111 },
    position: 1,
    queued: 1,
    ...over,
  };
}
export const evmTx = (tx: Partial<typeof TX>, over: Record<string, unknown> = {}): Req => evmRequest({ bytes: evmTxSigningPayload(parseEvmTxRequest({ ...TX, ...tx })), ...over });
/** A call to a program Journear doesn't know ("Use an unknown program", red). */
export const unknownProgram = (over: Record<string, unknown> = {}): Req => evmTx({ value: '0x0', data: '0xdeadbeef00' }, over);
/** A plain coin send (no box). */
export const coinSend = (over: Record<string, unknown> = {}): Req => evmRequest(over);

const stellarRequest = (over: Record<string, unknown> = {}): Req =>
  evmRequest({ kind: 'stellar_tx', chain: 'stellar', address: USER, bytes: txBytes([paymentOp()]), context: { networkPassphrase: PASSPHRASE }, ...over });

const typed = (json: unknown): Record<string, unknown> => ({ kind: 'eip712', context: {}, bytes: utf8(JSON.stringify(json)) });
const PERMIT_TYPES = [
  { name: 'owner', type: 'address' },
  { name: 'spender', type: 'address' },
  { name: 'value', type: 'uint256' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
];
const DOMAIN_TYPES = ['name', 'version', 'chainId', 'verifyingContract'].map((name) => ({ name, type: name === 'chainId' ? 'uint256' : name === 'verifyingContract' ? 'address' : 'string' }));
const permit = (value: string) =>
  typed({ types: { EIP712Domain: DOMAIN_TYPES, Permit: PERMIT_TYPES }, primaryType: 'Permit', domain: { name: 'USDC', version: '2', chainId: 11155111, verifyingContract: USDC_SEPOLIA }, message: { owner: EVM_ME, spender: SPENDER, value, nonce: '0', deadline: '1900000000' } });

/** A NEAR implicit account and its key (the vault's own shape for a NEAR request). */
export const NEAR_ME = 'a1'.repeat(32);
const nearKey = { type: 'ed25519' as const, bytes: nearImplicitPublicKey(NEAR_ME) };
type NearAction = Parameters<typeof encodeNearTransaction>[0]['actions'][number];
const nearTx = (actions: NearAction[], receiverId = 'bob.testnet'): Record<string, unknown> => ({
  kind: 'near_tx',
  chain: 'near',
  address: NEAR_ME,
  context: { nearNetwork: 'testnet' },
  bytes: encodeNearTransaction({ signerId: NEAR_ME, publicKey: nearKey, nonce: 1n, receiverId, blockHash: new Uint8Array(32).fill(1), actions }),
});
const nearDelegate = (actions: NearAction[], receiverId = 'guestbook.testnet'): Record<string, unknown> => ({
  kind: 'near_delegate',
  chain: 'near',
  address: NEAR_ME,
  context: { nearNetwork: 'testnet' },
  bytes: encodeNearDelegateAction({ senderId: NEAR_ME, receiverId, actions, nonce: 7n, maxBlockHeight: 277_000_600n, publicKey: nearKey }),
});
const fullAccess = (): NearAction => ({ type: 'addKey', publicKey: { type: 'ed25519', bytes: new Uint8Array(32).fill(9) }, accessKey: { nonce: 0n, permission: { type: 'fullAccess' } } }) as NearAction;
const nearMessage = (recipient: string): Record<string, unknown> => ({ kind: 'near_message', chain: 'near', address: NEAR_ME, context: {}, bytes: encodeNep413Message({ message: 'Sign in', nonce: new Uint8Array(32), recipient, callbackUrl: null }) });

const sponsored = (calls: ReturnType<typeof sponsoredCall>[]): Record<string, unknown> => {
  const s = sponsoredApproval(sponsorSubject({ calls }));
  return { kind: s.kind, chain: s.chain, address: s.address, context: s.context, bytes: s.bytes };
};
const STRANGER = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(21) as never).publicKey();

export interface Fixture {
  readonly name: string;
  readonly make: () => Req;
  /** Whether the window shows a red box for it (a request it can read), or none. */
  readonly red: boolean;
  /** Its env needs the sponsor chains (an EVM sponsored action), and its clock the fixture's. */
  readonly sponsor?: true;
  /** It can't be read: no approving button. */
  readonly unreadable?: true;
}

/** One red and one not-red request of each kind (D1049's test list), and the edge cases. */
export const FIXTURES: readonly Fixture[] = [
  { name: 'EVM transaction: a coin send', make: () => coinSend(), red: false },
  { name: 'EVM transaction: a program Journear doesn’t know', make: () => unknownProgram(), red: true },
  { name: 'EVM transaction: a token permission with no limit', make: () => evmTx({ to: UNLISTED, value: '0x0', data: approveCall(2n ** 256n - 1n) }), red: true },
  { name: 'EVM transaction: an unlisted token send', make: () => evmTx({ to: UNLISTED, value: '0x0', data: transferCall(5n) }), red: true },
  { name: 'EVM transaction: a listed token send', make: () => evmTx({ to: USDC_SEPOLIA, value: '0x0', data: transferCall(5_000_000n) }), red: false },
  { name: 'EVM transaction: a listed token permission with a limit (amber)', make: () => evmTx({ to: USDC_SEPOLIA, value: '0x0', data: approveCall(5_000_000n) }), red: false },
  { name: 'EVM sponsored action: Journear’s demo check-in', make: () => evmRequest(sponsored([sponsoredCall(CHECK_IN, CHECK_IN_DATA)])), red: false, sponsor: true },
  { name: 'EVM sponsored action: a token permission with no limit', make: () => evmRequest(sponsored([sponsoredCall(SPONSOR_TOKEN, calldata('approve(address,uint256)', SPENDER, 2n ** 256n - 1n))])), red: true, sponsor: true },
  { name: 'EVM typed data: a permit with a limit', make: () => evmRequest(permit('2500000')), red: false },
  { name: 'EVM typed data: a permit with no limit', make: () => evmRequest(permit((2n ** 256n - 1n).toString())), red: true },
  {
    name: 'EVM typed data: something Journear can’t check',
    make: () => evmRequest(typed({ types: { EIP712Domain: [{ name: 'chainId', type: 'uint256' }], Hello: [{ name: 'text', type: 'string' }] }, primaryType: 'Hello', domain: { chainId: 11155111 }, message: { text: 'hi' } })),
    red: true,
  },
  { name: 'EVM message: one Journear reads', make: () => evmRequest({ kind: 'personal_sign', context: {}, bytes: utf8('Sign in to Partner') }), red: false },
  { name: 'EVM message: one Journear can’t read (amber)', make: () => evmRequest({ kind: 'personal_sign', context: {}, bytes: new Uint8Array(48).fill(0xff) }), red: false },
  { name: 'raw signing', make: () => evmRequest({ kind: 'raw', context: {}, bytes: new Uint8Array(32).fill(7) }), red: true },
  { name: 'NEAR transaction: a transfer', make: () => evmRequest(nearTx([{ type: 'transfer', deposit: 10n ** 24n }])), red: false },
  { name: 'NEAR transaction: a full-control key', make: () => evmRequest(nearTx([fullAccess()], NEAR_ME)), red: true },
  {
    name: 'NEAR relayed action: a plain call (amber)',
    make: () => evmRequest(nearDelegate([{ type: 'functionCall', methodName: 'add_message', args: utf8('{"text":"hi"}'), gas: 30_000_000_000_000n, deposit: 0n }])),
    red: false,
  },
  { name: 'NEAR relayed action: a full-control key', make: () => evmRequest(nearDelegate([fullAccess()], NEAR_ME)), red: true },
  { name: 'NEAR message: a proof for this app', make: () => evmRequest(nearMessage('partner.example')), red: false },
  { name: 'NEAR message: a look-alike recipient name', make: () => evmRequest(nearMessage('pаrtner.example')), red: true },
  { name: 'Stellar transaction: a payment', make: () => stellarRequest(), red: false },
  { name: 'Stellar transaction: a new signer', make: () => stellarRequest({ bytes: txBytes([addSignerOp()]) }), red: true },
  { name: 'Stellar transaction: a look-alike asset (amber)', make: () => stellarRequest({ bytes: txBytes([Operation.payment({ destination: OTHER, asset: new Asset('USDC', ATTACKER), amount: '5' })]) }), red: false },
  { name: 'Stellar authorization: a program Journear can’t read', make: () => stellarRequest({ kind: 'stellar_auth_entry', bytes: authPreimageBytes(invocation(POOL, 'deposit', [addr(USER), i128(5n)])) }), red: true },
  { name: 'Stellar message', make: () => stellarRequest({ kind: 'stellar_message', context: {}, bytes: utf8('Sign in to Partner') }), red: false },
  {
    name: 'partner labels: a payment the app’s labels describe',
    make: () => evmRequest({ kind: 'stellar_tx', chain: 'stellar', address: LABEL_USER, bytes: paymentTx(), context: { networkPassphrase: LABEL_PASSPHRASE }, appName: 'Coffee Club', partnerLabels: [JSON.stringify(PAYMENT_DOC_JSON)] }),
    red: false,
  },
  {
    name: 'partner labels: a payment to an account the app hasn’t listed',
    make: () => evmRequest({ kind: 'stellar_tx', chain: 'stellar', address: LABEL_USER, bytes: paymentTx({ destination: STRANGER }), context: { networkPassphrase: LABEL_PASSPHRASE }, appName: 'Coffee Club', partnerLabels: [JSON.stringify(PAYMENT_DOC_JSON)] }),
    red: true,
  },
  { name: 'a request the window can’t read', make: () => evmRequest({ bytes: new Uint8Array([0x02, 0xc0]) }), red: true, unreadable: true },
];

/** The sponsor fixtures' env additions and clock. */
export const SPONSOR_ENV = Object.freeze({ evmSponsor: SPONSOR_CHAINS });
export { SPONSOR_NOW_MS };
