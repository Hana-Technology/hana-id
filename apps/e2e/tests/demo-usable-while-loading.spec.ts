// The demo (apps/demo) as the best case of quiet sign-in (D1009; the Tech Lead's ask of 2026-12-11): from the moment
// the sign-in window closes the page looks and works signed in, while the wallet loads in the background. In a real
// browser, with the real vault, sign-in window, approval window and API Worker, and POST /v1/login held open by the
// test (the wallet "loading") until the test lets it go.
//
// 1. Held: the page says "Signed in.", the header pill is there, no sign-in button, no progress line, nothing busy.
//    The guestbook is read and its form takes text. The pill's list, and only it, says "Almost ready…". A click on a
//    Sign button opens Journear's window in the click ("Almost ready…" there and on the button); nothing is signed.
//    Let go: the same window shows the request, Approve signs it, and the page lists the wallet's addresses.
// 2. With the quiet card (SDK 0.7.0 or later: the demo's own SDK once the packages are 0.7.0, before that a page
//    naming it): Journear's card draws nothing from start to end. A load still running 12 s after the window
//    left: the card says "Taking a bit longer…" and the page stays usable.
// 3. The held sign-in fails: the signed-out look again, with the card's own words, "Sign-in didn’t finish.".
// 5. D1148: a returning wallet's early address in the pill. With the env's switch on and the demo app's early
//    addresses on, the third sign-in of the same wallet (the first writes its records, the second confirms them):
//    held, the pill shows the EVM address short and marked, `0x3Ab7…a5fd · loading`, and the list every chain early;
//    let go, the confirmed address replaces it.
// 4. Sign out while a Sign click waits for the wallet (D1025): Sign out is clickable, the other actions wait their
//    turn; it ends the wait (Journear's window closes) and the sign-in (D1026), the page is signed out at once, with
//    no failure words.
//
// With HANA_SHOTS_DIR set it also saves each state, desktop and narrow, for review:
//   HANA_SHOTS_DIR=<dir> HANA_E2E_PORT_BASE=7000 corepack pnpm exec playwright test --project=chromium tests/demo-usable-while-loading.spec.ts
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, Route } from '@playwright/test';
import { DEMO_ORIGIN } from '../src/stack.ts';
import { DEMO_APP, LOGIN_ENDPOINT, VAULT_FRAME, approve, chooseAccount, expect, newApp, test } from './fixtures.ts';
import { CONFIRM_MARGIN_MS, OWN_SDK_QUIET, QUIET_PAGE, card, cardShots, control, nameSdk, namedSdk, newSub, short, statesOf, watchCard } from './instant-signin-steps.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, narrow: { width: 390, height: 844 } } as const;

/** Saves the page as it is, at both sizes (only with HANA_SHOTS_DIR), from its top or with `show` in view. */
async function shot(page: Page, name: string, show?: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    await page.setViewportSize(viewport);
    if (show) await page.locator(show).evaluate((n) => n.scrollIntoView({ block: 'center' }));
    else await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(SHOTS, `${name}-${size}.png`), animations: 'disabled' });
  }
  await page.setViewportSize(VIEWPORTS.desktop);
}

/** Holds POST /v1/login on `page` until `release` (the fake API then answers it), or answers it with `fail`. */
async function holdLogin(page: Page): Promise<{ seen: Promise<void>; release(): void; fail(status: number, body: unknown): void }> {
  let open!: (answer: { status: number; body: unknown } | null) => void;
  const gate = new Promise<{ status: number; body: unknown } | null>((r) => (open = r));
  let saw!: () => void;
  const seen = new Promise<void>((r) => (saw = r));
  await page.route(LOGIN_ENDPOINT, async (route: Route) => {
    saw();
    const answer = await gate;
    if (answer) await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
    else await route.fallback().catch(() => undefined);
  });
  return { seen, release: () => open(null), fail: (status, body) => open({ status, body }) };
}

/** `sdk`: the page names that SDK version to the vault instead of its own (the card is quiet from 0.7.0). */
async function openDemo(page: Page, sdk: string | null = null, app: NonNullable<Parameters<typeof newApp>[0]> = {}): Promise<void> {
  await newApp({ ...DEMO_APP, ...app });
  if (sdk !== null) await nameSdk(page, sdk);
  await page.setViewportSize(VIEWPORTS.desktop);
  expect((await page.goto(`${DEMO_ORIGIN}/`))?.status()).toBe(200);
  await expect(page.locator('#status')).toHaveText('Signed out.');
  expect(await namedSdk(page)).toBe(sdk);
}

/** Signs in with Google up to the sign-in window closing; the wallet is then "loading" for as long as the hold lasts. */
async function signInHeld(page: Page): Promise<Awaited<ReturnType<typeof holdLogin>>> {
  const hold = await holdLogin(page);
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  const window = await popup;
  await chooseAccount(window);
  await hold.seen;
  if (!window.isClosed()) await window.waitForEvent('close');
  return hold;
}

test.describe('the demo is usable while the wallet loads; never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('held: the page looks signed in and works; only the addresses list says “Almost ready…”; a Sign click waits in its window, then signs', async ({ page }) => {
    test.setTimeout(120_000);
    await openDemo(page);
    const hold = await signInHeld(page);

    // Just after the window closed: signed in, to the eye.
    await expect(page.locator('#status')).toHaveText('Signed in.');
    const pill = page.locator('#wallet-pill');
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText(/^\s*Signed in\s*$/u);
    for (const name of ['Sign in with Google', 'Sign in with email', 'Use a passkey', 'Cancel sign-in']) await expect(page.getByRole('button', { name })).toBeHidden();
    await expect(page.locator('#progress')).toBeHidden();
    // The demo's own SDK is quiet from 0.7.0: Journear's card shows nothing either.
    if (OWN_SDK_QUIET) await expect(card(page)).toBeHidden();
    // One status region speaks: the page's. The SDK's screen-reader status is off (`announce: false`).
    await expect(page.locator('[data-hana-status]')).toHaveCount(0);
    await expect(page.locator('#wallet')).toBeHidden();
    await expect(page.locator('main [aria-busy], main .spin')).toHaveCount(0);
    // The words on show (not what is hidden): nothing about loading.
    expect(await page.locator('main').innerText()).not.toMatch(/loading|almost ready|signing in/iu);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeEnabled();

    // What needs no key works: the guestbook was read, and its form takes text.
    await expect(page.locator('#near-book')).toBeVisible();
    await expect(page.locator('#near-book-status')).not.toHaveText('Reading the guestbook…');
    await page.locator('#near-text').fill('gm while the wallet loads');
    await expect(page.locator('#near-count')).toHaveText('25 / 200');
    for (const name of ['Sign a message (Stellar)', 'Sign a message (EVM personal_sign)', 'Write to the guestbook (no NEAR needed)']) await expect(page.getByRole('button', { name })).toBeEnabled();
    await shot(page, '1-window-closed');

    // Only on a click on the pill: the one line.
    await pill.click();
    await expect(page.locator('#wallet-menu')).toBeVisible();
    await expect(page.locator('#wallet-menu')).toHaveText(/^\s*Almost ready…\s*$/u);
    await shot(page, '2-addresses-list-loading');
    await page.keyboard.press('Escape');
    await expect(page.locator('#wallet-menu')).toBeHidden();

    // A click on Sign: Journear's window opens in that click and waits; so does the button; nothing is signed.
    const windowP = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Sign a message (Stellar)' }).click();
    const win = await windowP;
    await expect(win.getByRole('heading', { name: 'Almost ready…' })).toBeVisible();
    await expect(win.getByRole('button')).toHaveCount(0);
    await expect(page.locator('#sign-stellar')).toHaveText('Almost ready…');
    await expect(page.locator('#results li')).toHaveCount(0);
    // Journear's own card stays out of the way: the window says the words.
    await expect(page.frameLocator(VAULT_FRAME).getByRole('button', { name: 'Review in Journear Passport' })).toHaveCount(0);
    await shot(page, '3-action-waiting', '#sign-stellar');
    if (SHOTS) await win.screenshot({ path: join(SHOTS, '3-action-waiting-journear-window.png'), animations: 'disabled' });

    // The wallet arrives: the same window shows the request; Approve signs it.
    hold.release();
    await expect(win.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
    expect(win.isClosed()).toBe(false);
    await approve(win);
    await expect(page.locator('#results li').first()).toContainText('Stellar message: signed');
    await expect(page.locator('#sign-stellar')).toHaveText('Sign a message (Stellar)');
    await expect(page.locator('#status')).toContainText('persistence: session');
    await expect(page.locator('#stellar-address')).toHaveText(/^G[A-Z2-7]{55}$/u);
    await expect(page.locator('#wallet-pill-address')).toHaveText(/^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/u);
    // What was typed while it loaded is still there.
    await expect(page.locator('#near-text')).toHaveValue('gm while the wallet loads');
    await pill.click();
    await expect(page.locator('#wallet-menu-list li')).toHaveCount(3);
    await expect(page.locator('#wallet-menu-loading')).toBeHidden();
    await shot(page, '4-ready');
  });

  test('with the quiet card (SDK 0.7.0 or later): nothing at all says loading, from the window closing to the wallet', async ({ page }) => {
    test.setTimeout(120_000);
    await openDemo(page, QUIET_PAGE);
    await watchCard(page);
    const hold = await signInHeld(page);
    await expect(page.locator('#status')).toHaveText('Signed in.');
    await expect(page.locator('#wallet-pill')).toBeVisible();
    await page.locator('#near-text').fill('gm while the wallet loads');
    await shot(page, '6-quiet-sdk-window-closed');
    hold.release();
    await expect(page.locator('#stellar-address')).toHaveText(/^G[A-Z2-7]{55}$/u);
    // Journear's card drew nothing at any moment.
    expect((await cardShots(page)).every((s) => s === 'hidden')).toBe(true);
    await shot(page, '7-quiet-sdk-ready');
  });

  test('with the quiet card, still loading 12 s after the window left: Journear’s card says “Taking a bit longer…”, the page stays signed in to the eye and usable; then the wallet', async ({ page }) => {
    test.setTimeout(120_000);
    await openDemo(page, QUIET_PAGE);
    await watchCard(page);
    const hold = await signInHeld(page);
    await expect(page.locator('#status')).toHaveText('Signed in.');
    await expect(card(page)).toHaveText('Taking a bit longer…', { timeout: 20_000 });
    expect(await cardShots(page)).toEqual(['hidden', 'slow|Taking a bit longer…']);
    await expect(page.locator('#status')).toHaveText('Signed in.');
    await page.locator('#near-text').fill('still here');
    await expect(page.getByRole('button', { name: 'Sign a message (Stellar)' })).toBeEnabled();
    await shot(page, '8-slow-at-12s');
    hold.release();
    await expect(page.locator('#stellar-address')).toHaveText(/^G[A-Z2-7]{55}$/u);
    await expect.poll(() => cardShots(page)).toEqual(['hidden', 'slow|Taking a bit longer…', 'hidden']);
  });

  test('D1025: Sign out while a Sign click waits for the wallet: clickable, it closes the waiting window and signs out, with no failure words', async ({ page }) => {
    test.setTimeout(120_000);
    await openDemo(page);
    const hold = await signInHeld(page);
    await expect(page.locator('#status')).toHaveText('Signed in.');
    const windowP = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Sign a message (Stellar)' }).click();
    const win = await windowP;
    await expect(win.getByRole('heading', { name: 'Almost ready…' })).toBeVisible();
    await expect(page.locator('#sign-stellar')).toHaveText('Almost ready…');
    // One request at a time: the other actions wait their turn; Sign out doesn't.
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
    await expect(signOut).toBeEnabled();
    for (const name of ['Sign a message (EVM personal_sign)', 'Write to the guestbook (no NEAR needed)']) await expect(page.getByRole('button', { name })).toBeDisabled();
    await shot(page, 'signout-1-action-waiting');
    await shot(page, 'signout-1-action-waiting-button', '#sign-stellar');

    const closed = win.waitForEvent('close');
    await signOut.click();
    await closed;
    // At once (D1026): with POST /v1/login still held, nothing waits for Journear's server.
    await expect(page.locator('#status')).toHaveText('Signed out.', { timeout: 2_000 });
    await expect(page.locator('#toasts')).toContainText('Signed out');
    await expect(page.locator('#error')).toBeHidden();
    await expect(page.locator('#notice')).toBeHidden();
    await expect(page.locator('#results li')).toHaveCount(0);
    await expect(page.locator('#sign-stellar')).toHaveText('Sign a message (Stellar)');
    for (const id of ['#wallet-pill', '#signing', '#near', '#logout']) await expect(page.locator(id)).toBeHidden();
    for (const name of ['Sign in with Google', 'Sign in with email']) await expect(page.getByRole('button', { name })).toBeEnabled();
    expect(await page.locator('main').innerText()).not.toMatch(/cancel|didn’t|not signed|failed|almost ready/iu);
    await shot(page, 'signout-2-signed-out');
    // The held request goes on to the stack; the page stays signed out.
    hold.release();
    await page.waitForTimeout(1_000);
    await expect(page.locator('#status')).toHaveText('Signed out.');
    await expect(page.locator('#error')).toBeHidden();
  });

  test('the held sign-in fails: the signed-out look again, with the card’s own words, “Sign-in didn’t finish.”', async ({ page }) => {
    test.setTimeout(120_000);
    await openDemo(page);
    const hold = await signInHeld(page);
    await expect(page.locator('#status')).toHaveText('Signed in.');
    await expect(page.locator('#wallet-pill')).toBeVisible();
    hold.fail(500, { error: 'internal' });
    await expect(page.locator('#status')).toHaveText('Signed out.');
    await expect(page.locator('#error-text')).toHaveText('Sign-in didn’t finish.');
    await expect(page.locator('#wallet-pill')).toBeHidden();
    await expect(page.locator('#signing')).toBeHidden();
    await expect(page.locator('#near')).toBeHidden();
    for (const name of ['Sign in with Google', 'Sign in with email']) await expect(page.getByRole('button', { name })).toBeEnabled();
    await shot(page, '5-failed');
  });

  test('D1148: a returning wallet’s early address shows in the pill at once, marked “· loading”; the confirmed one replaces it', async ({ page, google }) => {
    test.setTimeout(180_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'EP', email: `e2e-ep-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    try {
      await openDemo(page, null, { earlyAddresses: true });
      const signIn = async (): Promise<void> => {
        const popup = page.waitForEvent('popup');
        await page.getByRole('button', { name: 'Sign in with Google' }).click();
        await chooseAccount(await popup);
      };
      const signOut = async (): Promise<void> => {
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await expect(page.locator('#status')).toHaveText('Signed out.');
      };
      // 1: writes the records; 2 (after the confirm's margin): confirms them. Neither shows anything early.
      await signIn();
      await expect(page.locator('#evm-address')).toHaveText(/^0x[0-9a-fA-F]{40}$/u);
      const evm = (await page.locator('#evm-address').textContent())!;
      await expect.poll(() => statesOf(evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
      await signOut();
      await page.waitForTimeout(CONFIRM_MARGIN_MS);
      await signIn();
      await expect(page.locator('#evm-address')).toHaveText(evm);
      await expect.poll(() => statesOf(evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
      await signOut();

      // 3, held: the early address in the pill, marked; the list has every chain early.
      const hold = await signInHeld(page);
      await expect(page.locator('#wallet-pill-address')).toHaveText(`${short('evm', evm)} · loading`);
      await expect(page.locator('#wallet-pill')).not.toContainText(evm);
      await page.locator('#wallet-pill').click();
      await expect(page.locator('#unconfirmed li')).toHaveCount(3);
      await shot(page, '6-early-pill');
      hold.release();
      await expect(page.locator('#wallet-pill-address')).toHaveText(short('evm', evm));
      await expect(page.locator('#unconfirmed')).toBeHidden();
    } finally {
      await control('/__e2e/instant-signin', { on: false });
      await newApp({ ...DEMO_APP, earlyAddresses: false });
    }
  });
});
