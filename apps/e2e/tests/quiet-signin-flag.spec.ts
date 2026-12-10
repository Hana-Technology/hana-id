// Quiet sign-in piece 4 (D1009, docs/quiet-signin-spec.md section 6), in a real browser with the real vault and the
// suite's Google stub: what the partner's page is told while the wallet loads.
//
// 1. `hana.walletLoading` is false in the sign-in window, true once that window has closed and the wallet is on its
//    way, false when the sign-in ends; `walletLoadingChanged` says each change once; `walletReady()` asked meanwhile
//    resolves with the sign-in's own addresses and opens nothing.
// 2. The SDK's status element is in the partner page's accessibility tree as a status. With the quiet card (SDK
//    0.7.0 or later, this stack's own once the packages are 0.7.0: nothing is drawn in a normal sign-in) it says "Signing in…" and then "Signed in.", both, in
//    that order, and "Signed in." is emptied a few seconds later. With an older SDK's one-line card (a page naming
//    0.6.0) it is silent
//    whenever that card is on show (the card's frame speaks then).
// 3. `announce: false`: no status element at all; the flag and the event work the same.
//
// POST /v1/login is delayed by a fixed time (as a real derivation takes), never held on the test's own steps.
import type { Page } from '@playwright/test';
import { type App, LOGIN_ENDPOINT, type PartnerOptions, closeOf, expect, newApp, okValue, openPartner, peek, test } from './fixtures.ts';
import { OLD_SDK, QUIET_PAGE, card, cardShots, delay, googleStart, nameSdk, namedSdk, newSub, stages, watchCard } from './instant-signin-steps.ts';

const DERIVE_MS = 4_000;
const APPROVED = ['Signing in…', 'Signed in.'];

/** The quiet page: this stack's own SDK once the packages are 0.7.0; before that a page naming 0.7.0. */
const QUIET = QUIET_PAGE;

async function partner({ page, google, label }: { page: Page; google: { accounts: unknown[] }; label: string }, o: PartnerOptions = {}, sdk: string | null = null): Promise<App> {
  if (sdk !== null) await nameSdk(page, sdk);
  const sub = newSub();
  google.accounts = [{ sub, label, email: `e2e-${label.toLowerCase()}-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  const app: App = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app, o);
  expect(await namedSdk(page)).toBe(sdk);
  await watchCard(page);
  return app;
}

const loading = (page: Page): Promise<boolean> => page.evaluate(() => (window as any).e2e.hana.walletLoading as boolean);
const changes = (page: Page): Promise<boolean[]> =>
  page.evaluate(() => ((window as any).e2e.events as { name: string; data: boolean }[]).filter((e) => e.name === 'walletLoadingChanged').map((e) => e.data));

/**
 * Records every text the status element holds, in order, each with whether Journear's card (the vault frame) was on
 * show in the partner page at that moment.
 */
async function watchStatus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __said: { text: string; card: boolean }[] };
    w.__said = [];
    const el = document.querySelector('[data-hana-status]');
    if (!el) return;
    const frame = document.querySelector<HTMLIFrameElement>('iframe[data-hana-vault], iframe');
    const note = () => {
      const text = el.textContent ?? '';
      const shown = frame !== null && getComputedStyle(frame).display !== 'none' && frame.getBoundingClientRect().width > 1;
      if (w.__said.at(-1)?.text !== text) w.__said.push({ text, card: shown });
    };
    new MutationObserver(note).observe(el, { subtree: true, childList: true, characterData: true });
  });
}
const said = (page: Page): Promise<{ text: string; card: boolean }[]> => page.evaluate(() => [...(window as unknown as { __said: { text: string; card: boolean }[] }).__said]);

test.describe('what the page is told while the wallet loads; never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('walletLoading: false in the sign-in window, true while the wallet loads, false at the end; one event per change; walletReady() resolves with the sign-in’s addresses', async ({ page, google }) => {
    test.setTimeout(90_000);
    await partner({ page, google: google as never, label: 'QF' });
    expect(await loading(page)).toBe(false);
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const signin = await googleStart(page, 'login');
    // The sign-in window is open: signing in, not loading.
    expect(await page.evaluate(() => (window as any).e2e.hana.status)).toBe('logging_in');
    await closeOf(signin);
    await expect.poll(() => loading(page)).toBe(true);
    expect(await stages(page)).toContain('chain');
    expect(await changes(page)).toEqual([true]);
    expect((await peek(page, 'login'))?.state).toBe('pending');

    // Asked meanwhile, from no click: it waits for the wallet and opens no window.
    const windows = page.context().pages().length;
    await page.evaluate(() => void (window as any).e2e.run('ready', 'walletReady'));
    expect((await peek(page, 'ready'))?.state).toBe('pending');

    const wallet = await okValue<{ stellar: string; evm: string }>(page, 'login');
    await undelay();
    expect(await okValue(page, 'ready')).toEqual(wallet);
    expect(page.context().pages().length).toBe(windows);
    expect(await loading(page)).toBe(false);
    expect(await changes(page)).toEqual([true, false]);
    // Signed in: at once.
    await page.evaluate(() => void (window as any).e2e.run('readyAgain', 'walletReady'));
    expect(await okValue(page, 'readyAgain')).toEqual(wallet);
  });

  test('the quiet card (SDK 0.7.0 or later): the status says “Signing in…” and then “Signed in.”, both, with no card drawn at any moment; “Signed in.” is emptied a few seconds later', async ({ page, google }) => {
    test.setTimeout(90_000);
    await partner({ page, google: google as never, label: 'QQ' }, {}, QUIET);
    const status = page.locator('[data-hana-status]');
    await expect(page.getByRole('status').and(status)).toHaveCount(1);
    await expect(status).toHaveText('');
    await watchStatus(page);

    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const signin = await googleStart(page, 'login');
    await closeOf(signin);
    await expect.poll(() => loading(page)).toBe(true);
    await expect(status).toHaveText('Signing in…');
    await okValue(page, 'login');
    await undelay();
    await expect(status).toHaveText('Signed in.');
    expect(await loading(page)).toBe(false);
    // Said once: gone again a few seconds later (5 s in the SDK).
    await expect(status).toHaveText('', { timeout: 10_000 });

    const all = await said(page);
    expect(all.map((s) => s.text)).toEqual(['Signing in…', 'Signed in.', '']);
    expect(all.every((s) => !s.card)).toBe(true);
    // Nothing was drawn in the frame from the window closing to the wallet.
    expect((await cardShots(page)).every((shot) => shot === 'hidden')).toBe(true);
  });

  test('an older SDK’s one-line card (a page naming 0.6.0): a status in the page’s accessibility tree, only the approved strings, silent while Journear’s card is on show', async ({ page, google }) => {
    test.setTimeout(90_000);
    await partner({ page, google: google as never, label: 'QG' }, {}, OLD_SDK);
    const status = page.locator('[data-hana-status]');
    await expect(status).toHaveCount(1);
    // Hidden from the eye, not from assistive technology: found by its role.
    await expect(page.getByRole('status').and(status)).toHaveCount(1);
    await expect(status).toHaveAttribute('aria-live', 'polite');
    await expect(status).toHaveText('');
    const box = await status.boundingBox();
    expect(box === null || (box.width <= 1 && box.height <= 1)).toBe(true);
    await watchStatus(page);

    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const signin = await googleStart(page, 'login');
    await closeOf(signin);
    await expect.poll(() => loading(page)).toBe(true);
    await okValue(page, 'login');
    await undelay();
    await expect(card(page)).toBeHidden();
    await expect.poll(() => loading(page)).toBe(false);

    const all = await said(page);
    for (const s of all) {
      expect(['', ...APPROVED]).toContain(s.text);
      // Never over the card: its own frame speaks while it is on show.
      if (s.text !== '') expect(s.card).toBe(false);
    }
    const words = all.map((s) => s.text).filter((t) => t !== '');
    // In order, each at most once.
    expect(APPROVED.filter((t) => words.includes(t))).toEqual(words);
    test.info().annotations.push({ type: 'said', description: JSON.stringify(all) });
  });

  test('announce: false: no status element at all; the flag and the event work the same', async ({ page, google }) => {
    test.setTimeout(90_000);
    await partner({ page, google: google as never, label: 'QH' }, { announce: false });
    await expect(page.locator('[data-hana-status]')).toHaveCount(0);
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const signin = await googleStart(page, 'login');
    await closeOf(signin);
    await expect.poll(() => loading(page)).toBe(true);
    await okValue(page, 'login');
    await undelay();
    expect(await changes(page)).toEqual([true, false]);
    await expect(page.locator('[data-hana-status]')).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveCount(0);
  });
});
