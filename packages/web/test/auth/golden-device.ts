// The device the approval page's golden files were written on (reject-first-golden.json, consent-fold-golden.json,
// queue-line-golden.json): eight hours ahead of UTC, in Australian English. Their times are local ("01:46 (your time;
// unix 1900000000)") and a consent's end is in the device's own words ("15 Jan 2027, 5:00 pm"), so a golden test draws
// the page in that zone and that language too, whatever the machine's own (in UTC and en-US they read 17:46 and
// "Jan 15, 2027, 9:00 AM", and every golden window would differ).
import { afterAll, beforeAll, vi } from 'vitest';

/** The golden device's zone and language for the tests of the `describe` this is called in (its own hooks). */
export function onGoldenDevice(): void {
  let zone: string | undefined;
  beforeAll(() => {
    zone = process.env.TZ;
    process.env.TZ = 'Asia/Kuala_Lumpur';
    const toLocaleString = Date.prototype.toLocaleString;
    vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      return toLocaleString.call(this, locales ?? 'en-AU', options);
    });
  });
  afterAll(() => {
    vi.mocked(Date.prototype.toLocaleString).mockRestore();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
}
