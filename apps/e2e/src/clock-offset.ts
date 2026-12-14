// The suite's clock, apart from the real one: an offset in ms that the stack (src/server/stack-clock.ts), the Google stub
// in the test process (src/google-stub.ts) and the browser (tests/fixtures.ts `pinClock`, Playwright's clock) all add,
// so every part of the system agrees on one "now" that isn't today's.
//
// Two of them, added together:
//   - the run's: HANA_E2E_FAKE_DATE=<ISO date> runs the whole suite as if on that date (how a date-dependent check is
//     proved before the date comes, e.g. `HANA_E2E_FAKE_DATE=2026-12-22`). playwright.config.ts turns it into
//     HANA_E2E_CLOCK_OFFSET_MS once, in the runner, so the stack and every worker inherit the same offset;
//   - a test's own: `pinClock(page, google, atMs)` (tests/fixtures.ts) sends CLOCK_HEADER on every request its browser
//     context makes to the stack, and the stack answers that request (and everything it does for it) on that clock.
// Nothing here is in a bundle: the pages and the Workers keep reading the time as they always do.

/** The header carrying a test's offset to the stack (stripped there before any handler sees the request). */
export const CLOCK_HEADER = 'x-e2e-clock-offset-ms';

/** An offset larger than this is refused: a typo, not a date anyone tests. */
export const MAX_CLOCK_OFFSET_MS = 400 * 24 * 3_600_000;

/** A whole-ms offset within ±MAX_CLOCK_OFFSET_MS, or null (anything else, including an empty value). */
export function parseClockOffset(value: unknown): number | null {
  if (typeof value !== 'string' || !/^-?\d{1,11}$/u.test(value)) return null;
  const ms = Number(value);
  return Number.isSafeInteger(ms) && Math.abs(ms) <= MAX_CLOCK_OFFSET_MS ? ms : null;
}

/** The run's offset (HANA_E2E_CLOCK_OFFSET_MS), 0 when unset; a malformed value throws rather than run on real time. */
export function runClockOffsetMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.HANA_E2E_CLOCK_OFFSET_MS?.trim();
  if (!raw) return 0;
  const ms = parseClockOffset(raw);
  if (ms === null) throw new Error(`HANA_E2E_CLOCK_OFFSET_MS must be whole ms within ±${MAX_CLOCK_OFFSET_MS} (got ${JSON.stringify(raw)})`);
  return ms;
}

/**
 * HANA_E2E_FAKE_DATE as the run's offset, set once (the runner's config load; a worker re-loading the config finds it
 * set and keeps it, so every process has the same one). Throws on a date that doesn't parse.
 */
export function applyFakeDate(env: Record<string, string | undefined> = process.env, realNow: number = Date.now()): void {
  const date = env.HANA_E2E_FAKE_DATE?.trim();
  if (!date || env.HANA_E2E_CLOCK_OFFSET_MS?.trim()) return;
  const at = Date.parse(date);
  if (!Number.isFinite(at)) throw new Error(`HANA_E2E_FAKE_DATE must be a date (got ${JSON.stringify(date)})`);
  const offset = Math.round(at - realNow);
  if (Math.abs(offset) > MAX_CLOCK_OFFSET_MS) throw new Error(`HANA_E2E_FAKE_DATE is more than ${MAX_CLOCK_OFFSET_MS / 86_400_000} days away`);
  env.HANA_E2E_CLOCK_OFFSET_MS = String(offset);
}

/** The run's "now" in the test process (whose own `Date` stays real: Playwright's driver runs there). */
export const e2eNow = (): number => Date.now() + runClockOffsetMs();
