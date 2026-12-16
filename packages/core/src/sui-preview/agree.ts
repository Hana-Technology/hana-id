// Two providers must agree (D1112 point 6; the twin of the Solana test run's agreeSolanaReads, as the Sui phase 2 plan's 2.3 sets it
// out). Each provider's reading is reduced to a SuiProviderRead on its own; this pure function combines the two:
//
//   - either one unavailable (failed, timed out, rate-limited,    unavailable: one answer alone is never shown
//     out of shape, not testnet)
//   - their checkpoints more than SUI_MAX_CHECKPOINT_GAP apart     unavailable (stale): one lagging provider can cause it
//   - one says it fails, the other that it succeeds                retry once (a second later); then disagree
//   - both say it fails                                            would fail (for want of funds only when both name
//                                                                  the same funds error)
//   - both succeed: the same epoch, gas used, balance changes      the run
//     and changed objects (and the same digest, when both give it)
//   - both succeed, anything differs                               retry once; then disagree
//
// Easier than Solana in one way: a Sui transaction names every object it spends by exact version and digest, so two
// honest providers given the same bytes compute the same result or one says a version is stale (it lags, and hasn't
// seen the user's last transaction). The one retry covers that honest difference.
import type { SuiBalanceChange, SuiChangedObject } from './messages.ts';
import type { SuiAgreement, SuiFailWhy, SuiProviderRead } from './types.ts';

/** The furthest apart the two providers' latest checkpoints may be (about 15 s: testnet makes about 4 a second). */
export const SUI_MAX_CHECKPOINT_GAP = 60n;

/**
 * The execution error kinds (ExecutionError.ExecutionErrorKind) that mean the user's own funds: a coin's balance too
 * small for the split (INSUFFICIENT_COIN_BALANCE, 8) or the address balance too small for what it reserves
 * (INSUFFICIENT_FUNDS_FOR_WITHDRAW, 41). Anything else, and a transaction the node refuses before running it
 * ("rejected": a coin version already spent, a gas coin too small for the budget), is "would fail" without a reason.
 */
export const SUI_FUNDS_ERROR_KINDS: readonly number[] = Object.freeze([8, 41]);

/** Why an error (SuiSimulation `err`) means the send would fail. */
export function suiFailWhy(err: string): SuiFailWhy {
  const m = /^effects:([0-9]+):/u.exec(err);
  return m !== null && SUI_FUNDS_ERROR_KINDS.includes(Number(m[1])) ? 'funds' : 'other';
}

const text = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? `${x}n` : x));

/** A list of changes as one comparable text: each entry canonical, the list sorted (order carries no meaning). */
export const canonicalList = (xs: readonly (SuiBalanceChange | SuiChangedObject)[]): string => text(xs.map(text).sort());

/**
 * The two providers' readings, combined. `retried`: this is already the one retry (then "differs" is "disagree", never
 * another retry). Pure; never throws.
 */
export function agreeSuiRuns(a: SuiProviderRead, b: SuiProviderRead, retried: boolean): SuiAgreement {
  if (a.kind === 'unavailable') return a;
  if (b.kind === 'unavailable') return b;
  const gap = a.checkpoint > b.checkpoint ? a.checkpoint - b.checkpoint : b.checkpoint - a.checkpoint;
  if (gap > SUI_MAX_CHECKPOINT_GAP) return { kind: 'unavailable', why: 'stale' };
  const x = a.simulation;
  const y = b.simulation;
  const again: SuiAgreement = retried ? { kind: 'disagree' } : { kind: 'retry' };
  if (x.ok !== y.ok) return again;
  if (!x.ok && !y.ok) return x.err === y.err ? { kind: 'would_fail', why: suiFailWhy(x.err), err: x.err } : { kind: 'would_fail', why: 'other' };
  if (
    x.ok &&
    y.ok &&
    x.epoch === y.epoch &&
    (x.digest === null || y.digest === null || x.digest === y.digest) &&
    text(x.gas) === text(y.gas) &&
    canonicalList(x.balanceChanges) === canonicalList(y.balanceChanges) &&
    canonicalList(x.changed) === canonicalList(y.changed)
  ) {
    return { kind: 'run', epoch: x.epoch, gas: x.gas, balanceChanges: x.balanceChanges, changed: x.changed };
  }
  return again;
}
