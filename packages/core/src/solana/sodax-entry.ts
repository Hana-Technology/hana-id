import { type ReviewedProgramCall, REVIEWED_PROGRAMS, destinationCovered, liveReviewedCalls } from '../reviewed-programs.ts';
import { SODAX_SOLANA, sodaxNetworkNamed } from '../sodax-deposit.ts';

/** The source reading's own live entry (`sodax-solana-swap` or `sodax-solana-bridge`), or null. */
function liveSourceEntry(reading: 'bridge' | 'swap'): ReviewedProgramCall | null {
  const chain = { kind: 'solana', genesisHash: SODAX_SOLANA.genesisHash } as const;
  return liveReviewedCalls(chain, SODAX_SOLANA.assetManager.program).find((entry) => entry.network === 'solana' && entry.reading === reading) ?? null;
}

/** Whether the exact source reading's entry is live. There is no entry for a bare deposit. */
export function liveSolanaDeposit(reading: 'bridge' | 'swap'): boolean {
  return liveSourceEntry(reading) !== null;
}

/**
 * What both the demo and the signer require before a Sodax deposit from Solana is valued or signed: the source
 * reading's own entry live, and the network it pays out on (`toChain`, the reading's) covered by the rule the window's
 * reviewed card uses (reviewed-programs.ts destinationCovered): another network, one that takes payouts, whose own
 * entry of the same reading is live too. So a route is signed only when both of its ends have been reviewed, never one
 * the window couldn't show as a reviewed card.
 *
 * Of the two readings (the source entry alone, or both ends) this is the stricter, the one the Tech Lead chose for
 * Solana; Sui's deposits still need only the source entry (sui/sodax.ts liveSuiDeposit). The payout switch (REVIEWED_SODAX_SOLANA_PAYOUTS) applies through
 * destinationCovered; for a deposit made on Solana it never changes the answer, since a payout on the source's own
 * network is never covered.
 */
export function liveSolanaRoute(reading: 'bridge' | 'swap', toChain: string): boolean {
  const source = liveSourceEntry(reading);
  if (source === null) return false;
  const to = sodaxNetworkNamed(toChain);
  if (to === undefined) return false;
  // The destination's own entry, through the same live lookup (an unsigned or waiting row never counts).
  const row = REVIEWED_PROGRAMS.find((e) => e.partner === source.partner && e.network === to.id && e.reading === reading);
  if (row === undefined) return false;
  const live = liveReviewedCalls(row.chain, row.program).filter((e) => e.id === row.id);
  return destinationCovered(source, to, live);
}

/** The network a Solana swap or bridge reading pays out on (its `toChain`). */
export const solanaRouteTo = (r: { readonly kind: 'swap'; readonly swap: { readonly toChain: string } } | { readonly kind: 'bridge'; readonly bridge: { readonly toChain: string } }): string =>
  r.kind === 'swap' ? r.swap.toChain : r.bridge.toChain;
