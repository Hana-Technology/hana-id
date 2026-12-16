// What the token-send check lets Approve do (Solana phase 3b, D1113: "no check, no token send"). Pure.
//
//   result                                        Approve
//   running (no result yet)                       off
//   exact                                         on
//   would fail (both say so)                      on, as for a plain send (the amber "would fail" line)
//   not exact (point 7)                           off
//   the recipient is a mint or token account      off
//   didn't agree, or couldn't check (point 5)     off, with "Check again"
import type { SolanaTokenCheck } from './types.ts';

/** Whether Approve stays off for this result (null: no result yet, the check is running). */
export const solanaTokenCheckHolds = (check: SolanaTokenCheck | null): boolean => check === null || (check.kind !== 'exact' && check.kind !== 'would_fail');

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
