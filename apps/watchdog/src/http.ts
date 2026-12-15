// Size-capped body reads for every third-party answer the watchdog parses (NEAR RPC, Google's and Hana's JWKS, Hana's
// identity discovery document).
// Hana's own API is a party the watchdog must survive (D86): a huge body must fail as a fetch
// failure, never exhaust the run's CPU or memory while it holds the run lock.
import { printable } from './sanitize.ts';

/** Byte limits per source. */
export const BODY_LIMITS = {
  /** Google's and Hana's JWKS (a few keys; Google's is ~2 KB), and Hana's identity discovery document (~0.5 KB). */
  jwks: 64 * 1024,
  /** One NEAR JSON-RPC answer (views, view_account, access key lists, transaction outcomes). */
  rpc: 4 * 1024 * 1024,
} as const;

export class BodyTooLarge extends Error {
  constructor(limit: number) {
    super(`response body over ${limit} bytes`);
    this.name = 'BodyTooLarge';
  }
}

/**
 * The body as text, refusing more than `maxBytes`: first by `Content-Length`, then while streaming (a missing or
 * lying header can't get past the limit). The stream is cancelled at the limit.
 */
export async function readCapped(res: Response, maxBytes: number): Promise<string> {
  return (await readCappedSized(res, maxBytes)).text;
}

/** `readCapped`, with the number of bytes read (for a budget across calls). */
export async function readCappedSized(res: Response, maxBytes: number): Promise<{ text: string; bytes: number }> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new BodyTooLarge(maxBytes);
  }
  if (!res.body) return { text: '', bytes: 0 };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return { text: new TextDecoder().decode(all), bytes: total };
}

/** `readCapped` then `JSON.parse`. */
export async function readJsonCapped<T>(res: Response, maxBytes: number): Promise<T> {
  return JSON.parse(await readCapped(res, maxBytes)) as T;
}

/**
 * Cloudflare's own error page for a Worker's failed subrequest is the whole body `error code: <digits>` (1042: a
 * Worker fetching a workers.dev URL of its own account without `global_fetch_strictly_public`). Only the digits are
 * ever kept, and only from a body this short.
 */
const CF_ERROR_BODY = /^error code: (\d{3,5})\s*$/u;
const CF_ERROR_BODY_LIMIT = 64;

/** A non-OK HTTP status from one of Hana's documents, with Cloudflare's error code when its error page says one. */
export class HttpStatusError extends Error {
  constructor(
    what: string,
    readonly status: number,
    readonly cfError: string | null,
  ) {
    super(`${what} HTTP ${status}${cfError ? ` (Cloudflare error ${cfError})` : ''}`);
    this.name = 'HttpStatusError';
  }
}

/** The `HttpStatusError` for `res`: its status, and Cloudflare's error code from a tiny body (never the body itself). */
export async function httpStatusError(what: string, res: Response): Promise<HttpStatusError> {
  let cf: string | null = null;
  try {
    cf = CF_ERROR_BODY.exec(await readCapped(res, CF_ERROR_BODY_LIMIT))?.[1] ?? null;
  } catch {
    // Over the limit (cancelled) or a broken stream: the status alone.
  }
  return new HttpStatusError(what, res.status, cf);
}

/** Longest error text kept for a failed fetch (printable ASCII). */
export const MAX_FETCH_ERROR_CHARS = 120;

/**
 * Why a fetch of one of Hana's documents failed, for an alert's details, a check's note and a log line (D1067):
 * `code` is a fixed vocabulary (`http_<status>`, `http_<status>:cf_<digits>`, `timeout`, `too_large`, `not_json`,
 * `type_error` for a TypeError: fetch's own failures (DNS, connection, TLS) are TypeErrors, but so is a bug, so the
 * name doesn't claim more; else `error`); `message` is the error's name and message, printable and capped, only for
 * `type_error` and `error` (the others say all there is). Never a body or a header value.
 */
export interface FetchFailure {
  code: string;
  message?: string;
}

export function fetchFailure(err: unknown): FetchFailure {
  if (err instanceof HttpStatusError) return { code: `http_${err.status}${err.cfError ? `:cf_${err.cfError}` : ''}` };
  if (err instanceof BodyTooLarge) return { code: 'too_large' };
  if (err instanceof SyntaxError) return { code: 'not_json' };
  const name = typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string' ? err.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') return { code: 'timeout' };
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const text = printable(raw);
  const message = text.length <= MAX_FETCH_ERROR_CHARS ? text : `${text.slice(0, MAX_FETCH_ERROR_CHARS - 3)}...`;
  return { code: name === 'TypeError' ? 'type_error' : 'error', message };
}
