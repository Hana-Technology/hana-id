// D990 on the local stack: the sign-in window closes itself at the chain step, before login() resolves, and Journear's
// card (the vault frame's button) carries the sign-in to its end: its words in order, the slow words, and the failure
// with its tap. POST /v1/login is never held until something happened: it is delayed by a fixed time, as a real
// derivation takes (about 5.6 s on sandbox-dev), or answered with an error after that time.
import { type App, LOGIN_ENDPOINT, closeOf, expect, newApp, okValue, openPartner, peek, settled, test } from './fixtures.ts';
import { card, cardWords, control, delay, googleStart, newSub, watchCard } from './instant-signin-steps.ts';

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
    await openPartner(page, app, { unconfirmed: true });
    await watchCard(page);
  });
  test.afterEach(async () => {
    await control('/__e2e/instant-signin', { on: false });
  });

  test('the window closes before login() resolves; the card says “Creating your wallet…”, then “Your wallet is ready”, then hides', async ({ page }) => {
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
    await expect(card(page)).toHaveAttribute('data-card', 'creating');
    // The page's own view of it: the SDK's `ui` event said the frame shows fixed words, never the frame's own drawing.
    const ui = await page.evaluate(() => JSON.stringify((window as any).e2e.events.filter((e: { name: string }) => e.name === 'ui' || e.name === 'launcherKind')));
    expect(ui).not.toContain('Creating');
    const w = await okValue<{ evm: string }>(page, 'first');
    expect(w.evm).toMatch(/^0x/u);
    await undelay();
    await expect.poll(() => cardWords(page), { timeout: 10_000 }).toEqual(['hidden', 'creating|Creating your wallet…', 'ready|Your wallet is ready', 'hidden']);
  });

  test('slow: past 20 s, “Still loading your wallet. This is taking longer than usual.”; then ready', async ({ page }) => {
    test.setTimeout(90_000);
    const undelay = await delay(page, LOGIN_ENDPOINT, 24_000);
    const popup = await googleStart(page, 'slow');
    await closeOf(popup);
    await expect(card(page)).toHaveAttribute('data-card', 'creating');
    await expect(card(page)).toHaveAttribute('data-card', 'slow', { timeout: 25_000 });
    await expect(card(page)).toHaveText('Still loading your wallet. This is taking longer than usual.');
    await okValue(page, 'slow', 40_000);
    await undelay();
    await expect.poll(() => cardWords(page), { timeout: 10_000 }).toEqual(['hidden', 'creating|Creating your wallet…', 'slow|Still loading your wallet. This is taking longer than usual.', 'ready|Your wallet is ready', 'hidden']);
  });

  test('a failure after the window left: login() rejects; the card says “Sign-in didn’t finish. Tap to try again.”; nothing opens by itself; the tap opens a fresh sign-in window that signs in', async ({ page }) => {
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
    await expect(card(page)).toHaveText('Sign-in didn’t finish. Tap to try again.');
    // The page is told the shorter fixed words (partner pages mirror the label); the frame keeps the whole sentence.
    const told = await page.evaluate(() => JSON.stringify((window as any).e2e.events));
    expect(told).toContain('Try signing in again');
    expect(told).not.toContain('Tap to try again');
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
    await expect.poll(() => cardWords(page), { timeout: 10_000 }).toEqual(['hidden', 'creating|Creating your wallet…', 'failed|Sign-in didn’t finish. Tap to try again.', 'hidden', 'creating|Creating your wallet…', 'ready|Your wallet is ready', 'hidden']);
  });
});
