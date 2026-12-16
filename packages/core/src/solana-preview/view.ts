// What the Solana test run lets the window show, as data (D1104 point 7: silent unless something is wrong). The card
// above already says exactly what moves (a plain SOL send, read from the bytes), so the run is a net under it:
//
//   - the run matches the card (the user's balance falls by at most the amount and the fee, and the account stays a
//     plain System account): nothing at all;
//   - the run shows more leaving (the user's balance falls by more than the amount and the fee, or the account's owner,
//     data or executable flag changes): the red "more leaving" line, with the run's row (what left, the fee apart);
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
 * The user's balance the run started from: the simulation's own (`pre`, the state at its slot) when the providers gave
 * it, else the accounts read just before. The user is the first account of the message and the first watched one.
 */
const startOf = (run: Extract<SolanaTestRun, { kind: 'run' }>): bigint => run.pre?.[0] ?? norm(run.before[0] ?? null).lamports;

/** Whether the run shows more leaving the user's account than the card says. */
export function moreLeaving(transfer: SolanaPlainTransfer, run: Extract<SolanaTestRun, { kind: 'run' }>): boolean {
  const before = norm(run.before[0] ?? null);
  const after = norm(run.after[0] ?? null);
  if (startOf(run) - after.lamports > transfer.lamports + transfer.feeLamports) return true;
  return before.owner !== after.owner || before.data !== after.data || before.executable !== after.executable;
}

/** The view of a test run for this send. */
export function solanaTestRunView(transfer: SolanaPlainTransfer, run: SolanaTestRun): PreviewView {
  switch (run.kind) {
    case 'would_fail':
      return line('warning', run.why === 'funds' ? 'would_fail_funds' : 'would_fail');
    case 'disagree':
      return line('warning', 'disagree');
    case 'run': {
      if (!moreLeaving(transfer, run)) return NO_PREVIEW;
      const change = norm(run.after[0] ?? null).lamports - startOf(run) + transfer.feeLamports;
      // Marked incomplete: the run reads only the two watched accounts, so its row is never "all that changes".
      const rows: PartialEstimatedMovement[] =
        change === 0n ? [] : [{ basis: 'estimate', complete: false, direction: change < 0n ? 'out' : 'in', chain: 'solana', token: { kind: 'native', symbol: 'SOL', decimals: SOL_DECIMALS }, units: change < 0n ? -change : change }];
      return { basis: 'estimate', complete: false, rows, permissions: [], lines: [{ level: 'danger', code: 'more_leaving' }] };
    }
    default:
      return NO_PREVIEW;
  }
}
