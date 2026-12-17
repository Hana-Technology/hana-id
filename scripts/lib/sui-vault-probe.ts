// sui-provider-probe.ts --vault-origin (M2e, D1166's Sui note): the vault's own Sui network check on the two gRPC-web
// endpoints, through the vault's reader (packages/web/src/vault/sui-grpc.ts SuiGrpcView, the code that will gate
// signing on mainnet), with the vault's origin. Read-only: no key, nothing signed, nothing sent to the network. What it
// asks:
//   - the browser's gRPC-web CORS preflight (`content-type, x-grpc-web`) and a POST with `Origin: --vault-origin`, per
//     endpoint, with `grpc-status` and `grpc-message` exposed to the page (a refusal arrives in them);
//   - SuiGrpcView.coinsOn on a real coin of the sender (must be `valid`); the same coin with its digest changed, at
//     its version - 1, and as another address's (each must be `not_valid`), printing what each node said of it; then
//     SUI_VAULT_PROBE_RUNS checks in a row on the real coin as the vault asks (no spacing beyond the view's own
//     re-ask), each with any 429, each node's checkpoint height and their gap.
// The network (`testnet` until the probe takes `--network`, M2c) picks the chain identifier both must prove.
import { type SuiCheckNetwork, type SuiObjectRef } from '@hana-id/core';
import type { SuiBatchObject } from '@hana-id/core/sui-preview';
import { SUI_MAX_CHECKPOINT_GAP } from '@hana-id/core/sui-preview';
import { type SuiGrpcRead, SuiGrpcView } from '../../packages/web/src/vault/sui-grpc.ts';
import { SuiRpcUnavailable } from '../../packages/web/src/vault/sui.ts';
import { VAULT_PROBE_USER_AGENT } from './solana-vault-probe.ts';
import { base58Decode, base58Encode } from './sui-bcs.ts';

/** How many checks in a row the probe runs on the real coin. */
export const SUI_VAULT_PROBE_RUNS = 10;

/** An address nobody uses: the coin checked as its own must be refused. */
export const SUI_VAULT_PROBE_OTHER_OWNER = `0x${'5e'.repeat(32)}`;

export interface SuiVaultProbeOptions {
  grpcs: readonly [string, string];
  vaultOrigin: string;
  network: SuiCheckNetwork;
  /** The sender, and one of its coins (public chain data). */
  owner: string;
  coin: SuiObjectRef;
  fetchImpl: typeof fetch;
  signal: () => AbortSignal;
  log: (line: string) => void;
  fail: (line: string) => void;
  /** The gRPC-web CORS check (sui-provider-probe.ts grpcCorsCheck), handed in. */
  corsCheck: (url: string, origin: string, fetchImpl: typeof fetch, signal: AbortSignal) => Promise<{ ok: boolean; line: string; record: unknown }>;
  /** Each provider's read the vault's reader got (public chain data only), for --record. */
  onRead?: (read: SuiGrpcRead) => void;
  /** Tests only: how many checks in a row; the view's re-ask wait. */
  runs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const said = (o: SuiBatchObject | undefined): string => (o === undefined ? 'nothing' : o.there ? `there at v${o.version}` : `status ${o.code}`);

/** Runs the vault's check; reports through `log` and `fail`. */
export async function suiVaultProbe(o: SuiVaultProbeOptions): Promise<void> {
  // Every request carries the generic client name only (no account, key, user or machine name).
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    headers['user-agent'] = VAULT_PROBE_USER_AGENT;
    return o.fetchImpl(input, { ...init, headers });
  }) as typeof fetch;
  o.log(`the vault's check (${o.network}, from ${o.vaultOrigin}):`);
  for (const url of o.grpcs) {
    const origin = new URL(url).origin;
    try {
      const c = await o.corsCheck(url, o.vaultOrigin, fetchImpl, o.signal());
      if (c.ok) o.log(`  ${origin}: ${c.line}`);
      else o.fail(`  ${origin}: ${c.line.replace("the window can't call it", "the vault can't call it")}`);
    } catch (e) {
      o.fail(`  ${origin}: CORS check from the vault origin failed (${(e as Error).message})`);
    }
  }

  // What each node said in this check (the vault's reader decides; the probe only reports), and any 429.
  let reads: SuiGrpcRead[] = [];
  const statuses: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await fetchImpl(input, { ...init, headers: { ...(init?.headers as Record<string, string>), origin: o.vaultOrigin } });
    if (res.status === 429) statuses.push(`${new URL(String(input)).origin} 429`);
    return res;
  }) as typeof fetch;
  const view = new SuiGrpcView(o.grpcs, fetchFn, undefined, {
    network: o.network,
    ...(o.sleep ? { sleep: o.sleep } : {}),
    onRead: (r) => {
      reads.push(r);
      o.onRead?.(r);
    },
  });
  const nodes = () => {
    const last = new Map(reads.map((r) => [r.provider, r]));
    const parts = [...last.values()].map((r) => `${r.provider} checkpoint ${r.checkpoint}, the coin ${said(r.objects[0])}`);
    const [a, b] = [...last.values()];
    if (a && b) {
      const gap = a.checkpoint > b.checkpoint ? a.checkpoint - b.checkpoint : b.checkpoint - a.checkpoint;
      parts.push(`checkpoint gap ${gap}${gap > SUI_MAX_CHECKPOINT_GAP ? ` (over ${SUI_MAX_CHECKPOINT_GAP})` : ''}`);
    }
    return parts.length > 0 ? parts.join('; ') : 'nothing read';
  };
  const check = async (what: string, coin: SuiObjectRef, owner: string, expect: 'valid' | 'not_valid'): Promise<void> => {
    reads = [];
    statuses.length = 0;
    const started = Date.now();
    try {
      const answer = await view.coinsOn([coin], owner);
      const line = `  ${what}: ${answer} (${nodes()}; ${Date.now() - started} ms)`;
      if (answer === expect) o.log(line);
      else o.fail(`${line}, expected ${expect}`);
    } catch (e) {
      if (!(e instanceof SuiRpcUnavailable)) throw e;
      o.fail(`  ${what}: unavailable (${e.message}${statuses.length > 0 ? `; ${statuses.join(', ')}` : ''}; ${nodes()}; ${Date.now() - started} ms)`);
    }
  };

  const digest = base58Decode(o.coin.digest);
  digest[0] = (digest[0] as number) ^ 0xff;
  await check(`the coin ${o.coin.objectId} v${o.coin.version} of ${o.owner}`, o.coin, o.owner, 'valid');
  await check('the same coin with its digest changed', { ...o.coin, digest: base58Encode(digest) }, o.owner, 'not_valid');
  if (o.coin.version > 0n) await check('the same coin at its version - 1', { ...o.coin, version: o.coin.version - 1n }, o.owner, 'not_valid');
  await check('the same coin as another address’s', o.coin, SUI_VAULT_PROBE_OTHER_OWNER, 'not_valid');
  const runs = o.runs ?? SUI_VAULT_PROBE_RUNS;
  for (let i = 1; i <= runs; i++) await check(`run ${i} of ${runs}, the coin`, o.coin, o.owner, 'valid');
}
