// Solana phase 3a (D1113): the token send, the second shape the vault signs on Solana. Pure, beside phase 1's plain SOL
// send (codec.ts solanaPlainTransfer), and run in the vault before any popup, in the window on its own decode and in
// the signer on the key's own address.
//
// The one shape (D1113 point 1): a legacy or v0 message, no lookup tables, the user as fee payer and only signer, and
// exactly two instructions in this order:
//   1. Associated Token Account program `Create` (data empty or 00) or `CreateIdempotent` (01), accounts
//      [payer = the user, the recipient's token account, the recipient's wallet, the mint, System Program, Token program]
//   2. Token program `TransferChecked` (0c ‖ amount u64le ‖ decimals u8), accounts
//      [source, the mint, destination, authority = the user]
// Instruction 1 puts the recipient's wallet address in the signed bytes, so the window names the person from the
// bytes, never from a provider. Both token accounts are computed here (solanaTokenAccount) and must be exactly the ones
// in the bytes: the program is not relied on to check either. Keys are matched by role, not position (libraries sort
// them differently): exactly the 8 keys of those roles, each once, the two token accounts the only writable non-signers.
//
// Refused before any window, each with its own reason (D1113 point 10 wording): Token-2022 (point 2), wrapped SOL, a
// send that doesn't name its recipient (a bare TransferChecked, or Transfer), any other Token or ATA instruction or
// layout, another source or authority, another destination, a recipient that is the mint, a program or a token account
// in the request, a listed mint with other decimals, a send to oneself, 0 units. Everything phase 1 refuses stays
// refused (other programs, lookup tables, another fee payer or signers, durable nonces).
//
// What this rule can't see is the setup fee ("rent") opening the account locks: it isn't in the bytes. That, and
// whether the send would do exactly what the window says, is the two-provider check of phase 3b; without it a token
// send is refused (`solana_token_check_off`, vault/signing.ts SubjectRules.solanaTokenSends). The mainnet demo counts
// the setup fee as SOLANA_TOKEN_SETUP_MAX_LAMPORTS, always (mainnet-demo.ts).
//
// The network (M3c): every caller names it, there is no default, so no path falls back to devnet by leaving it out.
// It picks the token list a listed mint's decimals are checked against, and refuses offline (`solana_other_network`)
// a mint that only the other network lists: a devnet request naming mainnet USDC, or the reverse. A mint both list
// (Circle's EURC has one address on both clusters) passes on each. Defence in depth only: it says nothing about SOL or
// an unlisted mint. A Solana message names no network, so this rule does not bind a signature to a cluster: the
// vault's provider check does.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { type Bytes, bytesEqual, concatBytes, sha256, toBytes, utf8 } from '../bytes.ts';
import { KNOWN_TOKENS, type KnownTokenList, type SolanaTokenNetwork, knownToken } from '../known-tokens.ts';
import {
  SOLANA_LAMPORTS_PER_SIGNATURE,
  SOLANA_REFUSALS,
  SOLANA_SYSTEM_PROGRAM,
  type SolanaInstruction,
  type SolanaMessage,
  type SolanaPlainTransfer,
  type SolanaRefusalReason,
  solanaPlainTransfer,
} from './codec.ts';

// Solana phase 3.
/** The classic Token program: the only token program signed for. */
export const SOLANA_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
// D1113 point 2.
/** The Token-2022 program: refused for now. */
export const SOLANA_TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
/** The Associated Token Account program: opens the recipient's token account. */
export const SOLANA_ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/** The native mint (wrapped SOL): refused, its accounts move SOL too and a plain SOL send exists. */
export const SOLANA_NATIVE_MINT = 'So11111111111111111111111111111111111111112';

/** The Token program's instruction numbers phase 3 reads. */
const TOKEN_TRANSFER = 3;
const TOKEN_TRANSFER_CHECKED = 12;

const TOKEN = base58.decode(SOLANA_TOKEN_PROGRAM);
const TOKEN_2022 = base58.decode(SOLANA_TOKEN_2022_PROGRAM);
const ATA = base58.decode(SOLANA_ATA_PROGRAM);
const SYSTEM = base58.decode(SOLANA_SYSTEM_PROGRAM);
const NATIVE_MINT = base58.decode(SOLANA_NATIVE_MINT);
const PDA_MARKER = utf8('ProgramDerivedAddress');

/**
 * Whether 32 bytes are a point on the Ed25519 curve, as @solana/web3.js decides it (the same @noble/curves call, not
 * ZIP-215). The chain's own library could differ on a handful of the 2^255 values; then our token account differs
 * from the request's and the request is refused (fails closed), never misnamed.
 */
function onCurve(b: Uint8Array): boolean {
  try {
    ed25519.Point.fromHex(b);
    return true;
  } catch {
    return false;
  }
}

/**
 * A program-derived address: for bump 255 down to 0, sha256(seeds ‖ bump ‖ program ‖ "ProgramDerivedAddress"), the
 * first that is not on the curve. Null when none is (never in practice).
 */
export function solanaProgramAddress(seeds: readonly Uint8Array[], program: Uint8Array): Bytes | null {
  if (program.length !== 32 || seeds.length > 15 || seeds.some((s) => s.length > 32)) throw new Error('Bad program-derived address seeds');
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha256(concatBytes(...seeds, Uint8Array.of(bump), program, PDA_MARKER));
    if (!onCurve(h)) return h;
  }
  return null;
}

/**
 * The address of `wallet`'s token account for `mint` under the classic Token program (the "associated token account"):
 * the program-derived address of [wallet, Token program, mint] under the ATA program. Both arguments 32 bytes.
 */
export function solanaTokenAccountBytes(wallet: Uint8Array, mint: Uint8Array): Bytes | null {
  if (wallet.length !== 32 || mint.length !== 32) throw new Error('A Solana address is 32 bytes');
  return solanaProgramAddress([wallet, TOKEN, mint], ATA);
}

/** solanaTokenAccountBytes on base58 addresses. Throws for a malformed address. */
export function solanaTokenAccount(wallet: string, mint: string): string | null {
  const a = solanaTokenAccountBytes(base58.decode(wallet), base58.decode(mint));
  return a === null ? null : base58.encode(a);
}

/** Why a token send is refused (stable, the vault's error `reason`). */
export type SolanaTokenRefusalReason =
  | 'solana_token_2022'
  | 'solana_token_wrapped_sol'
  | 'solana_token_no_recipient'
  | 'solana_not_a_token_send'
  | 'solana_token_other_source'
  | 'solana_token_wrong_account'
  | 'solana_token_bad_recipient'
  | 'solana_token_wrong_decimals'
  | 'solana_token_send_to_self'
  | 'solana_token_zero_amount'
  | 'solana_token_check_off'
  | 'solana_other_network';

// D1113 point 10: the approved wording.
/** The words of each token refusal: one line, never a value. */
export const SOLANA_TOKEN_REFUSALS: Readonly<Record<SolanaTokenRefusalReason, string>> = Object.freeze({
  solana_token_2022: 'Journear doesn’t sign Token-2022 sends yet',
  solana_token_wrapped_sol: 'Journear doesn’t send wrapped SOL yet',
  solana_token_no_recipient: 'This token send doesn’t name who receives it',
  solana_not_a_token_send: 'Journear signs only a plain token send on Solana for now',
  solana_token_other_source: 'Journear sends tokens only from your own token account',
  solana_token_wrong_account: 'The receiving account isn’t the recipient’s own',
  solana_token_bad_recipient: 'This recipient isn’t a wallet address',
  solana_token_wrong_decimals: 'This token send states the wrong decimals',
  solana_token_send_to_self: 'This Solana transaction sends tokens to your own address',
  solana_token_zero_amount: 'This Solana transaction sends no tokens',
  solana_token_check_off: 'Token sends aren’t on in this Journear Passport environment',
  // M3c: approved by the Tech Lead 2026-12-17 (D1172).
  solana_other_network: 'This token is on another Solana network',
});

// The two-provider check: plan piece M3g.
/**
 * The most a token send's setup fee (the SOL that opening the recipient's token account locks, which is not in the
 * bytes) is counted as by the mainnet demo, always, whether or not an account is opened: the classic Token program's
 * 165-byte account at the old, higher rent (2,039,280 lamports). The window's two-provider check will refuse a
 * send whose real setup fee is above it; until then no Solana mainnet send can be approved. Strict, never short.
 */
export const SOLANA_TOKEN_SETUP_MAX_LAMPORTS = 2_039_280n;

/** The other cluster's name: what a mint only the other network lists is refused for. */
const OTHER_NETWORK: Readonly<Record<SolanaTokenNetwork, SolanaTokenNetwork>> = Object.freeze({ devnet: 'mainnet', mainnet: 'devnet' });

/** `network` is a cluster this rule knows, or a TypeError (a caller bug: never a refusal, never a default). */
function checkNetwork(network: unknown): asserts network is SolanaTokenNetwork {
  if (typeof network !== 'string' || !Object.hasOwn(OTHER_NETWORK, network)) throw new TypeError('solana: network must be devnet or mainnet');
}

/** What a token send is: everything from the signed bytes, both token accounts computed by us and equal to them. */
export interface SolanaTokenSend {
  /** The user's address (the fee payer, the only signer, the authority). */
  readonly from: string;
  /** The recipient's wallet address, from instruction 1 (in the signed bytes). */
  readonly to: string;
  /** The mint (the token), classic Token program. */
  readonly mint: string;
  /** The user's own token account for the mint (computed; the request's source). */
  readonly source: string;
  /** The recipient's token account for the mint (computed; the request's destination and the account opened). */
  readonly destination: string;
  /** The amount in the token's smallest units, over 0. */
  readonly amount: bigint;
  /** The decimals the bytes state (the program enforces them; equal to the list's for a listed mint). */
  readonly decimals: number;
  /** Instruction 1's form: `create` (data empty or 00, fails when the account exists) or `create_idempotent` (01). */
  readonly open: 'create' | 'create_idempotent';
  // The setup-fee check: phase 3b.
  /** The network fee, exactly: one signature, no priority fee. The setup fee is not in the bytes (the setup-fee check reads it). */
  readonly feeLamports: bigint;
  /** base58 of the recent blockhash. */
  readonly recentBlockhash: string;
  readonly version: 'legacy' | 0;
}

type Refusal<R> = { readonly ok: false; readonly reason: R; readonly message: string };

export type SolanaTokenSendResult = { readonly ok: true; readonly send: SolanaTokenSend } | Refusal<SolanaTokenRefusalReason | SolanaRefusalReason>;

const refuse = (reason: SolanaTokenRefusalReason): Refusal<SolanaTokenRefusalReason> => ({ ok: false, reason, message: SOLANA_TOKEN_REFUSALS[reason] });
const refusePhase1 = (reason: SolanaRefusalReason): Refusal<SolanaRefusalReason> => ({ ok: false, reason, message: SOLANA_REFUSALS[reason] });

function u64le(b: Uint8Array, at: number): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[at + i] as number);
  return v;
}

/** Whether an instruction's program is one of the token programs (Token, Token-2022, ATA): the token rule reads it. */
function isTokenProgram(program: Uint8Array | undefined): boolean {
  return program !== undefined && (bytesEqual(program, TOKEN) || bytesEqual(program, TOKEN_2022) || bytesEqual(program, ATA));
}

// Solana phase 3.
/**
 * The token rule: the message is exactly a token send from `me` (a canonical Solana address) in the one shape, or the
 * reason it isn't. The message must already have decoded (decodeSolanaMessage). `network` (required) picks the token
 * list a listed mint's decimals are checked against, and a mint only the other network lists is `solana_other_network`.
 * Pure.
 */
export function solanaTokenSend(message: SolanaMessage, me: string, network: SolanaTokenNetwork, list: KnownTokenList = KNOWN_TOKENS): SolanaTokenSendResult {
  checkNetwork(network);
  const meBytes = base58.decode(me);
  const keys = message.accountKeys;
  // Phase 1's refusals first, in its words.
  if (message.lookupTables !== 0) return refusePhase1('solana_lookup_tables');
  if (!bytesEqual(keys[0] as Bytes, meBytes)) return refusePhase1('solana_other_fee_payer');
  const { numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned } = message.header;
  if (numRequiredSignatures !== 1 || numReadonlySigned !== 0) return refusePhase1('solana_other_signers');
  // Token-2022 anywhere (an instruction's program, or the token program the open step names): refused from the bytes.
  if (keys.some((k) => bytesEqual(k, TOKEN_2022))) return refuse('solana_token_2022');
  const programOf = (ix: SolanaInstruction): Bytes => keys[ix.programIndex] as Bytes;
  for (const ix of message.instructions) {
    const p = programOf(ix);
    // A System Program step (a durable nonce's AdvanceNonceAccount, a SOL transfer) beside a token send: not the shape.
    if (bytesEqual(p, SYSTEM)) return refuse('solana_not_a_token_send');
    // Compute budget, memo, anything else: phase 1's "another program".
    if (!isTokenProgram(p)) return refusePhase1('solana_other_program');
  }
  const tokenIxs = message.instructions.filter((ix) => bytesEqual(programOf(ix), TOKEN));
  // Transfer (3) names no mint and no decimals; a lone TransferChecked names only a token account. Neither names a person.
  if (tokenIxs.some((ix) => ix.data[0] === TOKEN_TRANSFER)) return refuse('solana_token_no_recipient');
  if (message.instructions.length === 1 && tokenIxs.length === 1 && tokenIxs[0]?.data[0] === TOKEN_TRANSFER_CHECKED) return refuse('solana_token_no_recipient');
  if (message.instructions.length !== 2) return refuse('solana_not_a_token_send');
  const [open, send] = message.instructions as [SolanaInstruction, SolanaInstruction];
  if (!bytesEqual(programOf(open), ATA) || !bytesEqual(programOf(send), TOKEN)) return refuse('solana_not_a_token_send');
  // Instruction 1: Create (empty or 00) or CreateIdempotent (01); RecoverNested (02) and anything else refused.
  const d = open.data;
  const form = d.length === 0 || (d.length === 1 && d[0] === 0) ? 'create' : d.length === 1 && d[0] === 1 ? 'create_idempotent' : null;
  if (form === null || open.accounts.length !== 6) return refuse('solana_not_a_token_send');
  // Instruction 2: TransferChecked, exactly 10 bytes, exactly 4 accounts (a multisig's extra signers refused).
  if (send.data.length !== 10 || send.data[0] !== TOKEN_TRANSFER_CHECKED || send.accounts.length !== 4) return refuse('solana_not_a_token_send');
  const [payerI, openedI, walletI, mintI, systemI, tokenProgramI] = open.accounts as [number, number, number, number, number, number];
  const [sourceI, sendMintI, destinationI, authorityI] = send.accounts as [number, number, number, number];
  // Keys are unique (the decoder refuses a duplicate), so one index is one address.
  if (payerI !== 0 || !bytesEqual(keys[systemI] as Bytes, SYSTEM) || tokenProgramI !== send.programIndex) return refuse('solana_not_a_token_send');
  if (mintI !== sendMintI || openedI !== destinationI) return refuse('solana_not_a_token_send');
  const mint = keys[mintI] as Bytes;
  const wallet = keys[walletI] as Bytes;
  if (bytesEqual(mint, NATIVE_MINT)) return refuse('solana_token_wrapped_sol');
  // The offline network check: a mint the other network lists and this one doesn't.
  const mintText = base58.encode(mint);
  const listed = knownToken({ kind: 'solana', network }, mintText, list);
  if (listed === null && knownToken({ kind: 'solana', network: OTHER_NETWORK[network] }, mintText, list) !== null) return refuse('solana_other_network');
  // The source: the user's own token account for this mint, the user its authority.
  const mine = solanaTokenAccountBytes(meBytes, mint);
  if (authorityI !== 0 || mine === null || !bytesEqual(keys[sourceI] as Bytes, mine)) return refuse('solana_token_other_source');
  if (bytesEqual(wallet, meBytes)) return refuse('solana_token_send_to_self');
  // People paste the wrong address: tokens sent to a mint's, a program's or a token account's own token account are lost.
  const notAWallet = [mint, TOKEN, ATA, SYSTEM, keys[sourceI] as Bytes, keys[destinationI] as Bytes];
  if (notAWallet.some((k) => bytesEqual(wallet, k))) return refuse('solana_token_bad_recipient');
  // The destination: the recipient's token account for this mint, computed by us from the wallet in instruction 1.
  const theirs = solanaTokenAccountBytes(wallet, mint);
  if (theirs === null || !bytesEqual(keys[destinationI] as Bytes, theirs)) return refuse('solana_token_wrong_account');
  // Exactly the 8 keys of those roles, each used once; the two token accounts the only writable accounts beside the
  // user (the header's last 5 are read-only: the recipient, the mint and the three programs).
  const roles = new Set([0, sourceI, destinationI, walletI, mintI, systemI, tokenProgramI, open.programIndex]);
  if (keys.length !== 8 || roles.size !== 8 || numReadonlyUnsigned !== 5) return refuse('solana_not_a_token_send');
  const writable = (i: number) => i >= 1 && i < keys.length - numReadonlyUnsigned;
  if (!writable(sourceI) || !writable(destinationI)) return refuse('solana_not_a_token_send');
  const amount = u64le(send.data, 1);
  const decimals = send.data[9] as number;
  if (amount === 0n) return refuse('solana_token_zero_amount');
  if (listed !== null && listed.kind === 'token' && listed.decimals !== decimals) return refuse('solana_token_wrong_decimals');
  return {
    ok: true,
    send: {
      from: me,
      to: base58.encode(wallet),
      mint: mintText,
      source: base58.encode(mine),
      destination: base58.encode(theirs),
      amount,
      decimals,
      open: form,
      feeLamports: SOLANA_LAMPORTS_PER_SIGNATURE * BigInt(numRequiredSignatures),
      recentBlockhash: base58.encode(toBytes(message.recentBlockhash)),
      version: message.version,
    },
  };
}

// Phases 1 and 3.
/** Every reason the vault refuses a Solana transaction (the plain-send rule's and the token rule's). */
export type SolanaTransactionRefusalReason = SolanaRefusalReason | SolanaTokenRefusalReason;

/** The words of every Solana transaction refusal, by reason. */
export const SOLANA_TRANSACTION_REFUSALS: Readonly<Record<SolanaTransactionRefusalReason, string>> = Object.freeze({ ...SOLANA_REFUSALS, ...SOLANA_TOKEN_REFUSALS });

// Phases 1 and 3.
/** What the vault signs on Solana: a plain SOL send or a token send, or why not. */
export type SolanaTransactionResult =
  | { readonly ok: true; readonly send: 'sol'; readonly transfer: SolanaPlainTransfer }
  | { readonly ok: true; readonly send: 'token'; readonly tokenSend: SolanaTokenSend }
  | Refusal<SolanaTransactionRefusalReason>;

// The plain-send rule is phase 1's.
/**
 * The one entry the vault, the window and the signer use: a message any of whose instructions calls a token program
 * (Token, Token-2022, ATA) is read by the token rule; every other message by the plain-send rule. Lookup tables
 * are refused first, before an instruction's program is read (a program can't come from a table). `network` is
 * required (solanaTokenSend); a plain SOL send reads nothing from it.
 */
export function solanaTransaction(message: SolanaMessage, me: string, network: SolanaTokenNetwork): SolanaTransactionResult {
  checkNetwork(network);
  if (message.lookupTables !== 0) return refusePhase1('solana_lookup_tables');
  if (message.instructions.some((ix) => isTokenProgram(message.accountKeys[ix.programIndex]))) {
    const t = solanaTokenSend(message, me, network);
    return t.ok ? { ok: true, send: 'token', tokenSend: t.send } : t;
  }
  const p = solanaPlainTransfer(message, me);
  return p.ok ? { ok: true, send: 'sol', transfer: p.transfer } : p;
}
