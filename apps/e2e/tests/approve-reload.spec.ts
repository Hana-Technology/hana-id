// D1155: reloading an approval window that shows a request doesn't end it. The window answers nothing as it goes
// (`pagehide` fires for a reload as for a close); the reloaded page says hello and the vault sends the request again.
// Before D1155 the window sent Reject at `pagehide`, which WebKit delivers (Chromium and Firefox drop it), so in Safari a
// reload ended the request with 4001. A closed window still ends its request with 4001, quickly: the vault sees its
// handle closed (a 0.5 s poll), whichever page opened it.
//
// Both ways a window is opened: by the vault's launcher, and by the partner page in the user's click (D99).
//
// Never retried (D985): the reload must leave the request pending every time, and the close's 4001 is timed.
import type { Page } from '@playwright/test';
import { approve, clickAction, clickLauncher, closeOf, errorCode, expect, login, newApp, openPartner, okValue, peek, runAction, test } from './fixtures.ts';

test.describe.configure({ retries: 0 });

/** How soon after a close the partner must have its 4001: the vault's 0.5 s poll, with room for a loaded machine. */
const CLOSE_4001_MS = 3_000;

type Opener = 'launcher' | 'partner';

/** A signed-in partner page with one `personalSign` on show in an approval window opened as `opener` says. */
async function requestOnShow(page: Page, opener: Opener, name: string): Promise<Page> {
  await openPartner(page, await newApp());
  await login(page);
  let popup: Page;
  if (opener === 'launcher') {
    await runAction(page, name, 'personalSign', 'reload me');
    popup = await clickLauncher(page, 'Review in Journear Passport');
  } else {
    const popupP = page.waitForEvent('popup');
    await clickAction(page, name, 'personalSign', 'reload me');
    popup = await popupP;
  }
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  return popup;
}

for (const opener of ['launcher', 'partner'] as const) {
  test.describe(`a window opened by the ${opener === 'launcher' ? 'vault’s launcher' : 'partner page in the click'}`, () => {
    test('reloaded with a request on show: the request shows again, still pending (no 4001), and Approve signs it once', async ({ page }) => {
      const popup = await requestOnShow(page, opener, 'sig');
      await popup.reload();
      // The reloaded page is the same request again, not "Loading the request…" with nothing to come.
      await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      await expect(popup.getByText('reload me').first()).toBeVisible();
      // Past the vault's closed poll and the SDK's: nothing ended it.
      await popup.waitForTimeout(1_500);
      expect(await peek(page, 'sig')).toEqual({ state: 'pending' });
      // And a second reload, as a person pressing it twice would.
      await popup.reload();
      await approve(popup);
      expect(await okValue(page, 'sig')).toMatchObject({ valid: true });
      await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
    });

    test(`closed with a request on show: the partner gets 4001 within ${CLOSE_4001_MS / 1000} s`, async ({ page }) => {
      const popup = await requestOnShow(page, opener, 'closed');
      const closed = closeOf(popup);
      await popup.close();
      await closed;
      const at = Date.now();
      expect(await errorCode(page, 'closed', CLOSE_4001_MS)).toBe(4001);
      expect(Date.now() - at).toBeLessThan(CLOSE_4001_MS);
    });
  });
}
