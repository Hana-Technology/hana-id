import { liveSodaxRoute, liveSodaxSource, sodaxRouteTo } from '../sodax-route.ts';

/** Whether the exact source reading's entry is live. There is no entry for a bare deposit. */
export function liveSolanaDeposit(reading: 'bridge' | 'swap'): boolean {
  return liveSodaxSource('solana', reading);
}

/**
 * What both the demo and the signer require before a Sodax deposit from Solana is valued or signed: both ends of the
 * route reviewed (sodax-route.ts liveSodaxRoute), the same rule as Sui's. For a deposit made on Solana the payout
 * switch never changes the answer, since a payout on the source's own network is never covered.
 */
export function liveSolanaRoute(reading: 'bridge' | 'swap', toChain: string): boolean {
  return liveSodaxRoute('solana', reading, toChain);
}

/** The network a Solana swap or bridge reading pays out on (its `toChain`). */
export const solanaRouteTo = sodaxRouteTo;
