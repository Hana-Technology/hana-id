// BatchGetObjects, the Sui mainnet network check's question (M2a, D1163): the request is the official encoder's bytes
// and the real request recorded on both mainnet providers (recordings-batch-mainnet.json); the recorded answers read
// back exactly (Sui's system state there, the Clock below the node's earliest, the Random object at a version it never had); anything out of shape is SuiAnswerError, never a
// guessed value.
import { readFileSync } from 'node:fs';
import { GrpcTypes } from '@mysten/sui/grpc';
import { describe, expect, it } from 'vitest';
import { AnswerTooLarge } from '../../src/evm-preview/parse.ts';
import { GRPC, grpcWebFrame, grpcWebTransport, readGrpcWebAnswer, SUI_MAX_ANSWER_BYTES } from '../../src/sui-preview/grpc-web.ts';
import { SUI_BATCH_GET_OBJECTS_METHOD, SUI_COIN_REF_READ_MASK, SUI_MAX_BATCH_OBJECTS, SuiAnswerError, type SuiVersionedId, batchGetObjectsRequest, parseBatchGetObjects } from '../../src/sui-preview/messages.ts';
import { lenField, varintField } from '../../src/sui-preview/protobuf.ts';
import { SUI_MAX_GAS_COINS } from '../../src/sui/codec.ts';
import { SUI_MAX_TOKEN_COINS } from '../../src/sui/token.ts';

interface Recording {
  readonly url: string;
  readonly method: string;
  readonly refs: readonly { objectId: string; version: string }[];
  readonly request: string;
  readonly http: number;
  readonly contentType: string;
  readonly body: string;
}
const RECORDED = JSON.parse(readFileSync(new URL('./recordings-batch-mainnet.json', import.meta.url), 'utf8')) as { real: boolean; records: Recording[] };
const fromHex = (h: string) => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
const refsOf = (r: Recording): SuiVersionedId[] => r.refs.map((x) => ({ objectId: x.objectId, version: BigInt(x.version) }));
const STATE = RECORDED.records[0]?.refs[0]?.objectId as string;
const VERSION = BigInt(RECORDED.records[0]?.refs[0]?.version as string);
/** The system state 0x5's digest at the recorded version. */
const DIGEST = '3oVAQnrvwLh7D4SSj4Wqi5jrUiq4RwAgPMNLYHrsui4S';
const SENDER = `0x${'ab'.repeat(32)}`;
const id = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

type Result = Parameters<typeof GrpcTypes.GetObjectResult.create>[0];
const ok = (objectId: string, o: Partial<{ version: bigint; digest: string; owner: { kind: number; address?: string } }> = {}): Result => ({
  result: { oneofKind: 'object', object: { objectId, version: o.version ?? VERSION, digest: o.digest ?? DIGEST, owner: o.owner ?? { kind: 1, address: SENDER } } as never },
});
const err = (code: number, message = 'x'): Result => ({ result: { oneofKind: 'error', error: { code, message, details: [] } } });
const answer = (...objects: Result[]) => GrpcTypes.BatchGetObjectsResponse.toBinary({ objects: objects.map((o) => GrpcTypes.GetObjectResult.create(o)) });
const one = (objectId = STATE): SuiVersionedId[] => [{ objectId, version: VERSION }];

describe('the recording is a real one, from both mainnet providers', () => {
  it('two records, from Mysten’s and Suiscan’s mainnet origins, the same question, gRPC-web answers', () => {
    expect(RECORDED.real).toBe(true);
    expect(RECORDED.records[0]?.refs.map((r) => r.objectId)).toEqual([id(5), id(6), id(8)]);
    expect(RECORDED.records.map((r) => r.url)).toEqual(['https://fullnode.mainnet.sui.io', 'https://rpc-mainnet.suiscan.xyz']);
    for (const r of RECORDED.records) {
      expect(r.method).toBe(SUI_BATCH_GET_OBJECTS_METHOD);
      expect(r.http).toBe(200);
      expect(r.contentType).toBe('application/grpc-web+proto');
      expect(r.request).toBe(RECORDED.records[0]?.request);
    }
  });
});

describe('the request, byte for byte', () => {
  it('as the official encoder writes it, and as it went to both mainnet providers', () => {
    for (const r of RECORDED.records) {
      const refs = refsOf(r);
      const official = GrpcTypes.BatchGetObjectsRequest.toBinary({ requests: refs.map((x) => ({ objectId: x.objectId, version: x.version })), readMask: { paths: [...SUI_COIN_REF_READ_MASK] } });
      expect([...batchGetObjectsRequest(refs)]).toEqual([...official]);
      expect([...batchGetObjectsRequest(refs)]).toEqual([...fromHex(r.request)]);
    }
  });

  it('reads back as each id at its version, in order, with one read mask for the batch and none per object', () => {
    const refs = [{ objectId: id(1), version: 0n }, { objectId: id(2), version: 2n ** 64n - 1n }];
    const back = GrpcTypes.BatchGetObjectsRequest.fromBinary(batchGetObjectsRequest(refs));
    expect(back.requests.map((x) => [x.objectId, x.version, x.readMask])).toEqual([[id(1), 0n, undefined], [id(2), 2n ** 64n - 1n, undefined]]);
    expect(back.readMask?.paths).toEqual(['object_id', 'version', 'digest', 'owner']);
  });

  it('the method and the cap: every coin a token send may name', () => {
    expect(SUI_BATCH_GET_OBJECTS_METHOD).toBe('sui.rpc.v2.LedgerService/BatchGetObjects');
    expect(SUI_MAX_BATCH_OBJECTS).toBe(SUI_MAX_GAS_COINS + SUI_MAX_TOKEN_COINS);
    expect(Object.isFrozen(SUI_COIN_REF_READ_MASK)).toBe(true);
    expect(() => batchGetObjectsRequest(Array.from({ length: SUI_MAX_BATCH_OBJECTS }, (_, i) => ({ objectId: id(i + 1), version: 1n })))).not.toThrow();
  });

  it.each([
    ['no object', []],
    ['one past the cap', Array.from({ length: SUI_MAX_BATCH_OBJECTS + 1 }, (_, i) => ({ objectId: id(i + 1), version: 1n }))],
    ['an id not canonical (short)', [{ objectId: '0x2', version: 1n }]],
    ['an id not canonical (upper case)', [{ objectId: `0x${'AB'.repeat(32)}`, version: 1n }]],
    ['a version as a number', [{ objectId: STATE, version: 1 }]],
    ['a negative version', [{ objectId: STATE, version: -1n }]],
    ['a version past u64', [{ objectId: STATE, version: 2n ** 64n }]],
    ['the same id twice', [{ objectId: STATE, version: 1n }, { objectId: STATE, version: 2n }]],
    ['not a list', 'x'],
  ])('%s: TypeError, from the request and the parser alike', (_, refs) => {
    expect(() => batchGetObjectsRequest(refs as never)).toThrow(TypeError);
    expect(() => parseBatchGetObjects(answer(ok(STATE)), refs as never)).toThrow(TypeError);
  });
});

describe('the recorded answers', () => {
  it('read exactly, on both providers: the system state there (version, digest, shared), then OUT_OF_RANGE, then NOT_FOUND', () => {
    for (const r of RECORDED.records) {
      const got = parseBatchGetObjects(readGrpcWebAnswer(fromHex(r.body), null, null), refsOf(r));
      expect(got).toHaveLength(3);
      const [there, below, never] = got;
      // The system state is a shared object: kind 3, no address (never a sender's coin).
      expect(there).toEqual({ there: true, version: VERSION, digest: DIGEST, ownerKind: 3, ownerAddress: null });
      expect(below).toEqual({ there: false, code: GRPC.OUT_OF_RANGE });
      expect(never).toEqual({ there: false, code: GRPC.NOT_FOUND });
    }
    expect(GRPC.OUT_OF_RANGE).toBe(11);
  });

  it('the two providers agree on the system state, field for field', () => {
    const [a, b] = RECORDED.records.map((r) => parseBatchGetObjects(readGrpcWebAnswer(fromHex(r.body), null, null), refsOf(r))[0]);
    expect(a).toEqual(b);
  });
});

describe('answers out of shape: SuiAnswerError, never a guess', () => {
  const two = [{ objectId: id(1), version: VERSION }, { objectId: id(2), version: VERSION }];

  it('fewer results than asked, and more', () => {
    expect(() => parseBatchGetObjects(answer(ok(id(1))), two)).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(answer(), one())).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(answer(ok(id(1)), ok(id(2)), err(5)), two)).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(answer(ok(STATE), err(5)), one())).toThrow(SuiAnswerError);
  });

  it('results in another order, a result for another id, the same id twice', () => {
    expect(() => parseBatchGetObjects(answer(ok(id(2)), ok(id(1))), two)).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(answer(ok(id(3))), [{ objectId: id(1), version: VERSION }])).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(answer(ok(id(1)), ok(id(1))), two)).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(answer(err(5), ok(id(1))), two)).toThrow(SuiAnswerError);
  });

  it('an id written short reads as its canonical form (the same object); one that is no address is out of shape', () => {
    expect(parseBatchGetObjects(answer(ok('0x1')), [{ objectId: id(1), version: VERSION }])[0]).toMatchObject({ there: true });
    expect(() => parseBatchGetObjects(answer(ok('coin')), one())).toThrow(SuiAnswerError);
  });

  it('an object without its version, digest or owner (the mask asks for them all); a digest that is not one', () => {
    const without = (drop: 'version' | 'digest' | 'owner') => {
      const o = { objectId: STATE, version: VERSION, digest: DIGEST, owner: { kind: 1, address: SENDER } } as Record<string, unknown>;
      delete o[drop];
      return GrpcTypes.BatchGetObjectsResponse.toBinary({ objects: [{ result: { oneofKind: 'object', object: o as never } }] });
    };
    for (const f of ['version', 'digest', 'owner'] as const) expect(() => parseBatchGetObjects(without(f), one())).toThrow(SuiAnswerError);
    for (const d of ['', 'not-base58!', '1111', `${DIGEST}1`]) expect(() => parseBatchGetObjects(answer(ok(STATE, { digest: d })), one())).toThrow(SuiAnswerError);
  });

  it('a result that is both an object and an error, or neither', () => {
    const both = concat(lenField(1, concat(lenField(1, GrpcTypes.Object.toBinary({ objectId: STATE, version: VERSION, digest: DIGEST, owner: { kind: 1, address: SENDER } } as never)), lenField(2, concat(varintField(1, 5), lenField(2, 'not found'))))));
    expect(() => parseBatchGetObjects(both, one())).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(lenField(1, new Uint8Array(0)), one())).toThrow(SuiAnswerError);
  });

  it('an error whose code is OK, missing, negative or past 16', () => {
    for (const code of [0, -1, 17, 2 ** 31 - 1]) expect(() => parseBatchGetObjects(answer(err(code)), one())).toThrow(SuiAnswerError);
    expect(parseBatchGetObjects(answer(err(14)), one())).toEqual([{ there: false, code: 14 }]);
  });

  it('owners read as given (an object, shared, immutable, consensus): the caller decides they aren’t the sender’s', () => {
    expect(parseBatchGetObjects(answer(ok(STATE, { owner: { kind: 2, address: id(9) } })), one())[0]).toMatchObject({ ownerKind: 2, ownerAddress: id(9) });
    expect(parseBatchGetObjects(answer(ok(STATE, { owner: { kind: 3 } })), one())[0]).toMatchObject({ ownerKind: 3, ownerAddress: null });
    expect(parseBatchGetObjects(answer(ok(STATE, { owner: { kind: 4 } })), one())[0]).toMatchObject({ ownerKind: 4, ownerAddress: null });
    // An address owner without its address is out of shape.
    expect(() => parseBatchGetObjects(answer(ok(STATE, { owner: { kind: 1 } })), one())).toThrow(SuiAnswerError);
  });

  it('a version above 2^53 is read exactly, never rounded: asked at 2^53 + 1, an answer at 2^53 is another version', () => {
    const v = 2n ** 53n + 1n;
    const at = [{ objectId: STATE, version: v }];
    expect(parseBatchGetObjects(answer(ok(STATE, { version: v })), at)[0]).toMatchObject({ version: v });
    expect(() => parseBatchGetObjects(answer(ok(STATE, { version: v - 1n })), at)).toThrow(SuiAnswerError);
  });

  it('an object at another version than asked (older, newer, 0) is out of shape', () => {
    for (const v of [VERSION - 1n, VERSION + 1n, 0n]) expect(() => parseBatchGetObjects(answer(ok(STATE, { version: v })), one())).toThrow(SuiAnswerError);
  });

  it('truncated bytes; a known field with another wire type', () => {
    const good = answer(ok(STATE));
    for (let n = 1; n < good.length; n++) expect(() => parseBatchGetObjects(good.subarray(0, n), one())).toThrow(SuiAnswerError);
    expect(() => parseBatchGetObjects(Uint8Array.of(0x08, 0x01), one())).toThrow(SuiAnswerError);
  });

  it('an unknown field is skipped, and nothing is taken from it', () => {
    const obj = concat(GrpcTypes.Object.toBinary({ objectId: STATE, version: VERSION, digest: DIGEST, owner: { kind: 1, address: SENDER } } as never), lenField(99, 'version 1'));
    const b = concat(lenField(1, lenField(1, obj)), lenField(7, 'extra'));
    expect(parseBatchGetObjects(b, one())).toEqual(parseBatchGetObjects(answer(ok(STATE)), one()));
  });

  it('an answer over the cap is refused by the transport before it is read', async () => {
    const big = grpcWebFrame(new Uint8Array(SUI_MAX_ANSWER_BYTES + 1));
    const fetchImpl = (async () => new Response(big, { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } })) as typeof fetch;
    const t = grpcWebTransport('https://fullnode.mainnet.sui.example', fetchImpl);
    await expect(t.unary(SUI_BATCH_GET_OBJECTS_METHOD, batchGetObjectsRequest(one()), new AbortController().signal)).rejects.toThrow(AnswerTooLarge);
  });
});

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
