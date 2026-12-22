// Helpers the checks share: the approval window a call opens, and Approve as a person clicks it.
import type { Page } from '@playwright/test';
import * as inPage from '../in-page.ts';
import { CLOSE_4001_MAX_MS } from './window-rules.ts';

/** Clicks `button[data-call=<id>]` and returns the approval window it opens (null if none opens in `timeoutMs`). */
export async function openCallWindow(page: Page, callId: string, timeoutMs = 20_000): Promise<Page | null> {
  const popup = page.context().waitForEvent('page', { timeout: timeoutMs }).catch(() => null);
  await page.locator(`button[data-call="${callId}"]`).click();
  return popup;
}

/** Whether the window shows its Approve button within `timeoutMs`: false for a dead one (an error answer, a blank page). */
export const approveShown = (popup: Page, timeoutMs = 20_000): Promise<boolean> =>
  popup.getByRole('button', { name: 'Approve', exact: true }).waitFor({ state: 'visible', timeout: timeoutMs }).then(() => true, () => false);

/**
 * Approve (or `label`), as a person does: past the window's guard (it ignores a click in its first second and one
 * without a pointer move inside the window first), then a click. False when the button never showed or took no click.
 */
export async function approveWindow(popup: Page, label = 'Approve'): Promise<boolean> {
  const button = popup.getByRole('button', { name: label, exact: true });
  try {
    await button.waitFor({ state: 'visible', timeout: 20_000 });
    await popup.waitForTimeout(1_100);
    await popup.mouse.move(5, 5);
    await popup.mouse.move(40, 40, { steps: 3 });
    await button.click({ timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** Waits until the call's button leaves `idle`/`running`; returns its data-result and data-error-code. */
export async function callResult(page: Page, callId: string, timeoutMs = 30_000): Promise<{ result: string; code: string | null }> {
  const button = page.locator(`button[data-call="${callId}"]`);
  await page.waitForFunction(inPage.callHasResult, callId, { timeout: timeoutMs });
  return { result: (await button.getAttribute('data-result')) ?? '', code: await button.getAttribute('data-error-code') };
}

/** `callResult`, or "no result" when the page got none in time: what the check saw, for its verdict. */
export const callResultOrNone = (page: Page, callId: string): Promise<{ result: string; code: string | null }> => callResult(page, callId).catch(() => ({ result: 'no result', code: null }));

/** Waits until no call on the page is running; false when one still is after the time a closed window's 4001 may take. */
const callsEnded = (page: Page): Promise<boolean> =>
  page.locator('button[data-call][data-result="running"]').first().waitFor({ state: 'detached', timeout: CLOSE_4001_MAX_MS }).then(() => true, () => false);

/**
 * Leaves no window behind: one still open is closed, and a call still running is given its 4001, so the next check
 * opens its own window (an open one would be reused) and its click is not ignored.
 */
export async function closeLeftOver(page: Page, popup: Page | null): Promise<boolean> {
  if (popup && !popup.isClosed()) await popup.close().catch(() => {});
  return callsEnded(page);
}

/** Before a check: every window an earlier one left open is closed, its 4001 awaited. Throws when a call never ends. */
export async function clearWindows(page: Page): Promise<void> {
  for (const other of page.context().pages()) if (other !== page) await other.close().catch(() => {});
  if (!(await callsEnded(page))) throw new Error('an earlier check’s call never ended, so this one could not start');
}
