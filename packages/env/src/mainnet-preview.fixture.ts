// Test fixture (not shipped code): the two states sandbox-dev's `evm.mainnet.preview` block may be in, each with exactly
// the reviewed providers: Base alone (Sonic off: before its switch-on, or after it is rolled back) and Base with Sonic
// (chain 146, Sonic's one switch). The real manifest must be in one of them, so turning Sonic off is a change to the
// manifest alone; a test about either state builds it here, never from the real manifest's current one.
import type { Manifest } from './schema.ts';

export const BASE_MAINNET_PAIR = { rpc: 'https://mainnet.base.org', rpcFallback: 'https://base-rpc.publicnode.com' } as const;
export const SONIC_MAINNET_PAIR = { rpc: 'https://rpc.soniclabs.com', rpcFallback: 'https://sonic-rpc.publicnode.com' } as const;
/** The four origins, whatever the state: no other manifest may name one. */
export const MAINNET_PREVIEW_ORIGINS: readonly string[] = [BASE_MAINNET_PAIR.rpc, BASE_MAINNET_PAIR.rpcFallback, SONIC_MAINNET_PAIR.rpc, SONIC_MAINNET_PAIR.rpcFallback];

export interface MainnetPreviewState {
  name: string;
  sonic: boolean;
  /** The block's chain ids, as numbers, ascending. */
  ids: readonly number[];
  chains: Readonly<Record<string, { rpc: string; rpcFallback: string }>>;
  origins: readonly string[];
}
export const SONIC_OFF: MainnetPreviewState = { name: 'Base alone', sonic: false, ids: [8453], chains: { '8453': BASE_MAINNET_PAIR }, origins: MAINNET_PREVIEW_ORIGINS.slice(0, 2) };
export const SONIC_ON: MainnetPreviewState = { name: 'Base and Sonic', sonic: true, ids: [146, 8453], chains: { '146': SONIC_MAINNET_PAIR, '8453': BASE_MAINNET_PAIR }, origins: MAINNET_PREVIEW_ORIGINS };
export const MAINNET_PREVIEW_STATES: readonly MainnetPreviewState[] = [SONIC_OFF, SONIC_ON];

/** `m` with its `evm.mainnet` block in that state, everything else as it is. */
export function inMainnetPreviewState<M extends { evm?: unknown }>(m: M, s: MainnetPreviewState): M {
  return { ...m, evm: { ...((m.evm as object | undefined) ?? {}), mainnet: { preview: { chains: structuredClone(s.chains) } } } };
}

/** The state `m`'s block is in, exactly: the same chains and the same URLs, nothing more in `evm.mainnet`. Throws otherwise. */
export function mainnetPreviewStateOf(m: Pick<Manifest, 'evm'>): MainnetPreviewState {
  const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const got = canonical(m.evm?.mainnet);
  const s = MAINNET_PREVIEW_STATES.find((x) => canonical({ preview: { chains: x.chains } }) === got);
  if (!s) throw new Error(`evm.mainnet is in neither reviewed state (Base alone, or Base and Sonic): ${got ?? 'absent'}`);
  return s;
}
