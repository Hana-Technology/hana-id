// `hana.solana`, the Solana signer: the user's address and a plain SOL send on devnet, behind Journear's approval
// window (never signed automatically).
//
// - address / publicKey: the user's Solana address (base58 of its Ed25519 public key) and its 32 key bytes, or null
//   while logged out, or when Journear hasn't switched Solana on for this environment.
// - signTransaction({ network: 'devnet', transaction }): a serialized transaction (bytes or base64, as
//   @solana/web3.js `tx.serialize({ requireAllSignatures: false })` or @solana/kit's wire encoder make it; legacy or
//   v0) whose fee payer and only signer is `address`. For now Journear signs exactly one shape: one System Program
//   transfer of SOL from `address` to another account, no address lookup tables. Anything else is refused (4100,
//   `data.reason` says why). The recent blockhash must be a current devnet one. Resolves the signature (base58, the
//   transaction's id) and the signed transaction (base64), ready for `sendTransaction` on a devnet RPC.
//
// The request is sent synchronously in the call, so a call from a click opens the approval popup in that click
// (client.ts). Inputs are checked here only for shape; the vault decides.
import type { ApprovalTicket } from './approval-window.ts';
import { type PortMethod, type PortParamsMap, type PortResultMap, SOLANA_MAX_TRANSACTION_BYTES, base64Decode, base64Encode, parseSolanaAddress } from '@hana-id/core';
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

const invalid = (message: string): HanaError => new HanaError(RpcCode.invalidParams, message);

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

  /** Signs a plain SOL send on devnet after the user approves it in Journear's window. */
  async signTransaction(p: SolanaSignTransactionParams): Promise<SolanaSignTransactionResult> {
    return this.#afterWallet(() => {
      this.#ready();
      if (typeof p !== 'object' || p === null) throw invalid("signTransaction takes { network: 'devnet', transaction }");
      if (p.network !== 'devnet') throw invalid("network must be 'devnet'");
      return this.#host.request('solana_signTransaction', { network: 'devnet', transaction: toBase64(p.transaction) });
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
    if (this.#host.solanaAddress() === null) throw hanaError(4100, 'Not logged in, or Solana isn’t on in this Journear Passport environment');
  }
}
