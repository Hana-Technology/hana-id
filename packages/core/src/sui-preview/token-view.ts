// What the Sui token send's check lets Approve do (Sui phase 3b: "no check, no token send", as Solana's). Pure.
//
//   result                                        Approve
//   running (no result yet)                       off
//   exact                                         on
//   would fail (both say so)                      on, as for a plain send (the amber "would fail" line)
//   not exact                                     off
//   the recipient is an object                    off
//   didn't agree, or couldn't check               off, with "Check again"
import type { SuiTokenCheck } from './types.ts';

/** Whether Approve stays off for this result (null: no result yet, the check is running). */
export const suiTokenCheckHolds = (check: SuiTokenCheck | null): boolean => check === null || (check.kind !== 'exact' && check.kind !== 'would_fail');

/**
 * Whether two results say the same to the user (Approve's re-check: the press goes through only then). Every fact the
 * window shows of a Sui token send comes from the signed bytes, so a result says only its kind (the providers' error
 * words are never shown).
 */
export const sameSuiTokenCheck = (a: SuiTokenCheck, b: SuiTokenCheck): boolean => a.kind === b.kind;
