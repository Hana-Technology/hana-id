// `hana.solana`, the Solana signer: the user's address, a plain SOL send or a token send on devnet (or, for Journear's
// staff mainnet demo only, on mainnet), and messages, behind Journear's approval window (never signed automatically).
//
// - address / publicKey: the user's Solana address (base58 of its Ed25519 public key) and its 32 key bytes, or null
//   while logged out, or when Journear hasn't switched Solana on for this environment.
// - signTransaction({ network: 'devnet' | 'mainnet', transaction }): a serialized transaction (bytes or base64, as
//   @solana/web3.js `tx.serialize({ requireAllSignatures: false })` or @solana/kit's wire encoder make it; legacy or
//   v0) whose fee payer and only signer is `address`. Journear signs two shapes: one System Program transfer of SOL
//   from `address` to another account (phase 1), or a token send (phase 3, D1113: open the recipient's token account
//   if missing, then TransferChecked; core solana/token.ts), no address lookup tables. Anything else is refused
//   (4100, `data.reason` says why). The recent blockhash must be a current one of `network`. Resolves the signature
//   (base58, the transaction's id) and the signed transaction (base64), ready for `sendTransaction` on that network's
//   RPC. `'mainnet'` is passed on as it is: the SDK is never the gate. The vault signs mainnet only in Journear's staff
//   mainnet demo (a test app with the staff switch on, in a build with that rule); every other app gets 4100
//   `mainnet_not_allowed` before any window. An optional `sodaxData` (`0x` and lowercase hex, at most 8 KiB) carries a
//   Sodax deposit's details, sent only when given; the vault refuses it beside anything but a call to Sodax's asset
//   manager on mainnet (4100 `solana_other_program`), and signs no Sodax deposit yet.
// - tokenSend({ mint, to, amount, decimals, recentBlockhash }) (D1113 point 9): builds that token send for the app
//   (core buildSolanaTokenSend), so it needs no Solana library: the unsigned transaction to pass to signTransaction.
//   An optional `network`, `'devnet'` (the default) or `'mainnet'`, picks the network whose listed tokens and rule it
//   checks against (a token only the other network lists is `solana_other_network`). It decides nothing about who may
//   sign on mainnet: the vault does.
//   Pure and synchronous: it sends no request, reads no network and signs nothing. The built bytes are run through
//   the vault's own rule first, so what the vault would refuse throws here with the vault's reason and words (4100).
// - signMessage({ message }): bytes, or text (sent as its UTF-8), signed exactly as given: no prefix is added, as
//   every Solana wallet signs a message. Journear signs readable text, or an off-chain message (the
//   `\xffsolana offchain` form, version 0 or 1) whose only signer is `address`. Anything else is refused before any
//   window (4100, `data.reason` says why): bytes that aren't readable text, text that holds the address's raw public
//   key or could be read as a transaction, a message others must also sign. Resolves `{ signature, signedMessage,
//   publicKey }` as bytes (Wallet Standard's `solana:signMessage` shape); `signedMessage` is always exactly the bytes
//   sent. A "Sign In With Solana" message shows the site it signs in to. A message that is a blind hash (its text, or
//   an off-chain message's body, is 32 bytes, only a 32-byte hash in hex, or 32 bytes in base58, a bare address
//   included) follows the raw-signing rule: a test app's
//   is 4100 `hash_message_not_allowed_for_test_apps` here, before any window; a live app's needs its raw signing on
//   (else 4100 `hash_message_off`, from the vault).
// - offchainMessage(text): the version 1 off-chain message of `text` for `address` alone, for signMessage.
//
// The request is sent synchronously in the call, so a call from a click opens the approval popup in that click
// (client.ts). Inputs are checked here only for shape; the vault decides.
import type { ApprovalTicket } from './approval-window.ts';
import {
  ErrorCode,
  type PortMethod,
  type PortParamsMap,
  type PortResultMap,
  SOLANA_MAX_TOKEN_AMOUNT,
  SOLANA_MAX_TRANSACTION_BYTES,
  SOLANA_MESSAGE_MAX_BYTES,
  SOLANA_TOKEN_SEND_ERRORS,
  SODAX_DATA_MAX_BYTES,
  base64Decode,
  base64Encode,
  buildSolanaTokenSend,
  TEST_APP_HASH_RULE,
  encodeSolanaOffchainMessageV1,
  isSolanaHashMessage,
  isSodaxDataHex,
  parseSolanaAddress,
} from '@hana-id/core';
import { base58 } from '@scure/base';
import { HanaError, RpcCode, hanaError } from './errors.ts';

export interface SolanaHost {
  /** The vault's Solana address (the session's), or null. */
  solanaAddress(): string | null;
  request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
  /** Quiet sign-in (as for NEAR): null unless a sign-in is loading the wallet. */
  walletWait?(): Promise<ApprovalTicket> | null;
  /** A pk_test_ app: a message that is a blind hash is refused before any window opens (the vault refuses it too). */
  testApp?: boolean;
}

/** Bytes, or their standard base64 (as Solana RPCs and wallets print a transaction). */
export type SolanaBytes = Uint8Array | string;

/** `hana.solana`'s words for a network it doesn't take. */
const SOLANA_NETWORK_MESSAGE = "network must be 'devnet' or 'mainnet'";
/** `hana.solana`'s words for details it doesn't take (the port's one spelling). */
const SODAX_DATA_MESSAGE = `sodaxData must be 0x and lowercase hex of at most ${SODAX_DATA_MAX_BYTES} bytes`;

export interface SolanaSignTransactionParams {
  /** `'devnet'`, or `'mainnet'` (signed only in Journear's staff mainnet demo: any other app gets 4100 `mainnet_not_allowed`). */
  network: 'devnet' | 'mainnet';
  /** A serialized transaction (signature slots, then a legacy or v0 message), or its base64. */
  transaction: SolanaBytes;
  /**
   * Only for a Sodax deposit from Solana: the deposit's details (the hub calls whose keccak256 it signs), as Sodax's SDK
   * gives them: `0x`, then lowercase hex, at most 8 KiB of bytes. Sent only when given. Journear refuses details beside
   * any other transaction (4100 `solana_other_program`).
   */
  sodaxData?: `0x${string}`;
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
  /** A current blockhash of `network` (base58), e.g. `(await connection.getLatestBlockhash()).blockhash`. */
  recentBlockhash: string;
  /**
   * The network the send is for: `'devnet'` (the default) or `'mainnet'` (signed only in Journear's staff mainnet demo:
   * any other app gets 4100 `mainnet_not_allowed` from signTransaction). Its listed tokens and rule are checked.
   */
  network?: 'devnet' | 'mainnet';
}

export interface SolanaSignMessageParams {
  /** The bytes to sign, or text (signed as its UTF-8). 1 to 65535 bytes. */
  message: Uint8Array | string;
}

/** Wallet Standard's `solana:signMessage` output. */
export interface SolanaSignMessageResult {
  /** The 64-byte Ed25519 signature over `signedMessage`. */
  signature: Uint8Array;
  /** Exactly the bytes sent (a copy): nothing is added. */
  signedMessage: Uint8Array;
  /** The signer's 32-byte public key (the address's). */
  publicKey: Uint8Array;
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

// Without the `u` flag a regex sees UTF-16 code units: a surrogate that is not half of a pair, which UTF-8 can't
// encode (TextEncoder would sign U+FFFD in its place, bytes the app never meant).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The message's bytes (a copy): bytes as given, text as its UTF-8. */
function messageBytes(v: unknown): Uint8Array {
  let bytes: Uint8Array;
  if (v instanceof Uint8Array) bytes = Uint8Array.from(v);
  else if (typeof v === 'string' && !LONE_SURROGATE.test(v)) bytes = new TextEncoder().encode(v);
  else throw invalid('message must be bytes or text');
  if (bytes.length === 0 || bytes.length > SOLANA_MESSAGE_MAX_BYTES) throw invalid(`message must be 1 to ${SOLANA_MESSAGE_MAX_BYTES} bytes`);
  return bytes;
}

/**
 * A test app's message that is a blind hash (the text it shows is 32 bytes, or only a 32-byte hash in hex) is refused
 * before any window opens, as raw signing is for a test app: such a hash can authorise a mainnet action. The vault
 * refuses it too, and its answer is the one that counts (a live app's depends on its raw-signing setting). A message
 * of the wrong shape is left to the call's own checks.
 */
export function hashEarly(testApp: boolean, p: unknown, isHash: (bytes: Uint8Array) => boolean): void {
  if (!testApp || typeof p !== 'object' || p === null || !('message' in p)) return;
  const m = (p as { message: unknown }).message;
  const bytes = m instanceof Uint8Array ? m : typeof m === 'string' && !LONE_SURROGATE.test(m) ? new TextEncoder().encode(m) : null;
  if (bytes !== null && isHash(bytes)) throw hanaError(ErrorCode.unauthorized, TEST_APP_HASH_RULE, { reason: 'hash_message_not_allowed_for_test_apps' });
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

  /**
   * Signs a plain SOL send, or a token send (tokenSend builds it), on `network` after the user approves it in Journear's
   * window. Mainnet is passed on to the vault, which refuses it (4100 `mainnet_not_allowed`) outside the staff demo.
   * `sodaxData`, when given, must be in the port's one spelling (else -32602 here) and is sent as it is.
   */
  async signTransaction(p: SolanaSignTransactionParams): Promise<SolanaSignTransactionResult> {
    return this.#afterWallet(() => {
      this.#ready();
      if (typeof p !== 'object' || p === null) throw invalid('signTransaction takes { network, transaction }');
      const { network } = p;
      if (network !== 'devnet' && network !== 'mainnet') throw invalid(SOLANA_NETWORK_MESSAGE);
      const { sodaxData } = p;
      if (sodaxData !== undefined && !isSodaxDataHex(sodaxData)) throw invalid(SODAX_DATA_MESSAGE);
      // Only when given: every request without it is the same as before.
      return this.#host.request('solana_signTransaction', { network, transaction: toBase64(p.transaction), ...(sodaxData !== undefined ? { sodaxData } : {}) });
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
    const { network: networkIn } = p;
    const network = networkIn === undefined ? 'devnet' : networkIn;
    if (network !== 'devnet' && network !== 'mainnet') throw invalid(SOLANA_NETWORK_MESSAGE);
    const from = this.#host.solanaAddress() as string;
    let built: ReturnType<typeof buildSolanaTokenSend>;
    try {
      built = buildSolanaTokenSend({ from, to: p.to, mint: p.mint, amount, decimals: p.decimals, recentBlockhash: p.recentBlockhash }, network);
    } catch {
      // Only a malformed address is left to the builder's own checks.
      throw invalid(SOLANA_TOKEN_SEND_ERRORS.shape);
    }
    if (!built.ok) throw hanaError(4100, built.message, { reason: built.reason, chain: 'solana' });
    return built.transaction;
  }

  /**
   * Signs a message after the user approves it in Journear's window: readable text, or an off-chain message whose only
   * signer is this address. The bytes are signed exactly as given.
   */
  async signMessage(p: SolanaSignMessageParams): Promise<SolanaSignMessageResult> {
    // Before any window opens (the waiting one included): a test app's blind hash is refused here too.
    hashEarly(this.#host.testApp === true, p, isSolanaHashMessage);
    return this.#afterWallet(async () => {
      this.#ready();
      if (typeof p !== 'object' || p === null || !('message' in p)) throw invalid('signMessage takes { message }');
      const bytes = messageBytes(p.message);
      const r = await this.#host.request('solana_signMessage', { message: base64Encode(bytes) });
      return { signature: base58.decode(r.signature), signedMessage: bytes, publicKey: parseSolanaAddress(r.address) };
    });
  }

  /** The version 1 off-chain message of `text` with this address as its only signer: bytes for signMessage. */
  offchainMessage(text: string): Uint8Array {
    this.#ready();
    if (typeof text !== 'string') throw invalid('message must be bytes or text');
    messageBytes(text);
    const bytes = encodeSolanaOffchainMessageV1([parseSolanaAddress(this.#host.solanaAddress() as string)], text);
    if (bytes.length > SOLANA_MESSAGE_MAX_BYTES) throw invalid(`message must be 1 to ${SOLANA_MESSAGE_MAX_BYTES} bytes`);
    return bytes;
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
