// A JSON-RPC endpoint over `fetch`: no cookies or credentials, no referrer, no cache, no redirects, and an answer
// read only up to MAX_ANSWER_BYTES. The URL must be https (plain http only on the loopback, for a local test node)
// with no user name or password in it.
import { MAX_ANSWER_BYTES } from './limits.ts';
import { AnswerTooLarge } from './parse.ts';
import type { PreviewTransport } from './types.ts';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Whether `url` may be a preview endpoint: https (http on the loopback), no credentials, no fragment. */
export function isEndpointUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username !== '' || u.password !== '' || u.hash !== '') return false;
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.has(u.hostname));
}

/** Reads a response body as UTF-8, refusing it past `max` bytes (before reading it all when the length is stated). */
export async function readCapped(res: Response, max: number = MAX_ANSWER_BYTES): Promise<string> {
  const stated = res.headers.get('content-length');
  if (stated !== null && /^[0-9]+$/u.test(stated) && Number(stated) > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new AnswerTooLarge();
  }
  if (!res.body) return '';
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
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(all);
}

/** A transport to `url` through `fetchImpl` (the global fetch by default). Throws at once for a URL that isn't allowed. */
export function fetchTransport(url: string, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a)): PreviewTransport {
  if (!isEndpointUrl(url)) throw new TypeError('evm-preview: endpoint must be https with no credentials');
  const target = new URL(url);
  return {
    name: target.origin,
    async send(body, signal) {
      const res = await fetchImpl(target.href, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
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
      return readCapped(res);
    },
  };
}
