// The approval window checks' rules, kept apart from the browser so they are unit-tested: the timing bounds, what
// "signed once" and "closed in time" mean, and how a check's evidence becomes its verdict. These checks call no
// provider, so a failure is ours unless the ledger names a provider (the vault's NEAR reads) or one of our hosts.
import type { EngineName } from '../engines.ts';
import type { SeenFailure, Verdict } from '../verdicts.ts';

/** A reloaded window must show the request again within this long of its load ("Loading the request…" no longer). */
export const RELOAD_SHOW_MS = 2_000;
/**
 * A closed window must give the page 4001 within this long. The vault polls the window's handle every 0.5 s and the
 * local stack's bound is 3 s; the live bound leaves room for a real network and a loaded machine.
 */
export const CLOSE_4001_MAX_MS = 6_000;
/** How long the request must stay pending after a reload or a failed load: past the vault's and the SDK's polls. */
export const PENDING_HOLD_MS = 3_000;
/** How long after the first result the page is watched for a second one. */
export const SETTLE_MS = 1_500;
/** How long the failed-load line may take to show (the failed load, the window's one automatic reload, its failure). */
export const LINE_SHOW_MS = 15_000;
/** The window's loads expected while its scripts fail: the reload, then its one automatic reload. */
export const FAILED_LOADS = 2;

/** One personal_sign signature: 65 bytes as 0x hex. Two joined, or an error text, is not one. */
export const isOneSignature = (text: string): boolean => /^0x[0-9a-fA-F]{130}$/u.test(text.trim());

/** What the page showed for the call: every result it reached (in order), and its output. */
export interface CallOutcome {
  results: readonly string[];
  code: string | null;
  output: string;
}

/** Approved once: exactly one result reached the page, `signed`, with exactly one signature. */
export function signedOnce(o: CallOutcome): { met: boolean; expectation: string } {
  const met = o.results.length === 1 && o.results[0] === 'signed' && isOneSignature(o.output);
  const got = o.results.length ? o.results.join(', ') : 'no result';
  return { met, expectation: `one result, "signed", with one signature; got ${got}${o.code ? ` (code ${o.code})` : ''}${o.results[0] === 'signed' && !isOneSignature(o.output) ? ', and the output is not one signature' : ''}` };
}

/** Closed in time: exactly one result, `rejected` with code 4001, within CLOSE_4001_MAX_MS of the close. */
export function closedIn(o: CallOutcome, ms: number | null): { met: boolean; expectation: string } {
  const rejected = o.results.length === 1 && o.results[0] === 'rejected' && o.code === '4001';
  const got = o.results.length ? `${o.results.join(', ')}${o.code ? ` (code ${o.code})` : ''}` : 'no result';
  const expected = `"rejected" with code 4001 within ${CLOSE_4001_MAX_MS} ms of the close`;
  // No time is a miss, never a pass: the result didn't come within the bound.
  if (ms === null || !Number.isFinite(ms) || ms < 0) return { met: false, expectation: `${expected}; got ${got} not within ${CLOSE_4001_MAX_MS} ms` };
  const when = `after ${ms} ms`;
  return { met: rejected && ms <= CLOSE_4001_MAX_MS, expectation: `"rejected" with code 4001 within ${CLOSE_4001_MAX_MS} ms of the close; got ${got} ${when}` };
}

/**
 * The ledger's failures without the ones the check caused itself: `n` blocked requests to `host` (the window's own
 * script files). The rest still count, so a real failure of that host beside them is still seen.
 */
export function withoutOwnAborts(failures: readonly SeenFailure[], host: string, n: number): SeenFailure[] {
  let left = n;
  return failures.filter((f) => {
    if (left > 0 && f.host === host && !f.timedOut && !f.cors) {
      left -= 1;
      return false;
    }
    return true;
  });
}

/**
 * In Playwright WebKit a file failed by `route.abort` can stay failed after the block is lifted (a harness limit, not
 * the window's): there, "Try again" that leaves the line on show is a harness verdict. Chromium and Firefox carry it.
 */
export function tryAgainHarnessLimit(engine: EngineName | string, lineStillShown: boolean): Verdict | null {
  if (engine !== 'webkit' || !lineStillShown) return null;
  return { kind: 'harness', reason: 'harness limit: in Playwright WebKit the blocked files stayed failed after Try again; Chromium and Firefox carry this check' };
}
