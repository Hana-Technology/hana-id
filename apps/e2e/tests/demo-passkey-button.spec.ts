// Passkey piece 6-3: the hosted demo's passkey button, on a stack whose env has passkeys switched on (the demo's build
// takes it from the env, as a deploy takes the manifest's `passkey` block; src/build.ts DEMO_CONFIG) and whose demo app
// lists a passkey (src/site-apps.ts DEMO_APP). The button says the chosen words (D1083) and asks for a passkey by
// name. The button needs both the env's switch and the app's own `GET /v1/app` naming `passkey` (D1068 point 1: the
// public demo's app keeps Google and email while sandbox-dev's manifest has the block). A page on SDK 0.8.0 (named in its hello) opens Journear's window with the passkey named; a page naming 0.7.0
// (an app that stayed on that release) is refused, and the demo shows the SDK's own sentence for it. The window opens on
// its passkey step (piece 6-2, D1035 item 9): the two halves of `method: 'passkey'` joined end to end. The sheet
// itself isn't opened here (this env's domain is an IP address, which WebAuthn refuses; tests/passkey-window.spec.ts
// covers it at localhost).
//
// With HANA_SHOTS_DIR=<dir> (Chromium) it saves the signed-out page and its Account card at desktop and narrow widths:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/demo-passkey-button.spec.ts
import type { Page } from '@playwright/test';
import { API_URL, AUTH_ORIGIN, DEMO_ORIGIN } from '../src/stack.ts';
import { DEMO_APP, expect, newApp, test } from './fixtures.ts';
import { nameSdk } from './instant-signin-steps.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, narrow: { width: 390, height: 844 } } as const;
const BUTTON = 'Use a passkey';

async function openDemo(page: Page): Promise<void> {
  await newApp(DEMO_APP);
  await page.context().addInitScript((auth) => {
    if (location.origin !== auth) return;
    window.addEventListener(
      'message',
      (e) => {
        const d = e.data as Record<string, unknown> | null;
        if (d !== null && typeof d === 'object' && d.t === 'hana:auth-params') (window as unknown as { __seen?: unknown }).__seen = { methods: d.methods ?? null, method: d.method ?? null };
      },
      true,
    );
  }, AUTH_ORIGIN);
  const res = await page.goto(`${DEMO_ORIGIN}/`);
  expect(res?.status()).toBe(200);
  await expect(page.locator('#status')).toHaveText('Signed out.');
}

test.describe('the demo’s passkey button', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the demo’s wiring, one browser is enough');

  test('shown beside the other two in the chosen words; on SDK 0.8.0 it opens Journear’s window with the passkey named', async ({ page }) => {
    await nameSdk(page, '0.8.0');
    await openDemo(page);
    const button = page.getByRole('button', { name: BUTTON, exact: true });
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    // D1068 point 4: an app that offers passkeys (the staff test app) says they are temporary.
    await expect(page.locator('#passkey-hint')).toHaveText('Passkeys made here are temporary.');
    await expect(page.locator('#passkey-hint')).toBeVisible();
    // Not a second primary action: the email button stays the one.
    await expect(page.locator('#h-account ~ .row .jp-btn-primary')).toHaveCount(1);

    if (SHOTS) {
      for (const [name, size] of Object.entries(VIEWPORTS)) {
        await page.setViewportSize(size);
        await page.screenshot({ path: `${SHOTS}/demo-passkey-button-${name}.png`, fullPage: false, animations: 'disabled' });
        await page.locator('section[aria-labelledby="h-account"]').screenshot({ path: `${SHOTS}/demo-passkey-button-${name}-account.png`, animations: 'disabled' });
        // Nothing wider than the screen.
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      }
      await page.setViewportSize(VIEWPORTS.desktop);
    }

    const popupP = page.waitForEvent('popup');
    await button.click();
    const popup = await popupP;
    await expect.poll(() => popup.evaluate(() => (window as unknown as { __seen?: unknown }).__seen ?? null), { timeout: 15_000 }).toEqual({ methods: ['google', 'email', 'passkey'], method: 'passkey' });
    // The window opens on its passkey step, not the chooser: "Sign in" with the two passkey buttons (D1083: W1, W6
    // with W7 under it; the sheet waits for a click), no other method.
    await expect(popup.locator('#passkey-first')).toBeVisible();
    await expect(popup.locator('h1').first()).toHaveText('Sign in');
    await expect(popup.locator('#continue-passkey')).toHaveText('Sign in with a passkey');
    await expect(popup.locator('#create-passkey')).toHaveText('Create a passkey');
    await expect(popup.locator('#create-passkey-note')).toHaveText('This makes a new, empty wallet.');
    await expect(popup.locator('#continue-google')).toHaveCount(0);
    await expect(popup.locator('#continue-email')).toHaveCount(0);
    if (SHOTS) await popup.screenshot({ path: `${SHOTS}/demo-passkey-by-name-window.png`, animations: 'disabled' });
    // Use another way: the chooser with every method.
    await popup.locator('#passkey-other').click();
    await expect(popup.locator('#continue-google')).toBeVisible();
    await expect(popup.locator('#continue-email')).toBeVisible();
    await popup.close();
    await expect(page.locator('#error-text')).toHaveText('Sign-in cancelled.');
    await expect(button).toBeVisible();
  });

  test('a page naming 0.7.0 (no passkey offered): refused, with the SDK’s own sentence, never the demo’s email one', async ({ page }) => {
    await nameSdk(page, '0.7.0');
    await openDemo(page);
    const popupP = page.waitForEvent('popup');
    await page.getByRole('button', { name: BUTTON, exact: true }).click();
    const popup = await popupP;
    await expect(page.locator('#error-text')).toHaveText('This way of signing in isn’t available for this app. Choose another one.');
    if (!popup.isClosed()) await popup.close();
  });

  test('the page’s own GET /v1/app without passkey (the public demo’s app, D1068 point 1): no button, the other two as before', async ({ page }) => {
    await nameSdk(page, '0.8.0');
    // Only the demo page's own read loses `passkey`; the vault's read (from the vault's origin) is left as it is.
    let pageReads = 0;
    await page.route(`${API_URL}/v1/app`, async (route) => {
      const req = route.request();
      if (req.method() !== 'GET' || req.headers().origin !== DEMO_ORIGIN) return route.continue();
      pageReads += 1;
      const res = await route.fetch();
      const body = (await res.json()) as { loginMethods?: string[] };
      await route.fulfill({ response: res, json: { ...body, loginMethods: (body.loginMethods ?? []).filter((m) => m !== 'passkey') } });
    });
    await openDemo(page);
    await expect.poll(() => pageReads).toBe(1);
    await expect(page.getByRole('button', { name: 'Sign in with email', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in with Google', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: BUTTON, exact: true })).toBeHidden();
    await expect(page.locator('#passkey-hint')).toBeHidden();
  });
});
