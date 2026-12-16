// The vault's Solana devnet check (Solana phase 1): before any popup, a transaction's recent blockhash must be a
// current devnet one on every provider the build names (the manifest's `solana.rpc`, and `rpcFallback` when set), and
// each provider must first prove it is devnet by its genesis hash (core's SOLANA_DEVNET_GENESIS_HASH). A Solana
// message names no network: the blockhash is what ties it to one, so a mainnet-valid message is refused here and never
// reaches the window. Public JSON-RPC only: no key, no credentials, no referrer.
import { SOLANA_DEVNET_GENESIS_HASH } from '@hana-id/core';

type Fetch = typeof fetch;

/** One provider call's time limit. */
export const SOLANA_RPC_TIMEOUT_MS = 8_000;

/** What a check found: every provider vouched for the blockhash, or at least one said it is not current on devnet. */
export type SolanaBlockhashAnswer = 'valid' | 'not_valid';

/** A provider that failed, timed out, answered out of shape, or is not devnet (its genesis hash): the check fails closed. */
export class SolanaRpcUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SolanaRpcUnavailable';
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
      let body: unknown;
      try {
        body = await res.json();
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
   * genesis hash every time (both at once): a provider re-pointed at another cluster mid-page is caught at the next
   * request, not trusted from an earlier answer.
   */
  private async validOn(url: string, blockhash: string): Promise<boolean> {
    const [genesis, r] = await Promise.all([this.call(url, 'getGenesisHash', []), this.call(url, 'isBlockhashValid', [blockhash, { commitment: 'processed' }])]);
    if (genesis !== SOLANA_DEVNET_GENESIS_HASH) throw new SolanaRpcUnavailable('Solana RPC: the provider is not on devnet');
    if (!isObj(r) || typeof r.value !== 'boolean') throw new SolanaRpcUnavailable('Solana RPC: isBlockhashValid answered out of shape');
    return r.value;
  }

  /**
   * Whether `blockhash` is a current devnet blockhash on every provider: 'valid' only when all of them say so;
   * 'not_valid' when every one answered and one said no. Throws SolanaRpcUnavailable when any provider fails (or is
   * not devnet): no single answer can stand in for a missing one.
   */
  async devnetBlockhash(blockhash: string): Promise<SolanaBlockhashAnswer> {
    const answers = await Promise.all(this.endpoints.map((url) => this.validOn(url, blockhash)));
    return answers.every(Boolean) ? 'valid' : 'not_valid';
  }
}
