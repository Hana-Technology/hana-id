// gRPC-web over `fetch`, unary calls only, for the Sui test run (Sui phase 2, D1112): the binary form (`+proto`), with
// the EVM preview transport's rules (no credentials, no referrer, no cache, no redirects, CORS, an answer read only up
// to SUI_MAX_ANSWER_BYTES). Only two headers are sent, `content-type` and `x-grpc-web` (Triton One's preflight allows
// a fixed list; probed 2026-12-16).
//
// The wire format (the gRPC-web protocol): a request is one frame, `0x00` ‖ the message's length (u32, big-endian) ‖
// the message. An answer is HTTP 200 with `content-type: application/grpc-web(+proto)` and a body of frames: one data
// frame (`0x00`), then one trailer frame (`0x80`) whose payload is HTTP/1-style header lines carrying `grpc-status`
// (and `grpc-message`). A "trailers-only" answer has no body and the status in the HTTP headers. Strict: a compressed
// frame (flag `0x01`), another flag, a frame that runs past the end, a second data frame, anything after the trailer,
// no status at all, or a status of 0 without a message is GrpcWebError (malformed, never guessed at).
import { MAX_ANSWER_BYTES } from '../evm-preview/limits.ts';
import { AnswerTooLarge } from '../evm-preview/parse.ts';
import { isEndpointUrl } from '../evm-preview/transport.ts';
import { type Bytes, concatBytes, toBytes } from '../bytes.ts';

/** The most bytes of one answer the test run reads (a plain send's simulation is a few kilobytes). */
export const SUI_MAX_ANSWER_BYTES = 64 * 1024;

/** An answer that isn't gRPC-web as this reader takes it. */
export class GrpcWebError extends Error {
  constructor(message: string) {
    super(`grpc-web: ${message}`);
    this.name = 'GrpcWebError';
  }
}

/** A call the provider answered with a gRPC status other than OK. */
export class GrpcStatusError extends Error {
  constructor(
    readonly code: number,
    readonly detail: string,
  ) {
    super(`gRPC status ${code}${detail ? `: ${detail}` : ''}`);
    this.name = 'GrpcStatusError';
  }
}

/**
 * gRPC's status codes the test run and the network checks tell apart. OUT_OF_RANGE is what a node answers for an
 * object version it no longer holds ("requested data below earliest available"), in a batch as a per-object status.
 */
export const GRPC = Object.freeze({ OK: 0, INVALID_ARGUMENT: 3, NOT_FOUND: 5, RESOURCE_EXHAUSTED: 8, FAILED_PRECONDITION: 9, OUT_OF_RANGE: 11, UNIMPLEMENTED: 12, UNAVAILABLE: 14 });

/** One unary gRPC-web endpoint (a provider's origin). */
export interface SuiGrpcTransport {
  /** The endpoint's origin, for diagnostics and to tell two endpoints apart. */
  readonly name: string;
  /** Calls `method` (`package.Service/Method`) with the request message's bytes; resolves to the answer message's bytes. */
  unary(method: string, request: Uint8Array, signal: AbortSignal): Promise<Uint8Array>;
}

/** A request message as its one gRPC-web frame. */
export function grpcWebFrame(message: Uint8Array): Bytes {
  const head = new Uint8Array(5);
  new DataView(head.buffer).setUint32(1, message.length, false);
  return concatBytes(head, message);
}

/** A status code from its text: a decimal 0 to 16, nothing else. */
function statusOf(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const t = text.trim();
  if (!/^(?:[0-9]|1[0-6])$/u.test(t)) throw new GrpcWebError('grpc-status is not a status code');
  return Number(t);
}

/** `grpc-message`, percent-decoded where it can be (it is only ever diagnostics). */
function messageOf(text: string | null | undefined): string {
  if (!text) return '';
  try {
    return decodeURIComponent(text.trim());
  } catch {
    return text.trim();
  }
}

/** A trailer frame's header lines, keys in lower case. */
function trailerOf(payload: Uint8Array): Map<string, string> {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(payload);
  } catch {
    throw new GrpcWebError('the trailer is not text');
  }
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/u)) {
    if (line === '') continue;
    const i = line.indexOf(':');
    if (i <= 0) throw new GrpcWebError('a trailer line is not a header');
    const k = line.slice(0, i).trim().toLowerCase();
    if (out.has(k)) throw new GrpcWebError(`the trailer names ${k} twice`);
    out.set(k, line.slice(i + 1).trim());
  }
  return out;
}

/**
 * The answer message of a unary call from its body and the HTTP headers' status (a trailers-only answer, or a server
 * that sends the status early). Throws GrpcStatusError for a status other than OK, GrpcWebError for anything else
 * that isn't one data frame and its trailer.
 */
export function readGrpcWebAnswer(body: Uint8Array, headerStatus: string | null, headerMessage: string | null): Uint8Array {
  const early = statusOf(headerStatus);
  if (early !== null && early !== GRPC.OK) throw new GrpcStatusError(early, messageOf(headerMessage));
  let data: Uint8Array | null = null;
  let status: number | null = null;
  let detail = '';
  let at = 0;
  while (at < body.length) {
    if (status !== null) throw new GrpcWebError('bytes after the trailer');
    if (body.length - at < 5) throw new GrpcWebError('a frame head runs past the end');
    const flag = body[at] as number;
    const len = new DataView(body.buffer, body.byteOffset + at + 1, 4).getUint32(0, false);
    if (len > body.length - at - 5) throw new GrpcWebError('a frame runs past the end');
    const payload = body.subarray(at + 5, at + 5 + len);
    at += 5 + len;
    if (flag === 0x00) {
      if (data !== null) throw new GrpcWebError('two data frames in a unary answer');
      data = payload;
    } else if (flag === 0x80) {
      const t = trailerOf(payload);
      status = statusOf(t.get('grpc-status'));
      if (status === null) throw new GrpcWebError('the trailer has no grpc-status');
      detail = messageOf(t.get('grpc-message'));
    } else {
      throw new GrpcWebError(`frame flag ${flag} (compressed or unknown)`);
    }
  }
  const final = status ?? early;
  if (final === null) throw new GrpcWebError('no grpc-status');
  if (final !== GRPC.OK) throw new GrpcStatusError(final, detail);
  if (data === null) throw new GrpcWebError('status OK without a message');
  return data;
}

/** Reads a response body as bytes, refusing it past `max` (before reading it all when the length is stated). */
export async function readCappedBytes(res: Response, max: number): Promise<Bytes> {
  const stated = res.headers.get('content-length');
  if (stated !== null && /^[0-9]+$/u.test(stated) && Number(stated) > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new AnswerTooLarge();
  }
  if (!res.body) return new Uint8Array(0) as Bytes;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new AnswerTooLarge();
    }
    chunks.push(value);
  }
  return toBytes(concatBytes(...chunks));
}

/** The content types a gRPC-web answer may have (binary). */
const ANSWER_TYPES = new Set(['application/grpc-web', 'application/grpc-web+proto']);

/**
 * A gRPC-web transport to `url`'s origin through `fetchImpl` (the global fetch by default). The URL must be an origin
 * only (https; http only on the loopback, for a local test node); throws at once otherwise.
 */
export function grpcWebTransport(url: string, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a), max: number = Math.min(SUI_MAX_ANSWER_BYTES, MAX_ANSWER_BYTES)): SuiGrpcTransport {
  if (!isEndpointUrl(url)) throw new TypeError('sui-preview: endpoint must be https with no credentials');
  const target = new URL(url);
  if (target.pathname !== '/' || target.search !== '') throw new TypeError('sui-preview: endpoint must be an origin, with no path');
  return {
    name: target.origin,
    async unary(method, request, signal) {
      if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\/[A-Za-z_]\w*$/u.test(method)) throw new TypeError('sui-preview: not a gRPC method name');
      const res = await fetchImpl(`${target.origin}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
        body: grpcWebFrame(request),
        signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        redirect: 'error',
        mode: 'cors',
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${res.status}`);
      }
      const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (!ANSWER_TYPES.has(type)) {
        await res.body?.cancel().catch(() => undefined);
        throw new GrpcWebError(`content-type ${type || '(none)'}`);
      }
      const body = await readCappedBytes(res, max);
      return readGrpcWebAnswer(body, res.headers.get('grpc-status'), res.headers.get('grpc-message'));
    },
  };
}
