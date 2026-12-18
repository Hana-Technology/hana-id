// Sui phase 3c: the builder behind the SDK's `hana.sui.tokenSend`, a small BCS writer, the mirror of codec.ts's reader.
// It writes exactly the one shape token.ts's suiTokenSend accepts, so an app needs no Sui library to send a token:
//   inputs   the coins (ImmOrOwnedObject, in the order given), then the amount (pure u64), then the recipient (pure
//            address);
//   commands 1. MergeCoins(Input(0), [Input(1) … Input(k)])   only, and always, when there are 2 or more coins
//            2. MoveCall 0x2::pay::split_and_transfer<T>(Input(0), Input(amount), Input(recipient))
// sent from the user, who is also the gas owner (no sponsor), with the gas payment, price and budget as given. With
// gas coins the expiration is None; with no gas coin (the fee from the user's SUI address balance) it is
// ValidDuring { epoch, epoch + 1, no timestamps, Sui testnet's chain identifier, a random u32 nonce }, which is what
// @mysten/sui's resolver writes in both cases. So the bytes equal that library's `Transaction` for the same inputs
// (the tests check it byte for byte). The output is then decoded and run through suiTransaction itself: what this
// returns is what the vault accepts, and anything the vault would refuse (a send to oneself, SUI itself, a recipient
// that is one of the coins or below 0x10000, a coin also paying the fee) comes back as the same reason and words,
// before any request is sent. Pure but for the nonce: it reads no network and signs nothing.
import { base58 } from '@scure/base';
import { type Bytes, concatBytes, utf8 } from '../bytes.ts';
import { SUI_MAX_GAS_COINS, SUI_MAX_IDENTIFIER_LENGTH, SUI_TESTNET_CHAIN_IDENTIFIER, type SuiCheckNetwork, type SuiObjectRef, decodeSuiTransactionData } from './codec.ts';
import { SUI_MAX_TOKEN_COINS, type SuiTokenSend, type SuiTransactionRefusalReason, suiTransaction } from './token.ts';

// The approved SDK errors (Sui phase 3, question 13), verbatim.
/** The words of the builder's argument errors (developer-facing). */
export const SUI_TOKEN_SEND_ERRORS = Object.freeze({
  shape: 'tokenSend takes { coinType, to, amount, coins, gasPrice, gasBudget, gasPayment, epoch }',
  amount: 'amount must be a whole number of units above 0',
  coins: `coins must be 1 to ${SUI_MAX_TOKEN_COINS} object references`,
  epoch: 'epoch is needed when gasPayment is empty',
  mainnetBalanceFee: 'gasPayment must list SUI coins on mainnet: the fee from the address balance is for testnet only',
});

/** The largest u64: the most a token amount, a gas price or budget, or an object version can be. */
export const SUI_MAX_U64 = 0xffff_ffff_ffff_ffffn;

/** What a token send is built from. */
export interface SuiTokenSendInput {
  /** The sender, gas owner and only signer (the user's Sui address, canonical). */
  readonly from: string;
  /** The token `T`: `0x{package}::module::NAME`, a struct with no type parameters (the package may be short, `0x2`). */
  readonly coinType: string;
  /** The recipient's address: "0x" and 64 hex characters. */
  readonly to: string;
  /** The amount in the token's smallest units: 1 to 2^64 - 1. */
  readonly amount: bigint;
  /** The user's coins of `T` to send from, 1 to SUI_MAX_TOKEN_COINS: the first is split from, the rest merged into it. */
  readonly coins: readonly SuiObjectRef[];
  readonly gasPrice: bigint;
  readonly gasBudget: bigint;
  /** The user's SUI coins that pay the fee, at most SUI_MAX_GAS_COINS; none for the fee from its SUI address balance. */
  readonly gasPayment: readonly SuiObjectRef[];
  /** The current epoch: needed when `gasPayment` is empty (the transaction is then valid in it and the next one). */
  readonly epoch?: bigint | null;
  /** The ValidDuring nonce (a u32), when `gasPayment` is empty. Random when left out, as @mysten/sui's. */
  readonly nonce?: number;
}

export type SuiTokenSendBuild =
  | { readonly ok: true; readonly transaction: Bytes; readonly send: SuiTokenSend }
  | { readonly ok: false; readonly reason: SuiTransactionRefusalReason; readonly message: string };

const FRAMEWORK = (() => {
  const a = new Uint8Array(32);
  a[31] = 2;
  return a;
})();
const HEX_ADDRESS = /^0x[0-9a-fA-F]{64}$/u;
// A Move identifier as Sui's own deserializer accepts it (codec.ts's rule), at most SUI_MAX_IDENTIFIER_LENGTH long.
const IDENTIFIER = '(?:[A-Za-z][A-Za-z0-9_]*|_[A-Za-z0-9_]+)';
const COIN_TYPE = new RegExp(`^0x([0-9a-fA-F]{1,64})::(${IDENTIFIER})::(${IDENTIFIER})$`, 'u');

function uleb(n: number): Uint8Array {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v = Math.floor(v / 128);
    if (v === 0) return Uint8Array.from([...out, b]);
    out.push(b | 0x80);
  }
}

function u64(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

const u16 = (v: number): Uint8Array => Uint8Array.of(v & 0xff, v >> 8);
const vector = (items: readonly Uint8Array[]): Uint8Array => concatBytes(uleb(items.length), ...items);
const bytesOf = (b: Uint8Array): Uint8Array => concatBytes(uleb(b.length), b);
const name = (s: string): Uint8Array => bytesOf(utf8(s));
const some = (v: Uint8Array): Uint8Array => concatBytes(Uint8Array.of(1), v);
const NONE = Uint8Array.of(0);
const input = (index: number): Uint8Array => concatBytes(uleb(1), u16(index)); // Argument::Input(u16)

function hexBytes(hex: string): Bytes {
  const h = hex.padStart(64, '0');
  return Uint8Array.from({ length: 32 }, (_, i) => Number.parseInt(h.slice(2 * i, 2 * i + 2), 16)) as Bytes;
}

/** An address, "0x" and exactly 64 hex characters (either case: a short or long one is a typo, never padded). */
function address(text: unknown, error: string): Bytes {
  if (typeof text !== 'string' || !HEX_ADDRESS.test(text)) throw new TypeError(error);
  return hexBytes(text.slice(2));
}

const isU64 = (v: unknown): v is bigint => typeof v === 'bigint' && v >= 0n && v <= SUI_MAX_U64;

/**
 * A list read once: its length, then each entry by index (a hole is `undefined`), into a plain array, so neither a
 * sparse array nor a getter can show one value to the checks and another to the writer. Null when not an array.
 */
function snapshot(v: unknown): unknown[] | null {
  if (!Array.isArray(v)) return null;
  const n = v.length;
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) out.push(v[i]);
  return out;
}

/** ObjectRef: id (32), version (u64), digest (a 32-byte vector), each field read once; with the id, for the checks. */
function objectRef(r: unknown, error: string): { readonly id: string; readonly bytes: Uint8Array } {
  if (typeof r !== 'object' || r === null) throw new TypeError(error);
  const { objectId, version, digest } = r as Record<string, unknown>;
  const id = address(objectId, error);
  if (!isU64(version) || typeof digest !== 'string') throw new TypeError(error);
  let d: Uint8Array;
  try {
    d = base58.decode(digest);
  } catch {
    throw new TypeError(error);
  }
  if (d.length !== 32) throw new TypeError(error);
  return { id: (objectId as string).toLowerCase(), bytes: concatBytes(id, u64(version), bytesOf(d)) };
}

/** TypeTag::Struct (7): address, module, name, no type parameters. */
function coinTypeTag(text: unknown): Uint8Array {
  const m = typeof text === 'string' ? COIN_TYPE.exec(text) : null;
  if (m === null || (m[2] as string).length > SUI_MAX_IDENTIFIER_LENGTH || (m[3] as string).length > SUI_MAX_IDENTIFIER_LENGTH) throw new TypeError(SUI_TOKEN_SEND_ERRORS.shape);
  return concatBytes(uleb(7), hexBytes(m[1] as string), name(m[2] as string), name(m[3] as string), uleb(0));
}

function randomNonce(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] as number;
}

/**
 * The BCS `TransactionData` of a token send in the one shape the vault signs, unsigned, without checking it against
 * the rule. Throws a TypeError or RangeError, in SUI_TOKEN_SEND_ERRORS' words, for arguments of the wrong form.
 * Prefer buildSuiTokenSend, which also runs the rule.
 */
export function encodeSuiTokenSend(p: SuiTokenSendInput): Bytes {
  return encode(p).transaction;
}

/** The writer, with the sender as it was read (once) and written. */
function encode(p: SuiTokenSendInput): { readonly transaction: Bytes; readonly from: string } {
  const E = SUI_TOKEN_SEND_ERRORS;
  if (typeof p !== 'object' || p === null) throw new TypeError(E.shape);
  // Every field is read once, here; everything below checks and writes these values only.
  const { from: fromIn, to: toIn, coinType, amount, coins: coinsIn, gasPrice, gasBudget, gasPayment: paymentIn, epoch, nonce: nonceIn } = p;
  const from = address(fromIn, E.shape);
  const to = address(toIn, E.shape);
  const type = coinTypeTag(coinType);
  if (typeof amount !== 'bigint' || amount < 1n || amount > SUI_MAX_U64) throw new RangeError(E.amount);
  const coinList = snapshot(coinsIn);
  if (coinList === null || coinList.length < 1 || coinList.length > SUI_MAX_TOKEN_COINS) throw new RangeError(E.coins);
  const coins = coinList.map((c) => objectRef(c, E.coins));
  if (!isU64(gasPrice) || !isU64(gasBudget)) throw new TypeError(E.shape);
  const paymentList = snapshot(paymentIn);
  if (paymentList === null || paymentList.length > SUI_MAX_GAS_COINS) throw new TypeError(E.shape);
  const payment = paymentList.map((c) => objectRef(c, E.shape));
  // Sui refuses a gas coin listed twice, and so does the decoder: the shape error, before any bytes.
  if (new Set(payment.map((c) => c.id)).size !== payment.length) throw new TypeError(E.shape);
  let expiration: Uint8Array;
  if (payment.length > 0) expiration = uleb(0); // None
  else {
    if (epoch === undefined || epoch === null) throw new TypeError(E.epoch);
    // The epoch after it must be a u64 too.
    if (!isU64(epoch) || epoch === SUI_MAX_U64) throw new TypeError(E.shape);
    const nonce = nonceIn ?? randomNonce();
    if (!Number.isInteger(nonce) || nonce < 0 || nonce > 0xffff_ffff) throw new TypeError(E.shape);
    // ValidDuring (2): min epoch, max epoch, min and max timestamp (options), the chain (a 32-byte digest), the nonce.
    expiration = concatBytes(uleb(2), some(u64(epoch)), some(u64(epoch + 1n)), NONE, NONE, bytesOf(base58.decode(SUI_TESTNET_CHAIN_IDENTIFIER)), u32(nonce));
  }
  const n = coins.length;
  const inputs = [
    ...coins.map((c) => concatBytes(uleb(1), uleb(0), c.bytes)), // CallArg::Object(ObjectArg::ImmOrOwnedObject)
    concatBytes(uleb(0), bytesOf(u64(amount))), // CallArg::Pure
    concatBytes(uleb(0), bytesOf(to)),
  ];
  const sources = Array.from({ length: n - 1 }, (_, i) => input(i + 1));
  const merge = concatBytes(uleb(3), input(0), vector(sources)); // Command::MergeCoins
  const call = concatBytes(uleb(0), FRAMEWORK, name('pay'), name('split_and_transfer'), vector([type]), vector([input(0), input(n), input(n + 1)])); // Command::MoveCall
  const commands = n > 1 ? [merge, call] : [call];
  const transaction = concatBytes(
    uleb(0), // TransactionData::V1
    uleb(0), // TransactionKind::ProgrammableTransaction
    vector(inputs),
    vector(commands),
    from,
    vector(payment.map((c) => c.bytes)), // GasData: payment, owner, price, budget
    from,
    u64(gasPrice),
    u64(gasBudget),
    expiration,
  );
  return { transaction, from: (fromIn as string).toLowerCase() };
}

/**
 * A token send from `from`, built in the one shape the vault signs and checked by the vault's own rule
 * (suiTransaction): the unsigned transaction and what the approval window will show, or the reason and words the
 * vault would refuse it with. Throws (encodeSuiTokenSend) for arguments of the wrong form.
 */
export function buildSuiTokenSend(p: SuiTokenSendInput, network: SuiCheckNetwork = 'testnet'): SuiTokenSendBuild {
  // The fee-from-balance form's expiration names testnet's chain (above): on mainnet only the gas-coin form is built.
  if (network === 'mainnet' && Array.isArray(p.gasPayment) && p.gasPayment.length === 0) throw new TypeError(SUI_TOKEN_SEND_ERRORS.mainnetBalanceFee);
  const { transaction, from } = encode(p);
  let data: ReturnType<typeof decodeSuiTransactionData>;
  try {
    data = decodeSuiTransactionData(transaction);
  } catch {
    // The writer's checks leave nothing for the decoder to refuse; if it ever does, it is the shape error, never a
    // raw decoder error.
    throw new TypeError(SUI_TOKEN_SEND_ERRORS.shape);
  }
  // The network's own rule (a coin type only the other network lists is refused, sui_other_network).
  const checked = suiTransaction(data, from, network);
  if (!checked.ok) return checked;
  // A Move call always goes to the token rule; a plain send here would be this writer's bug.
  if (checked.send !== 'token') throw new Error('The Sui token-send writer built something else');
  return { ok: true, transaction, send: checked.tokenSend };
}
