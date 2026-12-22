// The Sodax requests @sodax/sdk 2.4.0 builds for the sample partner's six tokens (fixtures/sodax-sdk-requests.json,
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
import SAMPLE_CAPTURED from './fixtures/sodax-sample-requests.json' with { type: 'json' };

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
  readonly chain: 'base' | 'stellar' | 'arbitrum' | 'optimism' | 'polygon' | 'bnb' | 'avalanche' | 'ethereum';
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
  /** Piece F2: every swap from or to Arbitrum's ETH and USDC (each fee mode), and the bridges that touch Arbitrum. */
  arbitrumSwaps: Captured[];
  arbitrumBridges: Captured[];
  /**
   * Piece F4 (Optimism, Polygon, BNB Chain, Avalanche, Ethereum): each network's tokens to and from Base's, Stellar's
   * and Arbitrum's, its first token to every other F4 network's, the fee modes to and from Base USDC, and every bridge
   * direction with a F4 vault member on one side.
   */
  f4Swaps: Captured[];
  f4Bridges: Captured[];
  /** Stage A1 of Solana and Sui mainnet: the receivers there (Solana base58, Sui 0x and 64 hex). */
  solanaUser: string;
  suiUser: string;
  /**
   * Stage A1: from Base's, Arbitrum's and Stellar's coin and USDC to Solana's SOL and USDC and Sui's SUI and USDC (no
   * fee), Base USDC to each USDC with each kind of fee, and the USDC bridge from those three to Solana and to Sui.
   */
  solsuiSwaps: Captured[];
  solsuiBridges: Captured[];
};

/**
 * The sample partner's own unsigned requests (fixtures/sodax-sample-requests.json, capture-sample-requests.mjs): its
 * buildSwap and buildBridge for ten of each input, its 1% slippage and 10-minute deadline, offline.
 */
export const SAMPLE_FIXTURES = SAMPLE_CAPTURED as unknown as {
  source: string;
  user: string;
  evmUser: string;
  deadline: string;
  swaps: (Captured & { readonly minOutput: string })[];
  bridges: (Captured & { readonly delivered: string })[];
};

/** The fixtures' clock: the deadline the SDK was given is NOW + 10 minutes (the sample's DEADLINE_SECONDS). */
export const NOW = Date.UTC(2026, 10, 6, 12);
export const EVM_USER = '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826';
export const OTHER_EVM = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
export const WALLETS = { evm: EVM_USER, stellar: USER } as const;
export const BASE_HUB_WALLET = '0xF05e4fB1A3917A7Fd722749047c2f6795Fa1368B';
export const STELLAR_HUB_WALLET = '0x00504aAc4AfF32F24E4dD77b6b81d6aF2d936B6E';
/** EVM_USER's hub wallet under Arbitrum's relay id 23: the factory's answer on both Sonic providers (2026-12-16 UTC). */
export const ARBITRUM_HUB_WALLET = '0xB55cc9d26eDB051F7182A6C4cd7e9E88f5a29dF3';
/** EVM_USER's hub wallet under each F4 network's relay id: the factory's answers on both Sonic providers (2026-12-16 about 20:40 UTC). */
export const F4_HUB_WALLETS = {
  optimism: '0x625Ca368c3792c9d88Ef3A0bC23322144AE6Ff6e',
  polygon: '0x23cfE65BbF42aeCc63495Cb17210Ba3274F6d8F4',
  bnb: '0xbC95838C1c828858B82be7C7266bc728aa4f85ad',
  avalanche: '0xFACad9370C4e65b19033230785C89E000fAa818A',
  ethereum: '0x2DdcA6D59DFdC52b8b6A38E6988950c1259E4484',
} as const;
/** Each captured EVM chain's chain id. */
export const CAPTURED_CHAIN_IDS = { base: 8453, arbitrum: 42161, optimism: 10, polygon: 137, bnb: 56, avalanche: 43114, ethereum: 1 } as const;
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
  c.chain === 'stellar' ? stellarSubject([depositOp(scArgs(c.tx as StellarCall))], o) : evmSubject({ ...(c.tx as EvmTx), ...(o.to ? { to: o.to } : {}) }, o.chainId ?? CAPTURED_CHAIN_IDS[c.chain], o.address);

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

/** A Stellar swap capture's deposit operation with its intent changed by `change` (the hub calls re-encoded around it). */
export function stellarSwapWith(c: Captured, change: (intent: Intent) => Intent): xdr.Operation {
  const args = stellarCallsWith(c, (calls) => {
    const intent = decodeFunctionData({ abi: INTENTS, data: calls[1]![2] }).args[0] as Intent;
    return [calls[0]!, [calls[1]![0], calls[1]![1], encodeIntent(change(intent))]];
  });
  return depositOp(args);
}

/**
 * A swap capture's subject with its minimum output raised far above any floor (the captures' minimums are a million
 * units of the output, next to nothing in an 18-decimal token): for a case that is about something else than the floor.
 */
export const fairSubjectOf = (c: Captured): ApprovalSubject => {
  const fair = (i: Intent): Intent => ({ ...i, minOutputAmount: 10n ** 30n });
  return c.chain === 'stellar' ? stellarSubject([stellarSwapWith(c, fair)]) : evmSubject(baseSwapWith(c, fair), CAPTURED_CHAIN_IDS[c.chain]);
};

/**
 * Sodax's single partner fee entry, as `createIntentFeeData` encodes it: `uint8(1) ‖ abi.encode(uint256 fee, address
 * receiver)`, 65 bytes. `type` and `receiverWord` replace the type byte and the receiver's whole 32-byte word (tests).
 */
export const feeEntry = (fee: bigint, receiver: string, o: { type?: number; receiverWord?: string } = {}): Hex =>
  `0x${(o.type ?? 1).toString(16).padStart(2, '0')}${fee.toString(16).padStart(64, '0')}${o.receiverWord ?? receiver.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
/** The fee receiver the SDK fixtures were captured with (capture-sodax-requests.mjs). */
export const FIXTURE_FEE_RECEIVER = '0x3333333333333333333333333333333333333333';

/** A Base capture with the deposit's spoke `to` (its hub wallet) replaced. */
export function baseDepositTo(c: Captured, hubWallet: Hex): EvmTx {
  const tx = c.tx as EvmTx;
  const [token, , amount, data] = decodeFunctionData({ abi: SPOKE, data: tx.data }).args;
  return { ...tx, data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [token, hubWallet, amount, data] }) };
}

/** One hub call: its target, its value and its calldata. */
export type HubCall = readonly [Hex, bigint, Hex];
const ERC20_APPROVE = parseAbi(['function approve(address spender, uint256 amount)']);
const VAULT = parseAbi(['function deposit(address token, uint256 amount)', 'function withdraw(address token, uint256 amount)']);
export { ERC20_APPROVE as HUB_APPROVE_ABI, SPOKE as HUB_TRANSFER_ABI, VAULT as HUB_VAULT_ABI };
const callsOf = (data: Hex): HubCall[] => (decodeAbiParameters(CALLS, data) as unknown as [HubCall[]])[0].map((c) => [c[0], c[1], c[2]] as const);
const encodeCalls = (calls: readonly HubCall[]): Hex => encodeAbiParameters(CALLS, [calls.map((c) => [c[0], c[1], c[2]] as [Hex, bigint, Hex])]);

/** The outer deposit of a Base capture: its spoke token, `to` (the hub wallet), amount and hub data. */
export interface BaseOuter {
  readonly token: Hex;
  readonly to: Hex;
  readonly amount: bigint;
  readonly data: Hex;
}
/** A Base capture with its outer deposit changed by `change` (the hub calls as they are). */
export function baseOuterWith(c: Captured, change: (o: BaseOuter) => BaseOuter): EvmTx {
  const tx = c.tx as EvmTx;
  const [token, to, amount, data] = decodeFunctionData({ abi: SPOKE, data: tx.data }).args;
  const o = change({ token, to, amount, data });
  return { ...tx, data: encodeFunctionData({ abi: SPOKE, functionName: 'transfer', args: [o.token, o.to, o.amount, o.data] }) };
}
/** A Base capture with its hub calls changed by `change` (the outer deposit as it is). */
export const baseCallsWith = (c: Captured, change: (calls: HubCall[]) => HubCall[]): EvmTx => baseOuterWith(c, (o) => ({ ...o, data: encodeCalls(change(callsOf(o.data))) }));

/** A Stellar capture's five deposit arguments with its hub calls (the fifth, bytes) changed by `change`. */
export function stellarCallsWith(c: Captured, change: (calls: HubCall[]) => HubCall[]): xdr.ScVal[] {
  const args = scArgs(c.tx as StellarCall);
  const data = `0x${Buffer.from(args[4]!.bytes()).toString('hex')}` as Hex;
  const changed = encodeCalls(change(callsOf(data)));
  return [...args.slice(0, 4), xdr.ScVal.scvBytes(Buffer.from(changed.slice(2), 'hex'))];
}

// ---- hub calls alone (a Sui deposit's `data` input, piece M5b) ----

/** The intent a swap's hub calls carry. */
export type HubIntent = Intent;
/** A swap's hub calls (a deposit's `data`) with the intent changed by `change`, the approval kept. */
export function swapDataWith(data: Hex, change: (intent: Intent) => Intent): Hex {
  const calls = callsOf(data);
  const intent = decodeFunctionData({ abi: INTENTS, data: calls[1]![2] }).args[0] as Intent;
  return encodeCalls([calls[0]!, [calls[1]![0], calls[1]![1], encodeIntent(change(intent))]]);
}
/** Hub calls (a deposit's `data`) with their list changed by `change`. */
export const callsDataWith = (data: Hex, change: (calls: HubCall[]) => HubCall[]): Hex => encodeCalls(change(callsOf(data)));
