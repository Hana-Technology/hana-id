// The date and wait of a passkey removal, as every line a user reads writes them: the notice mail (apps/email-issuer)
// and Passport Home's ways-to-sign-in list (packages/web home-sign-ins.ts) share this one rule (docs/passkey-spec.md
// "Removing a passkey: the design of its own piece", section 6 "The wait and the dates follow the contract", D1017,
// D1023). The date comes from the removal's own time on chain, the wait from the contract, never a fixed "7 days".
//
//   - the wait, in its largest whole unit: "7 days", "1 day", "2 hours", "10 minutes";
//   - the date: "17 December"; where the wait is under a day, with the time: "17 December, 14:05 UTC" (the day alone
//     would not tell the reader when; the form approved by the Tech Lead, 2026-12-10, D1021).
//
// Always UTC, and a time says so (the Tech Lead, 2026-12-11, D1023): a mail can't know its reader's time zone, and Home
// says the same date as the mail on every device. Pure: no clock, no locale data (the month names are written out, so
// every runtime gives the same text).
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

const isMs = (v: number): boolean => Number.isSafeInteger(v) && v >= 0;
const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * A wait in its largest whole unit: days when it is a whole number of days, else hours when whole hours, else minutes
 * (rounded up, so the text never promises less time than there is; never below "1 minute").
 */
export function removalWaitText(delayMs: number): string {
  if (!isMs(delayMs)) throw new TypeError('A wait is a whole number of milliseconds');
  if (delayMs >= DAY && delayMs % DAY === 0) return unit(delayMs / DAY, 'day');
  if (delayMs >= HOUR && delayMs % HOUR === 0) return unit(delayMs / HOUR, 'hour');
  return unit(Math.max(1, Math.ceil(delayMs / MINUTE)), 'minute');
}

/**
 * The date a removal takes force, for a date line ("on 17 December"). `retireDelayMs` under a day adds the time
 * ("17 December, 14:05 UTC").
 */
export function removalDateText(effectiveAtMs: number, retireDelayMs: number): string {
  if (!isMs(effectiveAtMs) || !isMs(retireDelayMs)) throw new TypeError('A time is a whole number of milliseconds');
  const d = new Date(effectiveAtMs);
  if (Number.isNaN(d.getTime())) throw new TypeError('Not a date');
  const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]!}`;
  if (retireDelayMs >= DAY) return day;
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${day}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}
