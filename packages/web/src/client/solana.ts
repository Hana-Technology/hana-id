// `hana.solana`, the Solana signer: the user's address, and a plain SOL send or a token send on devnet, behind
// Journear's approval window (never signed automatically).
//
// - address / publicKey: the user's Solana address (base58 of its Ed25519 public key) and its 32 key bytes, or null
//   while logged out, or when Journear hasn't switched Solana on for this environment.
// - signTransaction({ network: 'devnet', transaction }): a serialized transaction (bytes or base64, as
//   @solana/web3.js `tx.serialize({ requireAllSignatures: false })` or @solana/kit's wire encoder make it; legacy or
//   v0) whose fee payer and only signer is `address`. Journear signs two shapes: one System Program transfer of SOL
//   from `address` to another account (phase 1), or a token send (phase 3, D1113: open the recipient's token account
//   if missing, then TransferChecked; core solana/token.ts), no address lookup tables. Anything else is refused
//   (4100, `data.reason` says why). The recent blockhash must be a current devnet one. Resolves the signature (base58,
//   the transaction's id) and the signed transaction (base64), ready for `sendTransaction` on a devnet RPC.
// - tokenSend({ mint, to, amount, decimals, recentBlockhash }) (D1113 point 9): builds that token send for the app
//   (core buildSolanaTokenSend), so it needs no Solana library: the unsigned transaction to pass to signTransaction.
//   Pure and synchronous: it sends no request, reads no network and signs nothing. The built bytes are run through
//   the vault's own rule first, so what the vault would refuse throws here with the vault's reason and words (4100).
//
// The request is sent synchronously in the call, so a call from a click opens the approval popup in that click
// (client.ts). Inputs are checked here only for shape; the vault decides.
import type { ApprovalTicket } from './approval-window.ts';
import {
  type PortMethod,
  type PortParamsMap,
  type PortResultMap,
  SOLANA_MAX_TOKEN_AMOUNT,
  SOLANA_MAX_TRANSACTION_BYTES,
  SOLANA_TOKEN_SEND_ERRORS,
  base64Decode,
  base64Encode,
  buildSolanaTokenSend,
  parseSolanaAddress,
} from '@hana-id/core';
import { HanaError, RpcCode, hanaError } from './errors.ts';

export interface SolanaHost {
  /** The vault's Solana address (the session's), or null. */
  solanaAddress(): string | null;
  request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
  /** Quiet sign-in (as for NEAR): null unless a sign-in is loading the wallet. */
  walletWait?(): Promise<ApprovalTicket> | null;
}

/** Bytes, or their standard base64 (as Solana RPCs and wallets print a transaction). */
export type SolanaBytes = Uint8Array | string;

export interface SolanaSignTransactionParams {
  /** The only network Journear signs Solana transactions for, for now. */
  network: 'devnet';
  /** A serialized transaction (signature slots, then a legacy or v0 message), or its base64. */
  transaction: SolanaBytes;
}

export type SolanaSignTransactionResult = PortResultMap['solana_signTransaction'];

export interface SolanaTokenSendParams {
  /**
   * The token's mint address (base58), a classic Token program token. A Token-2022 mint isn't refused here: the send
   * is built under the classic program, would fail if sent, and Journear's check of the send keeps Approve off.
   */
  mint: string;
  /** The recipient's wallet address (base58): their own address, not their token account. */
  to: string;
  /**
   * The amount in the token's smallest units (1 USDC is 1000000 at 6 decimals): a bigint, a safe integer or a string
   * of digits, 1 to 2^64 - 1.
   */
  amount: bigint | number | string;
  /** The token's decimals, as its mint states them (6 for USDC and EURC). */
  decimals: number;
  /** A current devnet blockhash (base58), e.g. `(await connection.getLatestBlockhash()).blockhash`. */
  recentBlockhash: string;
}

const invalid = (message: string): HanaError => new HanaError(RpcCode.invalidParams, message);

/** A whole number of units as a bigint, or null for anything else (a fraction, a sign, an exponent, a non-number). */
function units(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? BigInt(v) : null;
  if (typeof v === 'string' && /^[0-9]{1,20}$/.test(v)) return BigInt(v);
  return null;
}

function toBase64(v: SolanaBytes): string {
  let bytes: Uint8Array;
  if (v instanceof Uint8Array) bytes = v;
  else if (typeof v === 'string') {
    try {
      bytes = base64Decode(v);
    } catch {
      throw invalid('transaction must be bytes or a base64 string');
    }
  } else throw invalid('transaction must be bytes or a base64 string');
  if (bytes.length === 0 || bytes.length > SOLANA_MAX_TRANSACTION_BYTES) throw invalid(`transaction must be 1 to ${SOLANA_MAX_TRANSACTION_BYTES} bytes`);
  return typeof v === 'string' ? v : base64Encode(v);
}

export class HanaSolana {
  readonly #host: SolanaHost;

  constructor(host: SolanaHost) {
    this.#host = host;
  }

  /** The user's Solana address (base58), or null. */
  get address(): string | null {
    return this.#host.solanaAddress();
  }

  /** The address's Ed25519 public key (32 bytes, a copy), or null. */
  get publicKey(): Uint8Array | null {
    const a = this.address;
    return a === null ? null : parseSolanaAddress(a);
  }

  /** Signs a plain SOL send, or a token send (tokenSend builds it), on devnet after the user approves it in Journear's window. */
  async signTransaction(p: SolanaSignTransactionParams): Promise<SolanaSignTransactionResult> {
    return this.#afterWallet(() => {
      this.#ready();
      if (typeof p !== 'object' || p === null) throw invalid("signTransaction takes { network: 'devnet', transaction }");
      if (p.network !== 'devnet') throw invalid("network must be 'devnet'");
      return this.#host.request('solana_signTransaction', { network: 'devnet', transaction: toBase64(p.transaction) });
    });
  }

  /**
   * Builds a token send from this user for {@link HanaSolana.signTransaction}: one transaction that opens the
   * recipient's token account if it is missing (they need one to receive the token), then sends `amount` of the
   * token. Journear signs exactly this shape. Returns the unsigned transaction's bytes. Pure: it sends nothing, reads
   * no network and signs nothing; the window asks the user to approve when you pass it to `signTransaction`.
   *
   * Throws -32602 for arguments of the wrong form, and 4100 (with `data.reason`) for a send Journear would refuse: to
   * the user's own address, wrapped SOL, the wrong decimals for a token Journear lists, a recipient that isn't a
   * wallet address. 4100 too while logged out, or where Solana is off.
   */
  tokenSend(p: SolanaTokenSendParams): Uint8Array {
    this.#ready();
    if (typeof p !== 'object' || p === null) throw invalid(SOLANA_TOKEN_SEND_ERRORS.shape);
    for (const k of ['mint', 'to', 'recentBlockhash'] as const) if (typeof p[k] !== 'string') throw invalid(SOLANA_TOKEN_SEND_ERRORS.shape);
    const amount = units(p.amount);
    if (amount === null || amount < 1n || amount > SOLANA_MAX_TOKEN_AMOUNT) throw invalid(SOLANA_TOKEN_SEND_ERRORS.amount);
    if (!Number.isInteger(p.decimals) || p.decimals < 0 || p.decimals > 255) throw invalid(SOLANA_TOKEN_SEND_ERRORS.decimals);
    const from = this.#host.solanaAddress() as string;
    let built: ReturnType<typeof buildSolanaTokenSend>;
    try {
      built = buildSolanaTokenSend({ from, to: p.to, mint: p.mint, amount, decimals: p.decimals, recentBlockhash: p.recentBlockhash }, 'devnet');
    } catch {
      // Only a malformed address is left to the builder's own checks.
      throw invalid(SOLANA_TOKEN_SEND_ERRORS.shape);
    }
    if (!built.ok) throw hanaError(4100, built.message, { reason: built.reason, chain: 'solana' });
    return built.transaction;
  }

  /** Runs `run` now, or after the sign-in that is loading the wallet (quiet sign-in), as hana.near does. */
  #afterWallet<T>(run: () => Promise<T>): Promise<T> {
    const wait = this.#host.walletWait?.() ?? null;
    if (wait === null) return run();
    return wait.then(async (hold) => {
      try {
        return await run();
      } catch (e) {
        hold.cancel();
        throw e;
      }
    });
  }

  #ready(): void {
    if (this.#host.solanaAddress() === null) throw hanaError(4100, 'Not logged in, or Solana isn’t on in this Journear Passport environment');
  }
}
