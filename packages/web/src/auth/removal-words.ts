// The words of a passkey's waiting removal that more than one screen of the sign-in window shows: the passkey holder's
// own (passkey-page.ts, piece 6-5) and a backup's, at its next Google or email sign-in (email-page.ts, piece 6-5b).
// Every line was chosen by the Tech Lead (D1017, as changed by D1027; the removal flow's set A to P, docs/passkey-spec.md
// section 6 "The removal flow's words"; W11). Kept apart so each page draws them without the other's code.
import { BRAND } from '@hana-id/brand';
import { removalDateText } from '@hana-id/core/removal-text';

export const REMOVAL_TEXT = Object.freeze({
  /** D1017 line 6 as changed by D1027; the date follows. */
  waitingStart: 'Another sign-in asked to remove the passkey. It stops working on ',
  waitingEnd: '.',
  /** F: the sign-in on this screen asked (the date follows). */
  askedSelfStart: 'You asked to remove this passkey. It stops working on ',
  /** D1017 line 4. */
  keep: 'Keep this passkey',
  /** W11. */
  continue: 'Continue',
  /** C: while a stop is sent (with D881's "This takes a few seconds…"). */
  stopping: 'Stopping the removal',
  /** E, then D881's devices line. */
  stoppedTitle: 'Removal stopped',
  stillWorks: 'The passkey still works.',
  /** G: a stop that failed, and the line it always adds while the removal waits (the date follows). */
  notStoppedTitle: 'Removal not stopped',
  stillStopsStart: 'The passkey still stops working on ',
  /** H (D881's words). */
  notYou: 'We couldn’t check it was you.',
  /** J. */
  nothingToStop: 'Nothing to stop. The passkey still works.',
  /** L (the date follows; no full stop, as chosen). */
  tooLateStart: 'Too late. Passkey removed on ',
  /** N (D881's words). */
  busy: `${BRAND.company} couldn’t do this just now.`,
  /** O: its title and line for a stop. */
  unknownTitle: 'We couldn’t check the removal',
  unknownStopped: 'Something went wrong, so we can’t tell whether the removal stopped. Sign in again to check.',
  /** D881's button on a change's result. */
  close: 'Close',
});

/** The removal's date as every line writes it (UTC; the time too when its wait is under a day, D1023). */
export function removalDate(effectiveAtMs: number, waitMs: number | undefined): string {
  try {
    return removalDateText(effectiveAtMs, waitMs ?? 0);
  } catch {
    return new Date(effectiveAtMs).toISOString().slice(0, 10);
  }
}
