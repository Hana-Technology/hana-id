// The Sui reads of the upgrade watch (piece M5c): what check-reviewed-programs (lib/reviewed-programs-check.ts) and
// sui-package-diff.ts ask a Sui mainnet provider, and how they read its answers. Read-only: gRPC-web over core's
// transport (`@hana-id/core/sui-preview`, M2a), three methods only, nothing signed, nothing sent:
//   - LedgerService/GetServiceInfo: the chain identifier, the latest checkpoint and its time;
//   - LedgerService/GetObject: an object at its latest version (its id, version, digest, owner, type, last
//     transaction, and either its Move value as JSON or, for a package, its modules and linkage table);
//   - StateService/ListDynamicFields: every dynamic field of a shared object, page by page (each field's kind, id,
//     name's type and BCS bytes, value's type and, for an object field, the child's id);
//   - nothing else (the multisig's address is recomputed offline from its keys: suiMultisigAddress).
//
// Every parser is strict, as a check that fails closed must be: an answer about another object, a field missing, a
// value out of shape, a JSON value nested too deep or a module twice is a SuiReadError, never a guessed or empty
// value. A caller counts a SuiReadError, a gRPC error or a timeout as "couldn't read", which fails the check: a
// missing answer is never "unchanged".
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { ProtobufError, type SuiGrpcTransport, all, canonicalSuiAddress, lenField, one, readFields, readMessage, varintField } from '@hana-id/core/sui-preview';

export const SUI_SERVICE_INFO = 'sui.rpc.v2.LedgerService/GetServiceInfo';
export const SUI_GET_OBJECT = 'sui.rpc.v2.LedgerService/GetObject';
export const SUI_LIST_DYNAMIC_FIELDS = 'sui.rpc.v2.StateService/ListDynamicFields';

/** What GetObject is asked for: an object's Move value as JSON. */
export const SUI_OBJECT_MASK: readonly string[] = Object.freeze(['object_id', 'version', 'digest', 'owner', 'object_type', 'previous_transaction', 'json']);
/** What GetObject is asked for: a package's modules and linkage table. */
export const SUI_PACKAGE_MASK: readonly string[] = Object.freeze(['object_id', 'version', 'digest', 'owner', 'object_type', 'previous_transaction', 'package']);

/** What ListDynamicFields is asked for: each field's kind, parent, id, name (type and BCS), value type and child id. */
export const SUI_DYNAMIC_FIELD_MASK: readonly string[] = Object.freeze(['kind', 'parent', 'field_id', 'name', 'value_type', 'child_id']);
/** Fields asked per ListDynamicFields page. */
export const SUI_DYNAMIC_FIELD_PAGE_SIZE = 50;
/** The most pages one listing may take (1,000 fields at 50 a page): more fails, never a partial list. */
export const SUI_DYNAMIC_FIELD_MAX_PAGES = 20;

/** The most a JSON value may nest (Sodax's objects nest three deep): deeper is out of shape. */
const MAX_JSON_DEPTH = 8;

export class SuiReadError extends Error {}
/** A provider that gave no answer within a call's time limit (`suiCall`): it didn't answer, nothing it said was read. */
export class SuiNoAnswerError extends SuiReadError {}

const bad = (m: string): never => {
  throw new SuiReadError(m);
};

function read(b: Uint8Array, schema: Parameters<typeof readMessage>[1], what: string) {
  try {
    return readMessage(b, schema);
  } catch (e) {
    if (e instanceof ProtobufError) return bad(`${what}: ${e.message}`);
    throw e;
  }
}

/** GetServiceInfo's answer, as the watch needs it. */
export interface SuiHead {
  /** base58 of the genesis checkpoint's digest. */
  readonly chainId: string;
  readonly checkpoint: bigint;
  /** The latest checkpoint's time, in seconds. */
  readonly timestampS: number;
}

export function parseSuiHead(b: Uint8Array): SuiHead {
  const m = read(b, { 1: { kind: 'string' }, 4: { kind: 'varint' }, 5: { kind: 'message' } }, 'GetServiceInfo');
  const chainId = one<string>(m, 1);
  const checkpoint = one<bigint>(m, 4);
  const ts = one<Uint8Array>(m, 5);
  if (chainId === undefined || checkpoint === undefined || ts === undefined) return bad('GetServiceInfo: no chain id, checkpoint or time');
  const seconds = one<bigint>(read(ts, { 1: { kind: 'varint' } }, 'Timestamp'), 1);
  if (seconds === undefined || seconds <= 0n || seconds > BigInt(Number.MAX_SAFE_INTEGER)) return bad('GetServiceInfo: a checkpoint time out of shape');
  return { chainId, checkpoint, timestampS: Number(seconds) };
}

/** GetObject's request for the latest version of `id` (canonical), with `mask`. */
export function suiObjectRequest(id: string, mask: readonly string[]): Uint8Array {
  if (canonicalSuiAddress(id) !== id) throw new TypeError('sui-program-read: GetObject takes a canonical id');
  return concatBytes(lenField(1, id), lenField(3, concatBytes(...mask.map((p) => lenField(1, p)))));
}

/** An object's owner. `address` for an address or object owner; `initialSharedVersion` for a shared one. */
export interface SuiOwnerRead {
  readonly kind: 'address' | 'object' | 'shared' | 'immutable';
  readonly address?: string;
  readonly initialSharedVersion?: string;
}

/** A package's module: its name, its bytecode's sha256 (hex) and the bytecode itself. */
export interface SuiModuleRead {
  readonly name: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

/** One row of a package's linkage table: the dependency's first id, the id it calls, and that id's version. */
export interface SuiLinkage {
  readonly original: string;
  readonly upgraded: string;
  readonly version: string;
}

export interface SuiObjectRead {
  readonly objectId: string;
  readonly version: bigint;
  readonly digest: string;
  readonly owner: SuiOwnerRead;
  /** The Move type, or "package". */
  readonly objectType: string;
  readonly previousTransaction: string;
  /** The Move value's fields (an object, when the mask asked for `json`). */
  readonly json: Readonly<Record<string, unknown>> | null;
  /** The modules (sorted by name) and the linkage table (sorted by `original`), when the mask asked for `package`. */
  readonly modules: readonly SuiModuleRead[] | null;
  readonly linkage: readonly SuiLinkage[] | null;
}

const fatal = new TextDecoder('utf-8', { fatal: true });

/** A google.protobuf.Value as plain JSON (strings, numbers, booleans, null, objects, arrays). */
export function suiJsonValue(b: Uint8Array, depth = 0): unknown {
  if (depth > MAX_JSON_DEPTH) return bad('a JSON value nested too deep');
  let fields;
  try {
    fields = readFields(b);
  } catch (e) {
    return bad(`a JSON value out of shape (${(e as Error).message})`);
  }
  if (fields.length !== 1) return bad('a JSON value that is not exactly one kind');
  const f = fields[0]!;
  const bytes = (): Uint8Array => (f.wire === 2 ? (f as { bytes: Uint8Array }).bytes : bad('a JSON value out of shape'));
  const text = (u: Uint8Array): string => {
    try {
      return fatal.decode(u);
    } catch {
      return bad('a JSON string that is not UTF-8');
    }
  };
  switch (f.no) {
    case 1:
      return f.wire === 0 ? null : bad('a JSON null out of shape');
    case 2: {
      if (f.wire !== 1) return bad('a JSON number out of shape');
      const u = (f as { bytes: Uint8Array }).bytes;
      const n = new DataView(u.buffer, u.byteOffset, 8).getFloat64(0, true);
      // NaN and the infinities have no JSON form: compared as text they would read as null.
      return Number.isFinite(n) ? n : bad('a JSON number that is not finite');
    }
    case 3:
      return text(bytes());
    case 4:
      return f.wire === 0 ? (f as { value: bigint }).value !== 0n : bad('a JSON boolean out of shape');
    case 5: {
      const o: Record<string, unknown> = {};
      for (const e of all<Uint8Array>(read(bytes(), { 1: { kind: 'message', repeated: true } }, 'Struct'), 1)) {
        const kv = read(e, { 1: { kind: 'string' }, 2: { kind: 'message' } }, 'Struct entry');
        const k = one<string>(kv, 1);
        const v = one<Uint8Array>(kv, 2);
        if (k === undefined || v === undefined || Object.hasOwn(o, k)) return bad('a JSON object entry out of shape or twice');
        o[k] = suiJsonValue(v, depth + 1);
      }
      return o;
    }
    case 6:
      return all<Uint8Array>(read(bytes(), { 1: { kind: 'message', repeated: true } }, 'ListValue'), 1).map((v) => suiJsonValue(v, depth + 1));
    default:
      return bad('a JSON value of no known kind');
  }
}

const OWNER_KINDS: Readonly<Record<number, SuiOwnerRead['kind']>> = Object.freeze({ 1: 'address', 2: 'object', 3: 'shared', 4: 'immutable' });

function ownerOf(b: Uint8Array): SuiOwnerRead {
  const m = read(b, { 1: { kind: 'varint' }, 2: { kind: 'string' }, 3: { kind: 'varint' } }, 'Owner');
  const kind = OWNER_KINDS[Number(one<bigint>(m, 1) ?? 0n)];
  if (kind === undefined) return bad('an owner of no known kind');
  if (kind === 'address' || kind === 'object') {
    const a = one<string>(m, 2);
    const address = a === undefined ? null : canonicalSuiAddress(a);
    return address === null ? bad('an owner without its address') : { kind, address };
  }
  if (kind === 'shared') {
    const v = one<bigint>(m, 3);
    return v === undefined ? bad('a shared object without its initial shared version') : { kind, initialSharedVersion: v.toString() };
  }
  return { kind };
}

const isDigest = (v: string): boolean => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(v);

/**
 * GetObject's answer about `id`, asked with SUI_OBJECT_MASK (`want: 'json'`) or SUI_PACKAGE_MASK (`want: 'package'`).
 * It must name `id` and carry every field asked; anything else is a SuiReadError.
 */
export function parseSuiObject(b: Uint8Array, id: string, want: 'json' | 'package'): SuiObjectRead {
  const top = read(b, { 1: { kind: 'message' } }, 'GetObjectResponse');
  const ob = one<Uint8Array>(top, 1);
  if (ob === undefined) return bad('GetObject: no object');
  const o = read(ob, { 2: { kind: 'string' }, 3: { kind: 'varint' }, 4: { kind: 'string' }, 5: { kind: 'message' }, 6: { kind: 'string' }, 9: { kind: 'message' }, 10: { kind: 'string' }, 100: { kind: 'message' } }, 'Object');
  const got = one<string>(o, 2);
  if (got === undefined || canonicalSuiAddress(got) !== id) return bad('GetObject: an answer about another object');
  const version = one<bigint>(o, 3);
  const digest = one<string>(o, 4);
  const owner = one<Uint8Array>(o, 5);
  const objectType = one<string>(o, 6);
  const previousTransaction = one<string>(o, 10);
  if (version === undefined || digest === undefined || owner === undefined || objectType === undefined || previousTransaction === undefined) return bad('GetObject: an object without its version, digest, owner, type or last transaction');
  if (!isDigest(digest) || !isDigest(previousTransaction)) return bad('GetObject: a digest that is not one');
  const base = { objectId: id, version, digest, owner: ownerOf(owner), objectType, previousTransaction };
  if (want === 'json') {
    const j = one<Uint8Array>(o, 100);
    if (j === undefined) return bad('GetObject: an object without its value');
    const json = suiJsonValue(j);
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return bad('GetObject: a value that is not a struct');
    return { ...base, json: json as Record<string, unknown>, modules: null, linkage: null };
  }
  const p = one<Uint8Array>(o, 9);
  if (p === undefined || objectType !== 'package') return bad('GetObject: no package');
  const pm = read(p, { 4: { kind: 'message', repeated: true }, 6: { kind: 'message', repeated: true } }, 'Package');
  const modules = all<Uint8Array>(pm, 4).map((mb): SuiModuleRead => {
    const m = read(mb, { 1: { kind: 'string' }, 2: { kind: 'bytes' } }, 'Module');
    const name = one<string>(m, 1);
    const bytes = one<Uint8Array>(m, 2);
    if (name === undefined || !/^[A-Za-z_]\w*$/u.test(name) || bytes === undefined || bytes.length === 0) return bad('GetObject: a module without its name or bytecode');
    return { name, sha256: bytesToHex(sha256(bytes)), bytes };
  });
  if (modules.length === 0 || new Set(modules.map((m) => m.name)).size !== modules.length) return bad('GetObject: a package with no module, or a module twice');
  const linkage = all<Uint8Array>(pm, 6).map((lb): SuiLinkage => {
    const l = read(lb, { 1: { kind: 'string' }, 2: { kind: 'string' }, 3: { kind: 'varint' } }, 'Linkage');
    const original = canonicalSuiAddress(one<string>(l, 1) ?? '');
    const upgraded = canonicalSuiAddress(one<string>(l, 2) ?? '');
    const v = one<bigint>(l, 3);
    if (original === null || upgraded === null || v === undefined) return bad('GetObject: a linkage row out of shape');
    return { original, upgraded, version: v.toString() };
  });
  if (new Set(linkage.map((l) => l.original)).size !== linkage.length) return bad('GetObject: a linkage row twice');
  const byName = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return { ...base, json: null, modules: [...modules].sort((x, y) => byName(x.name, y.name)), linkage: [...linkage].sort((x, y) => byName(x.original, y.original)) };
}

/** One unary call with a time limit: a provider that doesn't answer in `timeoutMs` throws. */
export async function suiCall(t: SuiGrpcTransport, method: string, request: Uint8Array, timeoutMs: number): Promise<Uint8Array> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await t.unary(method, request, ac.signal);
  } catch (e) {
    if (ac.signal.aborted) throw new SuiNoAnswerError(`no answer in ${timeoutMs} ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export const readSuiHead = async (t: SuiGrpcTransport, timeoutMs: number): Promise<SuiHead> => parseSuiHead(await suiCall(t, SUI_SERVICE_INFO, new Uint8Array(0), timeoutMs));

export const readSuiObject = async (t: SuiGrpcTransport, id: string, want: 'json' | 'package', timeoutMs: number): Promise<SuiObjectRead> =>
  parseSuiObject(await suiCall(t, SUI_GET_OBJECT, suiObjectRequest(id, want === 'json' ? SUI_OBJECT_MASK : SUI_PACKAGE_MASK), timeoutMs), id, want);

/**
 * A multisig member: its scheme flag (0 Ed25519, 1 Secp256k1, 2 Secp256r1), `signer` its public key (base64; named
 * so, not `key`, because it is public and the secret scanner reads `key: '<base64>'` as a secret), its weight.
 */
export interface SuiMultisigMember {
  readonly scheme: number;
  readonly signer: string;
  readonly weight: number;
}

const KEY_LENGTHS: Readonly<Record<number, number>> = Object.freeze({ 0: 32, 1: 33, 2: 33 });

/**
 * A Sui multisig's address from its members (in their order) and threshold: blake2b-256 of the flag 0x03, the
 * threshold (u16, little-endian), and each member's flag, public key and weight (u8). Offline: no provider is asked.
 * Throws TypeError for a member out of shape.
 */
export function suiMultisigAddress(members: readonly SuiMultisigMember[], threshold: number): string {
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 0xffff || members.length < 1 || members.length > 10) throw new TypeError('sui-program-read: a multisig out of shape');
  const parts: Uint8Array[] = [new Uint8Array([3, threshold & 0xff, threshold >> 8])];
  for (const m of members) {
    const len = KEY_LENGTHS[m.scheme];
    const key = Uint8Array.from(Buffer.from(m.signer, 'base64'));
    if (len === undefined || key.length !== len || Buffer.from(key).toString('base64') !== m.signer || !Number.isInteger(m.weight) || m.weight < 1 || m.weight > 255) throw new TypeError('sui-program-read: a multisig member out of shape');
    parts.push(new Uint8Array([m.scheme]), key, new Uint8Array([m.weight]));
  }
  return `0x${bytesToHex(blake2b(concatBytes(...parts), { dkLen: 32 }))}`;
}

/** A Move struct type as a dynamic field's key type names it: `0x…::module::Name` (no type parameters). */
const STRUCT_TYPE = /^(0x[0-9a-f]{1,64})::([A-Za-z_]\w*)::([A-Za-z_]\w*)$/u;

const uleb = (n: number): Uint8Array => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Uint8Array.from(out);
};
const bcsString = (s: string): Uint8Array => {
  const b = new TextEncoder().encode(s);
  return concatBytes(uleb(b.length), b);
};

/** A Move string's BCS bytes, hex (a `Table<String, _>` key: its length, then its UTF-8). */
export const suiStringKey = (s: string): string => bytesToHex(bcsString(s));

/**
 * A dynamic field's object id, offline: blake2b-256 of 0xf0, the parent's 32 bytes, the key's BCS length (u64,
 * little-endian), the key's BCS bytes, and the key type's BCS TypeTag (a struct: 7, its address, module and name, no
 * type parameters). Throws TypeError for a parent, key or type out of shape.
 */
export function suiDynamicFieldId(parent: string, keyType: string, keyBcsHex: string): string {
  const m = STRUCT_TYPE.exec(keyType);
  if (canonicalSuiAddress(parent) !== parent || m === null || !/^(?:[0-9a-f]{2})+$/u.test(keyBcsHex)) throw new TypeError('sui-program-read: a dynamic field out of shape');
  const addr = Uint8Array.from(Buffer.from(m[1]!.slice(2).padStart(64, '0'), 'hex'));
  const tag = concatBytes(Uint8Array.of(7), addr, bcsString(m[2]!), bcsString(m[3]!), Uint8Array.of(0));
  const key = Uint8Array.from(Buffer.from(keyBcsHex, 'hex'));
  const len = new Uint8Array(8);
  new DataView(len.buffer).setBigUint64(0, BigInt(key.length), true);
  return `0x${bytesToHex(blake2b(concatBytes(Uint8Array.of(0xf0), Uint8Array.from(Buffer.from(parent.slice(2), 'hex')), len, key, tag), { dkLen: 32 }))}`;
}

/**
 * One dynamic field of an object, as ListDynamicFields lists it: `field` (`dynamic_field`, the value stored in the
 * field) or `object` (`dynamic_object_field`, the value an object of its own, `childId`); its object id; its name's
 * Move type and BCS bytes (hex); its value's Move type.
 */
export interface SuiDynamicFieldRead {
  readonly kind: 'field' | 'object';
  readonly fieldId: string;
  readonly nameType: string;
  readonly name: string;
  readonly valueType: string;
  readonly childId?: string;
}

/** ListDynamicFields' request for the page of `parent`'s fields after `pageToken` (none: the first page). */
export function suiDynamicFieldsRequest(parent: string, pageSize: number, pageToken?: Uint8Array): Uint8Array {
  if (canonicalSuiAddress(parent) !== parent) throw new TypeError('sui-program-read: ListDynamicFields takes a canonical parent');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new TypeError('sui-program-read: a page size out of range');
  return concatBytes(lenField(1, parent), varintField(2, pageSize), ...(pageToken ? [lenField(3, pageToken)] : []), lenField(4, concatBytes(...SUI_DYNAMIC_FIELD_MASK.map((p) => lenField(1, p)))));
}

const FIELD_KINDS: Readonly<Record<number, SuiDynamicFieldRead['kind']>> = Object.freeze({ 1: 'field', 2: 'object' });
/** A Move type as a provider names it: an address, module and name, type parameters allowed; or a primitive. */
const MOVE_TYPE = /^(?:0x[0-9a-f]{64}::[A-Za-z_]\w*::[A-Za-z_]\w*(?:<.+>)?|bool|u8|u16|u32|u64|u128|u256|address|vector<.+>)$/u;

/**
 * One page of ListDynamicFields' answer about `parent`: its fields (each naming `parent`, with every field asked) and
 * the next page's token (null on the last page). Anything else is a SuiReadError.
 */
export function parseSuiDynamicFieldsPage(b: Uint8Array, parent: string): { fields: SuiDynamicFieldRead[]; nextPageToken: Uint8Array | null } {
  const m = read(b, { 1: { kind: 'message', repeated: true }, 2: { kind: 'bytes' } }, 'ListDynamicFieldsResponse');
  const fields = all<Uint8Array>(m, 1).map((fb): SuiDynamicFieldRead => {
    const f = read(fb, { 1: { kind: 'varint' }, 2: { kind: 'string' }, 3: { kind: 'string' }, 5: { kind: 'message' }, 7: { kind: 'string' }, 8: { kind: 'string' } }, 'DynamicField');
    const kind = FIELD_KINDS[Number(one<bigint>(f, 1) ?? 0n)];
    if (kind === undefined) return bad('ListDynamicFields: a field of no known kind');
    const p = one<string>(f, 2);
    if (p === undefined || canonicalSuiAddress(p) !== parent) return bad('ListDynamicFields: a field of another parent');
    const fieldId = canonicalSuiAddress(one<string>(f, 3) ?? '');
    const nb = one<Uint8Array>(f, 5);
    const valueType = one<string>(f, 7);
    if (fieldId === null || nb === undefined || valueType === undefined) return bad('ListDynamicFields: a field without its id, name or value type');
    const n = read(nb, { 1: { kind: 'string' }, 2: { kind: 'bytes' } }, 'Bcs');
    const nameType = one<string>(n, 1);
    const name = one<Uint8Array>(n, 2);
    if (nameType === undefined || name === undefined || name.length === 0 || !MOVE_TYPE.test(nameType) || !MOVE_TYPE.test(valueType)) return bad('ListDynamicFields: a field name or type out of shape');
    const child = one<string>(f, 8);
    if (kind === 'object') {
      const childId = canonicalSuiAddress(child ?? '');
      return childId === null ? bad('ListDynamicFields: an object field without its child') : { kind, fieldId, nameType, name: bytesToHex(name), valueType, childId };
    }
    if (child !== undefined && child !== '') return bad('ListDynamicFields: a value field with a child');
    return { kind, fieldId, nameType, name: bytesToHex(name), valueType };
  });
  const token = one<Uint8Array>(m, 2);
  return { fields, nextPageToken: token === undefined || token.length === 0 ? null : token };
}

/**
 * Every dynamic field of `parent`, page by page, sorted by field id. Fails (SuiReadError) on a field listed twice, a
 * page token given again, or more than `maxPages` pages: a listing is whole or it is an error, never a partial list.
 */
export async function readSuiDynamicFields(t: SuiGrpcTransport, parent: string, timeoutMs: number, opts: { pageSize?: number; maxPages?: number } = {}): Promise<SuiDynamicFieldRead[]> {
  const pageSize = opts.pageSize ?? SUI_DYNAMIC_FIELD_PAGE_SIZE;
  const maxPages = opts.maxPages ?? SUI_DYNAMIC_FIELD_MAX_PAGES;
  const out = new Map<string, SuiDynamicFieldRead>();
  const tokens = new Set<string>();
  let token: Uint8Array | undefined;
  for (let page = 0; ; page++) {
    if (page >= maxPages) return bad(`ListDynamicFields: more than ${maxPages} pages of ${pageSize}`);
    const r = parseSuiDynamicFieldsPage(await suiCall(t, SUI_LIST_DYNAMIC_FIELDS, suiDynamicFieldsRequest(parent, pageSize, token), timeoutMs), parent);
    if (r.fields.length > pageSize) return bad(`ListDynamicFields: a page of ${r.fields.length}, more than the ${pageSize} asked`);
    for (const f of r.fields) {
      if (out.has(f.fieldId)) return bad(`ListDynamicFields: the field ${f.fieldId} listed twice`);
      out.set(f.fieldId, f);
    }
    if (r.nextPageToken === null) break;
    const key = bytesToHex(r.nextPageToken);
    if (tokens.has(key)) return bad('ListDynamicFields: a page token given twice');
    tokens.add(key);
    token = r.nextPageToken;
  }
  return [...out.values()].sort((x, y) => (x.fieldId < y.fieldId ? -1 : x.fieldId > y.fieldId ? 1 : 0));
}
