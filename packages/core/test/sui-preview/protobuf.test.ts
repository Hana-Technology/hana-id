// The Sui test run's protobuf reader and writer (Sui phase 2): strict where an answer could mean two things, checked
// against @mysten/sui's generated types (the official encoder) byte for byte.
import { GrpcTypes } from '@mysten/sui/grpc';
import { describe, expect, it } from 'vitest';
import { ProtobufError, all, encodeVarint, lenField, one, readFields, readMessage, varintField } from '../../src/sui-preview/protobuf.ts';

const b = (...x: number[]) => Uint8Array.from(x);

describe('varints', () => {
  it.each([
    [0n, [0]],
    [1n, [1]],
    [127n, [0x7f]],
    [128n, [0x80, 1]],
    [300n, [0xac, 2]],
    [2n ** 53n + 1n, [0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10]],
    [2n ** 64n - 1n, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 1]],
  ])('%s round-trips exactly (no rounding past 2^53)', (v, bytes) => {
    expect([...encodeVarint(v)]).toEqual(bytes);
    expect(readFields(Uint8Array.from([8, ...bytes]))).toEqual([{ no: 1, wire: 0, value: v }]);
  });

  it('refuses a varint past 2^64, longer than 10 bytes, or cut short', () => {
    expect(() => readFields(b(8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 2))).toThrow(/past 2\^64/u);
    expect(() => readFields(b(8, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 1))).toThrow(ProtobufError);
    expect(() => readFields(b(8, 0x80))).toThrow(/past the end/u);
    expect(() => encodeVarint(-1n)).toThrow(RangeError);
    expect(() => encodeVarint(2n ** 64n)).toThrow(RangeError);
  });
});

describe('the reader', () => {
  it('reads every wire type it allows, and skips unknown fields by their wire type', () => {
    const msg = b(0x08, 5, 0x12, 2, 0x68, 0x69, 0x19, 1, 2, 3, 4, 5, 6, 7, 8, 0x25, 1, 2, 3, 4, 0x30, 9);
    expect(readFields(msg).map((f) => [f.no, f.wire])).toEqual([
      [1, 0],
      [2, 2],
      [3, 1],
      [4, 5],
      [6, 0],
    ]);
    const m = readMessage(msg, { 1: { kind: 'varint' }, 2: { kind: 'string' }, 6: { kind: 'varint' } });
    expect(one(m, 1)).toBe(5n);
    expect(one(m, 2)).toBe('hi');
    expect(one(m, 6)).toBe(9n);
    expect(one(m, 3)).toBeUndefined();
  });

  it('refuses groups, unknown wire types, field 0 and lengths past the end', () => {
    expect(() => readFields(b(0x0b))).toThrow(/wire type 3/u);
    expect(() => readFields(b(0x0c))).toThrow(/wire type 4/u);
    expect(() => readFields(b(0x0e))).toThrow(/wire type 6/u);
    expect(() => readFields(b(0x0f))).toThrow(/wire type 7/u);
    expect(() => readFields(b(0x00, 1))).toThrow(/out of range/u);
    expect(() => readFields(b(0x12, 5, 1, 2))).toThrow(/past the end/u);
    expect(() => readFields(b(0x19, 1, 2))).toThrow(/past the end/u);
    expect(() => readFields(b(0x12, 0x80, 0x80, 0x80, 0x80, 0x10))).toThrow(/past the end/u);
  });

  it('refuses a known field with the wrong wire type, a singular field twice, and a string that is not UTF-8', () => {
    expect(() => readMessage(b(0x0a, 1, 1), { 1: { kind: 'varint' } })).toThrow(/wire type 2/u);
    expect(() => readMessage(b(0x08, 1), { 1: { kind: 'string' } })).toThrow(/wire type 0/u);
    expect(() => readMessage(b(0x08, 1, 0x08, 2), { 1: { kind: 'varint' } })).toThrow(/appears twice/u);
    expect(() => readMessage(b(0x0a, 1, 0xff), { 1: { kind: 'string' } })).toThrow(/UTF-8/u);
    // Unknown fields may repeat and carry anything well-formed.
    expect(readMessage(b(0x08, 1, 0x08, 2, 0x12, 1, 0xff), {}).size).toBe(0);
  });

  it('keeps every occurrence of a repeated field, in order', () => {
    const m = readMessage(b(0x0a, 1, 0x61, 0x0a, 1, 0x62), { 1: { kind: 'string', repeated: true } });
    expect(all(m, 1)).toEqual(['a', 'b']);
    expect(all(m, 2)).toEqual([]);
  });
});

describe('the writer, against the official encoder', () => {
  it('a FieldMask and a Bcs message are the bytes @mysten/sui writes', () => {
    const paths = ['transaction.digest', 'transaction.effects.status'];
    expect(paths.flatMap((p) => [...lenField(1, p)])).toEqual([...fieldMaskBytes(paths)]);
    const value = Uint8Array.from([1, 2, 3]);
    expect([...lenField(2, value)]).toEqual([...GrpcTypes.Bcs.toBinary({ value })]);
    expect([...varintField(4, false)]).toEqual([0x20, 0]);
    expect([...varintField(3, true)]).toEqual([0x18, 1]);
  });
});

/** FieldMask's bytes from the official types (google.protobuf.FieldMask, inside a SimulateTransactionRequest). */
function fieldMaskBytes(paths: string[]): Uint8Array {
  const req = GrpcTypes.SimulateTransactionRequest.toBinary(GrpcTypes.SimulateTransactionRequest.create({ readMask: { paths } }));
  // The request is field 2 (the mask) alone: its tag, its length, then the mask.
  const m = readMessage(req, { 2: { kind: 'bytes' } });
  return one<Uint8Array>(m, 2) as Uint8Array;
}
