// What the token-send check lets Approve do (Solana phase 3b, D1113: "no check, no token send"). Pure.
//
//   result                                        Approve
//   running (no result yet)                       off
//   exact                                         on
//   exact, on mainnet, a setup fee above the
//   demo's count (solanaTokenSetupOverMax)        off (the window's rule, with the red "more leaving" line)
//   would fail (both say so)                      on, as for a plain send (the amber "would fail" line)
//   not exact (point 7)                           off
//   the recipient is a mint or token account      off
//   didn't agree, or couldn't check (point 5)     off, with "Check again"
import { SOLANA_TOKEN_SETUP_MAX_LAMPORTS } from '../solana/token.ts';
import type { SolanaTokenCheck } from './types.ts';

/** Whether Approve stays off for this result (null: no result yet, the check is running). */
export const solanaTokenCheckHolds = (check: SolanaTokenCheck | null): boolean => check === null || (check.kind !== 'exact' && check.kind !== 'would_fail');

/**
 * Whether the providers agree the send opens the recipient's account for more than the mainnet demo counts for it
 * (SOLANA_TOKEN_SETUP_MAX_LAMPORTS: the demo values every Solana token send with that much, never the real fee, which
 * is not in the signed bytes). The window holds Approve on a mainnet token send then: the value the banner shows, and
 * the cap the vault applied, would be short. Strict, never short: at today's rent the real fee is well under it.
 */
export const solanaTokenSetupOverMax = (check: SolanaTokenCheck | null): boolean => check !== null && check.kind === 'exact' && check.setupFee > SOLANA_TOKEN_SETUP_MAX_LAMPORTS;

/**
 * Whether two results say the same to the user (Approve's re-check: the press goes through only then): the same kind,
 * and for an exact send the same setup fee, the same "new account" and the same recipient kind; for one that would
 * fail, the same recipient kind (the provider's error words are never shown in view).
 */
export function sameTokenCheck(a: SolanaTokenCheck, b: SolanaTokenCheck): boolean {
  if (a.kind === 'exact' && b.kind === 'exact') return a.setupFee === b.setupFee && a.opened === b.opened && a.recipient === b.recipient;
  if (a.kind === 'would_fail' && b.kind === 'would_fail') return a.recipient === b.recipient;
  if (a.kind === 'not_exact' && b.kind === 'not_exact') return a.recipient === b.recipient;
  return a.kind === b.kind && a.kind !== 'exact' && a.kind !== 'would_fail' && a.kind !== 'not_exact';
}
