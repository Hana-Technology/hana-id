// The upgrade watch's recorded Sui answers (fixtures/sui-programs.json, by fixtures/capture-sui-programs.ts) as a
// replaying provider, for the tests: never the network. The answers can be changed per call to make hostile ones, and
// encoded again from their parsed values (the encoders below write the same fields the real answers carry: a test
// holds them equal on the recorded set).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { type SuiGrpcTransport, lenField, readFields, varintField } from '@hana-id/core/sui-preview';
import { SUI_GET_OBJECT, SUI_LIST_DYNAMIC_FIELDS, SUI_SERVICE_INFO, type SuiDynamicFieldRead, type SuiObjectRead, parseSuiDynamicFieldsPage, parseSuiHead, parseSuiObject } from '../lib/sui-program-read.ts';

interface Call {
  origin: string;
  method: string;
  request: string;
  answer: string;
}

export const SUI_FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'sui-programs.json'), 'utf8')) as { recordedAt: string; calls: Call[] };

/** The object id a GetObject request asks about, and whether it asks for the package. */
export function askedOf(request: Uint8Array): { id: string; want: 'json' | 'package' } {
  const f = readFields(request);
  const id = new TextDecoder().decode((f.find((x) => x.no === 1) as { bytes: Uint8Array }).bytes);
  const mask = new TextDecoder().decode((f.find((x) => x.no === 3) as { bytes: Uint8Array }).bytes);
  return { id, want: mask.includes('package') ? 'package' : 'json' };
}

/** The recorded answer of `origin` to `method` and `request`, or undefined. */
export function recorded(origin: string, method: string, request: Uint8Array): Uint8Array | undefined {
  const hex = bytesToHex(request);
  const c = SUI_FIXTURE.calls.find((x) => x.origin === origin && x.method === method && bytesToHex(Buffer.from(x.request, 'base64')) === hex);
  return c ? Uint8Array.from(Buffer.from(c.answer, 'base64')) : undefined;
}

/** The recorded GetObject answer of `origin` about `id`, parsed. */
export function recordedObject(origin: string, id: string): SuiObjectRead {
  for (const c of SUI_FIXTURE.calls) {
    if (c.origin !== origin || c.method !== SUI_GET_OBJECT) continue;
    const a = askedOf(Buffer.from(c.request, 'base64'));
    if (a.id === id) return parseSuiObject(Buffer.from(c.answer, 'base64'), id, a.want);
  }
  throw new Error(`no recorded answer about ${id} from ${origin}`);
}

/** The parent, page size and page token (hex, '' for the first page) a ListDynamicFields request asks for. */
export function listingAskedOf(request: Uint8Array): { parent: string; pageSize: number; token: string } {
  const f = readFields(request);
  const parent = new TextDecoder().decode((f.find((x) => x.no === 1) as { bytes: Uint8Array }).bytes);
  const pageSize = Number((f.find((x) => x.no === 2) as { value: bigint }).value);
  const token = f.find((x) => x.no === 3) as { bytes: Uint8Array } | undefined;
  return { parent, pageSize, token: token ? bytesToHex(token.bytes) : '' };
}

/** Every dynamic field `origin` listed for `parent` in the recording (all its pages), in page order. */
export function recordedListing(origin: string, parent: string): SuiDynamicFieldRead[] {
  const out: SuiDynamicFieldRead[] = [];
  for (const c of SUI_FIXTURE.calls) {
    if (c.origin !== origin || c.method !== SUI_LIST_DYNAMIC_FIELDS || listingAskedOf(Buffer.from(c.request, 'base64')).parent !== parent) continue;
    out.push(...parseSuiDynamicFieldsPage(Buffer.from(c.answer, 'base64'), parent).fields);
  }
  return out;
}

/** One ListDynamicFields page about `parent`: its fields and the next page's token (none on the last). */
export function encodeDynamicFieldsPage(parent: string, fields: readonly SuiDynamicFieldRead[], nextPageToken?: Uint8Array): Uint8Array {
  const field = (d: SuiDynamicFieldRead) =>
    concatBytes(
      varintField(1, d.kind === 'field' ? 1 : 2),
      lenField(2, parent),
      lenField(3, d.fieldId),
      lenField(5, concatBytes(lenField(1, d.nameType), lenField(2, Uint8Array.from(Buffer.from(d.name, 'hex'))))),
      lenField(7, d.valueType),
      ...(d.childId ? [lenField(8, d.childId)] : []),
    );
  return concatBytes(...fields.map((d) => lenField(1, field(d))), ...(nextPageToken ? [lenField(2, nextPageToken)] : []));
}

/** The recorded head of `origin`, parsed. */
export const recordedHead = (origin: string) => parseSuiHead(recorded(origin, SUI_SERVICE_INFO, new Uint8Array(0))!);

/** GetServiceInfo's answer. */
export const encodeHead = (h: { chainId: string; checkpoint: bigint; timestampS: number }): Uint8Array =>
  concatBytes(lenField(1, h.chainId), varintField(3, 1345n), varintField(4, h.checkpoint), lenField(5, varintField(1, h.timestampS)), lenField(8, 'sui-node/test'));

/** A google.protobuf.Value (Sui's JSON gives u8 to u32 as numbers, u64 and wider as strings). */
export function encodeJson(v: unknown): Uint8Array {
  if (v === null) return varintField(1, 0);
  if (typeof v === 'number') {
    const b = new Uint8Array(9);
    b[0] = (2 << 3) | 1;
    new DataView(b.buffer).setFloat64(1, v, true);
    return b;
  }
  if (typeof v === 'string') return lenField(3, v);
  if (typeof v === 'boolean') return varintField(4, v);
  if (Array.isArray(v)) return lenField(6, concatBytes(...v.map((x) => lenField(1, encodeJson(x)))));
  if (typeof v === 'object') return lenField(5, concatBytes(...Object.entries(v as Record<string, unknown>).map(([k, x]) => lenField(1, concatBytes(lenField(1, k), lenField(2, encodeJson(x)))))));
  throw new Error(`no JSON encoding for ${typeof v}`);
}

const OWNER_KIND = { address: 1, object: 2, shared: 3, immutable: 4 } as const;

/** GetObject's answer for an object as parsed (a package's modules from their bytes). */
export function encodeObject(o: SuiObjectRead): Uint8Array {
  const owner = concatBytes(varintField(1, OWNER_KIND[o.owner.kind]), ...(o.owner.address ? [lenField(2, o.owner.address)] : []), ...(o.owner.initialSharedVersion ? [varintField(3, BigInt(o.owner.initialSharedVersion))] : []));
  const pkg = o.modules
    ? [
        lenField(
          9,
          concatBytes(
            ...o.modules.map((m) => lenField(4, concatBytes(lenField(1, m.name), lenField(2, m.bytes)))),
            ...(o.linkage ?? []).map((l) => lenField(6, concatBytes(lenField(1, l.original), lenField(2, l.upgraded), varintField(3, BigInt(l.version))))),
          ),
        ),
      ]
    : [];
  const json = o.json ? [lenField(100, encodeJson(o.json))] : [];
  return lenField(1, concatBytes(lenField(2, o.objectId), varintField(3, o.version), lenField(4, o.digest), lenField(5, owner), lenField(6, o.objectType), ...pkg, lenField(10, o.previousTransaction), ...json));
}

/** What a hostile provider does to one call: another answer, a thrown error, or (undefined) the recorded answer. */
export type SuiTweak = (origin: string, method: string, request: Uint8Array, answer: Uint8Array) => Uint8Array | Error | undefined;

/**
 * A replaying transport per origin. GetServiceInfo's checkpoint time is moved to `nowS` (the recorded answers are as
 * old as the fixture); everything else is answered as recorded, unless `tweak` says otherwise. An unrecorded call
 * the tweak doesn't answer throws, as a provider that refuses (the tweak sees an empty recorded answer for it).
 */
export function suiReplay(nowS: number, tweak: SuiTweak = () => undefined): { transportOf: (url: string) => SuiGrpcTransport; seen: { origin: string; method: string }[] } {
  const seen: { origin: string; method: string }[] = [];
  return {
    seen,
    transportOf: (url) => {
      const origin = new URL(url).origin;
      return {
        name: origin,
        async unary(method, request) {
          seen.push({ origin, method });
          let answer = recorded(origin, method, request);
          if (answer !== undefined && method === SUI_SERVICE_INFO) answer = encodeHead({ ...parseSuiHead(answer), timestampS: nowS });
          const t = tweak(origin, method, request, answer ?? new Uint8Array(0));
          if (t instanceof Error) throw t;
          if (t === undefined && answer === undefined) throw new Error(`no recorded answer for ${method} on ${origin}`);
          return t ?? answer!;
        },
      };
    },
  };
}

/** One gRPC-web answer as an HTTP response: the data frame and its trailer (for a stub `fetch`). */
export function grpcWebResponse(answer: Uint8Array): Response {
  const frame = (flag: number, b: Uint8Array) => {
    const head = new Uint8Array(5);
    head[0] = flag;
    new DataView(head.buffer).setUint32(1, b.length, false);
    return concatBytes(head, b);
  };
  return new Response(Buffer.from(concatBytes(frame(0, answer), frame(0x80, new TextEncoder().encode('grpc-status: 0\r\n')))), { status: 200, headers: { 'content-type': 'application/grpc-web+proto' } });
}
