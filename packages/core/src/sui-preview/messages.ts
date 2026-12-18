// The Sui test run's gRPC calls, as bytes (Sui phase 2, D1112; `sui.rpc.v2`, field numbers from Sui's own protos,
// checked against `@mysten/sui` 3.1.2's generated types in the tests):
//
//   LedgerService/GetServiceInfo        {}                          → { chain_id 1, epoch 3, checkpoint_height 4, server 8 }
//   TransactionExecutionService/        { transaction 1: { bcs 1: { value 2 } }, read_mask 2: { paths 1… },
//     SimulateTransaction                 checks 3: ENABLED (0), do_gas_selection 4: false }
//                                       → { transaction 1: ExecutedTransaction { digest 1, effects 4, balance_changes 8… } }
//   LedgerService/GetObject             { object_id 1, read_mask 3: { paths 1… } }
//     (a token send's recipient,        → { object 1: Object { object_id 2, object_type 6 } }, or gRPC NOT_FOUND
//     Sui phase 3b)
//   LedgerService/BatchGetObjects       { requests 1…: { object_id 1, version 2 }, read_mask 2: { paths 1… } }
//     (the mainnet network check,       → { objects 1…: GetObjectResult { object 1: Object { object_id 2, version 3,
//     M2a, D1163)                           digest 4, owner 5 } | error 2: google.rpc.Status { code 1, message 2 } } }
//
// `do_gas_selection` is always false: the bytes are the ones to be signed, and the node must not choose other coins.
// Only the unsigned bytes go out (no signature). The answer is read strictly into what the run compares: the status
// (and its error kind and command), the epoch, the gas used, every changed object, every balance change; a field the
// read mask asks for that a success lacks makes the answer out of shape (SuiAnswerError), never a guessed value.
import { base58 } from '@scure/base';
import { isSuiAddress } from '../addresses.ts';
import { type Bytes, concatBytes } from '../bytes.ts';
import { SUI_MAX_GAS_COINS } from '../sui/codec.ts';
import { SUI_MAX_TOKEN_COINS } from '../sui/token.ts';
import { ProtobufError, all, lenField, one, readMessage, varintField } from './protobuf.ts';

export const SUI_SERVICE_INFO_METHOD = 'sui.rpc.v2.LedgerService/GetServiceInfo';
export const SUI_SIMULATE_METHOD = 'sui.rpc.v2.TransactionExecutionService/SimulateTransaction';
export const SUI_GET_OBJECT_METHOD = 'sui.rpc.v2.LedgerService/GetObject';
export const SUI_BATCH_GET_OBJECTS_METHOD = 'sui.rpc.v2.LedgerService/BatchGetObjects';

/** What GetObject is asked to return: the object's id (to match the question) and its type (for the probe's lines). */
export const SUI_GET_OBJECT_READ_MASK: readonly string[] = Object.freeze(['object_id', 'object_type']);

/** What BatchGetObjects is asked to return of each coin: what a transaction's object reference names, and its owner. */
export const SUI_COIN_REF_READ_MASK: readonly string[] = Object.freeze(['object_id', 'version', 'digest', 'owner']);
/**
 * The same, and the object's own BCS (`bcs`): what a whole coin's balance is read from (core suiCoinObjectBalance,
 * which trusts the bytes only when they hash to the transaction's digest for the coin).
 */
export const SUI_COIN_BCS_READ_MASK: readonly string[] = Object.freeze([...SUI_COIN_REF_READ_MASK, 'bcs']);
/** The most objects one batch asks about: every coin a token send may name (its gas coins and its token coins). */
export const SUI_MAX_BATCH_OBJECTS = SUI_MAX_GAS_COINS + SUI_MAX_TOKEN_COINS;

/** What SimulateTransaction is asked to return: exactly what the run compares, nothing more. */
export const SUI_SIMULATE_READ_MASK: readonly string[] = Object.freeze([
  'transaction.digest',
  'transaction.effects.status',
  'transaction.effects.epoch',
  'transaction.effects.gas_used',
  'transaction.effects.changed_objects',
  'transaction.balance_changes',
]);

/** An answer that is protobuf but not the shape the run needs. */
export class SuiAnswerError extends Error {
  constructor(message: string) {
    super(`sui-preview: ${message}`);
    this.name = 'SuiAnswerError';
  }
}

const bad = (message: string): never => {
  throw new SuiAnswerError(message);
};

/** GetServiceInfo's request: the empty message. */
export const serviceInfoRequest = (): Bytes => new Uint8Array(0) as Bytes;

/** SimulateTransaction's request for the BCS `TransactionData` bytes `tx`. */
export function simulateRequest(tx: Uint8Array): Bytes {
  const transaction = lenField(1, lenField(2, tx));
  const mask = concatBytes(...SUI_SIMULATE_READ_MASK.map((p) => lenField(1, p)));
  return concatBytes(lenField(1, transaction), lenField(2, mask), varintField(3, 0), varintField(4, false));
}

/** GetObject's request for the latest version of `id` (canonical: "0x" and 64 lowercase hex characters). */
export function getObjectRequest(id: string): Bytes {
  if (canonicalSuiAddress(id) !== id) throw new TypeError('sui-preview: GetObject takes a canonical address');
  const mask = concatBytes(...SUI_GET_OBJECT_READ_MASK.map((p) => lenField(1, p)));
  return concatBytes(lenField(1, id), lenField(3, mask));
}

/**
 * GetObject's answer for `id`: there is an object at that address (its type, when given). It must name `id` itself;
 * anything else is out of shape (SuiAnswerError). "No object there" is not an answer but the gRPC status NOT_FOUND,
 * which the caller reads.
 */
export function parseGetObject(b: Uint8Array, id: string): { readonly objectType: string | null } {
  const top = read(b, { 1: { kind: 'message' } }, 'GetObjectResponse');
  const ob = one<Uint8Array>(top, 1);
  if (ob === undefined) return bad('GetObject: no object');
  const o = read(ob, { 2: { kind: 'string' }, 6: { kind: 'string' } }, 'Object');
  const got = one<string>(o, 2);
  if (got === undefined || canonicalSuiAddress(got) !== id) return bad('GetObject: an answer about another object');
  return { objectType: one<string>(o, 6) ?? null };
}

/** What GetServiceInfo says. */
export interface SuiServiceInfo {
  /** base58 of the genesis checkpoint's digest. */
  readonly chainId: string;
  readonly checkpoint: bigint;
  readonly epoch: bigint | null;
  /** The node's software, for diagnostics only. */
  readonly server: string | null;
}

/** Reads a nested message, turning the reader's errors into SuiAnswerError. */
function read(b: Uint8Array, schema: Parameters<typeof readMessage>[1], what: string) {
  try {
    return readMessage(b, schema);
  } catch (e) {
    if (e instanceof ProtobufError) return bad(`${what}: ${e.message}`);
    throw e;
  }
}

export function parseServiceInfo(b: Uint8Array): SuiServiceInfo {
  const m = read(b, { 1: { kind: 'string' }, 3: { kind: 'varint' }, 4: { kind: 'varint' }, 8: { kind: 'string' } }, 'GetServiceInfo');
  const chainId = one<string>(m, 1);
  const checkpoint = one<bigint>(m, 4);
  if (chainId === undefined || checkpoint === undefined) return bad('GetServiceInfo: no chain_id or checkpoint_height');
  return { chainId, checkpoint, epoch: one<bigint>(m, 3) ?? null, server: one<string>(m, 8) ?? null };
}

/** An owner as the answer gives it: its kind (Owner.OwnerKind) and address, when it has one. */
export interface SuiOwner {
  /** 0 unknown, 1 address, 2 object, 3 shared, 4 immutable, 5 consensus address. */
  readonly kind: number;
  /** Canonical ("0x" and 64 lowercase hex characters), or null. */
  readonly address: string | null;
}

export const OWNER_ADDRESS = 1;
export const OUTPUT_DOES_NOT_EXIST = 1;
export const OUTPUT_OBJECT_WRITE = 2;
export const OUTPUT_ACCUMULATOR_WRITE = 4;
export const ID_NONE = 1;
export const ID_CREATED = 2;
export const ID_DELETED = 3;

/** One changed object, every field the answer gave (versions as bigints; digests as text). */
export interface SuiChangedObject {
  readonly objectId: string;
  readonly inputState: number | null;
  readonly inputVersion: bigint | null;
  readonly inputDigest: string | null;
  readonly inputOwner: SuiOwner | null;
  readonly outputState: number | null;
  readonly outputVersion: bigint | null;
  readonly outputDigest: string | null;
  readonly outputOwner: SuiOwner | null;
  readonly idOperation: number | null;
  readonly objectType: string | null;
  /** The accumulator write's bytes (an address balance changed), compared whole; null when none. */
  readonly accumulatorWrite: string | null;
}

/** AccumulatorWrite's operation and value kind (`sui.rpc.v2`). */
export const ACCUMULATOR_MERGE = 1;
export const ACCUMULATOR_SPLIT = 2;
export const ACCUMULATOR_VALUE_INTEGER = 1;

/** An accumulator write, read from its kept bytes: whose balance, of what type, split or merged, by how much. */
export interface SuiAccumulatorWrite {
  readonly address: string;
  readonly accumulatorType: string;
  readonly operation: number;
  /** The integer value; null when the write carries none (or carries another kind of value). */
  readonly integerValue: bigint | null;
}

/**
 * A changed object's accumulator write (its bytes as `parseSimulation` kept them, hex), read strictly: an address and
 * a type are needed, and a write with any other kind of value (an integer tuple, event digests, or a value kind other
 * than an integer) has no `integerValue`. Throws SuiAnswerError when out of shape.
 */
export function parseAccumulatorWrite(hex: string): SuiAccumulatorWrite {
  if (!/^(?:[0-9a-f]{2})*$/u.test(hex)) return bad('an accumulator write is not hex');
  const b = Uint8Array.from(hex.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
  const m = read(
    b,
    { 1: { kind: 'string' }, 2: { kind: 'string' }, 3: { kind: 'varint' }, 4: { kind: 'varint' }, 5: { kind: 'varint' }, 6: { kind: 'bytes', repeated: true }, 7: { kind: 'message', repeated: true } },
    'AccumulatorWrite',
  );
  const a = one<string>(m, 1);
  const address = a === undefined ? null : canonicalSuiAddress(a);
  const accumulatorType = one<string>(m, 2);
  const op = one<bigint>(m, 3);
  if (address === null || accumulatorType === undefined || op === undefined || op > 64n) return bad('an accumulator write out of shape');
  const valueKind = one<bigint>(m, 4);
  const value = one<bigint>(m, 5);
  const other = m.has(6) || m.has(7) || (valueKind !== undefined && Number(valueKind) !== ACCUMULATOR_VALUE_INTEGER);
  return { address, accumulatorType, operation: Number(op), integerValue: other || value === undefined ? null : value };
}

/** One balance change: who, which coin, by how much (negative: out). */
export interface SuiBalanceChange {
  /** Canonical. */
  readonly address: string;
  /** As given; compare with suiCoinTypeIsSui. */
  readonly coinType: string;
  readonly amount: bigint;
}

/** The gas a run used (MIST). */
export interface SuiGasUsed {
  readonly computation: bigint;
  readonly storage: bigint;
  readonly rebate: bigint;
  readonly nonRefundable: bigint;
}

/** What one provider's simulation said. */
export type SuiSimulation =
  | {
      readonly ok: true;
      readonly epoch: bigint;
      /** The transaction's digest as the provider computed it, when it gave one. */
      readonly digest: string | null;
      readonly gas: SuiGasUsed;
      readonly balanceChanges: readonly SuiBalanceChange[];
      readonly changed: readonly SuiChangedObject[];
    }
  /**
   * It fails: in execution (`err` "effects:{kind}:{command}", ExecutionError's kind and command) or before it, the node
   * refusing the transaction itself (`err` "rejected": an object it names stale or missing; gRPC INVALID_ARGUMENT
   * with one of source.ts SUI_OBJECT_REFUSALS' texts).
   */
  | { readonly ok: false; readonly err: string };

/** "0x" and up to 64 hex characters, as canonical (lower case, padded to 64). */
export function canonicalSuiAddress(v: string): string | null {
  if (!/^0x[0-9a-fA-F]{1,64}$/u.test(v)) return null;
  const c = `0x${v.slice(2).toLowerCase().padStart(64, '0')}`;
  return isSuiAddress(c) ? c : null;
}

/** Whether a coin type is SUI (`0x2::sui::SUI`, its address written short or in full). */
export function suiCoinTypeIsSui(t: string): boolean {
  const m = /^(0x[0-9a-fA-F]{1,64})::sui::SUI$/u.exec(t);
  return m !== null && canonicalSuiAddress(m[1] as string) === `0x${'0'.repeat(63)}2`;
}

const AMOUNT = /^-?(?:0|[1-9][0-9]*)$/u;

function owner(b: Uint8Array | undefined): SuiOwner | null {
  if (b === undefined) return null;
  const m = read(b, { 1: { kind: 'varint' }, 2: { kind: 'string' } }, 'Owner');
  const kind = one<bigint>(m, 1);
  const addr = one<string>(m, 2);
  const address = addr === undefined ? null : canonicalSuiAddress(addr);
  if (addr !== undefined && address === null) return bad('an owner address is not an address');
  if (kind === undefined || kind > 64n) return bad('an owner without a kind');
  if (Number(kind) === OWNER_ADDRESS && address === null) return bad('an address owner without its address');
  return { kind: Number(kind), address };
}

const small = (v: bigint | undefined, what: string): number | null => {
  if (v === undefined) return null;
  if (v > 1_000_000n) return bad(`${what} out of range`);
  return Number(v);
};

const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function changedObject(b: Uint8Array): SuiChangedObject {
  const m = read(
    b,
    {
      1: { kind: 'string' },
      2: { kind: 'varint' },
      3: { kind: 'varint' },
      4: { kind: 'string' },
      5: { kind: 'message' },
      6: { kind: 'varint' },
      7: { kind: 'varint' },
      8: { kind: 'string' },
      9: { kind: 'message' },
      10: { kind: 'varint' },
      11: { kind: 'string' },
      12: { kind: 'message' },
    },
    'ChangedObject',
  );
  const id = one<string>(m, 1);
  const objectId = id === undefined ? null : canonicalSuiAddress(id);
  if (objectId === null) return bad('a changed object without its id');
  const acc = one<Uint8Array>(m, 12);
  return {
    objectId,
    inputState: small(one<bigint>(m, 2), 'input_state'),
    inputVersion: one<bigint>(m, 3) ?? null,
    inputDigest: one<string>(m, 4) ?? null,
    inputOwner: owner(one<Uint8Array>(m, 5)),
    outputState: small(one<bigint>(m, 6), 'output_state'),
    outputVersion: one<bigint>(m, 7) ?? null,
    outputDigest: one<string>(m, 8) ?? null,
    outputOwner: owner(one<Uint8Array>(m, 9)),
    idOperation: small(one<bigint>(m, 10), 'id_operation'),
    objectType: one<string>(m, 11) ?? null,
    accumulatorWrite: acc === undefined ? null : hexOf(acc),
  };
}

function balanceChange(b: Uint8Array): SuiBalanceChange {
  const m = read(b, { 1: { kind: 'string' }, 2: { kind: 'string' }, 3: { kind: 'string' } }, 'BalanceChange');
  const a = one<string>(m, 1);
  const coinType = one<string>(m, 2);
  const amount = one<string>(m, 3);
  const address = a === undefined ? null : canonicalSuiAddress(a);
  if (address === null || coinType === undefined || coinType === '' || amount === undefined || !AMOUNT.test(amount)) return bad('a balance change out of shape');
  return { address, coinType, amount: BigInt(amount) };
}

/**
 * SimulateTransaction's answer. A success must carry its epoch, its gas used (computation, storage and rebate), at
 * least one changed object and at least one balance change (a plain send always has them: none means the provider
 * didn't give what was asked). Throws SuiAnswerError otherwise.
 */
export function parseSimulation(b: Uint8Array): SuiSimulation {
  const top = read(b, { 1: { kind: 'message' } }, 'SimulateTransactionResponse');
  const txb = one<Uint8Array>(top, 1);
  if (txb === undefined) return bad('no transaction');
  const tx = read(txb, { 1: { kind: 'string' }, 4: { kind: 'message' }, 8: { kind: 'message', repeated: true } }, 'ExecutedTransaction');
  const fx = one<Uint8Array>(tx, 4);
  if (fx === undefined) return bad('no effects');
  const effects = read(fx, { 4: { kind: 'message' }, 5: { kind: 'varint' }, 6: { kind: 'message' }, 12: { kind: 'message', repeated: true } }, 'TransactionEffects');
  const sb = one<Uint8Array>(effects, 4);
  if (sb === undefined) return bad('no status');
  const status = read(sb, { 1: { kind: 'varint' }, 2: { kind: 'message' } }, 'ExecutionStatus');
  const success = one<bigint>(status, 1);
  if (success !== 0n && success !== 1n) return bad('a status without success');
  if (success === 0n) {
    const eb = one<Uint8Array>(status, 2);
    const e = eb === undefined ? null : read(eb, { 2: { kind: 'varint' }, 3: { kind: 'varint' } }, 'ExecutionError');
    const kind = e ? (one<bigint>(e, 3) ?? 0n) : 0n;
    const command = e ? one<bigint>(e, 2) : undefined;
    return { ok: false, err: `effects:${kind}:${command ?? '-'}` };
  }
  if (one<Uint8Array>(status, 2) !== undefined) return bad('a success with an error');
  const epoch = one<bigint>(effects, 5);
  const gb = one<Uint8Array>(effects, 6);
  if (epoch === undefined || gb === undefined) return bad('a success without its epoch or gas used');
  const g = read(gb, { 1: { kind: 'varint' }, 2: { kind: 'varint' }, 3: { kind: 'varint' }, 4: { kind: 'varint' } }, 'GasCostSummary');
  const computation = one<bigint>(g, 1);
  const storage = one<bigint>(g, 2);
  const rebate = one<bigint>(g, 3);
  if (computation === undefined || storage === undefined || rebate === undefined) return bad('gas used out of shape');
  const changed = all<Uint8Array>(effects, 12).map(changedObject);
  const balanceChanges = all<Uint8Array>(tx, 8).map(balanceChange);
  if (changed.length === 0 || balanceChanges.length === 0) return bad('a success without changed objects or balance changes');
  return { ok: true, epoch, digest: one<string>(tx, 1) ?? null, gas: { computation, storage, rebate, nonRefundable: one<bigint>(g, 4) ?? 0n }, balanceChanges, changed };
}

/** One object a batch asks about: an id at one version (a transaction's object reference; its digest is compared later). */
export interface SuiVersionedId {
  /** Canonical: "0x" and 64 lowercase hex characters. */
  readonly objectId: string;
  readonly version: bigint;
}

/**
 * What a provider said about one object a batch asked about, in the order asked. There: the object at exactly the
 * version asked (an answer at any other version is SuiAnswerError), with its digest and owner as the provider gave
 * them. Not there: the per-object gRPC status, 1 to 16 (never OK). This is only the answer's shape; the caller (the
 * vault's Sui mainnet check, M2e) must still, for each coin of the transaction:
 *   - compare `digest` with the transaction's object reference (another digest: that coin is not there);
 *   - need `ownerKind === OWNER_ADDRESS` (1) exactly and `ownerAddress` equal to the sender (an object, shared,
 *     immutable, consensus or unknown owner, or another address: not there);
 *   - read codes NOT_FOUND (5) and OUT_OF_RANGE (11) alike as "not there": a node gives 5 for a version past the
 *     object's latest and 11 for one below what it holds and for an id that was never an object (recorded
 *     2026-12-17 on both mainnet providers);
 *   - read any other code as that provider failing (unavailable), never as "not there" or "there".
 */
export type SuiBatchObject =
  | {
      readonly there: true;
      readonly version: bigint;
      readonly digest: string;
      readonly ownerKind: number;
      readonly ownerAddress: string | null;
      /** The object's BCS (`Bcs.value`), only when the batch asked for it (SUI_COIN_BCS_READ_MASK). */
      readonly bcs?: Uint8Array;
    }
  | { readonly there: false; readonly code: number };

const U64_LIMIT = 1n << 64n;

/** A batch's question, checked: 1 to SUI_MAX_BATCH_OBJECTS objects, canonical ids, versions as u64s, no id twice. */
function batchRefs(refs: readonly SuiVersionedId[]): readonly SuiVersionedId[] {
  if (!Array.isArray(refs) || refs.length === 0 || refs.length > SUI_MAX_BATCH_OBJECTS) throw new TypeError(`sui-preview: a batch asks about 1 to ${SUI_MAX_BATCH_OBJECTS} objects`);
  const seen = new Set<string>();
  for (const r of refs) {
    if (typeof r?.objectId !== 'string' || canonicalSuiAddress(r.objectId) !== r.objectId) throw new TypeError('sui-preview: a batch takes canonical object ids');
    if (typeof r.version !== 'bigint' || r.version < 0n || r.version >= U64_LIMIT) throw new TypeError('sui-preview: a batch takes u64 versions');
    if (seen.has(r.objectId)) throw new TypeError('sui-preview: a batch asks about each object once');
    seen.add(r.objectId);
  }
  return refs;
}

/**
 * BatchGetObjects' request: each object at its version, in order, with SUI_COIN_REF_READ_MASK for the whole batch, or
 * SUI_COIN_BCS_READ_MASK with `withBcs`.
 */
export function batchGetObjectsRequest(refs: readonly SuiVersionedId[], withBcs = false): Bytes {
  const asked = batchRefs(refs).map((r) => lenField(1, concatBytes(lenField(1, r.objectId), varintField(2, r.version))));
  const mask = concatBytes(...(withBcs ? SUI_COIN_BCS_READ_MASK : SUI_COIN_REF_READ_MASK).map((p) => lenField(1, p)));
  return concatBytes(...asked, lenField(2, mask));
}

/** A digest as Sui prints it: base58 of 32 bytes. */
function isSuiDigest(v: string): boolean {
  try {
    return v.length <= 44 && base58.decode(v).length === 32;
  } catch {
    return false;
  }
}

/**
 * BatchGetObjects' answer to the batch `refs` (the same list its request was made from): one SuiBatchObject per object
 * asked, in that order. Strict, as a check that gates signing must be: more or fewer results than asked, a result that
 * is both an object and an error or neither, an object naming another id (another order included) or an id twice, an
 * object without its version, digest or owner (the read mask asks for them), an object at another version than the
 * one asked, a digest that isn't base58 of 32 bytes, and an error whose code is OK or not a gRPC code (outside 1 to
 * 16) are SuiAnswerError, never a guessed value. Throws TypeError for a bad `refs`. See SuiBatchObject for what the
 * caller must still check. With `withBcs` (the request asked for SUI_COIN_BCS_READ_MASK) an object without its BCS
 * (`Bcs.value`) is out of shape too; the bytes are given as the provider sent them, for the caller to hash and read.
 */
export function parseBatchGetObjects(b: Uint8Array, refs: readonly SuiVersionedId[], withBcs = false): readonly SuiBatchObject[] {
  batchRefs(refs);
  const results = all<Uint8Array>(read(b, { 1: { kind: 'message', repeated: true } }, 'BatchGetObjectsResponse'), 1);
  if (results.length !== refs.length) return bad(`BatchGetObjects: ${results.length} results for ${refs.length} objects`);
  const named = new Set<string>();
  return results.map((rb, i): SuiBatchObject => {
    const ref = refs[i] as SuiVersionedId;
    const r = read(rb, { 1: { kind: 'message' }, 2: { kind: 'message' } }, 'GetObjectResult');
    const ob = one<Uint8Array>(r, 1);
    const eb = one<Uint8Array>(r, 2);
    if ((ob === undefined) === (eb === undefined)) return bad('BatchGetObjects: a result is not one object or one error');
    if (eb !== undefined) {
      const code = one<bigint>(read(eb, { 1: { kind: 'varint' }, 2: { kind: 'string' } }, 'Status'), 1);
      if (code === undefined || code < 1n || code > 16n) return bad('BatchGetObjects: an error without a gRPC code');
      return { there: false, code: Number(code) };
    }
    const o = read(ob as Uint8Array, { 1: { kind: 'message' }, 2: { kind: 'string' }, 3: { kind: 'varint' }, 4: { kind: 'string' }, 5: { kind: 'message' } }, 'Object');
    const id = one<string>(o, 2);
    const objectId = id === undefined ? null : canonicalSuiAddress(id);
    if (objectId === null || named.has(objectId)) return bad('BatchGetObjects: an object named twice or without its id');
    named.add(objectId);
    if (objectId !== ref.objectId) return bad('BatchGetObjects: an answer about another object');
    const version = one<bigint>(o, 3);
    const digest = one<string>(o, 4);
    const who = owner(one<Uint8Array>(o, 5));
    if (version === undefined || digest === undefined || who === null) return bad('BatchGetObjects: an object without its version, digest or owner');
    if (version !== ref.version) return bad('BatchGetObjects: an object at another version than asked');
    if (!isSuiDigest(digest)) return bad('BatchGetObjects: a digest that is not one');
    if (!withBcs) return { there: true, version, digest, ownerKind: who.kind, ownerAddress: who.address };
    const bb = one<Uint8Array>(o, 1);
    const bcs = bb === undefined ? undefined : one<Uint8Array>(read(bb, { 2: { kind: 'bytes' } }, 'Bcs'), 2);
    if (bcs === undefined) return bad('BatchGetObjects: an object without its BCS');
    return { there: true, version, digest, ownerKind: who.kind, ownerAddress: who.address, bcs: Uint8Array.from(bcs) };
  });
}
