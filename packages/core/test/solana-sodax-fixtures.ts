// Sodax deposits on Solana mainnet built for a user whose seed the tests hold (solana-fixtures.ts USER_SEED), never
// signed or sent: the real SDK-shaped deposits of sodax-solana-deposits.json re-made for that user (the same builder as
// sodax-solana-deposit.test.ts, which first rebuilds each real one byte for byte), with hub calls to Base.
import { keccak_256 } from '@noble/hashes/sha3';
import { base58 } from '@scure/base';
import { type Hex, encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters } from 'viem';
import { base64Decode, toHex } from '../src/bytes.ts';
import { type SolanaMessage, decodeSolanaTransaction } from '../src/solana/codec.ts';
import { solanaTokenAccount } from '../src/solana/token.ts';
import { SODAX, sodaxHubWalletOf } from '../src/sodax-deposit.ts';
import { REVIEWED_SODAX_LISTING } from '../src/sodax-hub-assets.ts';
import REAL from './fixtures/sodax-solana-deposits.json' with { type: 'json' };
import { USER_ADDRESS } from './solana-fixtures.ts';
import { EVM_USER, HUB_APPROVE_ABI, HUB_TRANSFER_ABI, HUB_VAULT_ABI, WALLETS } from './sodax-subjects.ts';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const NOW_MS = Date.UTC(2026, 11, 18, 12);
const DEADLINE = BigInt(NOW_MS / 1000 + 600);
/** The session's own wallets, Solana's the seed's address. */
export const SOLANA_WALLETS = { ...WALLETS, solana: USER_ADDRESS } as const;
export const BASE_USDC_HUB: Hex = '0x72E852545B024ddCbc5b70C1bCBDAA025164259C';
const BASE_ETH_HUB: Hex = '0x70178089842Be7f8E4726b33F0D1569dB8021fAa';
const SOL_HUB = REVIEWED_SODAX_LISTING.solana!.native.sodaxHubAsset as Hex;
const SOL_USDC_HUB = REVIEWED_SODAX_LISTING.solana!.tokens[USDC_MINT]!.sodaxHubAsset as Hex;

export const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.replace(/^0x/u, ''), 'hex'));

function shortvec(n: number): number[] {
  const out: number[] = [];
  do {
    out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>>= 7;
  } while (n > 0);
  return out;
}
/** The wire bytes of a message (legacy or v0, no lookup table): the codec only decodes. */
export function encodeMessage(m: SolanaMessage): Uint8Array {
  const out: number[] = [];
  if (m.version === 0) out.push(0x80);
  out.push(m.header.numRequiredSignatures, m.header.numReadonlySigned, m.header.numReadonlyUnsigned);
  out.push(...shortvec(m.accountKeys.length));
  for (const k of m.accountKeys) out.push(...k);
  out.push(...m.recentBlockhash);
  out.push(...shortvec(m.instructions.length));
  for (const ix of m.instructions) out.push(ix.programIndex, ...shortvec(ix.accounts.length), ...ix.accounts, ...shortvec(ix.data.length), ...ix.data);
  if (m.version === 0) out.push(...shortvec(m.lookupTables));
  return Uint8Array.from(out);
}

type Mutable = { -readonly [K in keyof SolanaMessage]: any };
/** A writable copy of a message, changed by `f`. */
export const changed = (m: SolanaMessage, f: (t: Mutable) => void): SolanaMessage => {
  const t = structuredClone(m) as Mutable;
  f(t);
  return t as SolanaMessage;
};
const keyIndex = (m: SolanaMessage, address: string): number => m.accountKeys.findIndex((k) => base58.encode(k) === address);
const swapKey = (m: SolanaMessage, from: string, to: string) => changed(m, (t) => (t.accountKeys[keyIndex(m, from)] = base58.decode(to)));
function transferData(o: { amount: bigint; to: Uint8Array; hash: Uint8Array }): Uint8Array {
  const b = Buffer.alloc(76);
  b.write('a334c8e78c0345ba', 0, 'hex');
  b.writeBigUInt64LE(o.amount, 8);
  b.writeUInt32LE(20, 16);
  Buffer.from(o.to).copy(b, 20);
  b.writeUInt32LE(32, 40);
  Buffer.from(o.hash).copy(b, 44);
  return Uint8Array.from(b);
}
/** The compute-unit price instruction (tag 3, micro-lamports per unit) set to `price`. */
export const withPrice = (m: SolanaMessage, price: bigint) =>
  changed(m, (t) => {
    const d = Buffer.alloc(9);
    d.writeUInt8(3, 0);
    d.writeBigUInt64LE(price, 1);
    t.instructions[1].data = Uint8Array.from(d);
  });

const INTENTS = parseAbi([
  'function createIntent((uint256 intentId, address creator, address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, uint256 deadline, bool allowPartialFill, uint256 srcChain, uint256 dstChain, bytes srcAddress, bytes dstAddress, address solver, bytes data) intent)',
]);
const CALLS = parseAbiParameters('(address,uint256,bytes)[]');

function swapDetails(user: string, hubAsset: Hex, amount: bigint, outputToken: Hex, minOutputAmount: bigint, dstAddress: string = EVM_USER): Hex {
  const approve = encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [SODAX.intents as Hex, amount] });
  const intent = encodeFunctionData({
    abi: INTENTS,
    functionName: 'createIntent',
    args: [
      {
        intentId: 7n,
        creator: sodaxHubWalletOf('solana', user) as Hex,
        inputToken: hubAsset,
        outputToken,
        inputAmount: amount,
        minOutputAmount,
        deadline: DEADLINE,
        allowPartialFill: false,
        srcChain: 1n,
        dstChain: 30n,
        srcAddress: `0x${toHex(base58.decode(user))}` as Hex,
        dstAddress: dstAddress.toLowerCase() as Hex,
        solver: '0x0000000000000000000000000000000000000000',
        data: '0x',
      },
    ],
  });
  return encodeAbiParameters(CALLS, [[[hubAsset, 0n, approve], [SODAX.intents as Hex, 0n, intent]]]);
}
function bridgeDetails(amount: bigint, recipient: string = EVM_USER): Hex {
  const v = SODAX.bridge.vault as Hex;
  const withdrawn = amount * 10n ** 12n;
  return encodeAbiParameters(CALLS, [
    [
      [SOL_USDC_HUB, 0n, encodeFunctionData({ abi: HUB_APPROVE_ABI, functionName: 'approve', args: [v, amount] })],
      [v, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'deposit', args: [SOL_USDC_HUB, amount] })],
      [v, 0n, encodeFunctionData({ abi: HUB_VAULT_ABI, functionName: 'withdraw', args: [BASE_USDC_HUB, withdrawn] })],
      [SODAX.bridge.hubAssetManager as Hex, 0n, encodeFunctionData({ abi: HUB_TRANSFER_ABI, functionName: 'transfer', args: [BASE_USDC_HUB, recipient.toLowerCase() as Hex, amount, '0x'] })],
    ],
  ]);
}

type Real = (typeof REAL.transactions)[number];
const real = (prefix: string): Real => REAL.transactions.find((t) => t.signature.startsWith(prefix))!;
const SOL_REAL = real('fFCGe4g5');
const USDC_REAL = real('7GemBG7a');

/** A real SDK-shaped deposit re-made for `signer`: its key (and token account), the amount, `to` and the hash. */
export function remade(kind: 'sol' | 'usdc', o: { signer?: string; amount: bigint; details: Hex }): SolanaMessage {
  const signer = o.signer ?? USER_ADDRESS;
  const m = decodeSolanaTransaction(base64Decode((kind === 'sol' ? SOL_REAL : USDC_REAL).transaction)).message;
  const from = base58.encode(m.accountKeys[0]!);
  let out = swapKey(m, from, signer);
  if (kind === 'usdc') out = swapKey(out, solanaTokenAccount(from, USDC_MINT)!, solanaTokenAccount(signer, USDC_MINT)!);
  return changed(out, (t) => (t.instructions[2].data = transferData({ amount: o.amount, to: fromHex(sodaxHubWalletOf('solana', signer)), hash: keccak_256(fromHex(o.details)) })));
}

export interface BuiltDeposit {
  readonly name: string;
  readonly reading: 'swap' | 'bridge';
  readonly message: SolanaMessage;
  readonly bytes: Uint8Array;
  readonly data: Uint8Array;
}
const built = (name: string, reading: 'swap' | 'bridge', kind: 'sol' | 'usdc', amount: bigint, details: Hex): BuiltDeposit => {
  const message = remade(kind, { amount, details });
  return { name, reading, message, bytes: encodeMessage(message), data: fromHex(details) };
};
/** 0.02 SOL (worth $6 at the fixed table's SOL), 1 USDC each way. */
export const SOL_SWAP = built('SOL → Base USDC (swap)', 'swap', 'sol', 20_000_000n, swapDetails(USER_ADDRESS, SOL_HUB, 20_000_000n, BASE_USDC_HUB, 5_000_000n));
export const USDC_SWAP = built('USDC → Base ETH (swap)', 'swap', 'usdc', 1_000_000n, swapDetails(USER_ADDRESS, SOL_USDC_HUB, 1_000_000n, BASE_ETH_HUB, 100_000_000_000_000n));
export const USDC_BRIDGE = built('USDC → Base USDC (bridge)', 'bridge', 'usdc', 1_000_000n, bridgeDetails(1_000_000n));
/** SOL_SWAP's deposit re-made for another user (`signer`), its payout to `evm`: their own deposit, with its details. */
export function solSwapFor(signer: string, evm: string): { readonly message: SolanaMessage; readonly data: Uint8Array } {
  const details = swapDetails(signer, SOL_HUB, 20_000_000n, BASE_USDC_HUB, 5_000_000n, evm);
  return { message: remade('sol', { signer, amount: 20_000_000n, details }), data: fromHex(details) };
}
/** USDC_BRIDGE re-made for another user (`signer`), paying 1 USDC to `evm` on Base: their own bridge, with its details. */
export function usdcBridgeFor(signer: string, evm: string): { readonly message: SolanaMessage; readonly bytes: Uint8Array; readonly data: Uint8Array } {
  const details = bridgeDetails(1_000_000n, evm);
  const message = remade('usdc', { signer, amount: 1_000_000n, details });
  return { message, bytes: encodeMessage(message), data: fromHex(details) };
}
export const BUILT_DEPOSITS: readonly BuiltDeposit[] = [SOL_SWAP, USDC_SWAP, USDC_BRIDGE];
/** A deposit whose details are empty (keccak256 of nothing): a deposit with no route. */
export const EMPTY_DETAILS = built('USDC, no hub calls', 'bridge', 'usdc', 1_000_000n, '0x');
/** The real deposits' messages, as their own users signed them. */
export const REAL_MESSAGES: readonly SolanaMessage[] = REAL.transactions.map((t) => decodeSolanaTransaction(base64Decode(t.transaction)).message);
