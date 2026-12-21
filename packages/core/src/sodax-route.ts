// The one route check for a Sodax deposit made on Solana or Sui: what the staff demo and the signer both require before
// such a deposit is valued or signed. Kept out of reviewed-programs.ts so that every lookup goes through that module's
// exported live lookup (liveReviewedCalls), the one place an entry is decided live.
import { type ReviewedProgramCall, REVIEWED_PROGRAMS, destinationCovered, liveReviewedCalls } from './reviewed-programs.ts';
import { SODAX_SOLANA, SODAX_SUI, sodaxNetworkNamed } from './sodax-deposit.ts';
import type { ContractChain } from './verified-contracts.ts';

/** A network a Sodax deposit is read and signed on outside EVM and Stellar. */
export type SodaxRouteSource = 'solana' | 'sui';

/** The pinned chain and program the signer signs a deposit for: the network's own, never an entry's. */
function sourceProgram(source: SodaxRouteSource): { readonly chain: ContractChain; readonly program: string } {
  return source === 'solana'
    ? { chain: { kind: 'solana', genesisHash: SODAX_SOLANA.genesisHash }, program: SODAX_SOLANA.assetManager.program }
    : { chain: { kind: 'sui', chainIdentifier: SODAX_SUI.chainIdentifier }, program: SODAX_SUI.assetManager.package };
}

/** The source reading's own live entry (`sodax-{source}-swap` or `sodax-{source}-bridge`), or null. */
function liveSourceEntry(source: SodaxRouteSource, reading: 'bridge' | 'swap'): ReviewedProgramCall | null {
  const { chain, program } = sourceProgram(source);
  return liveReviewedCalls(chain, program).find((entry) => entry.network === source && entry.reading === reading) ?? null;
}

/** Whether the exact source reading's entry is live. There is no entry for a bare deposit. */
export function liveSodaxSource(source: SodaxRouteSource, reading: 'bridge' | 'swap'): boolean {
  return liveSourceEntry(source, reading) !== null;
}

/**
 * Both ends of a route reviewed: the source reading's own entry live, and the network it pays out on (`toChain`, the
 * reading's) covered by the rule the window's reviewed card uses (reviewed-programs.ts destinationCovered): another
 * network, one that takes payouts, whose own entry of the same reading is live too. So a route is signed only when both
 * of its ends have been reviewed, never one the window couldn't show as a reviewed card.
 *
 * The payout switch (REVIEWED_SODAX_SOLANA_PAYOUTS) applies through destinationCovered: a deposit made on Sui that pays
 * out on Solana counts only while Solana takes payouts. A payout on the source's own network is never covered.
 */
export function liveSodaxRoute(source: SodaxRouteSource, reading: 'bridge' | 'swap', toChain: string): boolean {
  const entry = liveSourceEntry(source, reading);
  if (entry === null) return false;
  const to = sodaxNetworkNamed(toChain);
  if (to === undefined) return false;
  // The destination's own entry, through the same live lookup (an unsigned or waiting row never counts).
  const row = REVIEWED_PROGRAMS.find((e) => e.partner === entry.partner && e.network === to.id && e.reading === reading);
  if (row === undefined) return false;
  const live = liveReviewedCalls(row.chain, row.program).filter((e) => e.id === row.id);
  return destinationCovered(entry, to, live);
}

/** The network a swap or bridge reading pays out on (its `toChain`). */
export const sodaxRouteTo = (r: { readonly kind: 'swap'; readonly swap: { readonly toChain: string } } | { readonly kind: 'bridge'; readonly bridge: { readonly toChain: string } }): string =>
  r.kind === 'swap' ? r.swap.toChain : r.bridge.toChain;
