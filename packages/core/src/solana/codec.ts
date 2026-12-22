// Solana transaction codec, phase 1 (D1095 points 1 and 12): a strict decoder of the wire format and the one rule the
// vault signs under, "a plain SOL send from the user's own address". Hand-written on @scure/base, no Solana SDK in the
// vault (the study's library choice: the official libraries sign asynchronously with WebCrypto key objects and pull a
// second copy of the curve code; they are a dev dependency of the tests only, which check this decoder against them).
//
// The wire format (what a wallet is given and what the network takes):
//   transaction = shortvec(n) ‖ n × signature(64) ‖ message
//   message     = [0x80 | version]? ‖ header(3) ‖ shortvec(k) ‖ k × key(32) ‖ recent_blockhash(32)
//                 ‖ shortvec(i) ‖ i × (program_index(1) ‖ shortvec(a) ‖ a × index(1) ‖ shortvec(d) ‖ d bytes)
//                 ‖ (v0 only) shortvec(t) ‖ t × (table_key(32) ‖ shortvec ‖ writable indexes ‖ shortvec ‖ readonly indexes)
//   header      = num_required_signatures ‖ num_readonly_signed ‖ num_readonly_unsigned
// A legacy message starts with its header (num_required_signatures < 0x80); a versioned one with 0x80 | version.
// The signature is Ed25519 over the message bytes as they are: no hash, no prefix.
//
// Strict, as the NEAR codec: a non-minimal shortvec, trailing bytes, a length or an index past the end, a duplicate
// account key, a header the network would refuse, a version other than legacy and 0, a signature count that isn't the
// header's, or anything over SOLANA_MAX_TRANSACTION_BYTES is `malformed` or `too_large`; nothing undecodable is shown
// or signed.
//
// Phase 1's rule (solanaPlainTransfer): exactly one instruction, the System Program's Transfer (u32le 2 ‖ u64le
// lamports), from the user's address (the fee payer and the only signer) to one other account, more than 0 lamports,
// laid out as every Solana library lays it out ([user, recipient, System Program], header 1/0/1), and no address
// lookup table. Everything else is refused with its own reason: other programs, more instructions (a durable nonce's
// AdvanceNonceAccount first included), v0 lookups, other fee payers or signers.
//
// Phase 3 adds the second shape, a token send (token.ts solanaTokenSend); token.ts solanaTransaction picks the rule
// a message is read by, and is what the vault, the window and the signer call.
import { base58 } from '@scure/base';
import { type Bytes, bytesEqual, toBytes } from '../bytes.ts';
import { fail } from '../decode/errors.ts';

/**
 * Solana devnet's genesis hash (base58): the vault signs only when every provider it asks answers getGenesisHash with
 * exactly this, so no manifest or provider can make "devnet" another cluster.
 */
export const SOLANA_DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
/**
 * Solana mainnet-beta's genesis hash (base58), the same rule for "mainnet": every provider asked must answer exactly
 * this. Naming it lets a check ask for mainnet; it doesn't let anything sign there (the port still takes only
 * `devnet`).
 */
export const SOLANA_MAINNET_GENESIS_HASH = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
/** A network a provider check can ask for: `devnet` (the test network) or `mainnet` (mainnet-beta). */
export type SolanaCheckNetwork = 'devnet' | 'mainnet';
/** Each network's genesis hash, the identity every provider must answer for it (frozen). */
export const SOLANA_GENESIS_HASH_OF: Readonly<Record<SolanaCheckNetwork, string>> = Object.freeze({ devnet: SOLANA_DEVNET_GENESIS_HASH, mainnet: SOLANA_MAINNET_GENESIS_HASH });
/** Whether `v` is a network a provider check can ask for (an own key of SOLANA_GENESIS_HASH_OF, nothing else). */
export const isSolanaCheckNetwork = (v: unknown): v is SolanaCheckNetwork => typeof v === 'string' && Object.hasOwn(SOLANA_GENESIS_HASH_OF, v);

/** The network's packet limit (PACKET_DATA_SIZE, 1280 − 48): no transaction is larger. */
export const SOLANA_MAX_TRANSACTION_BYTES = 1232;
/** The base fee per signature, in lamports (the cluster's fee rule): the whole fee of a request with no priority fee. */
export const SOLANA_LAMPORTS_PER_SIGNATURE = 5000n;
/** 1 SOL in lamports. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;
/** The System Program: 32 zero bytes, `11111111111111111111111111111111`. */
export const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111';
/** The System Program's Transfer instruction (its u32le discriminant). */
export const SOLANA_SYSTEM_TRANSFER = 2;

export interface SolanaInstruction {
  // Refused since Solana phase 1.
  /** Index into accountKeys (legacy and v0 alike: lookups are refused). */
  readonly programIndex: number;
  readonly accounts: readonly number[];
  readonly data: Bytes;
}

export interface SolanaMessage {
  /** `legacy`, or 0 for a v0 message. */
  readonly version: 'legacy' | 0;
  readonly header: { readonly numRequiredSignatures: number; readonly numReadonlySigned: number; readonly numReadonlyUnsigned: number };
  readonly accountKeys: readonly Bytes[];
  readonly recentBlockhash: Bytes;
  readonly instructions: readonly SolanaInstruction[];
  // Refused since Solana phase 1.
  /** v0 only: how many address lookup tables it names (any is refused). */
  readonly lookupTables: number;
}

export interface SolanaTransaction {
  readonly signatures: readonly Bytes[];
  /** The message bytes exactly as in the transaction: what is signed. */
  readonly messageBytes: Bytes;
  readonly message: SolanaMessage;
}

class Reader {
  at = 0;

  constructor(private readonly b: Uint8Array) {}

  get left(): number {
    return this.b.length - this.at;
  }

  u8(): number {
    if (this.left < 1) fail('malformed', 'The Solana bytes end early');
    return this.b[this.at++] as number;
  }

  bytes(n: number): Bytes {
    if (this.left < n) fail('malformed', 'The Solana bytes end early');
    const out = toBytes(this.b.subarray(this.at, this.at + n));
    this.at += n;
    return out;
  }

  /** Solana's compact-u16 (shortvec): 1 to 3 bytes, 7 bits each, the minimal form only, at most 0xffff. */
  shortvec(): number {
    let value = 0;
    for (let i = 0; i < 3; i++) {
      const byte = this.u8();
      value |= (byte & 0x7f) << (7 * i);
      if ((byte & 0x80) === 0) {
        // A last byte of 0 after a continuation is a second spelling of a shorter number.
        if (i > 0 && byte === 0) fail('malformed', 'A Solana length is not in its shortest form');
        if (i === 2 && byte > 0x03) fail('malformed', 'A Solana length is over 65535');
        return value;
      }
      if (i === 2) fail('malformed', 'A Solana length is over 3 bytes');
    }
    return fail('malformed', 'A Solana length is over 3 bytes');
  }
}

/** Decodes a message (legacy or v0) strictly. Throws DecodeError. */
export function decodeSolanaMessage(bytes: Uint8Array): SolanaMessage {
  if (!(bytes instanceof Uint8Array)) fail('malformed', 'The Solana message must be bytes');
  if (bytes.length > SOLANA_MAX_TRANSACTION_BYTES) fail('too_large', 'The Solana message is over the network’s size limit');
  const r = new Reader(bytes);
  let version: 'legacy' | 0 = 'legacy';
  const first = r.u8();
  let numRequiredSignatures = first;
  if (first & 0x80) {
    if ((first & 0x7f) !== 0) fail('unsupported', 'Journear reads legacy and version 0 Solana messages only');
    version = 0;
    numRequiredSignatures = r.u8();
  }
  const numReadonlySigned = r.u8();
  const numReadonlyUnsigned = r.u8();
  const keyCount = r.shortvec();
  const accountKeys: Bytes[] = [];
  for (let i = 0; i < keyCount; i++) {
    const key = r.bytes(32);
    if (accountKeys.some((k) => bytesEqual(k, key))) fail('malformed', 'A Solana account key is listed twice');
    accountKeys.push(key);
  }
  // The network's sanitize rules: a fee payer exists, it is writable, and the counts fit the keys.
  if (numRequiredSignatures < 1) fail('malformed', 'A Solana message needs a fee payer');
  if (numReadonlySigned >= numRequiredSignatures) fail('malformed', 'The Solana fee payer must be writable');
  if (numRequiredSignatures + numReadonlyUnsigned > keyCount) fail('malformed', 'The Solana header names more accounts than it lists');
  const recentBlockhash = r.bytes(32);
  const instructionCount = r.shortvec();
  const instructions: SolanaInstruction[] = [];
  for (let i = 0; i < instructionCount; i++) {
    const programIndex = r.u8();
    const accountCount = r.shortvec();
    const accounts: number[] = [];
    for (let j = 0; j < accountCount; j++) accounts.push(r.u8());
    const data = r.bytes(r.shortvec());
    instructions.push({ programIndex, accounts, data });
  }
  let lookupTables = 0;
  if (version === 0) {
    lookupTables = r.shortvec();
    for (let i = 0; i < lookupTables; i++) {
      r.bytes(32);
      r.bytes(r.shortvec());
      r.bytes(r.shortvec());
    }
  }
  if (r.left !== 0) fail('malformed', 'The Solana message has bytes after its end');
  // Every index within the static keys (phase 1: no lookups, so nothing else is addressable); a program never the fee payer.
  for (const ix of instructions) {
    if (lookupTables === 0 && (ix.programIndex >= keyCount || ix.accounts.some((a) => a >= keyCount))) fail('malformed', 'A Solana instruction names an account past the list');
    if (ix.programIndex === 0) fail('malformed', 'The Solana fee payer can’t be a program');
  }
  return { version, header: { numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned }, accountKeys, recentBlockhash, instructions, lookupTables };
}

/** Decodes a wire transaction strictly: as many signatures as the header requires, then the message. Throws DecodeError. */
export function decodeSolanaTransaction(bytes: Uint8Array): SolanaTransaction {
  if (!(bytes instanceof Uint8Array)) fail('malformed', 'The Solana transaction must be bytes');
  if (bytes.length > SOLANA_MAX_TRANSACTION_BYTES) fail('too_large', 'The Solana transaction is over the network’s size limit');
  const r = new Reader(bytes);
  const n = r.shortvec();
  const signatures: Bytes[] = [];
  for (let i = 0; i < n; i++) signatures.push(r.bytes(64));
  const messageBytes = toBytes(bytes.subarray(r.at));
  const message = decodeSolanaMessage(messageBytes);
  if (message.header.numRequiredSignatures !== n) fail('malformed', 'The Solana transaction’s signatures don’t match its message');
  return { signatures, messageBytes, message };
}

/** A wire transaction with these signatures (64 bytes each, one per required signer) and this message. */
export function encodeSolanaTransaction(signatures: readonly Uint8Array[], messageBytes: Uint8Array): Bytes {
  if (signatures.length > 127) throw new Error('Too many Solana signatures');
  if (signatures.some((s) => s.length !== 64)) throw new Error('A Solana signature is 64 bytes');
  const out = new Uint8Array(1 + 64 * signatures.length + messageBytes.length);
  out[0] = signatures.length;
  signatures.forEach((s, i) => out.set(s, 1 + 64 * i));
  out.set(messageBytes, 1 + 64 * signatures.length);
  if (out.length > SOLANA_MAX_TRANSACTION_BYTES) throw new Error('The Solana transaction is over the network’s size limit');
  return out as Bytes;
}

// Solana phase 1.
/** Why the plain-send rule refuses a Solana transaction (stable, the vault's error `reason`); a token send has its own reasons. */
export type SolanaRefusalReason =
  | 'solana_lookup_tables'
  | 'solana_not_one_instruction'
  | 'solana_other_program'
  | 'solana_not_a_transfer'
  | 'solana_other_fee_payer'
  | 'solana_other_signers'
  | 'solana_send_to_self'
  | 'solana_zero_amount';

/** What a plain SOL send is. */
export interface SolanaPlainTransfer {
  /** The user's address (the fee payer and only signer). */
  readonly from: string;
  readonly to: string;
  readonly lamports: bigint;
  /** The network fee, exactly: one signature, no priority fee. */
  readonly feeLamports: bigint;
  /** base58 of the recent blockhash (what binds the transaction to one cluster). */
  readonly recentBlockhash: string;
  readonly version: 'legacy' | 0;
}

export type SolanaPlainTransferResult = { readonly ok: true; readonly transfer: SolanaPlainTransfer } | { readonly ok: false; readonly reason: SolanaRefusalReason; readonly message: string };

const refuse = (reason: SolanaRefusalReason, message: string): SolanaPlainTransferResult => ({ ok: false, reason, message });

/** The words of each refusal: one line, the request's fault, never a value from it. */
export const SOLANA_REFUSALS: Readonly<Record<SolanaRefusalReason, string>> = Object.freeze({
  solana_lookup_tables: 'Journear doesn’t sign Solana transactions that use address lookup tables yet',
  // Reworded in phase 3 (D1113 point 10): two things are signed now, a plain SOL send and a token send (token.ts).
  solana_not_one_instruction: 'Journear signs only a plain SOL or token send on Solana for now',
  solana_other_program: 'Journear signs only a plain SOL or token send on Solana for now: this calls another program',
  solana_not_a_transfer: 'Journear signs only a plain SOL send on Solana for now: this is another System Program instruction',
  solana_other_fee_payer: 'Journear signs only Solana transactions whose fee is paid by your own address',
  solana_other_signers: 'Journear signs only Solana transactions that your address alone signs',
  solana_send_to_self: 'This Solana transaction sends SOL to your own address',
  solana_zero_amount: 'This Solana transaction sends no SOL',
});

const SYSTEM_PROGRAM_BYTES = new Uint8Array(32);

function u64le(b: Uint8Array, at: number): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[at + i] as number);
  return v;
}

// Solana phase 1.
/**
 * The plain-send rule: the message is exactly a plain SOL send from `me` (a canonical Solana address), or the reason it
 * isn't. The message must already have decoded (decodeSolanaMessage). Pure: the same answer in the vault and the
 * approval window.
 */
export function solanaPlainTransfer(message: SolanaMessage, me: string): SolanaPlainTransferResult {
  const meBytes = base58.decode(me);
  if (message.lookupTables !== 0) return refuse('solana_lookup_tables', SOLANA_REFUSALS.solana_lookup_tables);
  if (message.instructions.length !== 1) return refuse('solana_not_one_instruction', SOLANA_REFUSALS.solana_not_one_instruction);
  const keys = message.accountKeys;
  if (!bytesEqual(keys[0] as Bytes, meBytes)) return refuse('solana_other_fee_payer', SOLANA_REFUSALS.solana_other_fee_payer);
  const { numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned } = message.header;
  if (numRequiredSignatures !== 1 || numReadonlySigned !== 0) return refuse('solana_other_signers', SOLANA_REFUSALS.solana_other_signers);
  const ix = message.instructions[0] as SolanaInstruction;
  const program = keys[ix.programIndex] as Bytes;
  if (!bytesEqual(program, SYSTEM_PROGRAM_BYTES)) return refuse('solana_other_program', SOLANA_REFUSALS.solana_other_program);
  const transfer = ix.data.length === 12 && ix.data[0] === SOLANA_SYSTEM_TRANSFER && ix.data[1] === 0 && ix.data[2] === 0 && ix.data[3] === 0;
  // The layout every library compiles a lone transfer to: [from, to, System Program], 1 signer, 1 read-only account.
  const layout = keys.length === 3 && numReadonlyUnsigned === 1 && ix.programIndex === 2 && ix.accounts.length === 2 && ix.accounts[0] === 0 && ix.accounts[1] === 1;
  if (!transfer) return refuse('solana_not_a_transfer', SOLANA_REFUSALS.solana_not_a_transfer);
  if (!layout) {
    // A transfer to its own sender has two keys; any other shape is not the plain send.
    if (keys.length === 2 && ix.accounts.length === 2 && ix.accounts[0] === 0 && ix.accounts[1] === 0) return refuse('solana_send_to_self', SOLANA_REFUSALS.solana_send_to_self);
    return refuse('solana_not_a_transfer', SOLANA_REFUSALS.solana_not_a_transfer);
  }
  const lamports = u64le(ix.data, 4);
  if (lamports === 0n) return refuse('solana_zero_amount', SOLANA_REFUSALS.solana_zero_amount);
  return {
    ok: true,
    transfer: {
      from: me,
      to: base58.encode(keys[1] as Bytes),
      lamports,
      feeLamports: SOLANA_LAMPORTS_PER_SIGNATURE * BigInt(numRequiredSignatures),
      recentBlockhash: base58.encode(message.recentBlockhash),
      version: message.version,
    },
  };
}
