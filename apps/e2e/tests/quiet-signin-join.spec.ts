// Quiet sign-in piece 1 (D1009, docs/quiet-signin-spec.md section 3), in a real browser with the real vault and the
// suite's Google stub: a second click on Sign in while a sign-in runs JOINS it.
//
// 1. After the sign-in window closed itself and before the wallet is ready: no second window, one POST /v1/login
//    (so one session), both login() calls resolve with the same addresses, and Journear's card said "Almost ready…".
// 2. While the sign-in window is still open: no second window; the same single sign-in finishes for both calls.
//
// POST /v1/login is delayed by a fixed time (as a real derivation takes), never held on the test's own steps.
import { type App, LOGIN_ENDPOINT, RequestLog, clickAction, closeOf, expect, newApp, okValue, openPartner, peek, test } from './fixtures.ts';
import { OWN_SDK_QUIET, card, cardWords, delay, googleStart, newSub, stages, watchCard } from './instant-signin-steps.ts';

/** How long POST /v1/login takes here: room for a person's second click, as a real key derivation gives. */
const DERIVE_MS = 5_000;

type Wallet = { stellar: string; evm: string };
const accountsChanges = (page: import('@playwright/test').Page): Promise<number> =>
  page.evaluate(() => (window as any).e2e.events.filter((e: { name: string; data: unknown }) => e.name === 'accountsChanged' && e.data !== null && (e.data as { addresses?: unknown }).addresses !== null).length);

test.describe('a repeat click on Sign in joins the running sign-in; never retried (D985)', () => {
  // Calls that overlap: a pass on a second try has lost the race once.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('after the window closed, before the wallet is ready: one window, one /v1/login, the same addresses for both calls, and the card says “Almost ready…”', async ({ page, google, context }) => {
    test.setTimeout(90_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'QJ', email: `e2e-qj-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    const app: App = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app);
    await watchCard(page);
    const log = new RequestLog(context);
    let windows = 0;
    context.on('page', () => void (windows += 1));

    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const popup = await googleStart(page, 'first');
    // The window closes itself at the chain step (D990); the wallet is still loading.
    await closeOf(popup);
    expect((await peek(page, 'first'))?.state).toBe('pending');
    expect(await stages(page)).toContain('chain');
    // Before the second click: nothing with the quiet card (SDK 0.7.0 or later), the one line with an older build.
    if (OWN_SDK_QUIET) await expect(card(page)).toBeHidden();
    else await expect(card(page)).toBeVisible();

    // The second click, in a real click (the page has user activation: it could open a window, and must not).
    await clickAction(page, 'second', 'login');
    await expect(card(page)).toHaveAttribute('data-card', 'almost-ready');
    await expect(card(page)).toContainText('Almost ready…');
    expect((await peek(page, 'first'))?.state).toBe('pending');
    expect((await peek(page, 'second'))?.state).toBe('pending');

    const first = await okValue<Wallet>(page, 'first');
    const second = await okValue<Wallet>(page, 'second');
    await undelay();
    expect(second).toEqual(first);
    expect(first.evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
    // Exactly one window was ever opened, one sign-in sent, one session made, one sign-in finished.
    expect(windows).toBe(1);
    expect(log.count(LOGIN_ENDPOINT)).toBe(1);
    expect((await stages(page)).filter((s) => s === 'done')).toHaveLength(1);
    expect(await accountsChanges(page)).toBe(1);
    expect(await cardWords(page)).toContain('almost-ready|Almost ready…');
  });

  test('while the sign-in window is still open: no second window, and the same single sign-in finishes for both calls', async ({ page, google, context }) => {
    test.setTimeout(90_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'QO', email: `e2e-qo-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    const app: App = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app);
    await watchCard(page);
    const log = new RequestLog(context);
    let windows = 0;
    context.on('page', () => void (windows += 1));

    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'first', 'login');
    const popup = await popupP;
    await popup.waitForSelector('#continue-google');
    // The second click on Sign in, with the window open at its chooser.
    await clickAction(page, 'second', 'login');
    await page.waitForTimeout(1_000);
    expect(windows).toBe(1);
    expect(popup.isClosed()).toBe(false);
    expect((await peek(page, 'first'))?.state).toBe('pending');
    expect((await peek(page, 'second'))?.state).toBe('pending');

    // The person carries on in the same window.
    await popup.click('#continue-google');
    await popup.waitForURL(/accounts\.google\.com/u);
    await popup.click('#account-0');
    await closeOf(popup);
    const first = await okValue<Wallet>(page, 'first');
    const second = await okValue<Wallet>(page, 'second');
    expect(second).toEqual(first);
    expect(windows).toBe(1);
    expect(log.count(LOGIN_ENDPOINT)).toBe(1);
    expect((await stages(page)).filter((s) => s === 'done')).toHaveLength(1);
    expect(await accountsChanges(page)).toBe(1);
    // Nobody asked again while the wallet loaded: the card never said "Almost ready…".
    expect(await cardWords(page)).not.toContain('almost-ready|Almost ready…');
  });
});
