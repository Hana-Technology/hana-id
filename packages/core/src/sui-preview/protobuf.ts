// A minimal, strict protobuf reader and writer for the Sui test run's two gRPC calls (Sui phase 2, D1112): varints and
// length-delimited fields, nothing else. Hand-written (no library in the wallet, D1095 point 8); checked byte for byte
// against `@mysten/sui`'s generated types in the tests (a dev dependency only).
//
// The reader is schema-driven: a message is read into the fields its caller names (by number and wire type), every
// other field skipped by its wire type, never guessed at. Strict where a provider's answer could otherwise mean two
// things:
//   - a known field with another wire type than its schema's, a field number 0 or past 2^29 − 1, a group (wire types
//     3 and 4) or an unknown wire type (6, 7), and a length or a varint that runs past the end are ProtobufError;
//   - a singular known field that appears twice is ProtobufError (protobuf's "last one wins" would let one answer
//     carry two values; a repeated field is read in full);
//   - a varint longer than 10 bytes, or a 10th byte above 1 (past 2^64), is ProtobufError; numbers are bigints, so
//     nothing past 2^53 is rounded;
//   - a string field must be valid UTF-8.
import { type Bytes, concatBytes, toBytes, utf8 } from '../bytes.ts';

/** An answer that isn't a protobuf message of the expected shape. */
export class ProtobufError extends Error {
  constructor(message: string) {
    super(`protobuf: ${message}`);
    this.name = 'ProtobufError';
  }
}

export const WIRE_VARINT = 0;
export const WIRE_I64 = 1;
export const WIRE_LEN = 2;
export const WIRE_I32 = 5;
type Wire = typeof WIRE_VARINT | typeof WIRE_I64 | typeof WIRE_LEN | typeof WIRE_I32;

/** The largest field number protobuf allows. */
const MAX_FIELD = 0x1fffffff;
const fatalUtf8 = new TextDecoder('utf-8', { fatal: true });

/** One field as read: its number, wire type, and value (a varint as a bigint, else the field's bytes). */
export type RawField = { readonly no: number; readonly wire: typeof WIRE_VARINT; readonly value: bigint } | { readonly no: number; readonly wire: typeof WIRE_LEN | typeof WIRE_I64 | typeof WIRE_I32; readonly bytes: Uint8Array };

/** Reads a varint at `at` of `b`: its value and the next position. */
function varint(b: Uint8Array, at: number): [bigint, number] {
  let v = 0n;
  for (let i = 0; i < 10; i++) {
    if (at >= b.length) throw new ProtobufError('a varint runs past the end');
    const byte = b[at++] as number;
    if (i === 9 && byte > 1) throw new ProtobufError('a varint past 2^64');
    v |= BigInt(byte & 0x7f) << BigInt(7 * i);
    if ((byte & 0x80) === 0) return [v, at];
  }
  throw new ProtobufError('a varint longer than 10 bytes');
}

/** Every field of the message `b`, in order. Throws ProtobufError for anything that isn't a well-formed message. */
export function readFields(b: Uint8Array): RawField[] {
  const out: RawField[] = [];
  let at = 0;
  while (at < b.length) {
    const [key, next] = varint(b, at);
    at = next;
    const wire = Number(key & 7n);
    const no = key >> 3n;
    if (no === 0n || no > BigInt(MAX_FIELD)) throw new ProtobufError('a field number out of range');
    const n = Number(no);
    if (wire === WIRE_VARINT) {
      const [value, after] = varint(b, at);
      at = after;
      out.push({ no: n, wire, value });
    } else if (wire === WIRE_LEN) {
      const [len, after] = varint(b, at);
      if (len > BigInt(b.length - after)) throw new ProtobufError('a length runs past the end');
      at = after + Number(len);
      out.push({ no: n, wire, bytes: b.subarray(after, at) });
    } else if (wire === WIRE_I64 || wire === WIRE_I32) {
      const size = wire === WIRE_I64 ? 8 : 4;
      if (at + size > b.length) throw new ProtobufError('a fixed-size field runs past the end');
      out.push({ no: n, wire, bytes: b.subarray(at, at + size) });
      at += size;
    } else {
      throw new ProtobufError(`wire type ${wire} (groups and unknown types are refused)`);
    }
  }
  return out;
}

/** What a schema field is: a varint (a bool, an enum or an unsigned integer), a string, bytes, or a nested message. */
export type FieldKind = 'varint' | 'string' | 'bytes' | 'message';
export interface FieldSpec {
  readonly kind: FieldKind;
  /** A repeated field (every occurrence kept, in order); else it may appear at most once. */
  readonly repeated?: boolean;
}

/** A message read by its schema: each named field's value (repeated: all of them), absent when not in the message. */
export type ReadMessage = ReadonlyMap<number, readonly (bigint | string | Uint8Array)[]>;

const wireOf = (k: FieldKind): Wire => (k === 'varint' ? WIRE_VARINT : WIRE_LEN);

/**
 * The message `b` read by `schema` (field number → spec): strings decoded as UTF-8, nested messages and bytes as their
 * bytes (read the nested ones with their own schema). Unknown fields are skipped; see the file's head for what throws.
 */
export function readMessage(b: Uint8Array, schema: Readonly<Record<number, FieldSpec>>): ReadMessage {
  const out = new Map<number, (bigint | string | Uint8Array)[]>();
  for (const f of readFields(b)) {
    const spec = Object.hasOwn(schema, f.no) ? schema[f.no] : undefined;
    if (!spec) continue;
    if (f.wire !== wireOf(spec.kind)) throw new ProtobufError(`field ${f.no} has wire type ${f.wire}`);
    const list = out.get(f.no) ?? [];
    if (list.length > 0 && !spec.repeated) throw new ProtobufError(`field ${f.no} appears twice`);
    if (f.wire === WIRE_VARINT) list.push(f.value);
    else if (spec.kind === 'string') {
      try {
        list.push(fatalUtf8.decode((f as { bytes: Uint8Array }).bytes));
      } catch {
        throw new ProtobufError(`field ${f.no} is not UTF-8`);
      }
    } else list.push((f as { bytes: Uint8Array }).bytes);
    out.set(f.no, list);
  }
  return out;
}

/** The one value of a singular field, or undefined. */
export const one = <T extends bigint | string | Uint8Array>(m: ReadMessage, no: number): T | undefined => m.get(no)?.[0] as T | undefined;
/** Every value of a repeated field (empty when absent). */
export const all = <T extends bigint | string | Uint8Array>(m: ReadMessage, no: number): readonly T[] => (m.get(no) ?? []) as readonly T[];

/** A varint's bytes. */
export function encodeVarint(v: bigint | number): Bytes {
  let n = BigInt(v);
  if (n < 0n || n >= 1n << 64n) throw new RangeError('protobuf: a varint out of range');
  const out: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return toBytes(out);
}

const key = (no: number, wire: Wire): Bytes => encodeVarint((BigInt(no) << 3n) | BigInt(wire));

/** A varint field (written even when 0: proto3 `optional` fields are, and so does the official encoder). */
export const varintField = (no: number, v: bigint | number | boolean): Bytes => concatBytes(key(no, WIRE_VARINT), encodeVarint(typeof v === 'boolean' ? (v ? 1 : 0) : v));
/** A length-delimited field: bytes, a nested message's bytes, or a string as UTF-8. */
export const lenField = (no: number, v: Uint8Array | string): Bytes => {
  const b = typeof v === 'string' ? utf8(v) : v;
  return concatBytes(key(no, WIRE_LEN), encodeVarint(b.length), b);
};
