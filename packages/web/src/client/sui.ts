// `hana.sui`, the Sui signer: the user's address and a plain SUI send on Sui testnet, behind Journear's approval
// window (never signed automatically).
//
// - address: the user's Sui address ("0x" and 64 lowercase hex characters), or null while logged out, or when
//   Journear hasn't switched Sui on for this environment. A Sui address is a hash of the key, so there is no public
//   key to read from it here.
// - signTransaction({ network: 'testnet', transaction }): the transaction's bytes (bytes or base64, as @mysten/sui
//   `await tx.build({ client })` makes them) whose sender and gas owner is `address`. For now Journear signs exactly
//   one shape: one split of the gas coin and one transfer of that new coin to another address, the fee paid from the
//   user's own coins (not sponsored, not from the address balance). Anything else is refused (4100, `data.reason` says
//   why). The gas coins must be current Sui testnet coins of `address`. Resolves the bytes (base64), the signature
//   (base64, Sui's serialized form) and the transaction's digest, ready for `executeTransaction` on a testnet RPC.
//
// The request is sent synchronously in the call, so a call from a click opens the approval popup in that click
// (client.ts). Inputs are checked here only for shape; the vault decides.
import type { ApprovalTicket } from './approval-window.ts';
import { type PortMethod, type PortParamsMap, type PortResultMap, SUI_MAX_TRANSACTION_BYTES, base64Decode, base64Encode } from '@hana-id/core';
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
