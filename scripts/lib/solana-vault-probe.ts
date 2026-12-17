// solana-provider-probe.ts --vault-origin (M2d, D1166): the vault's own Solana network check on the two endpoints,
// through the vault's reader (packages/web/src/vault/solana.ts SolanaView, the code that gates signing), with the
// vault's origin. Read-only: no key, nothing signed, nothing sent to the network. What it asks:
//   - the browser's CORS preflight and a POST (getGenesisHash) with `Origin: --vault-origin`, per endpoint;
//   - SolanaView.currentBlockhash on a fresh blockhash from the first endpoint (must be `valid`), then on the other
//     network's genesis hash (a hash no cluster calls current: must be `not_valid`), then SOLANA_VAULT_PROBE_RUNS
//     times in a row on the fresh one as the vault asks (no spacing beyond the vault's own), reporting every 429 and
//     the two endpoints' slot gap each time (on mainnet the view itself refuses a gap over SOLANA_MAX_SLOT_GAP).
// The probe's `--network` (M2c; devnet by default) picks the genesis hash both must prove. On mainnet with one
// endpoint (D1173, the staff demo's one-provider mode) the reader is built as a demo build's vault builds it
// (`demoBuild: true`): the one provider must prove mainnet and vouch alone; the lines say there is no slot gap.
import { SOLANA_GENESIS_HASH_OF, type SolanaCheckNetwork, isSolanaAddress } from '@hana-id/core';
import { SOLANA_MAX_SLOT_GAP, SolanaRpcUnavailable, SolanaView } from '../../packages/web/src/vault/solana.ts';
import { SOLANA_PROVIDER_SPACING_MS } from '@hana-id/core/solana-preview';
import { corsCheck } from './evm-preview-probe.ts';

/**
 * The generic client name on every request this check sends (no account, key, user or machine name goes to a
 * provider). M2c's `scripts/lib/probe-fetch.ts` names the same one (PROBE_USER_AGENT); once it is on `next`, this
 * file uses its probeFetch instead.
 */
export const VAULT_PROBE_USER_AGENT = 'chain-provider-probe';

/** How many checks in a row the probe runs on the fresh blockhash. */
export const SOLANA_VAULT_PROBE_RUNS = 10;

export interface SolanaVaultProbeOptions {
  /** Two endpoints; one only on mainnet (D1173: the reader is then built as a demo build's). */
  rpcs: readonly [string, string] | readonly [string];
  vaultOrigin: string;
  network: SolanaCheckNetwork;
  fetchImpl: typeof fetch;
  signal: () => AbortSignal;
  log: (line: string) => void;
  fail: (line: string) => void;
  /** Each answer the vault's reader got (public chain data only), for --record. */
  onAnswer?: (url: string, request: unknown, answer: string) => void;
  /** The pause after the probe's own calls (CORS, the fresh blockhash) before the vault's (default SOLANA_PROVIDER_SPACING_MS). */
  pauseMs?: number;
  /** Tests only: how many checks in a row; the wait (the pause, and the view's re-ask). */
  runs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Runs the vault's check; reports through `log` and `fail`. */
export async function solanaVaultProbe(options: SolanaVaultProbeOptions): Promise<void> {
  const raw = options.fetchImpl;
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    headers['user-agent'] = VAULT_PROBE_USER_AGENT;
    return raw(input, { ...init, headers });
  }) as typeof fetch;
  const o = { ...options, fetchImpl };
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pause = () => sleep(o.pauseMs ?? SOLANA_PROVIDER_SPACING_MS);
  const other: SolanaCheckNetwork = o.network === 'mainnet' ? 'devnet' : 'mainnet';
  o.log(`the vault's check (${o.network}${o.rpcs.length === 1 ? ', one provider: the staff demo’s mode, D1173' : ''}, from ${o.vaultOrigin}):`);
  for (const url of o.rpcs) {
    const origin = new URL(url).origin;
    try {
      const c = await corsCheck(url, o.vaultOrigin, o.fetchImpl, o.signal(), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash', params: [] }));
      if (c.ok) o.log(`  ${origin}: ${c.line}`);
      else o.fail(`  ${origin}: ${c.line.replace("the window can't call it", "the vault can't call it")}`);
    } catch (e) {
      o.fail(`  ${origin}: CORS check from the vault origin failed (${(e as Error).message})`);
    }
  }

  // Every isBlockhashValid answer's slot, per endpoint, for this check (the vault's reader reads them; the probe
  // only reports them).
  let slots = new Map<string, number>();
  const statuses: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const res = await o.fetchImpl(url, { ...init, headers: { ...(init?.headers as Record<string, string>), origin: o.vaultOrigin } });
    if (res.status === 429) statuses.push(`${new URL(url).origin} 429`);
    const text = await res.clone().text();
    const request = JSON.parse(String(init?.body)) as { method?: string };
    o.onAnswer?.(url, request, text);
    if (request.method === 'isBlockhashValid') {
      try {
        const body = JSON.parse(text) as { result?: { context?: { slot?: unknown } } };
        const slot = isObj(body.result) && isObj(body.result.context) ? body.result.context.slot : undefined;
        if (typeof slot === 'number') slots.set(url, slot);
      } catch {
        // The view reports an answer out of shape.
      }
    }
    return res;
  }) as typeof fetch;
  const single = o.rpcs.length === 1;
  const view = new SolanaView(o.rpcs, fetchFn, undefined, { network: o.network, sleep, ...(single ? { demoBuild: true } : {}) });
  const gap = () => {
    if (single) {
      const a = slots.get(o.rpcs[0]);
      return a === undefined ? 'slot not read' : `slot ${a}; one provider (D1173): no second to compare`;
    }
    const [a, b] = o.rpcs.map((u) => slots.get(u));
    return a === undefined || b === undefined ? 'slots not read' : `slot gap ${Math.abs(a - b)}${Math.abs(a - b) > SOLANA_MAX_SLOT_GAP ? ` (over ${SOLANA_MAX_SLOT_GAP})` : ''}`;
  };
  const check = async (what: string, hash: string, expect: 'valid' | 'not_valid'): Promise<void> => {
    slots = new Map();
    statuses.length = 0;
    try {
      const answer = await view.currentBlockhash(hash);
      const line = `  ${what}: ${answer} (${gap()})`;
      if (answer === expect) o.log(line);
      else o.fail(`${line}, expected ${expect}`);
    } catch (e) {
      if (!(e instanceof SolanaRpcUnavailable)) throw e;
      o.fail(`  ${what}: unavailable (${e.message}${statuses.length > 0 ? `; ${statuses.join(', ')}` : ''}; ${gap()})`);
    }
  };

  let fresh: string;
  // The probe's own calls are spaced from the vault's: a provider limited per second judges the vault's calls alone.
  await pause();
  try {
    const res = await o.fetchImpl(o.rpcs[0], {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: o.vaultOrigin },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] }),
      redirect: 'error',
      signal: o.signal(),
    });
    const body = (await res.json()) as { result?: { value?: { blockhash?: unknown } } };
    const hash = body.result?.value?.blockhash;
    if (!res.ok || !isSolanaAddress(hash)) throw new Error(`HTTP ${res.status}, no blockhash`);
    fresh = hash;
  } catch (e) {
    o.fail(`  ${new URL(o.rpcs[0]).origin}: reading a fresh blockhash failed (${(e as Error).message})`);
    return;
  }
  await pause();
  await check(`a fresh ${o.network} blockhash ${fresh}`, fresh, 'valid');
  await check(`${other}'s genesis hash as the blockhash`, SOLANA_GENESIS_HASH_OF[other], 'not_valid');
  const runs = o.runs ?? SOLANA_VAULT_PROBE_RUNS;
  for (let i = 1; i <= runs; i++) await check(`run ${i} of ${runs}, the fresh blockhash`, fresh, 'valid');
}
