// Solana phase 3c (D1113 point 9): the builder behind the SDK's `hana.solana.tokenSend`. It writes exactly the one
// shape token.ts's solanaTokenSend accepts, so an app needs no Solana library to send a token: a legacy message, the
// user as fee payer and only signer, then
//   1. ATA program CreateIdempotent (01): [payer = the user, the recipient's token account, the recipient, the mint,
//      System Program, Token program]. It opens the recipient's account when it is missing and does nothing (at no
//      extra fee) when it exists; it is what puts the recipient's wallet address in the signed bytes.
//   2. Token program TransferChecked (0c ‖ amount u64le ‖ decimals u8): [source, the mint, destination, authority =
//      the user].
// The keys are ordered as @solana/web3.js's TransactionMessage compiles them (first use, then signers, writable
// non-signers, read-only non-signers), so the bytes equal that library's for the same two instructions (the tests
// check it byte for byte). The output is then run through solanaTokenSend itself: what this returns is what the
// vault accepts, and anything the vault would refuse (a send to oneself, wrapped SOL, a listed mint's other decimals,
// a recipient that is the mint) comes back as the same reason and words, before any request is sent. Pure: it reads
// no network and signs nothing (the signature slot is zeros, for hana.solana.signTransaction to fill).
import { base58 } from '@scure/base';
import { parseSolanaAddress } from '../addresses.ts';
import { type Bytes, bytesEqual, concatBytes } from '../bytes.ts';
import { KNOWN_TOKENS, type KnownTokenList, type SolanaTokenNetwork } from '../known-tokens.ts';
import { SOLANA_SYSTEM_PROGRAM, decodeSolanaTransaction, encodeSolanaTransaction } from './codec.ts';
import { SOLANA_ATA_PROGRAM, SOLANA_TOKEN_PROGRAM, type SolanaTokenSend, type SolanaTransactionRefusalReason, solanaTokenAccountBytes, solanaTokenSend } from './token.ts';

// D1113 point 10: the approved SDK errors, verbatim.
/** The words of the builder's argument errors (developer-facing). */
export const SOLANA_TOKEN_SEND_ERRORS = Object.freeze({
  shape: 'tokenSend takes { mint, to, amount, decimals, recentBlockhash }',
  amount: 'amount must be a whole number of units above 0',
  decimals: 'decimals must be 0 to 255',
});

/** The largest amount a TransferChecked can state (u64). */
export const SOLANA_MAX_TOKEN_AMOUNT = 0xffff_ffff_ffff_ffffn;

/** What a token send is built from. Addresses are canonical base58. */
export interface SolanaTokenSendInput {
  /** The sender: fee payer, only signer and the source account's owner (the user's Solana address). */
  readonly from: string;
  /** The recipient's wallet address (not a token account). */
  readonly to: string;
  /** The token's mint, under the classic Token program. */
  readonly mint: string;
  /** The amount in the token's smallest units: 1 to 2^64 - 1. */
  readonly amount: bigint;
  /** The token's decimals, as the mint states them (the program refuses other decimals). */
  readonly decimals: number;
  /** A recent blockhash (base58), from the network the transaction is sent on. */
  readonly recentBlockhash: string;
}

export type SolanaTokenSendBuild =
  | { readonly ok: true; readonly transaction: Bytes; readonly send: SolanaTokenSend }
  | { readonly ok: false; readonly reason: SolanaTransactionRefusalReason; readonly message: string };

interface Meta {
  readonly key: Bytes;
  signer: boolean;
  writable: boolean;
}
interface Ix {
  readonly program: Bytes;
  readonly accounts: readonly { readonly key: Bytes; readonly signer: boolean; readonly writable: boolean }[];
  readonly data: Uint8Array;
}

const TOKEN = parseSolanaAddress(SOLANA_TOKEN_PROGRAM);
const ATA = parseSolanaAddress(SOLANA_ATA_PROGRAM);
const SYSTEM = base58.decode(SOLANA_SYSTEM_PROGRAM) as Bytes;
const CREATE_IDEMPOTENT = 1;
const TRANSFER_CHECKED = 12;

function shortvec(n: number): Uint8Array {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v === 0) return Uint8Array.from([...out, b]);
    out.push(b | 0x80);
  }
}

function address(text: unknown): Bytes {
  try {
    return parseSolanaAddress(text as string);
  } catch {
    throw new TypeError(SOLANA_TOKEN_SEND_ERRORS.shape);
  }
}

/**
 * A legacy message for these instructions, keys in @solana/web3.js's order: the payer, then every key in order of
 * first use (a program before its accounts), a key used twice keeping the widest flags; then grouped signers
 * (writable first), writable non-signers, read-only non-signers.
 */
function compileLegacy(payer: Bytes, instructions: readonly Ix[], recentBlockhash: Bytes): Uint8Array {
  const metas: Meta[] = [];
  const meta = (key: Bytes): Meta => {
    let m = metas.find((x) => bytesEqual(x.key, key));
    if (m === undefined) {
      m = { key, signer: false, writable: false };
      metas.push(m);
    }
    return m;
  };
  Object.assign(meta(payer), { signer: true, writable: true });
  for (const ix of instructions) {
    meta(ix.program);
    for (const a of ix.accounts) {
      const m = meta(a.key);
      m.signer ||= a.signer;
      m.writable ||= a.writable;
    }
  }
  const ordered = [
    ...metas.filter((m) => m.signer && m.writable),
    ...metas.filter((m) => m.signer && !m.writable),
    ...metas.filter((m) => !m.signer && m.writable),
    ...metas.filter((m) => !m.signer && !m.writable),
  ];
  const indexOf = (key: Bytes) => ordered.findIndex((m) => bytesEqual(m.key, key));
  const signers = ordered.filter((m) => m.signer).length;
  const header = Uint8Array.of(signers, ordered.filter((m) => m.signer && !m.writable).length, ordered.filter((m) => !m.signer && !m.writable).length);
  const body = instructions.flatMap((ix) => [Uint8Array.of(indexOf(ix.program)), shortvec(ix.accounts.length), Uint8Array.from(ix.accounts.map((a) => indexOf(a.key))), shortvec(ix.data.length), ix.data]);
  return concatBytes(header, shortvec(ordered.length), ...ordered.map((m) => m.key), recentBlockhash, shortvec(instructions.length), ...body);
}

/**
 * The unsigned wire transaction (one zeroed signature slot, then the message) of a token send in the one shape the
 * vault signs, without checking it against the rule. Throws a TypeError or RangeError, in SOLANA_TOKEN_SEND_ERRORS'
 * words, for arguments of the wrong form. Prefer buildSolanaTokenSend, which also runs the rule.
 */
export function encodeSolanaTokenSend(p: SolanaTokenSendInput): Bytes {
  if (typeof p !== 'object' || p === null) throw new TypeError(SOLANA_TOKEN_SEND_ERRORS.shape);
  const from = address(p.from);
  const to = address(p.to);
  const mint = address(p.mint);
  const blockhash = address(p.recentBlockhash);
  if (typeof p.amount !== 'bigint' || p.amount < 1n || p.amount > SOLANA_MAX_TOKEN_AMOUNT) throw new RangeError(SOLANA_TOKEN_SEND_ERRORS.amount);
  if (!Number.isInteger(p.decimals) || p.decimals < 0 || p.decimals > 255) throw new RangeError(SOLANA_TOKEN_SEND_ERRORS.decimals);
  const source = solanaTokenAccountBytes(from, mint);
  const destination = solanaTokenAccountBytes(to, mint);
  // No token account for the pair (never in practice): nothing the rule could accept.
  if (source === null || destination === null) throw new RangeError(SOLANA_TOKEN_SEND_ERRORS.shape);
  const data = new Uint8Array(10);
  data[0] = TRANSFER_CHECKED;
  new DataView(data.buffer).setBigUint64(1, p.amount, true);
  data[9] = p.decimals;
  const w = (key: Bytes) => ({ key, signer: false, writable: true });
  const r = (key: Bytes) => ({ key, signer: false, writable: false });
  const user = { key: from, signer: true, writable: true };
  const open: Ix = { program: ATA, accounts: [user, w(destination), r(to), r(mint), r(SYSTEM), r(TOKEN)], data: Uint8Array.of(CREATE_IDEMPOTENT) };
  const send: Ix = { program: TOKEN, accounts: [w(source), r(mint), w(destination), { key: from, signer: true, writable: false }], data };
  return encodeSolanaTransaction([new Uint8Array(64)], compileLegacy(from, [open, send], blockhash));
}

/**
 * A token send from `from`, built in the one shape the vault signs and checked by the vault's own rule
 * (solanaTokenSend, on `network`'s token list): the unsigned transaction and what the approval window will show, or
 * the reason and words the vault would refuse it with. Throws (encodeSolanaTokenSend) for arguments of the wrong form.
 */
export function buildSolanaTokenSend(p: SolanaTokenSendInput, network: SolanaTokenNetwork = 'devnet', list: KnownTokenList = KNOWN_TOKENS): SolanaTokenSendBuild {
  const transaction = encodeSolanaTokenSend(p);
  const checked = solanaTokenSend(decodeSolanaTransaction(transaction).message, p.from, network, list);
  return checked.ok ? { ok: true, transaction, send: checked.send } : checked;
}
