// Two providers must agree (D1104; the twin of evm-preview/agree.ts). Each provider's reading is reduced to a
// SolanaProviderRead on its own; this pure function combines the two:
//
//   - either one unavailable (failed, timed out, rate-limited,   unavailable: one answer alone is never shown
//     out of shape, not devnet)
//   - more than SOLANA_MAX_SLOT_GAP slots apart (either read)     unavailable (stale): one lagging provider can cause it
//   - one says it fails, the other that it succeeds               disagree
//   - both say it fails                                           would fail (the error kept only when both give the same)
//   - both succeed, every watched account the same balance,       the run
//     owner, data and executable flag before, and after (and
//     the run's own starting balances and fee, when given)
//   - both succeed, anything differs                              retry once with minContextSlot at the later slot on
//                                                                 both; still different: disagree
//
// Solana offers no common base block (EVM's preview gives both providers one): only a minimum slot, so two honest
// providers can be a slot apart. For a plain send to quiet accounts that changes nothing; for a busy one it can, and
// then the honest answer is "disagree", never an estimate.
import type { SolanaAccountRead, SolanaAgreement, SolanaFailWhy, SolanaProviderRead } from './types.ts';

/** The furthest apart two providers' slots may be (about 13 seconds of devnet slots). */
export const SOLANA_MAX_SLOT_GAP = 32;

/**
 * The transaction errors that mean the user's own funds (canonical JSON): the fee payer has no account, can't pay the
 * fee, or the System Program's transfer would take it below zero (SystemError::ResultWithNegativeLamports, custom 1,
 * in the one instruction). Anything else (a recipient left below the rent minimum, a blockhash the cluster doesn't
 * know or that expired, ...) is "would fail" without a reason.
 */
export const SOLANA_FUNDS_ERRORS: readonly string[] = Object.freeze(['"AccountNotFound"', '"InsufficientFundsForFee"', '{"InstructionError":[0,{"Custom":1}]}']);

/** Why an error (canonical JSON) means the send would fail. */
export const solanaFailWhy = (err: string): SolanaFailWhy => (SOLANA_FUNDS_ERRORS.includes(err) ? 'funds' : 'other');

/** Whether two readings of one account are the same: both missing, or the same lamports, owner, data and flag. */
export function sameAccount(a: SolanaAccountRead, b: SolanaAccountRead): boolean {
  if (a === null || b === null) return a === b;
  return a.lamports === b.lamports && a.owner === b.owner && a.data === b.data && a.executable === b.executable;
}

/** Whether two optional lists of balances are the same: both absent, or equal position by position. */
const sameBalances = (a: readonly bigint[] | null, b: readonly bigint[] | null): boolean => (a === null || b === null ? a === b : a.length === b.length && a.every((x, i) => x === b[i]));

/** Whether two lists read the same accounts the same, position by position. */
export const sameAccounts = (a: readonly SolanaAccountRead[], b: readonly SolanaAccountRead[]): boolean => a.length === b.length && a.every((x, i) => sameAccount(x, b[i] as SolanaAccountRead));

/**
 * The two providers' readings, combined. `retried`: this is already the one retry (then "differs" is "disagree", never
 * another retry). Pure; never throws.
 */
export function agreeSolanaReads(a: SolanaProviderRead, b: SolanaProviderRead, retried: boolean): SolanaAgreement {
  if (a.kind === 'unavailable') return a;
  if (b.kind === 'unavailable') return b;
  if (Math.abs(a.slot - b.slot) > SOLANA_MAX_SLOT_GAP || Math.abs(a.beforeSlot - b.beforeSlot) > SOLANA_MAX_SLOT_GAP) return { kind: 'unavailable', why: 'stale' };
  const x = a.simulation;
  const y = b.simulation;
  if (x.ok !== y.ok) return { kind: 'disagree' };
  if (!x.ok && !y.ok) return x.err === y.err ? { kind: 'would_fail', why: solanaFailWhy(x.err), err: x.err } : { kind: 'would_fail', why: 'other' };
  if (x.ok && y.ok && sameAccounts(a.before, b.before) && sameAccounts(x.after, y.after) && sameBalances(x.pre, y.pre) && x.fee === y.fee) {
    return { kind: 'run', slot: Math.max(a.slot, b.slot), before: a.before, after: x.after, pre: x.pre, fee: x.fee };
  }
  return retried ? { kind: 'disagree' } : { kind: 'retry', minContextSlot: Math.max(a.slot, b.slot, a.beforeSlot, b.beforeSlot) };
}
