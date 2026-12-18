import { liveReviewedCalls } from '../reviewed-programs.ts';
import { SODAX_SUI } from '../sodax-deposit.ts';

/** Both the demo and the signer require the exact source reading. There is no entry for a bare deposit. */
export function liveSuiDeposit(reading: 'bridge' | 'swap'): boolean {
  const chain = { kind: 'sui', chainIdentifier: SODAX_SUI.chainIdentifier } as const;
  return liveReviewedCalls(chain, SODAX_SUI.assetManager.package).some((entry) => entry.network === 'sui' && entry.reading === reading);
}
