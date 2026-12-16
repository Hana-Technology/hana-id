// `hana.sui`, the Sui signer: the user's address, a plain SUI send on Sui testnet and personal messages, behind
// Journear's approval window (never signed automatically).
//
// - address: the user's Sui address ("0x" and 64 lowercase hex characters), or null while logged out, or when
//   Journear hasn't switched Sui on for this environment. A Sui address is a hash of the key, so there is no public
//   key to read from it here.
// - signTransaction({ network: 'testnet', transaction }): the transaction's bytes (bytes or base64, as @mysten/sui
//   `await tx.build({ client })` makes them) whose sender and gas owner is `address`. For now Journear signs exactly
//   one shape: one split of the gas coin and one transfer of that new coin to another address, the fee paid from the
//   user's own coins or SUI address balance (not sponsored). Anything else is refused (4100, `data.reason` says
//   why). The gas coins must exist on Sui testnet, owned by `address`. Resolves the bytes (base64), the signature
//   (base64, Sui's serialized form) and the transaction's digest, ready for `executeTransaction` on a testnet RPC.
//   Token sends come later: for now one is refused with `sui_token_check_off` (or a `sui_token_*` reason when the
//   send itself is wrong).
// - signPersonalMessage({ message }): bytes, or a string taken as text (its UTF-8; unlike signTransaction, a string
//   here is never base64). Signed as every Sui wallet signs a personal message (Sui's personal-message intent, which
//   can never be a transaction signature). Journear signs readable text only; anything else is refused before any
//   window (4100, `data.reason` says why). Resolves `{ bytes, signature }`, both base64, Wallet Standard's
//   `sui:signPersonalMessage` shape: `bytes` is always exactly what was sent; check it with @mysten/sui
//   `verifyPersonalMessageSignature`. A message whose first line ends " wants you to sign in with your Sui account:"
//   shows the site it signs in to; its second line must be exactly the user's address (0x and 64 lowercase hex),
//   otherwise it is refused (4100, `sui_sign_in_other_address`).
//
// The request is sent synchronously in the call, so a call from a click opens the approval popup in that click
// (client.ts). Inputs are checked here only for shape; the vault decides.
import type { ApprovalTicket } from './approval-window.ts';
import { type PortMethod, type PortParamsMap, type PortResultMap, SUI_MAX_TRANSACTION_BYTES, SUI_MESSAGE_MAX_BYTES, base64Decode, base64Encode } from '@hana-id/core';
import { HanaError, RpcCode, hanaError } from './errors.ts';

export interface SuiHost {
  /** The vault's Sui address (the session's), or null. */
  suiAddress(): string | null;
  request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
  /** Quiet sign-in (as for NEAR): null unless a sign-in is loading the wallet. */
  walletWait?(): Promise<ApprovalTicket> | null;
}

/** Bytes, or their standard base64 (as Sui SDKs and wallets print a transaction). */
export type SuiBytes = Uint8Array | string;

export interface SuiSignTransactionParams {
  /** The only network Journear signs Sui transactions for, for now. */
  network: 'testnet';
  /** The transaction's bytes (Sui's TransactionData), or their base64. */
  transaction: SuiBytes;
}

export type SuiSignTransactionResult = PortResultMap['sui_signTransaction'];

export interface SuiSignPersonalMessageParams {
  /** The bytes to sign, or text (signed as its UTF-8). 1 to 65535 bytes. */
  message: Uint8Array | string;
}

/** Wallet Standard's `sui:signPersonalMessage` output. */
export interface SuiSignPersonalMessageResult {
  /** base64 of exactly the bytes sent: nothing is added. */
  bytes: string;
  /** base64 of Sui's serialized signature: 0x00 (Ed25519) ‖ signature (64) ‖ public key (32). */
  signature: string;
}

const invalid = (message: string): HanaError => new HanaError(RpcCode.invalidParams, message);

function toBase64(v: SuiBytes): string {
  let bytes: Uint8Array;
  if (v instanceof Uint8Array) bytes = v;
  else if (typeof v === 'string') {
    try {
      bytes = base64Decode(v);
    } catch {
      throw invalid('transaction must be bytes or a base64 string');
    }
  } else throw invalid('transaction must be bytes or a base64 string');
  if (bytes.length === 0 || bytes.length > SUI_MAX_TRANSACTION_BYTES) throw invalid(`transaction must be 1 to ${SUI_MAX_TRANSACTION_BYTES} bytes`);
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
  if (bytes.length === 0 || bytes.length > SUI_MESSAGE_MAX_BYTES) throw invalid(`message must be 1 to ${SUI_MESSAGE_MAX_BYTES} bytes`);
  return bytes;
}

export class HanaSui {
  readonly #host: SuiHost;

  constructor(host: SuiHost) {
    this.#host = host;
  }

  /** The user's Sui address ("0x" and 64 lowercase hex characters), or null. */
  get address(): string | null {
    return this.#host.suiAddress();
  }

  /** Signs a plain SUI send on Sui testnet after the user approves it in Journear's window. */
  async signTransaction(p: SuiSignTransactionParams): Promise<SuiSignTransactionResult> {
    return this.#afterWallet(() => {
      this.#ready();
      if (typeof p !== 'object' || p === null) throw invalid("signTransaction takes { network: 'testnet', transaction }");
      if (p.network !== 'testnet') throw invalid("network must be 'testnet'");
      return this.#host.request('sui_signTransaction', { network: 'testnet', transaction: toBase64(p.transaction) });
    });
  }

  /** Signs a personal message (readable text) after the user approves it in Journear's window. */
  async signPersonalMessage(p: SuiSignPersonalMessageParams): Promise<SuiSignPersonalMessageResult> {
    return this.#afterWallet(async () => {
      this.#ready();
      if (typeof p !== 'object' || p === null || !('message' in p)) throw invalid('signPersonalMessage takes { message }');
      const bytes = base64Encode(messageBytes(p.message));
      const r = await this.#host.request('sui_signPersonalMessage', { message: bytes });
      return { bytes, signature: r.signature };
    });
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
    if (this.#host.suiAddress() === null) throw hanaError(4100, 'Not logged in, or Sui isn’t on in this Journear Passport environment');
  }
}
