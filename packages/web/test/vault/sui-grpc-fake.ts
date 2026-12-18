// A scripted pair of Sui gRPC-web providers for the vault's SuiGrpcView tests (M2e): GetServiceInfo and
// BatchGetObjects answered as gRPC-web frames, every call logged with its request and fetch init.
import { SUI_MAINNET_CHAIN_IDENTIFIER } from '@hana-id/core';
import { all, grpcWebFrame, lenField, one, readMessage, varintField } from '@hana-id/core/sui-preview';

export const MYSTEN = 'https://fullnode.mainnet.example';
export const SUISCAN = 'https://rpc-mainnet.other.example';
export const OWNER = `0x${'cd'.repeat(32)}`;

/** A coin a provider holds at one version. */
export interface Held {
  readonly digest: string;
  /** Owner.OwnerKind: 1 address (default), 2 object, 3 shared, 4 immutable, 5 consensus address. */
  readonly kind?: number;
  /** The owner's address (default OWNER; null for none). */
  readonly owner?: string | null;
  /** M5g: the object's BCS, given (as `Bcs { name, value }`) only when the batch's read mask asks for `bcs`. */
  readonly bcs?: Uint8Array;
}

export interface GrpcProvider {
  /** Its chain identifier (default mainnet's). A function: by GetServiceInfo call, from 0. */
  readonly chain?: string | ((n: number) => string);
  /** Its checkpoint height (default 1,000,000). A function: by GetServiceInfo call, from 0. */
  readonly checkpoint?: bigint | ((n: number) => bigint);
  /** The coins it holds, keyed `${objectId}@${version}`. A function: by BatchGetObjects call, from 0. */
  readonly coins?: Map<string, Held> | ((n: number) => Map<string, Held>);
  /** The per-object status for a coin it doesn't hold (default 5, NOT_FOUND). */
  readonly missing?: number;
  /** A scripted answer for a call (its method's name and call number); undefined for the default. */
  readonly answer?: (method: 'GetServiceInfo' | 'BatchGetObjects', n: number) => Response | Promise<Response> | 'throw' | undefined;
}

const enc = new TextEncoder();
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const trailer = (text: string) => {
  const t = enc.encode(text);
  const head = new Uint8Array(5);
  head[0] = 0x80;
  new DataView(head.buffer).setUint32(1, t.length, false);
  return concat(head, t);
};

/** An OK gRPC-web answer carrying `message`. */
export const grpcOk = (message: Uint8Array, headers: Record<string, string> = {}): Response =>
  new Response(concat(grpcWebFrame(message), trailer('grpc-status: 0\r\n')), { status: 200, headers: { 'content-type': 'application/grpc-web+proto', ...headers } });
/** A trailers-only answer with gRPC status `code`. */
export const grpcStatus = (code: number): Response => new Response(null, { status: 200, headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': String(code), 'grpc-message': 'x' } });
/** GetServiceInfo's answer. */
export const serviceInfo = (chainId: string, checkpoint: bigint | null): Uint8Array =>
  concat(lenField(1, chainId), varintField(3, 900n), ...(checkpoint === null ? [] : [varintField(4, checkpoint)]), lenField(8, 'sui-node/1.86.1'));
/** One GetObjectResult carrying an object. */
export const objectResult = (objectId: string, version: bigint, digest: string, kind = 1, owner: string | null = OWNER, bcs?: Uint8Array): Uint8Array =>
  lenField(1, lenField(1, concat(...(bcs ? [lenField(1, concat(lenField(1, 'Object'), lenField(2, bcs)))] : []), lenField(2, objectId), varintField(3, version), lenField(4, digest), lenField(5, concat(varintField(1, BigInt(kind)), ...(owner === null ? [] : [lenField(2, owner)]))))));
/** One GetObjectResult carrying an error. */
export const errorResult = (code: number): Uint8Array => lenField(1, lenField(2, concat(varintField(1, BigInt(code)), lenField(2, 'requested data below earliest available'))));

/** The objects a BatchGetObjects request asks about, in order. */
export function askedOf(request: Uint8Array): { objectId: string; version: bigint }[] {
  return all<Uint8Array>(readMessage(request, { 1: { kind: 'message', repeated: true }, 2: { kind: 'message' } }), 1).map((r) => {
    const m = readMessage(r, { 1: { kind: 'string' }, 2: { kind: 'varint' } });
    return { objectId: one<string>(m, 1) as string, version: one<bigint>(m, 2) as bigint };
  });
}

export interface GrpcCall {
  readonly origin: string;
  readonly method: string;
  readonly request: Uint8Array;
  readonly init: RequestInit | undefined;
}

export const held = (...coins: { objectId: string; version: bigint; digest: string }[]): Map<string, Held> => new Map(coins.map((c) => [`${c.objectId}@${c.version}`, { digest: c.digest }]));

/** The scripted providers: each origin's GetServiceInfo and BatchGetObjects; any other origin fails the test. */
export function grpcFake(per: Record<string, GrpcProvider>): { fetchFn: typeof fetch; calls: GrpcCall[] } {
  const calls: GrpcCall[] = [];
  const counts = new Map<string, number>();
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const p = per[url.origin];
    if (!p) throw new Error(`unexpected fetch to ${url.href}`);
    const method = url.pathname.slice(1);
    const request = (init?.body as Uint8Array).subarray(5);
    calls.push({ origin: url.origin, method, request, init });
    const short = method.split('/')[1] as 'GetServiceInfo' | 'BatchGetObjects';
    const key = `${url.origin} ${short}`;
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    const scripted = p.answer?.(short, n);
    if (scripted === 'throw') throw new TypeError('Failed to fetch');
    if (scripted !== undefined) return scripted;
    if (short === 'GetServiceInfo') {
      const chain = typeof p.chain === 'function' ? p.chain(n) : (p.chain ?? SUI_MAINNET_CHAIN_IDENTIFIER);
      const checkpoint = typeof p.checkpoint === 'function' ? p.checkpoint(n) : (p.checkpoint ?? 1_000_000n);
      return grpcOk(serviceInfo(chain, checkpoint));
    }
    if (short === 'BatchGetObjects') {
      const coins = typeof p.coins === 'function' ? p.coins(n) : (p.coins ?? new Map());
      const withBcs = new TextDecoder().decode(request).includes('bcs');
      const results = askedOf(request).map((a) => {
        const h = coins.get(`${a.objectId}@${a.version}`);
        return h ? objectResult(a.objectId, a.version, h.digest, h.kind ?? 1, h.owner === undefined ? OWNER : h.owner, withBcs ? h.bcs : undefined) : errorResult(p.missing ?? 5);
      });
      return grpcOk(concat(...results));
    }
    return grpcStatus(12);
  }) as typeof fetch;
  return { fetchFn, calls };
}
