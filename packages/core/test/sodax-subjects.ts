// The Sodax requests @sodax/sdk 2.2.0 builds for the sample partner's six tokens (fixtures/sodax-sdk-requests.json,
// capture-sodax-requests.mjs) as approval subjects, and ways to change one field of them: shared by the reviewed
// program calls' tests (piece 6, D1078). The same builders as sodax-deposit.test.ts's.
import { Address, Operation, xdr } from '@stellar/stellar-base';
import { type Hex, decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters, serializeTransaction } from 'viem';
import type { ApprovalSubject } from '../src/approval.ts';
import { STELLAR_MAINNET_PASSPHRASE } from '../src/networks.ts';
import { SODAX } from '../src/sodax-deposit.ts';
import { USER, feeBumpBytes, i128, invocation, sorobanData, sourceAuth, txBytes } from './stellar-fixtures.ts';
// A module import, not a file read: the window's tests (happy-dom) load this too.
import CAPTURED from './fixtures/sodax-sdk-requests.json' with { type: 'json' };

export interface EvmTx {
  readonly to: Hex;
  readonly value: string;
  readonly data: Hex;
}
export interface StellarCall {
  readonly to: string;
  /** The deposit call's five arguments, as the SDK's buildDepositCall gives them (base64 ScVal XDR). */
  readonly args: readonly string[];
}
export interface Captured {
  readonly name: string;
  readonly chain: 'base' | 'stellar';
  readonly amount: string;
  readonly tx: EvmTx | StellarCall;
  readonly fee?: 'none' | 'percentage' | 'amount';
  readonly feeAmount?: string;
}
export const SDK_FIXTURES = CAPTURED as unknown as {
  source: string;
  user: string;
  evmUser: string;
  deadline: string;
  swaps: Captured[];
  bridges: Captured[];
};

/** The fixtures' clock: the deadline the SDK was given is NOW + 10 minutes (the sample's DEADLINE_SECONDS). */
export const NOW = Date.UTC(2026, 10, 6, 12);
export const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
export const OTHER_EVM = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
export const WALLETS = { evm: EVM_USER, stellar: USER } as const;
export const BASE_HUB_WALLET = '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B';
export const STELLAR_HUB_WALLET = '0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E';
export const AM_STELLAR = SODAX.assetManagers.stellar;
export const AM_BASE = SODAX.assetManagers.evm[8453] as Hex;

export const NO_FEE_SWAPS = SDK_FIXTURES.swaps.filter((s) => s.fee === 'none');
export const FEE_SWAPS = SDK_FIXTURES.swaps.filter((s) => s.fee !== 'none');
export const swapFixture = (name: string, fee = 'none'): Captured => SDK_FIXTURES.swaps.find((s) => s.name === name && s.fee === fee)!;
export const bridgeFixture = (name: string): Captured => SDK_FIXTURES.bridges.find((s) => s.name === name)!;

export const evmSubject = (tx: EvmTx, chainId = 8453, address = EVM_USER): ApprovalSubject => ({
  kind: 'evm_tx',
  chain: 'evm',
  address,
  context: { chainId },
  bytes: Buffer.from(serializeTransaction({ type: 'eip1559', chainId, nonce: 1, maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 1n, gas: 300_000n, to: tx.to, value: BigInt(tx.value), data: tx.data }).slice(2), 'hex'),
});

export const scArgs = (call: StellarCall): xdr.ScVal[] => call.args.map((a) => xdr.ScVal.fromXDR(a, 'base64'));
const amountOf = (v: xdr.ScVal) => BigInt(v.u128().lo().toString()) + (BigInt(v.u128().hi().toString()) << 64n);

/** The deposit operation, with the source-account authorization a simulation gives it (the token's transfer under it). */
export function depositOp(args: xdr.ScVal[], contract: string = AM_STELLAR): xdr.Operation {
  const token = Address.fromScVal(args[1]!).toString();
  const root = invocation(contract, 'transfer', args, [invocation(token, 'transfer', [args[0]!, new Address(contract).toScVal(), i128(amountOf(args[2]!))])]);
  return Operation.invokeContractFunction({ contract, function: 'transfer', args, auth: [sourceAuth(root)] });
}

export const stellarSubject = (ops: xdr.Operation[], o: { passphrase?: string; feeBump?: boolean; address?: string } = {}): ApprovalSubject => {
  const bytes = txBytes(ops, { soroban: sorobanData(), fee: o.feeBump ? '1000' : '100000' });
  return { kind: 'stellar_tx', chain: 'stellar', address: o.address ?? USER, context: { networkPassphrase: o.passphrase ?? STELLAR_MAINNET_PASSPHRASE }, bytes: o.feeBump ? feeBumpBytes(bytes) : bytes };
};

export const subjectOf = (c: Captured, o: { chainId?: number; address?: string; passphrase?: string; to?: Hex } = {}): ApprovalSubject =>
  c.chain === 'base' ? evmSubject({ ...(c.tx as EvmTx), ...(o.to ? { to: o.to } : {}) }, o.chainId, o.address) : stellarSubject([depositOp(scArgs(c.tx as StellarCall))], o);

// ---- changing one field of a Base request ----

const SPOKE = parseAbi(['function transfer(address token, bytes to, uint256 amount, bytes data) payable']);
const INTENTS = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
const CALLS = parseAbiParameters('(address,uint256,bytes)[]');
type Intent = Parameters<typeof encodeIntent>[0];
function encodeIntent(intent: {
  intentId: bigint;
  creator: Hex;
  inputToken: Hex;
  outputToken: Hex;
  inputAmount: bigint;
  minOutputAmount: bigint;
  deadline: bigint;
  allowPartialFill: boolean;
  srcChain: bigint;
  dstChain: bigint;
  srcAddress: Hex;
  dstAddress: Hex;
  solver: Hex;
  data: Hex;
}): Hex {
  return encodeFunctionData({ abi: INTENTS, functionName: 'createIntent', args: [intent] });
}

/** A Base swap capture with its intent changed by `change` (the hub calls and the deposit re-encoded around it). */
export function baseSwapWith(c: Captured, change: (intent: Intent) => Intent): EvmTx {
  const tx = c.tx as EvmTx;
  const [token, to, amount, data] = decodeFunctionData({ abi: SPOKE, data: tx.data }).args;
  const [calls] = decodeAbiParameters(CALLS, data) as unknown as [[Hex, bigint, Hex][]];
  const intent = decodeFunctionData({ abi: INTENTS, data: calls[1]![2] }).args[0] as Intent;
  const changed: [Hex, bigint, Hex][] = [calls[0]!, [calls[1]![0], calls[1]![1], encodeIntent(change(intent))]];
  return { ...tx, data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [token, to, amount, encodeAbiParameters(CALLS, [changed])] }) };
}

/** A Base capture with the deposit's spoke `to` (its hub wallet) replaced. */
export function baseDepositTo(c: Captured, hubWallet: Hex): EvmTx {
  const tx = c.tx as EvmTx;
  const [token, , amount, data] = decodeFunctionData({ abi: SPOKE, data: tx.data }).args;
  return { ...tx, data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [token, hubWallet, amount, data] }) };
}
