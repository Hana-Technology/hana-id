// D1156: a 4001 says why in `data.reason`, end to end (the real vault, the real approval window, the SDK): Reject is
// `rejected`, closing the window `window_closed`, and 5 minutes without an answer `timed_out` (the page's clock, the
// vault frame's and the window's are fast-forwarded together). A page whose hello names an SDK before
// REJECT_REASON_SDK_MIN gets the 4001 it always got, with no reason. The code is 4001 every time.
//
// The page that must get the reason runs the stack's own SDK (0.9.0 from the 0.9.0 release on), so what the vault
// sends is read where the partner reads it, with the hello the partner's page sends.
import type { Page } from '@playwright/test';
import { REJECT_REASON_SDK_MIN, sdkAtLeast } from '@hana-id/core';
import { VERSION } from '@hana-id/web';
import { clickAction, clickLauncher, closeOf, errorOf, expect, login, newApp, openPartner, reject, runAction, test } from './fixtures.ts';
import { nameSdk, namedSdk } from './instant-signin-steps.ts';

// A page that must get the reason names nothing (signedIn(page, null)): the stack's own SDK, which must be at
// REJECT_REASON_SDK_MIN or later.
test.beforeAll(() => {
  if (!sdkAtLeast(VERSION, REJECT_REASON_SDK_MIN)) throw new Error(`the stack's SDK ${VERSION} is below REJECT_REASON_SDK_MIN ${REJECT_REASON_SDK_MIN}`);
});
const OLD_SDK = '0.8.0';
/** How soon after a close the partner has its 4001: the vault's 0.5 s poll, with room for a loaded machine. */
const CLOSE_4001_MS = 3_000;

/** A signed-in partner page naming `sdk` (or its own SDK when null). */
async function signedIn(page: Page, sdk: string | null): Promise<void> {
  if (sdk !== null) await nameSdk(page, sdk);
  await openPartner(page, await newApp());
  await login(page);
  if (sdk !== null) expect(await namedSdk(page)).toBe(sdk);
}

/** `action` on show in a window the partner page opened in the click. */
async function onShow(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, action, ...args);
  const popup = await popupP;
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  return popup;
}

const METHODS = [
  ['an EVM message (EIP-1193)', 'personalSign', ['reason test']],
  ['a Stellar transaction (hana.stellar)', 'stellarSignTx', []],
] as const;

for (const [what, action, args] of METHODS) {
  test.describe(`${what}`, () => {
    test('Reject: 4001 with data.reason rejected', async ({ page }) => {
      await signedIn(page, null);
      const popup = await onShow(page, 'x', action, ...args);
      await reject(popup);
      expect(await errorOf(page, 'x')).toEqual({ code: 4001, reason: 'rejected' });
    });

    test('the window closed: 4001 with data.reason window_closed, within seconds', async ({ page }) => {
      await signedIn(page, null);
      const popup = await onShow(page, 'x', action, ...args);
      const closed = closeOf(popup);
      await popup.close();
      await closed;
      const at = Date.now();
      expect(await errorOf(page, 'x', CLOSE_4001_MS)).toEqual({ code: 4001, reason: 'window_closed' });
      expect(Date.now() - at).toBeLessThan(CLOSE_4001_MS);
    });

    test('5 minutes without an answer: 4001 with data.reason timed_out, and the window closes', async ({ page }) => {
      await page.clock.install();
      await signedIn(page, null);
      await runAction(page, 'x', action, ...args);
      const popup = await clickLauncher(page, 'Review in Journear Passport');
      await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      const closed = closeOf(popup);
      closed.catch(() => undefined);
      // 5 minutes pass on every window's clock (the vault's included).
      await page.clock.fastForward(5 * 60_000 + 1_000);
      expect(await errorOf(page, 'x')).toEqual({ code: 4001, reason: 'timed_out' });
      await closed;
    });
  });
}

test(`a page on SDK ${OLD_SDK}: the 4001 it always got, with no reason (Reject and a close)`, async ({ page }) => {
  await signedIn(page, OLD_SDK);
  const first = await onShow(page, 'a', 'personalSign', 'old one');
  await reject(first);
  expect(await errorOf(page, 'a')).toEqual({ code: 4001, reason: null });
  // The answered window counts down; a new request in the click opens in it or in a new one: close it first.
  const gone = closeOf(first);
  await first.close();
  await gone;
  const second = await onShow(page, 'b', 'personalSign', 'old two');
  const closed = closeOf(second);
  await second.close();
  await closed;
  expect(await errorOf(page, 'b', CLOSE_4001_MS)).toEqual({ code: 4001, reason: null });
});
