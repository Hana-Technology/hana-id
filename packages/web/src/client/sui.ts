// `hana.sui`, the Sui signer: the user's address, a plain SUI send or a token send on Sui testnet (or, for Journear's
// staff mainnet demo only, on mainnet) and personal messages, behind Journear's approval window (never signed
// automatically).
//
// - address: the user's Sui address ("0x" and 64 lowercase hex characters), or null while logged out, or when
//   Journear hasn't switched Sui on for this environment.
// - publicKey: the account's Ed25519 public key (32 bytes, a copy), or null with the address. A Sui address is a hash
//   of the key, so the vault reports the key beside it (core checks it hashes to the address); null from a vault that
//   predates it. Wallet Standard accounts carry it.
// - signTransaction({ network: 'testnet' | 'mainnet', transaction }): the transaction's bytes (bytes or base64, as @mysten/sui
//   `await tx.build({ client })` makes them) whose sender and gas owner is `address`. For now Journear signs exactly
//   one shape: one split of the gas coin and one transfer of that new coin to another address, the fee paid from the
//   user's own coins or SUI address balance (not sponsored). Anything else is refused (4100, `data.reason` says
//   why). The gas coins must exist on `network`, owned by `address`. Resolves the bytes (base64), the signature
//   (base64, Sui's serialized form) and the transaction's digest, ready for `executeTransaction` on that network's
//   RPC. `'mainnet'` is passed on as it is: the SDK is never the gate. The vault signs mainnet only in Journear's staff
//   mainnet demo (a test app with the staff switch on, in a build with that rule); every other app gets 4100
//   `mainnet_not_allowed` before any window.
//   Token sends come later: for now one is refused with `sui_token_check_off` (or a `sui_token_*` reason when the
//   send itself is wrong).
// - tokenSend({ coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }): builds a token send for the
//   app (core buildSuiTokenSend) in the one shape Journear signs, an optional merge of the user's coins and then Sui's
//   own `0x2::pay::split_and_transfer<T>`, so the token, the amount and the recipient are all in the signed bytes: the
//   transaction's bytes to pass to signTransaction. Pure and synchronous: it sends no request, reads no network and
//   signs nothing. The built bytes are run through the vault's own rule first, so what the vault would refuse throws
//   here with the vault's reason and words (4100). Nothing trusts it: the vault, the window and the signer check the
//   bytes again. An optional `network`, `'testnet'` (the default) or `'mainnet'`, picks the network whose rule it
//   checks against. On mainnet only the gas-coin form is built: the fee from the address balance (`gasPayment: []`)
//   names testnet in its bytes, so asking for it on mainnet throws -32602. It decides nothing about who may sign on
//   mainnet: the vault does.
// - signPersonalMessage({ message }): bytes, or a string taken as text (its UTF-8; unlike signTransaction, a string
//   here is never base64). Signed as every Sui wallet signs a personal message (Sui's personal-message intent, which
//   can never be a transaction signature). Journear signs readable text only; anything else is refused before any
//   window (4100, `data.reason` says why). Resolves `{ bytes, signature }`, both base64, Wallet Standard's
//   `sui:signPersonalMessage` shape: `bytes` is always exactly what was sent; check it with @mysten/sui
//   `verifyPersonalMessageSignature`. A message whose first line ends " wants you to sign in with your Sui account:"
//   shows the site it signs in to; its second line must be exactly the user's address (0x and 64 lowercase hex),
//   otherwise it is refused (4100, `sui_sign_in_other_address`). A message that is a blind hash (32 bytes of text, text
//   that is only a 32-byte hash in hex, or 32 bytes in base58) follows the raw-signing rule: a test app's is 4100
//   `hash_message_not_allowed_for_test_apps` here, before any window; a live app's needs its raw signing on (else
//   4100 `hash_message_off`, from the vault).
//
// The request is sent synchronously in the call, so a call from a click opens the approval popup in that click
// (client.ts). Inputs are checked here only for shape; the vault decides.
import type { ApprovalTicket } from './approval-window.ts';
import {
  type PortMethod,
  type PortParamsMap,
  type PortResultMap,
  SUI_MAX_TOKEN_COINS,
  SUI_MAX_TRANSACTION_BYTES,
  SUI_MAX_U64,
  SUI_MESSAGE_MAX_BYTES,
  SUI_TOKEN_SEND_ERRORS,
  type SuiObjectRef,
  base64Decode,
  base64Encode,
  buildSuiTokenSend,
  isSuiHashMessage,
} from '@hana-id/core';
import { HanaError, RpcCode, hanaError } from './errors.ts';
import { hashEarly } from './solana.ts';

export interface SuiHost {
  /** The vault's Sui address (the session's), or null. */
  suiAddress(): string | null;
  /** The Sui account's Ed25519 public key (base64) the vault reported with the address, or null. */
  suiPublicKey?(): string | null;
  request<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
  /** Quiet sign-in (as for NEAR): null unless a sign-in is loading the wallet. */
  walletWait?(): Promise<ApprovalTicket> | null;
  /** A pk_test_ app: a message that is a blind hash is refused before any window opens (the vault refuses it too). */
  testApp?: boolean;
}

/** Bytes, or their standard base64 (as Sui SDKs and wallets print a transaction). */
export type SuiBytes = Uint8Array | string;

/** `hana.sui`'s words for a network it doesn't take. */
const SUI_NETWORK_MESSAGE = "network must be 'testnet' or 'mainnet'";

export interface SuiSignTransactionParams {
  /** `'testnet'`, or `'mainnet'` (signed only in Journear's staff mainnet demo: any other app gets 4100 `mainnet_not_allowed`). */
  network: 'testnet' | 'mainnet';
  /** The transaction's bytes (Sui's TransactionData), or their base64. */
  transaction: SuiBytes;
}

export type SuiSignTransactionResult = PortResultMap['sui_signTransaction'];

/** A whole number as a `bigint`, a safe integer `number` or a string of digits (as Sui RPCs print them). */
export type SuiInteger = bigint | number | string;

/** An owned object as a Sui RPC lists it: its id, version and digest. */
export interface SuiObjectRefParams {
  /** "0x" and 64 hex characters. */
  objectId: string;
  version: SuiInteger;
  /** base58, as Sui prints it. */
  digest: string;
}

export interface SuiTokenSendParams {
  /** The token's type, `0x{package}::module::NAME`, e.g. Circle's testnet USDC (`0xa1ec…7e29::usdc::USDC`). */
  coinType: string;
  /** The recipient's address: "0x" and 64 hex characters (a shorter one is refused, never padded). */
  to: string;
  /** The amount in the token's smallest units (1 USDC is 1000000 at 6 decimals), 1 to 2^64 - 1. */
  amount: SuiInteger;
  /**
   * The user's coins of this token to send from, 1 to 32, together holding at least `amount` (from `listCoins` on a
   * testnet RPC): the first is split from, the others merged into it first.
   */
  coins: SuiObjectRefParams[];
  /** The gas price in MIST, e.g. the reference gas price (`getReferenceGasPrice`). */
  gasPrice: SuiInteger;
  /** The most the fee may be, in MIST (the window shows it as the max fee). */
  gasBudget: SuiInteger;
  /**
   * The user's SUI coins that pay the fee, at most 32; or none (`[]`) for the fee from the user's SUI address balance,
   * which then needs `epoch`.
   */
  gasPayment: SuiObjectRefParams[];
  /** The current epoch (`getCurrentSystemState`), when `gasPayment` is empty: the transaction is valid in it and the next. */
  epoch?: SuiInteger;
  /**
   * The network the send is for: `'testnet'` (the default) or `'mainnet'` (signed only in Journear's staff mainnet demo:
   * any other app gets 4100 `mainnet_not_allowed` from signTransaction). On mainnet `gasPayment` must list SUI coins.
   */
  network?: 'testnet' | 'mainnet';
}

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

/** A whole number as a bigint, or null for anything else (a fraction, a sign, an exponent, a non-number). */
function units(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? BigInt(v) : null;
  if (typeof v === 'string' && /^[0-9]{1,20}$/.test(v)) return BigInt(v);
  return null;
}

/** An object reference with its version as a bigint (the rest is checked by the builder), or `error`. */
function objectRef(v: unknown, error: string): SuiObjectRef {
  if (typeof v !== 'object' || v === null) throw invalid(error);
  const { objectId, version, digest } = v as Record<string, unknown>;
  const n = units(version);
  if (typeof objectId !== 'string' || typeof digest !== 'string' || n === null || n > SUI_MAX_U64) throw invalid(error);
  return { objectId, version: n, digest };
}

/** A list read once (its length, then each entry by index; a hole is `undefined`), or null when not an array. */
function list(v: unknown): unknown[] | null {
  if (!Array.isArray(v)) return null;
  const n = v.length;
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) out.push(v[i]);
  return out;
}

const TOKEN_SEND_ERRORS: readonly string[] = Object.values(SUI_TOKEN_SEND_ERRORS);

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

  /**
   * The Sui account's Ed25519 public key (32 bytes, a copy), or null: null too while the address is, and from a
   * Journear Passport vault that predates it. Its Sui address (BLAKE2b-256 of 0x00 and the key) is `address`.
   */
  get publicKey(): Uint8Array | null {
    if (this.address === null) return null;
    const key = this.#host.suiPublicKey?.() ?? null;
    return key === null ? null : base64Decode(key);
  }

  /**
   * Signs a plain SUI send, or a token send (tokenSend builds it), on `network` after the user approves it in
   * Journear's window. Mainnet is passed on to the vault, which refuses it (4100 `mainnet_not_allowed`) outside the
   * staff demo.
   */
  async signTransaction(p: SuiSignTransactionParams): Promise<SuiSignTransactionResult> {
    return this.#afterWallet(() => {
      this.#ready();
      if (typeof p !== 'object' || p === null) throw invalid('signTransaction takes { network, transaction }');
      const { network } = p;
      if (network !== 'testnet' && network !== 'mainnet') throw invalid(SUI_NETWORK_MESSAGE);
      return this.#host.request('sui_signTransaction', { network, transaction: toBase64(p.transaction) });
    });
  }

  /**
   * Builds a token send from this user for {@link HanaSui.signTransaction}: the user's coins of the token merged if
   * there are several, then Sui's own `0x2::pay::split_and_transfer<T>` of `amount` to `to`, so the token, the amount
   * and the recipient are all in what the user signs. Journear signs exactly this shape. Returns the transaction's
   * bytes. Pure: it sends nothing, reads no network and signs nothing; the window asks the user to approve when you
   * pass it to `signTransaction`.
   *
   * Throws -32602 for arguments of the wrong form, and 4100 (with `data.reason`) for a send Journear would refuse: to
   * the user's own address, SUI itself, a recipient that isn't a wallet address, a coin that also pays the fee. 4100
   * too while logged out, or where Sui is off.
   */
  tokenSend(p: SuiTokenSendParams): Uint8Array {
    this.#ready();
    const E = SUI_TOKEN_SEND_ERRORS;
    if (typeof p !== 'object' || p === null) throw invalid(E.shape);
    // Every field is read once, here (a getter can't show the checks one value and the builder another).
    const { coinType, to, amount: amountIn, coins: coinsIn, gasPrice: priceIn, gasBudget: budgetIn, gasPayment: paymentIn, epoch: epochIn, network: networkIn } = p;
    const network = networkIn === undefined ? 'testnet' : networkIn;
    if (network !== 'testnet' && network !== 'mainnet') throw invalid(SUI_NETWORK_MESSAGE);
    if (typeof coinType !== 'string' || typeof to !== 'string') throw invalid(E.shape);
    const amount = units(amountIn);
    if (amount === null || amount < 1n || amount > SUI_MAX_U64) throw invalid(E.amount);
    const coinList = list(coinsIn);
    if (coinList === null || coinList.length < 1 || coinList.length > SUI_MAX_TOKEN_COINS) throw invalid(E.coins);
    const coins = coinList.map((c) => objectRef(c, E.coins));
    const gasPrice = units(priceIn);
    const gasBudget = units(budgetIn);
    const paymentList = list(paymentIn);
    if (gasPrice === null || gasBudget === null || paymentList === null) throw invalid(E.shape);
    const gasPayment = paymentList.map((c) => objectRef(c, E.shape));
    let epoch: bigint | null = null;
    if (gasPayment.length === 0 && network === 'mainnet') throw invalid(E.mainnetBalanceFee);
    if (gasPayment.length === 0) {
      if (epochIn === undefined || epochIn === null) throw invalid(E.epoch);
      epoch = units(epochIn);
      if (epoch === null) throw invalid(E.shape);
    }
    const from = this.#host.suiAddress() as string;
    let built: ReturnType<typeof buildSuiTokenSend>;
    try {
      built = buildSuiTokenSend({ from, coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }, network);
    } catch (e) {
      // What is left to the builder's own checks (an address, a type, a digest, a range) throws in the approved words.
      throw invalid(e instanceof Error && TOKEN_SEND_ERRORS.includes(e.message) ? e.message : E.shape);
    }
    if (!built.ok) throw hanaError(4100, built.message, { reason: built.reason, chain: 'sui' });
    return built.transaction;
  }

  /** Signs a personal message (readable text) after the user approves it in Journear's window. */
  async signPersonalMessage(p: SuiSignPersonalMessageParams): Promise<SuiSignPersonalMessageResult> {
    // Before any window opens (the waiting one included): a test app's blind hash is refused here too.
    hashEarly(this.#host.testApp === true, p, isSuiHashMessage);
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
