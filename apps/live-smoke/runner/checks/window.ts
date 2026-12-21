// Helpers the checks share: the approval window a call opens, and Approve as a person clicks it.
import type { Page } from '@playwright/test';

/** Clicks `button[data-call=<id>]` and returns the approval window it opens (null if none opens in `timeoutMs`). */
export async function openCallWindow(page: Page, callId: string, timeoutMs = 20_000): Promise<Page | null> {
  const popup = page.context().waitForEvent('page', { timeout: timeoutMs }).catch(() => null);
  await page.locator(`button[data-call="${callId}"]`).click();
  return popup;
}

/**
 * Approve, as a person does: past the window's guard (it ignores a click in its first second and one without a pointer
 * move inside the window first), then a click.
 */
export async function approveWindow(popup: Page, label = 'Approve'): Promise<void> {
  const button = popup.getByRole('button', { name: label, exact: true });
  await button.waitFor({ state: 'visible', timeout: 20_000 });
  await popup.waitForTimeout(1_100);
  await popup.mouse.move(5, 5);
  await popup.mouse.move(40, 40, { steps: 3 });
  await button.click();
}

/** Waits until the call's button leaves `idle`/`running`; returns its data-result and data-error-code. */
export async function callResult(page: Page, callId: string, timeoutMs = 30_000): Promise<{ result: string; code: string | null }> {
  const button = page.locator(`button[data-call="${callId}"]`);
  await page.waitForFunction((id) => {
    const r = document.querySelector(`button[data-call="${id}"]`)?.getAttribute('data-result');
    return r !== undefined && r !== null && r !== 'idle' && r !== 'running';
  }, callId, { timeout: timeoutMs });
  return { result: (await button.getAttribute('data-result')) ?? '', code: await button.getAttribute('data-error-code') };
}
