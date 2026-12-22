import { liveSodaxRoute, liveSodaxSource } from '../sodax-route.ts';

/**
 * Whether the exact source reading's entry is live (there is no entry for a bare deposit). On its own it decides only
 * whether a whole-coin deposit is worth reading; valuing and signing need both ends (liveSuiRoute).
 */
export function liveSuiDeposit(reading: 'bridge' | 'swap'): boolean {
  return liveSodaxSource('sui', reading);
}

/**
 * What both the demo and the signer require before a Sodax deposit from Sui is valued or signed: both ends of the
 * route reviewed (sodax-route.ts liveSodaxRoute), the same rule as Solana's. A Sui deposit that pays out on Solana
 * counts only while Solana takes payouts (REVIEWED_SODAX_SOLANA_PAYOUTS).
 */
export function liveSuiRoute(reading: 'bridge' | 'swap', toChain: string): boolean {
  return liveSodaxRoute('sui', reading, toChain);
}
