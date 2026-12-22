// Sui transaction codec, phase 1 (D1095 points 1, 4 and 12): a strict BCS decoder of `TransactionData` and the one rule
// the vault signs under, "a plain SUI send from the user's own address". Hand-written on @noble/hashes and
// @scure/base, no Sui SDK in the vault (D1095 point 8: `@mysten/sui` is a dev dependency of the tests only, which check
// this decoder against it byte for byte).
//
// The format (BCS: little-endian integers, ULEB128 lengths and enum tags, no padding):
//   TransactionData   = enum { V1(TransactionDataV1) }
//   TransactionDataV1 = { kind: TransactionKind, sender: address(32), gas_data: GasData, expiration: TransactionExpiration }
//   TransactionKind   = enum { ProgrammableTransaction { inputs: vector<CallArg>, commands: vector<Command> }, …system kinds }
//   GasData           = { payment: vector<ObjectRef>, owner: address, price: u64, budget: u64 }
//   ObjectRef         = (object id(32), version u64, digest vector<u8> of 32)
//   CallArg           = enum { Pure(vector<u8>), Object(ObjectArg), FundsWithdrawal(…) }
//   Command           = enum { MoveCall, TransferObjects, SplitCoins, MergeCoins, Publish, MakeMoveVec, Upgrade }
//   Argument          = enum { GasCoin, Input(u16), Result(u16), NestedResult(u16, u16) }
//   Expiration        = enum { None, Epoch(u64), ValidDuring{…, chain, nonce}, Validity{…, chain, nonce, proposers} }
// What a Sui wallet signs is Ed25519 over BLAKE2b-256(intent ‖ bcs), the intent [0, 0, 0] (TransactionData, V0, Sui):
// a transaction signature can never be a personal message's (another intent) nor the reverse.
//
// Strict, as the NEAR and Solana codecs: a non-minimal ULEB128, trailing bytes, a length past the end, an enum variant
// the decoder doesn't know (Sui adds variants in protocol upgrades: an unknown one is refused, never skipped), a system
// transaction kind, a bool or option tag other than 0 or 1, a name that isn't UTF-8, a digest that isn't 32 bytes, a
// gas coin listed twice, or anything over SUI_MAX_TRANSACTION_BYTES is `malformed`, `unsupported` or `too_large`;
// nothing undecodable is shown or signed.
//
// Phase 1's rule (suiPlainSend): a programmable transaction from the user's address, which is also the gas owner (no
// sponsor) and so the only signer, paying from 1 to SUI_MAX_GAS_COINS entries: its own coins and, at most once, its own
// SUI address balance on the request's network (a coin reservation, as `tx.build` adds when the address has one), of
// exactly two commands: SplitCoins(GasCoin, [amount]) then TransferObjects([that coin], recipient), the two inputs pure
// (a u64 amount over 0 and a 32-byte recipient other than the sender), nothing else. An expiration that names a chain
// must name the request's network's; on mainnet a payment of the reservation alone must also carry a bounded,
// chain-naming expiration (suiGasRule). Everything else is refused with its own reason: Move calls, other commands or inputs (objects
// included), sponsored gas, another sender.
//
// Phase 3 adds the second shape, a token send (token.ts suiTokenSend: Sui's own `0x2::pay::split_and_transfer<T>`),
// whose token is the Move call's type argument: the decoder keeps every Move call's type arguments as canonical type
// tags (suiTypeText prints them as Sui does), and refuses a module, function or type name that isn't a Move identifier.
// token.ts suiTransaction picks the rule a transaction is read by, and is what the vault, the window and the signer
// call. The sender, sponsor, gas and network rules both shapes meet are suiGasRule.
//
// Groundwork for reading a Sodax deposit from Sui (M5a; nothing calls it yet, and no rule reads it): a shared-object
// input keeps its initial shared version and whether it is passed mutable, so a reader can pin an object exactly; and
// suiPureBytes reads a pure input as exactly one BCS `vector<u8>`, by the same strict length rule as the decoder.
import { blake2b } from '@noble/hashes/blake2';
import { base58 } from '@scure/base';
import { isSuiAddress } from '../addresses.ts';
import { type Bytes, concatBytes, toBytes, toHex, utf8 } from '../bytes.ts';
import { fail } from '../decode/errors.ts';

/**
 * Sui testnet's chain identifier: base58 of its genesis checkpoint's digest (`4c78adac…`, whose first four bytes are
 * the `4c78adac` Sui's older JSON-RPC `sui_getChainIdentifier` answers). The vault signs only when every provider it
 * asks names exactly this, so no manifest or provider can make "testnet" another network. Mainnet's is
 * SUI_MAINNET_CHAIN_IDENTIFIER.
 */
export const SUI_TESTNET_CHAIN_IDENTIFIER = '69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD';

// Set in Sui phase 1.
/** Journear's size cap for a Sui transaction (Sui's own is 128 KiB; a plain send is a few hundred bytes). */
export const SUI_MAX_TRANSACTION_BYTES = 16 * 1024;
/** The most gas payment entries a plain send may have (Sui allows 256; each coin is checked on the request's network before any popup). */
export const SUI_MAX_GAS_COINS = 32;
/** 1 SUI in MIST. */
export const MIST_PER_SUI = 1_000_000_000n;
/**
 * Sui mainnet's chain identifier (`35834a8a…`): every provider a mainnet check asks must name exactly this.
 * Naming it lets a check ask for mainnet, names a mainnet coin reservation or expiry as another network, and is the
 * network the Sodax Sui deposit reader (sodax-deposit.ts readSodaxSuiDeposit) pins. A testnet request's mainnet
 * reservation or expiry is refused; the rules take the network as an argument, and a mainnet request is signed only
 * under the vault's staff mainnet demo rule.
 */
export const SUI_MAINNET_CHAIN_IDENTIFIER = '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S';
/** A network a provider check can ask for: `testnet` or `mainnet`. */
export type SuiCheckNetwork = 'testnet' | 'mainnet';
/** Each network's chain identifier, the identity every provider must answer for it (frozen). */
export const SUI_CHAIN_IDENTIFIER_OF: Readonly<Record<SuiCheckNetwork, string>> = Object.freeze({ testnet: SUI_TESTNET_CHAIN_IDENTIFIER, mainnet: SUI_MAINNET_CHAIN_IDENTIFIER });
/** Whether `v` is a network a provider check can ask for (an own key of SUI_CHAIN_IDENTIFIER_OF, nothing else). */
export const isSuiCheckNetwork = (v: unknown): v is SuiCheckNetwork => typeof v === 'string' && Object.hasOwn(SUI_CHAIN_IDENTIFIER_OF, v);
/** The intent a transaction is signed under: TransactionData, version 0, app Sui. */
export const SUI_TRANSACTION_INTENT: readonly number[] = Object.freeze([0, 0, 0]);

/** How deep a type tag may nest before the decoder gives up (`too_large`). */
const MAX_TYPE_DEPTH = 16;
/** The largest ULEB128 BCS value (2^31 − 1, BCS's limit). */
const MAX_ULEB = 0x7fffffff;

export interface SuiObjectRef {
  /** "0x" and 64 lowercase hex characters. */
  readonly objectId: string;
  readonly version: bigint;
  /** base58 of the 32-byte digest, as Sui prints it. */
  readonly digest: string;
}

export type SuiArgument =
  | { readonly kind: 'GasCoin' }
  | { readonly kind: 'Input'; readonly index: number }
  | { readonly kind: 'Result'; readonly index: number }
  | { readonly kind: 'NestedResult'; readonly index: number; readonly result: number };

export type SuiCallArg =
  | { readonly kind: 'Pure'; readonly bytes: Bytes }
  | { readonly kind: 'ImmOrOwnedObject'; readonly ref: SuiObjectRef }
  /**
   * A shared object: its id, the version it was first shared at (the pair names one object: an id with another initial
   * shared version is not that object) and whether it is passed for writing. `mutable` is true only for Sui's
   * `Mutable` access; `Immutable` and `NonExclusiveWrite` (tag 2, which only system transactions use) are not.
   * A rule that pins a shared object a Move function takes as `&mut` (the Sodax Sui reader's `Config` and `State`)
   * must require `mutable === true` and never accept `mutable === false`: `NonExclusiveWrite` reads as not mutable,
   * so it is refused with `Immutable`.
   */
  | { readonly kind: 'SharedObject'; readonly objectId: string; readonly initialSharedVersion: bigint; readonly mutable: boolean }
  | { readonly kind: 'Receiving'; readonly ref: SuiObjectRef }
  | { readonly kind: 'FundsWithdrawal' };

/** A primitive Move type. */
export type SuiPrimitiveType = 'bool' | 'u8' | 'u16' | 'u32' | 'u64' | 'u128' | 'u256' | 'address' | 'signer';

/** A Move type as the transaction carries it (Sui's `TypeTag`), kept whole: a token send's token is one. */
export type SuiTypeTag =
  | { readonly kind: SuiPrimitiveType }
  | { readonly kind: 'vector'; readonly of: SuiTypeTag }
  /** `address` is "0x" and 64 lowercase hex characters; `module` and `name` are Move identifiers. */
  | { readonly kind: 'struct'; readonly address: string; readonly module: string; readonly name: string; readonly params: readonly SuiTypeTag[] };

export type SuiCommand =
  | {
      readonly kind: 'MoveCall';
      readonly package: string;
      readonly module: string;
      readonly function: string;
      /** The call's type arguments, in order (a token send's one names its token). */
      readonly typeArguments: readonly SuiTypeTag[];
      readonly arguments: readonly SuiArgument[];
    }
  | { readonly kind: 'TransferObjects'; readonly objects: readonly SuiArgument[]; readonly address: SuiArgument }
  | { readonly kind: 'SplitCoins'; readonly coin: SuiArgument; readonly amounts: readonly SuiArgument[] }
  | { readonly kind: 'MergeCoins'; readonly destination: SuiArgument; readonly sources: readonly SuiArgument[] }
  | { readonly kind: 'Publish' }
  | { readonly kind: 'MakeMoveVec'; readonly elements: readonly SuiArgument[] }
  | { readonly kind: 'Upgrade' };

export type SuiExpiration =
  | { readonly kind: 'None' }
  | { readonly kind: 'Epoch'; readonly epoch: bigint }
  /**
   * ValidDuring and Validity: what binds the transaction to one chain is `chain` (base58, a chain identifier); the
   * epochs it is valid in are `minEpoch` to `maxEpoch` (each null when the bytes leave it open).
   */
  | { readonly kind: 'ValidDuring' | 'Validity'; readonly chain: string; readonly minEpoch: bigint | null; readonly maxEpoch: bigint | null };

export interface SuiTransactionData {
  /** "0x" and 64 lowercase hex characters. */
  readonly sender: string;
  readonly gas: { readonly payment: readonly SuiObjectRef[]; readonly owner: string; readonly price: bigint; readonly budget: bigint };
  readonly expiration: SuiExpiration;
  readonly inputs: readonly SuiCallArg[];
  readonly commands: readonly SuiCommand[];
}

class Reader {
  at = 0;

  constructor(private readonly b: Uint8Array) {}

  get left(): number {
    return this.b.length - this.at;
  }

  u8(): number {
    if (this.left < 1) fail('malformed', 'The Sui bytes end early');
    return this.b[this.at++] as number;
  }

  bytes(n: number): Bytes {
    if (this.left < n) fail('malformed', 'The Sui bytes end early');
    const out = toBytes(this.b.subarray(this.at, this.at + n));
    this.at += n;
    return out;
  }

  u16(): number {
    const lo = this.u8();
    return lo | (this.u8() << 8);
  }

  u32(): number {
    const b = this.bytes(4);
    return (b[0] as number) + (b[1] as number) * 0x100 + (b[2] as number) * 0x10000 + (b[3] as number) * 0x1000000;
  }

  u64(): bigint {
    const b = this.bytes(8);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i] as number);
    return v;
  }

  /** BCS's ULEB128 (lengths and enum tags): the minimal form only, at most 2^31 − 1. */
  uleb(): number {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = this.u8();
      value += (byte & 0x7f) * 2 ** (7 * i);
      if ((byte & 0x80) === 0) {
        if (i > 0 && byte === 0) fail('malformed', 'A Sui length is not in its shortest form');
        if (value > MAX_ULEB) fail('malformed', 'A Sui length is too large');
        return value;
      }
    }
    return fail('malformed', 'A Sui length is over 5 bytes');
  }

  /** A length that must also fit in what is left (each item at least `min` bytes). */
  len(min = 1): number {
    const n = this.uleb();
    if (n * min > this.left) fail('malformed', 'A Sui length is past the end');
    return n;
  }

  option<T>(read: () => T): T | null {
    const tag = this.uleb();
    if (tag > 1) fail('malformed', 'A Sui option is not None or Some');
    return tag === 1 ? read() : null;
  }

  address(): string {
    return `0x${toHex(this.bytes(32))}`;
  }

  name(): string {
    const b = this.bytes(this.len());
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
    } catch {
      return fail('malformed', 'A Sui name is not UTF-8');
    }
  }

  digest(): string {
    if (this.uleb() !== 32) fail('malformed', 'A Sui digest is not 32 bytes');
    return base58.encode(this.bytes(32));
  }

  objectRef(): SuiObjectRef {
    return { objectId: this.address(), version: this.u64(), digest: this.digest() };
  }

  vector<T>(read: () => T, min = 1): T[] {
    const n = this.len(min);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read());
    return out;
  }
}

/** TypeTag's variants in BCS order (Sui's `TypeTag`): 6 is a vector, 7 a struct, the rest primitives. */
const PRIMITIVE_TYPES: Readonly<Record<number, SuiPrimitiveType>> = Object.freeze({ 0: 'bool', 1: 'u8', 2: 'u64', 3: 'u128', 4: 'address', 5: 'signer', 8: 'u16', 9: 'u32', 10: 'u256' });

/**
 * A Move identifier as Sui's own deserializer accepts it (move-core-types `Identifier::is_valid`): an ASCII letter then
 * letters, digits and `_`, or `_` then at least one of them. Anything else can't be on chain, so it is `malformed`
 * here; and a printed type can't hide `::`, `<` or a look-alike character in a name.
 */
const IDENTIFIER = /^(?:[A-Za-z][A-Za-z0-9_]*|_[A-Za-z0-9_]+)$/u;
/**
 * The longest Move identifier Sui takes (its protocol config's `max_move_identifier_len`, 128 since protocol version
 * 9): no module, function or type of a longer name can be on chain, so a longer one is `malformed` too.
 */
export const SUI_MAX_IDENTIFIER_LENGTH = 128;

function identifier(r: Reader): string {
  const n = r.name();
  if (n.length > SUI_MAX_IDENTIFIER_LENGTH || !IDENTIFIER.test(n)) fail('malformed', 'A Sui name is not a Move identifier');
  return n;
}

function typeTag(r: Reader, depth = 0): SuiTypeTag {
  if (depth > MAX_TYPE_DEPTH) fail('too_large', 'A Sui type nests too deeply');
  const tag = r.uleb();
  if (tag === 6) return { kind: 'vector', of: typeTag(r, depth + 1) };
  if (tag === 7) {
    // struct: address, module, name, type parameters
    const address = r.address();
    const module = identifier(r);
    const name = identifier(r);
    return { kind: 'struct', address, module, name, params: r.vector(() => typeTag(r, depth + 1)) };
  }
  const primitive = PRIMITIVE_TYPES[tag];
  if (primitive === undefined) return fail('unsupported', 'Journear doesn’t know this Sui type');
  return { kind: primitive };
}

/**
 * A type as Sui prints it, the one spelling (`@mysten/sui` TypeTagSerializer.tagToString on its own BCS output): a
 * struct's address as "0x" and 64 lowercase hex characters, `::module::Name`, then any type parameters in `<…>` joined
 * by ", "; `vector<…>`; a primitive by its name.
 */
export function suiTypeText(t: SuiTypeTag): string {
  if (t.kind === 'vector') return `vector<${suiTypeText(t.of)}>`;
  if (t.kind === 'struct') return `${t.address}::${t.module}::${t.name}${t.params.length > 0 ? `<${t.params.map(suiTypeText).join(', ')}>` : ''}`;
  return t.kind;
}

function argument(r: Reader): SuiArgument {
  const tag = r.uleb();
  if (tag === 0) return { kind: 'GasCoin' };
  if (tag === 1) return { kind: 'Input', index: r.u16() };
  if (tag === 2) return { kind: 'Result', index: r.u16() };
  if (tag === 3) {
    const index = r.u16();
    return { kind: 'NestedResult', index, result: r.u16() };
  }
  return fail('unsupported', 'Journear doesn’t know this Sui argument');
}

function callArg(r: Reader): SuiCallArg {
  const tag = r.uleb();
  if (tag === 0) return { kind: 'Pure', bytes: r.bytes(r.len(0)) };
  if (tag === 1) {
    const object = r.uleb();
    if (object === 0) return { kind: 'ImmOrOwnedObject', ref: r.objectRef() };
    if (object === 1) {
      const objectId = r.address();
      const initialSharedVersion = r.u64();
      const access = r.uleb(); // 0 Immutable, 1 Mutable, 2 NonExclusiveWrite
      if (access > 2) fail('unsupported', 'Journear doesn’t know this Sui shared object access');
      return { kind: 'SharedObject', objectId, initialSharedVersion, mutable: access === 1 };
    }
    if (object === 2) return { kind: 'Receiving', ref: r.objectRef() };
    return fail('unsupported', 'Journear doesn’t know this Sui object input');
  }
  if (tag === 2) {
    // FundsWithdrawal: reservation (MaxAmountU64), type (Balance<T>), from (Sender, Sponsor or SenderAllowance).
    if (r.uleb() !== 0) fail('unsupported', 'Journear doesn’t know this Sui withdrawal');
    r.u64();
    if (r.uleb() !== 0) fail('unsupported', 'Journear doesn’t know this Sui withdrawal');
    typeTag(r);
    const from = r.uleb();
    if (from === 2) {
      r.address();
      r.address();
    } else if (from > 2) fail('unsupported', 'Journear doesn’t know this Sui withdrawal');
    return { kind: 'FundsWithdrawal' };
  }
  return fail('unsupported', 'Journear doesn’t know this Sui input');
}

function command(r: Reader): SuiCommand {
  const tag = r.uleb();
  const args = () => r.vector(() => argument(r));
  switch (tag) {
    case 0: {
      const pkg = r.address();
      const module = identifier(r);
      const fn = identifier(r);
      const typeArguments = r.vector(() => typeTag(r));
      return { kind: 'MoveCall', package: pkg, module, function: fn, typeArguments, arguments: args() };
    }
    case 1: {
      const objects = args();
      return { kind: 'TransferObjects', objects, address: argument(r) };
    }
    case 2: {
      const coin = argument(r);
      return { kind: 'SplitCoins', coin, amounts: args() };
    }
    case 3: {
      const destination = argument(r);
      return { kind: 'MergeCoins', destination, sources: args() };
    }
    case 4:
      r.vector(() => r.bytes(r.len(0)));
      r.vector(() => r.address(), 32);
      return { kind: 'Publish' };
    case 5:
      r.option(() => typeTag(r));
      return { kind: 'MakeMoveVec', elements: args() };
    case 6:
      r.vector(() => r.bytes(r.len(0)));
      r.vector(() => r.address(), 32);
      r.address();
      argument(r);
      return { kind: 'Upgrade' };
    default:
      return fail('unsupported', 'Journear doesn’t know this Sui command');
  }
}

function expiration(r: Reader): SuiExpiration {
  const tag = r.uleb();
  if (tag === 0) return { kind: 'None' };
  if (tag === 1) return { kind: 'Epoch', epoch: r.u64() };
  if (tag === 2 || tag === 3) {
    const minEpoch = r.option(() => r.u64());
    const maxEpoch = r.option(() => r.u64());
    for (let i = 0; i < 2; i++) r.option(() => r.u64()); // min/max timestamp
    const chain = r.digest();
    r.u32(); // nonce
    if (tag === 3) {
      r.option(() => {
        r.u64(); // epoch
        const proposers = r.vector(() => r.u32(), 4);
        if (proposers.length === 0) fail('malformed', 'A Sui proposer list is empty');
        for (let i = 1; i < proposers.length; i++) if ((proposers[i] as number) <= (proposers[i - 1] as number)) fail('malformed', 'A Sui proposer list is out of order');
      });
    }
    return { kind: tag === 2 ? 'ValidDuring' : 'Validity', chain, minEpoch: minEpoch ?? null, maxEpoch: maxEpoch ?? null };
  }
  return fail('unsupported', 'Journear doesn’t know this Sui expiration');
}

/** Decodes BCS `TransactionData` strictly (V1, a programmable transaction). Throws DecodeError. */
export function decodeSuiTransactionData(bytes: Uint8Array): SuiTransactionData {
  if (!(bytes instanceof Uint8Array)) fail('malformed', 'The Sui transaction must be bytes');
  if (bytes.length > SUI_MAX_TRANSACTION_BYTES) fail('too_large', 'The Sui transaction is over Journear’s size limit');
  const r = new Reader(bytes);
  if (r.uleb() !== 0) fail('unsupported', 'Journear reads version 1 Sui transactions only');
  if (r.uleb() !== 0) fail('unsupported', 'Journear reads programmable Sui transactions only');
  const inputs = r.vector(() => callArg(r));
  const commands = r.vector(() => command(r));
  const sender = r.address();
  const payment = r.vector(() => r.objectRef(), 73);
  const owner = r.address();
  const price = r.u64();
  const budget = r.u64();
  const exp = expiration(r);
  if (r.left !== 0) fail('malformed', 'The Sui transaction has bytes after its end');
  // The network refuses a gas coin listed twice; so does this decoder.
  if (new Set(payment.map((p) => p.objectId)).size !== payment.length) fail('malformed', 'A Sui gas coin is listed twice');
  return { sender, gas: { payment, owner, price, budget }, expiration: exp, inputs, commands };
}

/**
 * A coin's balance, read from the object's own BCS (`Object`, as a provider gives it) and trusted only because the
 * bytes hash to the digest the transaction names: base58(BLAKE2b-256("Object::" ‖ bytes)) must be `ref.digest`. The
 * transaction's object reference fixes the coin's whole state, so no provider can change the amount without changing
 * the digest. Then, from those bytes: a Move object (not a package) whose type is exactly `Coin<coinType>` (Sui's
 * `MoveObjectType::Coin`, the form every non-SUI coin takes), at exactly `ref.version`, its contents exactly the coin's
 * id (`ref.objectId`) and one u64, owned by the address `owner`, and nothing after its end. Null for anything else
 * (another digest, type, version, id or owner, or bytes out of shape). Never throws.
 */
export function suiCoinObjectBalance(bcs: Uint8Array, ref: SuiObjectRef, coinType: string, owner: string): bigint | null {
  try {
    if (!(bcs instanceof Uint8Array) || bcs.length > SUI_MAX_TRANSACTION_BYTES) return null;
    if (base58.encode(blake2b(concatBytes(utf8('Object::'), bcs), { dkLen: 32 })) !== ref.digest) return null;
    const r = new Reader(bcs);
    if (r.uleb() !== 0) return null; // Data::Move
    if (r.uleb() !== 3) return null; // MoveObjectType::Coin(TypeTag)
    if (suiTypeText(typeTag(r)) !== coinType) return null;
    if (r.u8() > 1) return null; // has_public_transfer
    if (r.u64() !== ref.version) return null;
    if (r.uleb() !== 40) return null; // contents: UID, then Balance { value: u64 }
    if (r.address() !== ref.objectId) return null;
    const balance = r.u64();
    if (r.uleb() !== 0 || r.address() !== owner) return null; // Owner::AddressOwner
    r.digest(); // previous_transaction
    r.u64(); // storage_rebate
    return r.left === 0 ? balance : null;
  } catch {
    return null;
  }
}

/** Why a pure input isn't one BCS `vector<u8>` (suiPureBytes). */
export type SuiPureBytesRefusal = 'length_not_canonical' | 'length_past_end' | 'bytes_after_end';

export type SuiPureBytesResult = { readonly ok: true; readonly bytes: Bytes } | { readonly ok: false; readonly reason: SuiPureBytesRefusal };

/**
 * A pure input's bytes read as exactly one BCS `vector<u8>` (what a Move `vector<u8>` argument is): a ULEB128 length in
 * its shortest form, at most 2^31 − 1 and at most 5 bytes (the decoder's own rule), then exactly that many bytes and
 * nothing after. Anything else is a refusal, never a guess: a length that isn't canonical (`0x94 0x00` for 20), one
 * past the end, or a byte after the vector. Never throws for bytes; the returned bytes are a copy.
 */
export function suiPureBytes(bytes: Uint8Array): SuiPureBytesResult {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('suiPureBytes takes bytes');
  let n = 0;
  let at = 0;
  for (;;) {
    if (at === 5) return { ok: false, reason: 'length_not_canonical' };
    if (at >= bytes.length) return { ok: false, reason: 'length_past_end' };
    const byte = bytes[at] as number;
    n += (byte & 0x7f) * 2 ** (7 * at);
    at++;
    if ((byte & 0x80) === 0) {
      if (at > 1 && byte === 0) return { ok: false, reason: 'length_not_canonical' };
      break;
    }
  }
  if (n > MAX_ULEB) return { ok: false, reason: 'length_not_canonical' };
  const left = bytes.length - at;
  if (n > left) return { ok: false, reason: 'length_past_end' };
  if (n < left) return { ok: false, reason: 'bytes_after_end' };
  return { ok: true, bytes: toBytes(bytes.subarray(at)) };
}

/** The transaction's digest (its id on Sui, base58): BLAKE2b-256 of "TransactionData::" ‖ bcs. */
export function suiTransactionDigest(bytes: Uint8Array): string {
  return base58.encode(blake2b(concatBytes(utf8('TransactionData::'), bytes), { dkLen: 32 }));
}

/** What a Sui Ed25519 key signs for a transaction: BLAKE2b-256 of the intent [0, 0, 0] ‖ bcs. */
export function suiTransactionSigningDigest(bytes: Uint8Array): Bytes {
  return toBytes(blake2b(concatBytes(Uint8Array.from(SUI_TRANSACTION_INTENT), bytes), { dkLen: 32 }));
}

/**
 * True when a gas payment entry is a coin reservation (the address balance spent as gas, Sui's newer form): its digest
 * ends in twenty 0xac bytes (Sui's `COIN_RESERVATION_MAGIC`).
 */
export function isSuiCoinReservation(ref: SuiObjectRef): boolean {
  const d = base58.decode(ref.digest);
  return d.length === 32 && d.subarray(12).every((b) => b === 0xac);
}

/** A coin reservation's payload: the amount reserved from the address balance (MIST) and the epoch it is valid in. */
export interface SuiCoinReservation {
  readonly amount: bigint;
  readonly epoch: number;
}

/** A coin reservation's amount (u64le, digest bytes 0..8) and epoch (u32le, 8..12), or null for any other entry. */
export function suiCoinReservation(ref: SuiObjectRef): SuiCoinReservation | null {
  if (!isSuiCoinReservation(ref)) return null;
  const d = base58.decode(ref.digest);
  const epoch = ((d[8] as number) | ((d[9] as number) << 8) | ((d[10] as number) << 16)) + (d[11] as number) * 0x1000000;
  return { amount: u64le(d.subarray(0, 8)), epoch };
}

/** BCS of the TypeTag `0x2::accumulator::Key<0x2::balance::Balance<0x2::sui::SUI>>`: what a SUI balance is keyed by. */
const SUI_BALANCE_KEY_TYPE_TAG: Bytes = (() => {
  const two = new Uint8Array(32);
  two[31] = 2;
  const str = (t: string) => concatBytes(Uint8Array.of(t.length), utf8(t));
  // TypeTag::Struct is variant 7; a StructTag is address, module, name, then a vector of type parameters.
  const struct = (module: string, name: string, params: Uint8Array[]) => concatBytes(Uint8Array.of(7), two, str(module), str(name), Uint8Array.of(params.length), ...params);
  return toBytes(struct('accumulator', 'Key', [struct('balance', 'Balance', [struct('sui', 'SUI', [])])]));
})();
/** The accumulator root object (`0xacc`), the parent of every address balance's field. */
const SUI_ACCUMULATOR_ROOT: Bytes = toBytes(Uint8Array.from({ length: 32 }, (_, i) => (i === 30 ? 0x0a : i === 31 ? 0xcc : 0)));

/**
 * The object id a coin reservation of `owner`'s SUI address balance carries on the network whose chain identifier is
 * `chainIdentifier`: the balance's accumulator field id (a dynamic field of `0xacc` keyed by the owner) XOR the chain
 * identifier. Sui masks it so that a reservation made for one network names nothing on another (Sui's
 * `coin_reservation.rs`: the validator unmasks it with its own chain identifier and the field must exist and be the
 * sender's). Checked against `@mysten/sui`'s own `createCoinReservationRef` in the tests.
 */
export function suiCoinReservationId(owner: string, chainIdentifier: string): string {
  if (!isSuiAddress(owner)) throw new Error('Malformed Sui address');
  const key = fromHexAddress(owner);
  const len = new Uint8Array(8);
  len[0] = key.length;
  const field = blake2b(concatBytes(Uint8Array.of(0xf0), SUI_ACCUMULATOR_ROOT, len, key, SUI_BALANCE_KEY_TYPE_TAG), { dkLen: 32 });
  const chain = base58.decode(chainIdentifier);
  if (chain.length !== 32) throw new Error('Malformed Sui chain identifier');
  return `0x${toHex(field.map((b, i) => b ^ (chain[i] as number)))}`;
}

const fromHexAddress = (a: string): Uint8Array => Uint8Array.from({ length: 32 }, (_, i) => parseInt(a.slice(2 + 2 * i, 4 + 2 * i), 16));

// Sui phase 1.
/** Why the plain-send rule refuses a Sui transaction (stable, the vault's error `reason`); a token send has its own reasons. */
export type SuiRefusalReason =
  | 'sui_other_sender'
  | 'sui_sponsored'
  | 'sui_no_gas_payment'
  | 'sui_too_many_gas_coins'
  | 'sui_other_network'
  | 'sui_move_call'
  | 'sui_not_a_send'
  | 'sui_other_inputs'
  | 'sui_send_to_self'
  | 'sui_zero_amount';

/** What a plain SUI send is. */
export interface SuiPlainSend {
  /** The user's address (the sender, gas owner and only signer). */
  readonly from: string;
  readonly to: string;
  readonly mist: bigint;
  /** The most the fee can be: the gas budget, in MIST. */
  readonly gasBudget: bigint;
  readonly gasPrice: bigint;
  /** The coins the fee is paid from (each checked on the request's network before any popup); none when only the balance pays. */
  readonly gasCoins: readonly SuiObjectRef[];
  /** The user's SUI address balance reserved for the fee and the send (on the request's network, checked offline), or null. */
  readonly reservation: SuiCoinReservation | null;
}

/** A refusal: the stable reason and its words. */
export type SuiRefusal = { readonly ok: false; readonly reason: SuiRefusalReason; readonly message: string };

export type SuiPlainSendResult = { readonly ok: true; readonly send: SuiPlainSend } | SuiRefusal;

/** The words of each refusal: one line, the request's fault, never a value from it. */
export const SUI_REFUSALS: Readonly<Record<SuiRefusalReason, string>> = Object.freeze({
  sui_other_sender: 'Journear signs only Sui transactions sent from your own address',
  sui_sponsored: 'Journear signs only Sui transactions whose fee is paid by your own address',
  sui_no_gas_payment: 'This Sui transaction names nothing to pay its fee from',
  sui_too_many_gas_coins: `Journear signs only Sui sends that pay their fee from at most ${SUI_MAX_GAS_COINS} coins`,
  // Testnet's words; a mainnet request's name mainnet (suiRefusal).
  sui_other_network: 'This Sui transaction is for another network than Sui testnet',
  // Reworded in phase 3: two things are signed now, a plain SUI send and a token send (token.ts).
  sui_move_call: 'Journear signs only a plain SUI or token send on Sui for now: this calls another Move function',
  sui_not_a_send: 'Journear signs only a plain SUI or token send on Sui for now',
  sui_other_inputs: 'Journear signs only a plain SUI or token send on Sui for now: this uses other objects or inputs',
  sui_send_to_self: 'This Sui transaction sends SUI to your own address',
  sui_zero_amount: 'This Sui transaction sends no SUI',
});

const refuse = (reason: SuiRefusalReason): SuiRefusal => ({ ok: false, reason, message: SUI_REFUSALS[reason] });

/** The other-network sentence, one per network (SUI_REFUSALS has testnet's). */
const SUI_OTHER_NETWORK_WORDS: Readonly<Record<SuiCheckNetwork, string>> = Object.freeze({
  testnet: SUI_REFUSALS.sui_other_network,
  // The Tech Lead's approved words (2026-12-17, D1172).
  mainnet: 'This is for another Sui network',
});

// Plan piece M3c.
/**
 * A refusal in the words for the request's network: SUI_REFUSALS are testnet's; on mainnet the one sentence that
 * names a network is mainnet's own.
 */
export function suiRefusal(reason: SuiRefusalReason, network: SuiCheckNetwork): SuiRefusal {
  return reason === 'sui_other_network' ? { ok: false, reason, message: SUI_OTHER_NETWORK_WORDS[network] } : refuse(reason);
}

/** `network` is a network these rules know, or a TypeError (a caller bug: never a refusal, never a default). */
export function checkSuiNetwork(network: unknown): asserts network is SuiCheckNetwork {
  if (!isSuiCheckNetwork(network)) throw new TypeError('sui: network must be testnet or mainnet');
}

/** The other network's name: whose reservation, expiry or listed coin type is `sui_other_network`. */
export const SUI_OTHER_NETWORK: Readonly<Record<SuiCheckNetwork, SuiCheckNetwork>> = Object.freeze({ testnet: 'mainnet', mainnet: 'testnet' });

function u64le(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i] as number);
  return v;
}

/** The split coin as libraries pass it to the transfer: the first result of command 0, nested or not. */
const isFirstSplit = (a: SuiArgument | undefined): boolean => (a?.kind === 'NestedResult' && a.index === 0 && a.result === 0) || (a?.kind === 'Result' && a.index === 0);

/** What pays a Sui transaction's fee: the user's own coins, at most one reservation of its SUI balance on the request's network, or (a token send only) its SUI address balance with no payment named. */
export interface SuiGas {
  readonly ok: true;
  /** The coins the fee is paid from (each checked on the request's network before any popup). */
  readonly gasCoins: readonly SuiObjectRef[];
  /** The user's SUI address balance reserved for the fee (on the request's network, checked offline), or null. */
  readonly reservation: SuiCoinReservation | null;
}

/**
 * The widest epoch window a token send with an empty gas payment may name: max − min, so this epoch and the next.
 */
export const SUI_EMPTY_PAYMENT_MAX_EPOCHS = 1n;

// `coins` is phase 1's, `coins_or_balance` phase 3's; `network` is plan piece M3c, mainnet's rule M3e.
/**
 * The sender, sponsor, gas and network rules every Sui transaction the vault signs meets, in this order (their reasons
 * come before any rule about the commands): sent from `me`, its fee paid by `me`, from at most SUI_MAX_GAS_COINS entries
 * of its own coins and at most one reservation of its own SUI balance on `network`, and an expiration that names a
 * chain names `network`'s. `payment` says whether an empty payment may stand: never for a plain SUI send (`coins`:
 * `tx.build` never makes one), and for a token send (`coins_or_balance`) only with a `ValidDuring` or
 * `Validity` expiration, which names its network (`network`'s, checked just before) in the signed bytes: the fee then
 * comes from the user's SUI address balance, as Sui's own builder does it when that balance covers the budget.
 * `network` is required: the approved request's, never a default. The other network's reservation or chain is
 * `sui_other_network`. On mainnet a payment that is only a reservation (no coin object to spend) also needs the
 * empty payment's bounded, chain-naming expiration (`sui_no_gas_payment` otherwise), so its replay safety never rests
 * on Sui deduplicating the digest within the reservation's epochs.
 */
export function suiGasRule(tx: SuiTransactionData, me: string, payment: 'coins' | 'coins_or_balance', network: SuiCheckNetwork): SuiGas | SuiRefusal {
  checkSuiNetwork(network);
  if (!isSuiAddress(me)) throw new Error('Malformed Sui address');
  if (tx.sender !== me) return refuse('sui_other_sender');
  if (tx.gas.owner !== me) return refuse('sui_sponsored');
  const empty = tx.gas.payment.length === 0;
  if (empty && payment === 'coins') return refuse('sui_no_gas_payment');
  if (tx.gas.payment.length > SUI_MAX_GAS_COINS) return refuse('sui_too_many_gas_coins');
  // The address balance pays through a coin reservation: it must be this sender's SUI balance on `network` (its id
  // masked by that network's chain identifier, so it names nothing on another network) and reserve something. The decoder
  // refuses an id listed twice, so there is at most one.
  let reservation: SuiCoinReservation | null = null;
  const gasCoins: SuiObjectRef[] = [];
  for (const ref of tx.gas.payment) {
    const r = suiCoinReservation(ref);
    if (!r) {
      gasCoins.push(ref);
      continue;
    }
    // Not the sender's SUI balance on `network`: its SUI balance on the other network is another network; anything
    // else (another coin's balance of the sender, another address's, or no balance at all: the id alone can't tell
    // which) is an input this send doesn't take.
    if (ref.objectId !== suiCoinReservationId(me, SUI_CHAIN_IDENTIFIER_OF[network])) return suiRefusal(ref.objectId === suiCoinReservationId(me, SUI_CHAIN_IDENTIFIER_OF[SUI_OTHER_NETWORK[network]]) ? 'sui_other_network' : 'sui_other_inputs', network);
    if (r.amount === 0n) return refuse('sui_no_gas_payment');
    reservation = r;
  }
  const exp = tx.expiration;
  const namesChain = exp.kind === 'ValidDuring' || exp.kind === 'Validity';
  if (namesChain && exp.chain !== SUI_CHAIN_IDENTIFIER_OF[network]) return suiRefusal('sui_other_network', network);
  // An empty payment with no chain in the bytes: nothing would tie the fee, or the transaction, to `network`. And it
  // must be bounded in time: both epochs named, in order, and at most SUI_EMPTY_PAYMENT_MAX_EPOCHS apart (as
  // `tx.build` makes it: this epoch and the next), so a signature with no gas coin to spend can't be replayed later.
  // M3e, mainnet: a payment of a reservation alone spends no owned object, so nothing in the inputs stops the same
  // signed bytes running twice within the reservation's epochs but Sui's digest deduplication (its validity check
  // accepts a non-empty payment without an expiration). Mainnet moves real money: the same bounded, chain-naming
  // expiration as an empty payment is required, so the signature is dead after its window whatever Sui retains.
  const balanceOnly = empty || (gasCoins.length === 0 && network === 'mainnet');
  if (balanceOnly && !namesChain) return refuse('sui_no_gas_payment');
  if (balanceOnly && namesChain && (exp.minEpoch === null || exp.maxEpoch === null || exp.minEpoch > exp.maxEpoch || exp.maxEpoch - exp.minEpoch > SUI_EMPTY_PAYMENT_MAX_EPOCHS)) return refuse('sui_no_gas_payment');
  return { ok: true, gasCoins, reservation };
}

// Sui phase 1.
/**
 * The plain-send rule: the transaction is exactly a plain SUI send from `me` (a canonical Sui address) on `network`
 * (required; suiGasRule), or the reason it isn't. The transaction must already have decoded (decodeSuiTransactionData).
 * Pure: the same answer in the vault and the approval window.
 */
export function suiPlainSend(tx: SuiTransactionData, me: string, network: SuiCheckNetwork): SuiPlainSendResult {
  const gas = suiGasRule(tx, me, 'coins', network);
  if (!gas.ok) return gas;
  const { gasCoins, reservation } = gas;
  if (tx.commands.some((c) => c.kind === 'MoveCall')) return refuse('sui_move_call');
  const [split, transfer] = tx.commands;
  if (tx.commands.length !== 2 || split?.kind !== 'SplitCoins' || transfer?.kind !== 'TransferObjects') return refuse('sui_not_a_send');
  const amountArg = split.amounts[0];
  const toArg = transfer.address;
  if (
    split.coin.kind !== 'GasCoin' ||
    split.amounts.length !== 1 ||
    amountArg?.kind !== 'Input' ||
    transfer.objects.length !== 1 ||
    !isFirstSplit(transfer.objects[0]) ||
    toArg.kind !== 'Input' ||
    toArg.index === amountArg.index
  ) {
    return refuse('sui_not_a_send');
  }
  // Exactly the two pure inputs the commands use: an 8-byte amount and a 32-byte address; no object, nothing unused.
  if (tx.inputs.length !== 2) return refuse('sui_other_inputs');
  const amount = tx.inputs[amountArg.index];
  const to = tx.inputs[toArg.index];
  if (amount?.kind !== 'Pure' || to?.kind !== 'Pure' || amount.bytes.length !== 8 || to.bytes.length !== 32) return refuse('sui_other_inputs');
  const recipient = `0x${toHex(to.bytes)}`;
  if (recipient === me) return refuse('sui_send_to_self');
  const mist = u64le(amount.bytes);
  if (mist === 0n) return refuse('sui_zero_amount');
  return { ok: true, send: { from: me, to: recipient, mist, gasBudget: tx.gas.budget, gasPrice: tx.gas.price, gasCoins, reservation } };
}
