// D990 on the local stack: the sign-in window closes itself at the chain step, before login() resolves, and Journear's
// card (the vault frame's button) carries the sign-in to its end. This page's SDK is older than the quiet one (D1009,
// quiet sign-in piece 3), so the card is the one line "Loading your wallet…", the slow words after 12 s, and the failure
// with its tap; quiet-signin-card.spec.ts has the card for a newer SDK. POST /v1/login is never held until something
// happened: it is delayed by a fixed time, as a real derivation takes (about 5.6 s on sandbox-dev), or answered with an
// error after that time.
//
// Every partner page here names SDK 0.6.0 (`openOldSdk`): the last SDK with the one-line card "Loading your wallet…".
// From SDK 0.7.0 the card shows nothing in a normal sign-in (quiet-signin-card.spec.ts covers that, with the stack's own SDK).
import { type App, LOGIN_ENDPOINT, closeOf, expect, newApp, okValue, peek, settled, test } from './fixtures.ts';
import { card, cardShots, control, delay, googleStart, newSub, openOldSdk, watchCard } from './instant-signin-steps.ts';

const DERIVE_MS = 5_000;

test.describe('never retried (D985)', () => {
  // When the window may go and what the card says are ordering guards: a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  let app: App;
  test.beforeEach(async ({ page, google }) => {
    const sub = newSub();
    google.accounts = [{ sub, label: 'WL', email: `e2e-wl-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    app = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
    await openOldSdk(page, app, { unconfirmed: true });
    await watchCard(page);
  });
  test.afterEach(async () => {
    await control('/__e2e/instant-signin', { on: false });
  });

  test('the window closes before login() resolves; the card says “Loading your wallet…” (a first sign-in too), then just hides', async ({ page }) => {
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const popup = await googleStart(page, 'first');
    // The window must close before login() resolves (a banners read slower than 1.5 s would keep it to the last word:
    // say so, rather than a misleading state mismatch below).
    let resolvedFirst = false;
    void okValue(page, 'first', 30_000).then(
      () => void (resolvedFirst = true),
      () => undefined,
    );
    await closeOf(popup);
    expect(resolvedFirst, 'the window closed only after login() resolved: it stayed for the last word (a slow or failed banners read?)').toBe(false);
    // The window is gone and the sign-in is still going.
    expect((await peek(page, 'first'))?.state).toBe('pending');
    const stages = await page.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'loginProgress').map((e: { data: { stage: string } }) => e.data.stage) as string[]);
    expect(stages).toContain('chain');
    expect(stages).not.toContain('done');
    await expect(card(page)).toHaveAttribute('data-card', 'loading');
    await expect(card(page)).toHaveText('Loading your wallet…');
    const w = await okValue<{ evm: string }>(page, 'first');
    expect(w.evm).toMatch(/^0x/u);
    await undelay();
    await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'hidden']);
  });

  test('slow: 12 s after the window left, “Taking a bit longer…”; then it hides', async ({ page }) => {
    test.setTimeout(90_000);
    const undelay = await delay(page, LOGIN_ENDPOINT, 16_000);
    const popup = await googleStart(page, 'slow');
    await closeOf(popup);
    await expect(card(page)).toHaveAttribute('data-card', 'loading');
    const leftAt = Date.now();
    await expect(card(page)).toHaveAttribute('data-card', 'slow', { timeout: 20_000 });
    // Not before its 12 s (a second of slack for when this test saw the first card).
    expect(Date.now() - leftAt).toBeGreaterThan(10_500);
    await expect(card(page)).toHaveText('Taking a bit longer…');
    await okValue(page, 'slow', 40_000);
    await undelay();
    await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'slow|Taking a bit longer…', 'hidden']);
  });

  test('a failure after the window left: login() rejects; the card says “Sign-in didn’t finish.” with “Try again”; nothing opens by itself; the tap opens a fresh sign-in window that signs in', async ({ page }) => {
    test.setTimeout(90_000);
    const undelay = await delay(page, LOGIN_ENDPOINT, 3_000, { status: 503, body: { error: 'unavailable', message: 'unavailable' } });
    let windows = 0;
    page.on('popup', () => void (windows += 1));
    const popup = await googleStart(page, 'fails');
    await closeOf(popup);
    const failed = await settled(page, 'fails', 60_000);
    expect(failed.state).toBe('error');
    await undelay();
    await expect(card(page)).toHaveAttribute('data-card', 'failed', { timeout: 15_000 });
    await expect(card(page)).toHaveText('Sign-in didn’t finish.Try again');
    // The page is told the label's fixed words (partner pages mirror the label).
    const told = await page.evaluate(() => JSON.stringify((window as any).e2e.events));
    expect(told).toContain('Try signing in again');
    // No window without a click, however long the card waits.
    await page.waitForTimeout(2_000);
    expect(windows).toBe(1);
    // The tap: a fresh sign-in window, from the vault frame's own click (its derivation the same fixed time).
    const undelay2 = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const again = page.waitForEvent('popup');
    await card(page).click();
    const popup2 = await again;
    expect(windows).toBe(2);
    expect(popup2.url()).toMatch(/\/login\?from=vault/u);
    await popup2.click('#continue-google');
    await popup2.waitForURL(/accounts\.google\.com/u);
    await popup2.click('#account-0');
    await closeOf(popup2);
    await expect.poll(() => page.evaluate(() => (window as any).e2e.status()), { timeout: 20_000 }).toBe('logged_in');
    await undelay2();
    // The failed card went with its tap; the fresh sign-in's own card carried it to the end.
    await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'failed|Sign-in didn’t finish.|Try again', 'hidden', 'loading|Loading your wallet…', 'hidden']);
  });
});
