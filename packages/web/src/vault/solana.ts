// The vault's Solana devnet check (Solana phase 1): before any popup, a transaction's recent blockhash must be a
// current devnet one on every provider the build names (the manifest's `solana.rpc`, and `rpcFallback` when set), and
// each provider must first prove it is devnet by its genesis hash (core's SOLANA_DEVNET_GENESIS_HASH). A Solana
// message names no network: the blockhash is what ties it to one, so a mainnet-valid message is refused here and never
// reaches the window. Public JSON-RPC only: no key, no credentials, no referrer.
import { SOLANA_DEVNET_GENESIS_HASH } from '@hana-id/core';

type Fetch = typeof fetch;

/** One provider call's time limit. */
export const SOLANA_RPC_TIMEOUT_MS = 8_000;
/** The largest answer read (both calls answer well under 1 KiB): a bigger one fails closed before it is parsed. */
export const SOLANA_RPC_MAX_BYTES = 16 * 1024;

/** What a check found: every provider vouched for the blockhash, or at least one said it is not current on devnet. */
export type SolanaBlockhashAnswer = 'valid' | 'not_valid';

/** A provider that failed, timed out, answered out of shape, or is not devnet (its genesis hash): the check fails closed. */
export class SolanaRpcUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SolanaRpcUnavailable';
  }
}

/**
 * The answer's body as text, read as a stream and given up past `max` bytes (a declared length over it is refused
 * before reading), so a provider can't make the vault hold or parse a large answer. Throws SolanaRpcUnavailable.
 */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new SolanaRpcUnavailable('Solana RPC: answer too large');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        void reader.cancel().catch(() => undefined);
        throw new SolanaRpcUnavailable('Solana RPC: answer too large');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof SolanaRpcUnavailable) throw e;
    throw new SolanaRpcUnavailable('Solana RPC: the answer was cut off');
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  } catch {
    throw new SolanaRpcUnavailable('Solana RPC: malformed response');
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class SolanaView {
  private readonly fetchFn: Fetch;
  private nextId = 1;

  constructor(
    private readonly endpoints: readonly string[],
    fetchFn?: Fetch,
    private readonly timeoutMs: number = SOLANA_RPC_TIMEOUT_MS,
  ) {
    if (endpoints.length === 0) throw new Error('Solana: no provider');
    this.fetchFn = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** The `result` of one JSON-RPC call to `url`; throws SolanaRpcUnavailable on any failure or error answer. */
  private async call(url: string, method: string, params: unknown[]): Promise<unknown> {
    const id = this.nextId++;
    const ctl = new AbortController();
    const timer = globalThis.setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: ctl.signal,
        });
      } catch {
        throw new SolanaRpcUnavailable(`Solana RPC: ${method} failed`);
      }
      if (!res.ok) throw new SolanaRpcUnavailable(`Solana RPC HTTP ${res.status}`);
      const text = await readCapped(res, SOLANA_RPC_MAX_BYTES);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new SolanaRpcUnavailable('Solana RPC: malformed response');
      }
      if (!isObj(body) || body.jsonrpc !== '2.0' || body.id !== id || body.error !== undefined || !('result' in body)) throw new SolanaRpcUnavailable(`Solana RPC: ${method} failed`);
      return body.result;
    } finally {
      globalThis.clearTimeout(timer);
    }
  }

  /**
   * One provider's answer: whether `blockhash` is current on it (isBlockhashValid at `processed`). Asked with its
   * genesis hash every time: a provider re-pointed at another cluster mid-page is caught at the next request, not
   * trusted from an earlier answer. The two calls go one after the other, never at once (Solana phase 2: a keyless
   * provider may allow one request at a time and answer a second with 429); the genesis hash first, and nothing else
   * is asked of a provider that isn't devnet.
   */
  private async validOn(url: string, blockhash: string): Promise<boolean> {
    const genesis = await this.call(url, 'getGenesisHash', []);
    if (genesis !== SOLANA_DEVNET_GENESIS_HASH) throw new SolanaRpcUnavailable('Solana RPC: the provider is not on devnet');
    const r = await this.call(url, 'isBlockhashValid', [blockhash, { commitment: 'processed' }]);
    if (!isObj(r) || typeof r.value !== 'boolean') throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered out of shape');
    return r.value;
  }

  /**
   * Whether `blockhash` is a current devnet blockhash on every provider (the providers side by side, each one's calls
   * in turn): 'valid' only when all of them say so;
   * 'not_valid' when every one answered and one said no. Throws SolanaRpcUnavailable when any provider fails (or is
   * not devnet): no single answer can stand in for a missing one.
   */
  async devnetBlockhash(blockhash: string): Promise<SolanaBlockhashAnswer> {
    const answers = await Promise.all(this.endpoints.map((url) => this.validOn(url, blockhash)));
    return answers.every(Boolean) ? 'valid' : 'not_valid';
  }
}
