// The pieces Sodax's deposit on Solana mainnet is read with (Solana Sodax deposits, piece M6a). Pure, no network, no
// caller yet: the reader that puts them together (sodax-deposit.ts) and the two live checks come in later pieces.
//
// A Sodax deposit on Solana is three instructions, as Sodax's SDK and every real deposit read lay them out:
//   1. Compute Budget `SetComputeUnitLimit`: 5 bytes, tag 2 ‖ units u32le (at most SOLANA_MAX_COMPUTE_UNIT_LIMIT)
//   2. Compute Budget `SetComputeUnitPrice`: 9 bytes, tag 3 ‖ micro-lamports per unit u64le
//   3. the asset manager's `transfer` (Anchor): 76 bytes,
//        discriminator a334c8e78c0345ba (sha256("global:transfer")[0..8])
//        ‖ amount u64le ‖ u32le 20 ‖ `to` (the user's hub wallet on Sonic, 20 bytes) ‖ u32le 32 ‖ the details' hash
//      and exactly eleven accounts (which address belongs in each seat is the reader's rule, not this file's).
// Here: a strict decoder of each, the fee the first two allow at most, the program-data address the live upgrade check
// reads, and the message the asset manager hands Sodax's connection (what the test run must see, byte for byte).
//
// Strict, as the wire codec: a wrong length, a wrong tag or discriminator, a length field other than 20 and 32, bytes
// after the hash, any account on a compute-budget instruction, a program other than the one named, the message's
// compute-budget instructions anything but one limit then one price, or a signature-checking precompile anywhere in the
// message (each of its signatures is billed too) is a refusal with its reason. Nothing throws on
// hostile bytes; the builders throw only for a caller's bug (a wrong-sized argument).
//
// The program-data address is Solana's own address for a program's code (a program-derived address of the program id
// under the upgradeable loader). It is not a user's address: no wallet derivation changes here.
import { base58 } from '@scure/base';
import { type Bytes, bytesEqual, fromHex, toBytes } from '../bytes.ts';
import { bigIntBytes, rlpEncode } from '../signers/evm.ts';
import { SOLANA_LAMPORTS_PER_SIGNATURE, type SolanaInstruction, type SolanaMessage } from './codec.ts';
import { solanaProgramAddress } from './token.ts';

/** The Compute Budget program: sets a transaction's compute limit and its priority fee. */
export const SOLANA_COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
/** The upgradeable BPF loader: owns every upgradeable program's code (its "program data" account). */
export const SOLANA_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
/** The most compute units a transaction can ask for (the cluster's limit): a higher `SetComputeUnitLimit` is refused. */
export const SOLANA_MAX_COMPUTE_UNIT_LIMIT = 1_400_000;
/** A priority fee is priced in micro-lamports per compute unit. */
export const SOLANA_MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;

/**
 * The programs that check signatures inside an instruction (Ed25519, secp256k1, secp256r1). The cluster bills each
 * signature they check like a transaction signature, so a message with one is refused: the fee bound would be short.
 */
export const SOLANA_SIGNATURE_PRECOMPILES: readonly string[] = Object.freeze([
  'Ed25519SigVerify111111111111111111111111111',
  'KeccakSecp256k11111111111111111111111111111',
  'Secp256r1SigVerify1111111111111111111111111',
]);

/** The asset manager's `transfer`: its Anchor discriminator (hex), its data's exact size and its exact account count. */
export const SODAX_SOLANA_TRANSFER_DISCRIMINATOR_HEX = 'a334c8e78c0345ba';
export const SODAX_SOLANA_TRANSFER_DATA_BYTES = 76;
export const SODAX_SOLANA_TRANSFER_ACCOUNTS = 11;
/** The `token` of a SOL deposit in the hub message: 32 zero bytes, a new copy each call (a token deposit names its mint). */
export const sodaxSolanaNativeToken = (): Bytes => new Uint8Array(32);

const SET_COMPUTE_UNIT_LIMIT = 2;
const SET_COMPUTE_UNIT_PRICE = 3;
const COMPUTE_BUDGET = base58.decode(SOLANA_COMPUTE_BUDGET_PROGRAM);
const UPGRADEABLE_LOADER = base58.decode(SOLANA_UPGRADEABLE_LOADER);
const PRECOMPILES = SOLANA_SIGNATURE_PRECOMPILES.map((p) => base58.decode(p));
const TRANSFER_DISCRIMINATOR = fromHex(SODAX_SOLANA_TRANSFER_DISCRIMINATOR_HEX);
const U64_MAX = (1n << 64n) - 1n;

/** Why a piece of a Sodax Solana deposit doesn't decode (stable; the reader maps each to its own refusal). */
export type SodaxSolanaCodecReason =
  /** The instruction's program isn't the one this decoder reads. */
  | 'other_program'
  /** Another instruction of that program (another tag or discriminator). */
  | 'other_instruction'
  /** The wrong accounts: any on a compute-budget instruction, other than eleven on `transfer`, or an index past the keys. */
  | 'accounts'
  /** The message's compute-budget instructions aren't exactly a limit and then a price (one missing, one doubled, another order, a third). */
  | 'order'
  /** A signature-checking precompile in the message: its signatures are billed beyond the fee bound. */
  | 'precompile'
  /** The data has the wrong size, a length field other than 20 or 32, or bytes left over; a message with no signer or a program index past its keys. */
  | 'malformed'
  /** A compute-unit limit above SOLANA_MAX_COMPUTE_UNIT_LIMIT. */
  | 'limit_too_high'
  /** A `transfer` of 0. */
  | 'zero_amount';

export type SodaxSolanaCodecResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: SodaxSolanaCodecReason };

const refuse = (reason: SodaxSolanaCodecReason): { readonly ok: false; readonly reason: SodaxSolanaCodecReason } => ({ ok: false, reason });

function uintLe(b: Uint8Array, at: number, n: number): bigint {
  let v = 0n;
  for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[at + i] as number);
  return v;
}

/** One compute-budget instruction this file reads: the limit or the price. */
export type SolanaComputeBudgetSetting = { readonly kind: 'limit'; readonly units: number } | { readonly kind: 'price'; readonly microLamportsPerUnit: bigint };

/**
 * One Compute Budget instruction's data: exactly `SetComputeUnitLimit` (5 bytes, at most the cluster's limit) or
 * `SetComputeUnitPrice` (9 bytes). Every other instruction (`RequestHeapFrame`, `SetLoadedAccountsDataSizeLimit`, the
 * old `RequestUnits`) is `other_instruction`; a wrong size `malformed`. Pure.
 */
export function decodeSolanaComputeBudgetData(data: Uint8Array): SodaxSolanaCodecResult<{ readonly setting: SolanaComputeBudgetSetting }> {
  const tag = data[0];
  if (tag === SET_COMPUTE_UNIT_LIMIT) {
    if (data.length !== 5) return refuse('malformed');
    const units = Number(uintLe(data, 1, 4));
    if (units > SOLANA_MAX_COMPUTE_UNIT_LIMIT) return refuse('limit_too_high');
    return { ok: true, setting: { kind: 'limit', units } };
  }
  if (tag === SET_COMPUTE_UNIT_PRICE) {
    if (data.length !== 9) return refuse('malformed');
    return { ok: true, setting: { kind: 'price', microLamportsPerUnit: uintLe(data, 1, 8) } };
  }
  return data.length === 0 ? refuse('malformed') : refuse('other_instruction');
}

/** What a deposit's compute-budget pair allows: the limit, the price and the most the transaction can cost in fees. */
export interface SolanaComputeBudget {
  /** The compute-unit limit, 0 to SOLANA_MAX_COMPUTE_UNIT_LIMIT. */
  readonly units: number;
  /** The priority fee's price, in micro-lamports per compute unit (any u64). */
  readonly microLamportsPerUnit: bigint;
  /** solanaMaxFeeLamports of the two and the message's signature count. */
  readonly maxFeeLamports: bigint;
}

/**
 * The most a transaction costs in fees, in lamports: the base fee for each signature, plus the priority fee
 * ⌈units × price ÷ 1,000,000⌉ that the cluster charges on the limit asked for (not the units used). Exact bigint
 * arithmetic, so no price overflows: the cluster saturates at u64's maximum, so the true fee is never above this, as
 * long as the message checks no signatures in a precompile and sets no other compute budget (solanaComputeBudget
 * refuses both). Pure.
 */
export function solanaMaxFeeLamports(units: number, microLamportsPerUnit: bigint, signatures: number): bigint {
  if (!Number.isSafeInteger(units) || units < 0 || units > SOLANA_MAX_COMPUTE_UNIT_LIMIT) throw new RangeError('Compute-unit limit out of range');
  if (microLamportsPerUnit < 0n || microLamportsPerUnit > U64_MAX) throw new RangeError('Compute-unit price out of range');
  if (!Number.isSafeInteger(signatures) || signatures < 1) throw new RangeError('A transaction has at least one signature');
  const micro = BigInt(units) * microLamportsPerUnit;
  const priority = (micro + SOLANA_MICRO_LAMPORTS_PER_LAMPORT - 1n) / SOLANA_MICRO_LAMPORTS_PER_LAMPORT;
  return SOLANA_LAMPORTS_PER_SIGNATURE * BigInt(signatures) + priority;
}

/** The program an instruction calls, or undefined for an index past the keys. */
const programOf = (message: SolanaMessage, ix: SolanaInstruction): Bytes | undefined => message.accountKeys[ix.programIndex];

/**
 * The message's compute budget, read from the whole message: its Compute Budget instructions, wherever they sit, must be
 * exactly a `SetComputeUnitLimit` and then a `SetComputeUnitPrice` (Sodax's SDK order), each with no accounts; one
 * missing, doubled, out of order or a third is `order`, another Compute Budget instruction is refused with its reason.
 * A signature-checking precompile anywhere is `precompile`. With both, `maxFeeLamports` is never below what the cluster
 * charges: the message's own signatures, no others, and the priority fee on the limit. Where the instructions must sit
 * is the reader's rule. Pure.
 */
export function solanaComputeBudget(message: SolanaMessage): SodaxSolanaCodecResult<{ readonly budget: SolanaComputeBudget }> {
  const signatures = message.header.numRequiredSignatures;
  if (!Number.isSafeInteger(signatures) || signatures < 1) return refuse('malformed');
  const settings: SolanaComputeBudgetSetting[] = [];
  for (const ix of message.instructions) {
    const program = programOf(message, ix);
    // A program can't come from a lookup table: an index past the keys is a message the cluster refuses.
    if (program === undefined) return refuse('malformed');
    if (PRECOMPILES.some((p) => bytesEqual(program, p))) return refuse('precompile');
    if (!bytesEqual(program, COMPUTE_BUDGET)) continue;
    if (ix.accounts.length !== 0) return refuse('accounts');
    const d = decodeSolanaComputeBudgetData(ix.data);
    if (!d.ok) return d;
    settings.push(d.setting);
  }
  const [limit, price] = settings;
  if (settings.length !== 2 || limit?.kind !== 'limit' || price?.kind !== 'price') return refuse('order');
  const maxFeeLamports = solanaMaxFeeLamports(limit.units, price.microLamportsPerUnit, signatures);
  return { ok: true, budget: { units: limit.units, microLamportsPerUnit: price.microLamportsPerUnit, maxFeeLamports } };
}

/** What the asset manager's `transfer` data says. */
export interface SodaxSolanaTransferData {
  /** In the asset's smallest units (lamports for SOL), above 0, any u64. */
  readonly amount: bigint;
  /** The hub wallet the deposit is credited to on Sonic: 20 bytes. */
  readonly to: Bytes;
  /** keccak256 of the details (the hub calls) the app hands over: 32 bytes. */
  readonly hash: Bytes;
}

/**
 * The asset manager's `transfer` data: exactly 76 bytes, the discriminator, an amount above 0, a length of exactly 20
 * and `to`, a length of exactly 32 and the hash, nothing after. Another discriminator is `other_instruction`; any other
 * size or length field `malformed` (a huge length field is read as a number and compared, never followed). Pure.
 */
export function decodeSodaxSolanaTransferData(data: Uint8Array): SodaxSolanaCodecResult<{ readonly transfer: SodaxSolanaTransferData }> {
  if (data.length < 8) return refuse('malformed');
  if (!bytesEqual(data.subarray(0, 8), TRANSFER_DISCRIMINATOR)) return refuse('other_instruction');
  if (data.length !== SODAX_SOLANA_TRANSFER_DATA_BYTES) return refuse('malformed');
  if (uintLe(data, 16, 4) !== 20n || uintLe(data, 40, 4) !== 32n) return refuse('malformed');
  const amount = uintLe(data, 8, 8);
  if (amount === 0n) return refuse('zero_amount');
  return { ok: true, transfer: { amount, to: toBytes(data.subarray(20, 40)), hash: toBytes(data.subarray(44, 76)) } };
}

/** The `transfer` call: its data and its eleven accounts' addresses, in seat order. */
export interface SodaxSolanaTransferCall extends SodaxSolanaTransferData {
  /** The eleven accounts' addresses, in the order the instruction names them (32 bytes each). */
  readonly accounts: readonly Bytes[];
}

/**
 * `ix` read as the asset manager's `transfer`: its program exactly `assetManager` (the pinned program's 32 bytes, from
 * the caller), exactly eleven accounts, its data as decodeSodaxSolanaTransferData. Which address is right in each
 * seat is the reader's rule. Pure.
 */
export function sodaxSolanaTransferCall(message: SolanaMessage, ix: SolanaInstruction, assetManager: Uint8Array): SodaxSolanaCodecResult<{ readonly call: SodaxSolanaTransferCall }> {
  if (assetManager.length !== 32) throw new Error('A Solana program id is 32 bytes');
  const program = programOf(message, ix);
  if (program === undefined || !bytesEqual(program, assetManager)) return refuse('other_program');
  if (ix.accounts.length !== SODAX_SOLANA_TRANSFER_ACCOUNTS) return refuse('accounts');
  const accounts = ix.accounts.map((i) => message.accountKeys[i]);
  if (accounts.some((k) => k === undefined)) return refuse('accounts');
  const d = decodeSodaxSolanaTransferData(ix.data);
  if (!d.ok) return d;
  return { ok: true, call: { ...d.transfer, accounts: accounts as Bytes[] } };
}

/** The 32 bytes of `program`'s program-data account (where the upgradeable loader keeps its code), or null (never in practice). */
export function solanaProgramDataAddressBytes(program: Uint8Array): Bytes | null {
  if (program.length !== 32) throw new Error('A Solana program id is 32 bytes');
  return solanaProgramAddress([program], UPGRADEABLE_LOADER);
}

/** solanaProgramDataAddressBytes on a base58 program id. Throws for a malformed address. */
export function solanaProgramDataAddress(program: string): string | null {
  const a = solanaProgramDataAddressBytes(base58.decode(program));
  return a === null ? null : base58.encode(a);
}

/** The message the asset manager hands Sodax's connection for a deposit. */
export interface SodaxSolanaHubMessage {
  /** The mint's 32 bytes, or sodaxSolanaNativeToken() for SOL. */
  readonly token: Uint8Array;
  /** The signer's 32 bytes (the user's Solana address). */
  readonly from: Uint8Array;
  /** The hub wallet, 20 bytes (the `transfer`'s `to`). */
  readonly to: Uint8Array;
  /** The amount, 0 to u64's maximum. */
  readonly amount: bigint;
  /** The details' hash, 32 bytes (the `transfer`'s). */
  readonly hash: Uint8Array;
}

/**
 * The RLP list [token, from, to, amount, hash] the asset manager passes to the connection's `send_message`, as every
 * real deposit read has it (the amount a minimal big-endian scalar). What the test run must find in the inner call,
 * byte for byte. Throws for a wrong-sized field or an amount outside u64 (a caller's bug). Pure.
 */
export function sodaxSolanaHubMessage(m: SodaxSolanaHubMessage): Bytes {
  if (m.token.length !== 32 || m.from.length !== 32 || m.hash.length !== 32) throw new Error('Token, from and hash are 32 bytes');
  if (m.to.length !== 20) throw new Error('The hub wallet is 20 bytes');
  if (m.amount < 0n || m.amount > U64_MAX) throw new RangeError('Amount out of u64 range');
  return rlpEncode([toBytes(m.token), toBytes(m.from), toBytes(m.to), bigIntBytes(m.amount), toBytes(m.hash)]);
}

