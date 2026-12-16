// What the Sui test run lets the window show, as data (D1112 point 8: silent unless something is wrong). The card
// above already says exactly what moves (a plain SUI send, read from the bytes), so the run is a net under it:
//
//   - the run is exactly the card: the sender's SUI changes by exactly −amount −fee (the fee being the run's own gas,
//     computation + storage − rebate, at most the "Max fee" shown), the recipient's by exactly +amount, no other coin
//     or address changes balance, and every object of the sender's that changes is one of its gas coins, kept or
//     merged away (deleted): nothing at all;
//   - anything else: the red "more leaving" line, with the run's SUI row for the sender (what left, the fee apart);
//   - both providers say it would fail: the amber "would fail" line (the funds wording when both gave the same funds
//     error);
//   - the two disagree: the amber "didn't agree" line, no estimate;
//   - unavailable (a provider down, slow, rate-limited, out of shape, or not testnet): nothing. Approve is never held.
//
// Every line is a code the window already words (render-preview.ts PREVIEW_TEXT): no new string.
import { NO_PREVIEW, type PartialEstimatedMovement, type PreviewView } from '../evm-preview/view.ts';
import type { SuiPlainSend } from '../sui/codec.ts';
import { ID_DELETED, OUTPUT_DOES_NOT_EXIST, OWNER_ADDRESS, suiCoinTypeIsSui } from './messages.ts';
import type { SuiTestRun } from './types.ts';

/** SUI's decimals. */
const SUI_DECIMALS = 9;

const line = (level: 'warning', code: 'would_fail' | 'would_fail_funds' | 'disagree'): PreviewView => ({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level, code }] });

type Run = Extract<SuiTestRun, { kind: 'run' }>;

/** The run's fee: what the sender pays for gas (computation + storage − the storage rebate), in MIST. */
export const suiRunFee = (run: Run): bigint => run.gas.computation + run.gas.storage - run.gas.rebate;

/** The sender's SUI change in the run (0 when it has none listed). */
const senderSui = (send: SuiPlainSend, run: Run): bigint => run.balanceChanges.filter((c) => c.address === send.from && suiCoinTypeIsSui(c.coinType)).reduce((n, c) => n + c.amount, 0n);

/** Whether the run is anything but exactly what the card says (the file's head). */
export function notAsShown(send: SuiPlainSend, run: Run): boolean {
  const fee = suiRunFee(run);
  if (fee > send.gasBudget) return true;
  // Exactly two balance changes: the sender's SUI and the recipient's SUI, each once, by exactly the card's amounts.
  if (run.balanceChanges.length !== 2) return true;
  const out = run.balanceChanges.find((c) => c.address === send.from);
  const inn = run.balanceChanges.find((c) => c.address === send.to);
  if (!out || !inn || !suiCoinTypeIsSui(out.coinType) || !suiCoinTypeIsSui(inn.coinType)) return true;
  if (out.amount !== -(send.mist + fee) || inn.amount !== send.mist) return true;
  // The sender's objects: only its gas coins may change, and only by staying the sender's or being merged away.
  const gas = new Set(send.gasCoins.map((c) => c.objectId));
  for (const o of run.changed) {
    if (o.inputOwner?.kind !== OWNER_ADDRESS || o.inputOwner.address !== send.from) continue;
    if (!gas.has(o.objectId)) return true;
    const kept = o.outputOwner?.kind === OWNER_ADDRESS && o.outputOwner.address === send.from;
    const merged = o.outputState === OUTPUT_DOES_NOT_EXIST && o.idOperation === ID_DELETED;
    if (!kept && !merged) return true;
  }
  return false;
}

/** The view of a test run for this send. */
export function suiTestRunView(send: SuiPlainSend, run: SuiTestRun): PreviewView {
  switch (run.kind) {
    case 'would_fail':
      return line('warning', run.why === 'funds' ? 'would_fail_funds' : 'would_fail');
    case 'disagree':
      return line('warning', 'disagree');
    case 'run': {
      if (!notAsShown(send, run)) return NO_PREVIEW;
      // What left the sender in SUI, the fee apart. Marked incomplete: the run's row is never "all that changes".
      const change = senderSui(send, run) + suiRunFee(run);
      const rows: PartialEstimatedMovement[] =
        change === 0n ? [] : [{ basis: 'estimate', complete: false, direction: change < 0n ? 'out' : 'in', chain: 'sui', token: { kind: 'native', symbol: 'SUI', decimals: SUI_DECIMALS }, units: change < 0n ? -change : change }];
      return { basis: 'estimate', complete: false, rows, permissions: [], lines: [{ level: 'danger', code: 'more_leaving' }] };
    }
    default:
      return NO_PREVIEW;
  }
}
