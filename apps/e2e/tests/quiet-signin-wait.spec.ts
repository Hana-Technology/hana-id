// Quiet sign-in piece 2 (D1009, docs/quiet-signin-spec.md section 4), in a real browser with the real vault, the real
// approval page and the suite's Google stub: a signing call made while the wallet loads waits for the wallet.
//
// 1. A click on Sign while the wallet loads opens the approval window in that click; it says "Almost ready…" with
//    nothing to press; nothing is signed; once the wallet is ready the same window shows the request, Approve is held
//    by the guard from that moment, and the approved signature is the wallet's.
// 2. The person closes the waiting window: the call is refused 4001 and the sign-in still finishes.
// 3. The sign-in fails while the window waits: the window closes, the call is refused 4100, and Journear's card says
//    "Sign-in didn't finish".
//
// POST /v1/login is delayed by a fixed time (as a real derivation takes), never held on the test's own steps.
import { type App, LOGIN_ENDPOINT, approve, clickAction, closeOf, errorCode, expect, newApp, okValue, openPartner, peek, test } from './fixtures.ts';
import { card, delay, googleStart, newSub, stages, watchCard } from './instant-signin-steps.ts';

/** How long POST /v1/login takes here: room for a person's click on Sign and the window's hello. */
const DERIVE_MS = 6_000;
const MESSAGE = 'quiet sign-in: signed after the wait';

async function loadingWallet({ page, google, label }: { page: import('@playwright/test').Page; google: { accounts: unknown[] }; label: string }): Promise<App> {
  const sub = newSub();
  google.accounts = [{ sub, label, email: `e2e-${label.toLowerCase()}-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  const app: App = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  await watchCard(page);
  return app;
}

test.describe('signing while the wallet loads waits for the wallet; never retried (D985)', () => {
  // Calls that overlap a sign-in: a pass on a second try has lost the race once.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('the approval window opens in the click and says “Almost ready…”; the request is drawn when the wallet is ready, Approve waits for its guard, and the signature is the wallet’s', async ({ page, google }) => {
    test.setTimeout(90_000);
    await loadingWallet({ page, google: google as never, label: 'QW' });
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const signin = await googleStart(page, 'login');
    await closeOf(signin);
    expect(await stages(page)).toContain('chain');
    expect((await peek(page, 'login'))?.state).toBe('pending');

    // The click on Sign, while the wallet is loading.
    const windowP = page.waitForEvent('popup');
    await clickAction(page, 'sign', 'stellarSignMessage', MESSAGE);
    const win = await windowP;
    await expect(win.getByRole('heading', { name: 'Almost ready…' })).toBeVisible();
    // Nothing to press, nothing of the request, and nothing signed.
    await expect(win.getByRole('button')).toHaveCount(0);
    await expect(win.getByText(MESSAGE)).toHaveCount(0);
    expect((await peek(page, 'sign'))?.state).toBe('pending');
    expect((await peek(page, 'login'))?.state).toBe('pending');

    // The wallet arrives: the same window draws the request.
    const wallet = await okValue<{ stellar: string }>(page, 'login');
    await undelay();
    const button = win.getByRole('button', { name: 'Approve', exact: true });
    await expect(button).toBeVisible();
    await expect(win.getByText(MESSAGE).first()).toBeVisible();
    // The guard counts from the request being drawn, however long the window was open before: held right now.
    await expect(button).toBeDisabled();
    expect((await peek(page, 'sign'))?.state).toBe('pending');
    expect(win.isClosed()).toBe(false);
    await approve(win);
    const signed = await okValue<{ signerAddress: string; signedMessage: string }>(page, 'sign');
    expect(signed.signerAddress).toBe(wallet.stellar);
    expect(signed.signedMessage.length).toBeGreaterThan(0);
  });

  test('the person closes the waiting window: the call is refused 4001, and the sign-in still finishes', async ({ page, google }) => {
    test.setTimeout(90_000);
    await loadingWallet({ page, google: google as never, label: 'QX' });
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const signin = await googleStart(page, 'login');
    await closeOf(signin);

    const windowP = page.waitForEvent('popup');
    await clickAction(page, 'sign', 'stellarSignMessage', MESSAGE);
    const win = await windowP;
    await expect(win.getByRole('heading', { name: 'Almost ready…' })).toBeVisible();
    await win.close();
    expect(await errorCode(page, 'sign')).toBe(4001);
    expect((await peek(page, 'login'))?.state).toBe('pending');
    const wallet = await okValue<{ evm: string }>(page, 'login');
    await undelay();
    expect(wallet.evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  });

  test('the sign-in fails while the window waits: the window closes, the call is refused 4100, and the card says “Sign-in didn’t finish”', async ({ page, google }) => {
    test.setTimeout(90_000);
    await loadingWallet({ page, google: google as never, label: 'QY' });
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS, { status: 500, body: { error: 'internal', code: 'internal' } });
    const signin = await googleStart(page, 'login');
    await closeOf(signin);

    const windowP = page.waitForEvent('popup');
    await clickAction(page, 'sign', 'stellarSignMessage', MESSAGE);
    const win = await windowP;
    await expect(win.getByRole('heading', { name: 'Almost ready…' })).toBeVisible();
    await closeOf(win);
    expect(await errorCode(page, 'sign')).toBe(4100);
    await undelay();
    await expect(card(page)).toContainText('Sign-in didn’t finish');
  });
});
