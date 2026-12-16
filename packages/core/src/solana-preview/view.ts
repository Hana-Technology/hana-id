// What the Solana test run lets the window show, as data (D1104 point 7: silent unless something is wrong). The card
// above already says exactly what moves (a plain SOL send, read from the bytes), so the run is a net under it:
//
//   - the run is exactly the card (the user's balance changes by exactly −amount −fee, the recipient's by exactly
//     +amount, and both stay plain System accounts): nothing at all;
//   - anything else (any other change to either balance, or an owner, data or executable flag that changes): the red
//     "more leaving" line, with the run's row for the user (what left, the fee apart);
//   - both providers say it would fail: the amber "would fail" line (the funds wording when both gave the same funds
//     error);
//   - the two disagree: the amber "didn't agree" line, no estimate;
//   - unavailable (a provider down, slow, rate-limited, out of shape, or not devnet): nothing. Approve is never held.
//
// Every line is a code the window already words (render-preview.ts PREVIEW_TEXT): no new string.
import { NO_PREVIEW, type PartialEstimatedMovement, type PreviewView } from '../evm-preview/view.ts';
import { SOLANA_SYSTEM_PROGRAM, type SolanaPlainTransfer } from '../solana/codec.ts';
import type { SolanaAccountRead, SolanaTestRun } from './types.ts';

/** SOL's decimals. */
const SOL_DECIMALS = 9;

/** An account's state, a missing one read as an empty System account with nothing in it. */
const norm = (a: SolanaAccountRead) => a ?? { lamports: 0n, owner: SOLANA_SYSTEM_PROGRAM, data: '', executable: false };

const line = (level: 'danger' | 'warning', code: 'more_leaving' | 'would_fail' | 'would_fail_funds' | 'disagree'): PreviewView => ({
  basis: 'estimate',
  complete: false,
  rows: [],
  permissions: [],
  lines: [{ level, code }],
});

/**
 * The balance account `i` the run started from: the simulation's own (`pre`, the state at its slot) when the providers
 * gave it, else the account read just before. The user is the first account of the message and the first watched one,
 * the recipient the second.
 */
const startOf = (run: Extract<SolanaTestRun, { kind: 'run' }>, i: 0 | 1): bigint => run.pre?.[i] ?? norm(run.before[i] ?? null).lamports;

/**
 * Whether the run is anything but exactly what the card says: the user's balance changes by exactly −amount −fee and
 * the recipient's by exactly +amount, and neither account's owner, data or executable flag changes (a missing account
 * read as an empty System account). Any other change, in either direction, is not what the user was shown.
 */
export function notAsShown(transfer: SolanaPlainTransfer, run: Extract<SolanaTestRun, { kind: 'run' }>): boolean {
  const changed = (i: 0 | 1, by: bigint): boolean => {
    const before = norm(run.before[i] ?? null);
    const after = norm(run.after[i] ?? null);
    return after.lamports - startOf(run, i) !== by || before.owner !== after.owner || before.data !== after.data || before.executable !== after.executable;
  };
  return changed(0, -(transfer.lamports + transfer.feeLamports)) || changed(1, transfer.lamports);
}

/** The view of a test run for this send. */
export function solanaTestRunView(transfer: SolanaPlainTransfer, run: SolanaTestRun): PreviewView {
  switch (run.kind) {
    case 'would_fail':
      return line('warning', run.why === 'funds' ? 'would_fail_funds' : 'would_fail');
    case 'disagree':
      return line('warning', 'disagree');
    case 'run': {
      if (!notAsShown(transfer, run)) return NO_PREVIEW;
      const change = norm(run.after[0] ?? null).lamports - startOf(run, 0) + transfer.feeLamports;
      // Marked incomplete: the run reads only the two watched accounts, so its row is never "all that changes".
      const rows: PartialEstimatedMovement[] =
        change === 0n ? [] : [{ basis: 'estimate', complete: false, direction: change < 0n ? 'out' : 'in', chain: 'solana', token: { kind: 'native', symbol: 'SOL', decimals: SOL_DECIMALS }, units: change < 0n ? -change : change }];
      return { basis: 'estimate', complete: false, rows, permissions: [], lines: [{ level: 'danger', code: 'more_leaving' }] };
    }
    default:
      return NO_PREVIEW;
  }
}
