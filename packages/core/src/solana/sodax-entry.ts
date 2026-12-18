import { liveReviewedCalls } from '../reviewed-programs.ts';
import { SODAX_SOLANA } from '../sodax-deposit.ts';

/** Both the demo and the signer require the exact source reading's live entry. There is no entry for a bare deposit. */
export function liveSolanaDeposit(reading: 'bridge' | 'swap'): boolean {
  const chain = { kind: 'solana', genesisHash: SODAX_SOLANA.genesisHash } as const;
  return liveReviewedCalls(chain, SODAX_SOLANA.assetManager.program).some((entry) => entry.network === 'solana' && entry.reading === reading);
}
