// The approval window checks, all with personal_sign (no provider call): a reload with the request on show, a close,
// and "Try again" after the window's own files failed to load. Timing-dependent security checks: never retried (the
// runner retries only a provider's slow-or-down verdict, and these name no provider calls). The rules and bounds are
// in window-rules.ts.
import type { Page } from '@playwright/test';
import { LOAD_FAILED_ID, LOAD_FAILED_TEXT } from '../../../../packages/web/src/auth/load-watch.ts';
import { TEST_MESSAGE } from '../../src/calls.ts';
import type { CheckContext, SmokeCheck } from '../checks.ts';
import { classify, type SeenFailure, type Verdict } from '../verdicts.ts';
import { approveWindow, callResult, openCallWindow } from './window.ts';
import { CLOSE_4001_MAX_MS, FAILED_LOADS, LINE_SHOW_MS, PENDING_HOLD_MS, RELOAD_SHOW_MS, SETTLE_MS, closedIn, signedOnce, tryAgainHarnessLimit, withoutOwnAborts, type CallOutcome } from './window-rules.ts';

const CALL = 'personal-sign';
/** A piece of the message the window shows: the same request, not just any request. */
const MESSAGE_PIECE = TEST_MESSAGE.slice(0, 40);

/**
 * Records every result the call's button reaches from now on (each change of its data-result to anything but idle
 * or running), so a second answer to one request would be seen. Returns a reader of the outcome so far.
 */
async function watchResults(page: Page, callId: string): Promise<() => Promise<CallOutcome>> {
  await page.evaluate((id) => {
    const w = window as unknown as { __smokeResults?: Record<string, string[]>; __smokeObservers?: Record<string, MutationObserver> };
    w.__smokeResults ??= {};
    w.__smokeObservers ??= {};
    w.__smokeObservers[id]?.disconnect();
    const seen: string[] = (w.__smokeResults[id] = []);
    const button = document.querySelector(`button[data-call="${id}"]`);
    if (!button) return;
    const observer = new MutationObserver(() => {
      const r = button.getAttribute('data-result');
      if (r && r !== 'idle' && r !== 'running') seen.push(r);
    });
    observer.observe(button, { attributes: true, attributeFilter: ['data-result'] });
    w.__smokeObservers[id] = observer;
  }, callId);
  return async () => {
    const results = await page.evaluate((id) => (window as unknown as { __smokeResults?: Record<string, string[]> }).__smokeResults?.[id] ?? [], callId);
    const button = page.locator(`button[data-call="${callId}"]`);
    const output = (await page.locator(`output[data-output-for="${callId}"]`).textContent()) ?? '';
    return { results, code: await button.getAttribute('data-error-code'), output };
  };
}

/** The call is still pending: its button still `running`. */
const pending = async (page: Page): Promise<boolean> => (await page.locator(`button[data-call="${CALL}"]`).getAttribute('data-result')) === 'running';

/** Opens the window with the request on show (Approve and the message visible); null if it never got there. */
async function requestOnShow(page: Page): Promise<Page | null> {
  const popup = await openCallWindow(page, CALL);
  if (!popup) return null;
  if (await showsRequest(popup, 20_000)) return popup;
  await closeLeftOver(page, popup);
  return null;
}

/** The window shows this request: Approve and the message. */
async function showsRequest(popup: Page, timeoutMs: number): Promise<boolean> {
  try {
    await popup.getByRole('button', { name: 'Approve', exact: true }).waitFor({ state: 'visible', timeout: timeoutMs });
    await popup.getByText(MESSAGE_PIECE).first().waitFor({ state: 'visible', timeout: 1_000 });
    return true;
  } catch {
    return false;
  }
}

/** Approve, then the outcome once the page has its result and a second one has had time to come. */
async function approveAndRead(page: Page, popup: Page, read: () => Promise<CallOutcome>): Promise<CallOutcome> {
  await approveWindow(popup);
  await callResult(page, CALL).catch(() => null);
  await page.waitForTimeout(SETTLE_MS);
  return read();
}

/**
 * Leaves no window behind: one still open is closed, and a call still running is given its 4001, so the next check's
 * click is not ignored (the page ignores a click while its call runs).
 */
async function closeLeftOver(page: Page, popup: Page | null): Promise<void> {
  if (popup && !popup.isClosed()) await popup.close().catch(() => {});
  if (await pending(page)) await callResult(page, CALL, CLOSE_4001_MAX_MS).catch(() => null);
}

/**
 * Before a check watches the page: every window an earlier check left open is closed, each 4001 awaited. A window
 * left open (it says "Approved") would be reused for the next request, not a new one opened.
 */
async function clearWindows(page: Page): Promise<void> {
  for (const other of page.context().pages()) if (other !== page) await closeLeftOver(page, other);
  if (await pending(page)) await closeLeftOver(page, null);
}

type Mark = ReturnType<CheckContext['ledger']['mark']>;

function verdictOf(ctx: CheckContext, seen: Mark, met: boolean, expectation: string, failures?: SeenFailure[]): Verdict {
  return classify({ responses: seen.responses(), failures: failures ?? seen.failures(), ourHosts: ctx.origins.ourHosts, providerHosts: ctx.origins.providerHosts, expectationMet: met, expectation });
}

export const windowReloadCheck: SmokeCheck = {
  id: 'window-reload',
  title: 'reloaded with a request on show, the window shows it again and Approve signs it once',
  async run(ctx) {
    const { page } = ctx;
    const seen = ctx.ledger.mark();
    await clearWindows(page);
    const read = await watchResults(page, CALL);
    const popup = await requestOnShow(page);
    try {
      return await reloadAndApprove(ctx, seen, read, popup);
    } finally {
      await closeLeftOver(page, popup);
    }
  },
};

async function reloadAndApprove(ctx: CheckContext, seen: Mark, read: () => Promise<CallOutcome>, popup: Page | null): Promise<Verdict> {
  const { page } = ctx;
  if (!popup) return verdictOf(ctx, seen, false, 'an approval window showing the personal_sign request');
  // Timed from before the reload: the request must be back on show within the bound of the person pressing reload.
  const at = Date.now();
  if (!(await popup.reload({ waitUntil: 'commit', timeout: RELOAD_SHOW_MS }).then(() => true, () => false))) return verdictOf(ctx, seen, false, `the window reloading within ${RELOAD_SHOW_MS} ms`);
  if (!(await showsRequest(popup, Math.max(1, RELOAD_SHOW_MS - (Date.now() - at))))) return verdictOf(ctx, seen, false, `the same request shown again within ${RELOAD_SHOW_MS} ms of the reload`);
  await popup.waitForTimeout(PENDING_HOLD_MS);
  if (!(await pending(page))) {
    const o = await read();
    return verdictOf(ctx, seen, false, `the request still pending after the reload; got ${o.results.join(', ') || 'no result'}${o.code ? ` (code ${o.code})` : ''}`);
  }
  const once = signedOnce(await approveAndRead(page, popup, read));
  return verdictOf(ctx, seen, once.met, once.expectation);
}

export const windowCloseCheck: SmokeCheck = {
  id: 'window-close',
  title: `closed with a request on show, the page gets 4001 within ${CLOSE_4001_MAX_MS / 1000} s`,
  async run(ctx) {
    const { page } = ctx;
    const seen = ctx.ledger.mark();
    await clearWindows(page);
    const read = await watchResults(page, CALL);
    const popup = await requestOnShow(page);
    try {
      if (!popup) return verdictOf(ctx, seen, false, 'an approval window showing the personal_sign request');
      await popup.close();
      const at = Date.now();
      const ms = await callResult(page, CALL, CLOSE_4001_MAX_MS).then(() => Date.now() - at, () => null);
      await page.waitForTimeout(SETTLE_MS);
      const closed = closedIn(await read(), ms);
      return verdictOf(ctx, seen, closed.met, closed.expectation);
    } finally {
      await closeLeftOver(page, popup);
    }
  },
};

export const windowTryAgainCheck: SmokeCheck = {
  id: 'window-try-again',
  title: 'after the window’s files failed to load, Try again shows the same request, still pending, and it signs once',
  async run(ctx) {
    const { page } = ctx;
    const seen = ctx.ledger.mark();
    await clearWindows(page);
    const read = await watchResults(page, CALL);
    const popup = await requestOnShow(page);
    try {
      return await failThenTryAgain(ctx, seen, read, popup);
    } finally {
      await closeLeftOver(page, popup);
    }
  },
};

async function failThenTryAgain(ctx: CheckContext, seen: Mark, read: () => Promise<CallOutcome>, popup: Page | null): Promise<Verdict> {
  const { page, origins } = ctx;
  if (!popup) return verdictOf(ctx, seen, false, 'an approval window showing the personal_sign request');

  // From here the window's own script files fail, as on a dropped network; the person reloads it.
  const authHost = new URL(origins.authOrigin).host;
  let loads = 0;
  popup.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === popup.mainFrame() && new URL(r.url()).origin === origins.authOrigin) loads += 1;
  });
  let blocking = true;
  let aborted = 0;
  const pattern = `${origins.authOrigin}/**`;
  await popup.route(pattern, async (route) => {
    if (blocking && route.request().resourceType() === 'script') {
      aborted += 1;
      await route.abort('internetdisconnected');
      return;
    }
    await route.continue();
  });
  const failures = () => withoutOwnAborts(seen.failures(), authHost, aborted);

  if (!(await popup.reload({ waitUntil: 'commit', timeout: LINE_SHOW_MS }).then(() => true, () => false))) {
    blocking = false;
    return verdictOf(ctx, seen, false, `the window reloading within ${LINE_SHOW_MS} ms`, failures());
  }
  const line = popup.locator(`#${LOAD_FAILED_ID}`);
  const again = line.getByRole('button', { name: LOAD_FAILED_TEXT.button, exact: true });
  try {
    await line.getByText(LOAD_FAILED_TEXT.line, { exact: true }).waitFor({ state: 'visible', timeout: LINE_SHOW_MS });
    await again.waitFor({ state: 'visible', timeout: 1_000 });
  } catch {
    blocking = false;
    return verdictOf(ctx, seen, false, `"${LOAD_FAILED_TEXT.line}" and "${LOAD_FAILED_TEXT.button}" within ${LINE_SHOW_MS} ms of a reload whose scripts failed`, failures());
  }
  await popup.waitForTimeout(PENDING_HOLD_MS);
  if (loads !== FAILED_LOADS) {
    blocking = false;
    return verdictOf(ctx, seen, false, `${FAILED_LOADS} loads while the scripts failed (the reload and one automatic reload); got ${loads}`, failures());
  }
  if (!(await pending(page))) {
    blocking = false;
    const o = await read();
    return verdictOf(ctx, seen, false, `the request still pending under the line; got ${o.results.join(', ') || 'no result'}${o.code ? ` (code ${o.code})` : ''}`, failures());
  }

  // The network is back; the person presses Try again.
  blocking = false;
  await popup.unroute(pattern);
  if (!(await again.click({ timeout: 5_000 }).then(() => true, () => false))) return verdictOf(ctx, seen, false, `"${LOAD_FAILED_TEXT.button}" pressable`, failures());
  if (!(await showsRequest(popup, 20_000))) {
    const limit = tryAgainHarnessLimit(ctx.engine, await line.isVisible().catch(() => false));
    return limit ?? verdictOf(ctx, seen, false, 'the same request shown again after Try again', failures());
  }
  if (!(await pending(page))) return verdictOf(ctx, seen, false, 'the request still pending after Try again', failures());
  const once = signedOnce(await approveAndRead(page, popup, read));
  return verdictOf(ctx, seen, once.met, once.expectation, failures());
}

/** In the order they run: each leaves the page with its result, and the next opens a new window. */
export const windowChecks: readonly SmokeCheck[] = [windowReloadCheck, windowCloseCheck, windowTryAgainCheck];
