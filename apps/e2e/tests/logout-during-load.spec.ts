// A sign-out while the wallet loads (quiet sign-in, D1009; D1026). The demo (apps/demo) calls only `hana.logout()` on
// Sign out, as the integration guide says. In a real browser, with the real vault and API Worker, and POST /v1/login
// held open by the test (the wallet "loading") until the test lets it go:
// 1. Sign out while held: the page looks signed out at once (before the held request answers), with no failure words.
// 2. The held request then answers with the key: nothing of that sign-in is kept: the page stays signed out, no share is
//    made on the API, and a reload and another tab of the app are signed out too.
//
//   HANA_E2E_PORT_BASE=7500 corepack pnpm exec playwright test --project=chromium tests/logout-during-load.spec.ts
import type { Page, Request, Route } from '@playwright/test';
import { DEMO_ORIGIN } from '../src/stack.ts';
import { DEMO_APP, LOGIN_ENDPOINT, chooseAccount, expect, newApp, test } from './fixtures.ts';

/** Holds POST /v1/login on `page` until `release` (the fake API then answers it, with the key). */
async function holdLogin(page: Page): Promise<{ seen: Promise<void>; answered: Promise<void>; release(): void }> {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let saw!: () => void;
  const seen = new Promise<void>((r) => (saw = r));
  let done!: () => void;
  const answered = new Promise<void>((r) => (done = r));
  await page.route(LOGIN_ENDPOINT, async (route: Route) => {
    saw();
    await gate;
    await route.fallback().catch(() => undefined);
    done();
  });
  return { seen, answered, release: () => open() };
}

async function openDemo(page: Page): Promise<void> {
  expect((await page.goto(`${DEMO_ORIGIN}/`))?.status()).toBe(200);
  await expect(page.locator('#status')).toHaveText('Signed out.');
}

test.describe('a sign-out while the wallet loads sticks, and looks it at once (D1026); never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('Sign out (hana.logout() alone) while POST /v1/login is held: signed out at once; the key that comes afterwards opens nothing, here, after a reload or in another tab', async ({ page, context }) => {
    test.setTimeout(120_000);
    await newApp(DEMO_APP);
    await openDemo(page);
    const other = await context.newPage();
    await openDemo(other);

    const shares: string[] = [];
    const watch = (r: Request) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/v1/vault/shares') shares.push(r.url());
    };
    page.on('request', watch);
    other.on('request', watch);

    const hold = await holdLogin(page);
    const popup = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    const window = await popup;
    await chooseAccount(window);
    await hold.seen;
    if (!window.isClosed()) await window.waitForEvent('close');
    await expect(page.locator('#status')).toHaveText('Signed in.');

    // Sign out while the request is still held: the signed-out look, before it answers, and no failure words.
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.locator('#status')).toHaveText('Signed out.', { timeout: 5_000 });
    await expect(page.locator('#wallet-pill')).toBeHidden();
    await expect(page.locator('#error')).toBeHidden();
    for (const name of ['Sign in with Google', 'Sign in with email']) await expect(page.getByRole('button', { name })).toBeEnabled();

    // The held request answers, with the key: nothing changes.
    hold.release();
    await hold.answered;
    await page.waitForTimeout(2_000);
    await expect(page.locator('#status')).toHaveText('Signed out.');
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('#stellar-address')).toBeHidden();
    await expect(other.locator('#status')).toHaveText('Signed out.');
    expect(shares).toEqual([]);

    // A reload, and the other tab reloaded: signed out.
    await page.reload();
    await expect(page.locator('#status')).toHaveText('Signed out.');
    await other.reload();
    await expect(other.locator('#status')).toHaveText('Signed out.');
    await page.waitForTimeout(1_000);
    await expect(page.locator('#status')).toHaveText('Signed out.');
    expect(shares).toEqual([]);
  });
});
