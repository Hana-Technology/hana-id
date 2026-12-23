// A message shown while the wallet loads (D1245, the second part), in a real browser with the real vault, SDK and
// pages, on EARLY_LAYOUT_ENV (tests/approval-early-layout.spec.ts):
// - this stack's SDK hands the message over in the click: the waiting window has its whole text at once, a grey bar for
//   the account and a picture of Approve; when the wallet is there only the account changes, nothing moves, and what is
//   signed is what was shown;
// - Reject in it is 4001; with an old vault, or old pages, the message shows once the wallet is there, as before.
//
// POST /v1/login is delayed by a fixed time (as a real derivation takes), never held on the test's own steps.
// Pictures, only with HANA_SHOTS_DIR set.
import type { Page } from '@playwright/test';
import { routeEarlyLayout } from '../src/browser-routes.ts';
import { LOGIN_ENDPOINT, animationsDone, approve, clickAction, closeOf, errorOf, expect, fontsLoaded, newApp, okValue, openPartner, peek, test } from './fixtures.ts';
import { card, delay, googleStart, newSub } from './instant-signin-steps.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const DERIVE_MS = 6_000;
const TEXT = 'Confirm my quote: 25 USDC for about 98 XLM.';
const SIZES = { popup: { width: 420, height: 680 }, phone: { width: 390, height: 760 }, tablet: { width: 820, height: 900 } } as const;
const ACTIONS = { evm: ['evmSignMessage', TEXT], stellar: ['stellarSignMessage', TEXT], near: ['nearSignMessage', TEXT, 'app.example'] } as const;

async function loading(page: Page, google: { accounts: unknown[] }, label: string, only?: 'vault' | 'auth'): Promise<() => Promise<void>> {
  await routeEarlyLayout(page.context(), only ? { only } : {});
  const sub = newSub();
  google.accounts = [{ sub, label, email: `e2e-${label.toLowerCase()}-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  await openPartner(page, await newApp({ loginMethods: 'google,email' }));
  const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
  await closeOf(await googleStart(page, 'login'));
  expect((await peek(page, 'login'))?.state).toBe('pending');
  return undelay;
}
async function sign(page: Page, chain: keyof typeof ACTIONS): Promise<Page> {
  const [action, ...args] = ACTIONS[chain];
  const opened = page.waitForEvent('popup');
  await clickAction(page, 'sign', action, ...args);
  return opened;
}
/** Where everything the person reads or presses is, to the pixel. */
const places = (win: Page): Promise<Record<string, number[]>> =>
  win.evaluate(() =>
    Object.fromEntries(
      ['header.app', '.account-facts', '.summary-headline', 'pre.message', '.message-agree', '.details-toggle', '.actions.decide > :first-child', '.actions.decide > :last-child', '.guard-hint-box'].map((q) => {
        const b = document.querySelector(q)?.getBoundingClientRect();
        return [q, b ? [b.x, b.y + scrollY, b.width, b.height].map((n) => Math.round(n)) : []];
      }),
    ),
  );

test.describe('a message while the wallet loads', () => {
  // Calls that overlap a sign-in: a pass on a second try has lost the race once.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  for (const [chain, size] of [['evm', 'popup'], ['evm', 'phone'], ['evm', 'tablet'], ['stellar', 'popup'], ['near', 'popup']] as const) {
    test(`${chain}, ${size}: the whole text at once and no account; then the account, with nothing moved; what is signed is what was shown`, async ({ page, google }) => {
      test.setTimeout(90_000);
      const undelay = await loading(page, google as never, 'EV');
      const win = await sign(page, chain);
      await win.setViewportSize(SIZES[size]);
      await expect(win.locator('pre.message')).toHaveText(TEXT);
      expect((await peek(page, 'login'))?.state).toBe('pending');
      await expect(win.locator('.account-facts .early-bar')).toBeVisible();
      await expect(win.locator('.own-account')).toHaveCount(0);
      await expect(win.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();
      await expect(win.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
      await expect(win.getByText('Almost ready…').first()).toBeVisible();
      await animationsDone(win);
      await fontsLoaded(win);
      const before = await places(win);
      for (const [q, at] of Object.entries(before)) expect(at, q).toHaveLength(4);
      const [x, y, w, h] = before['.actions.decide > :last-child'] as [number, number, number, number];
      await win.mouse.click(x + w / 2, y + h / 2);
      expect((await peek(page, 'sign'))?.state).toBe('pending');

      await okValue(page, 'login');
      await undelay();
      await expect(win.locator('.own-account')).toBeVisible();
      await expect(win.locator('pre.message')).toHaveText(TEXT);
      await animationsDone(win);
      expect(await places(win)).toEqual(before);
      await approve(win);
      const signed = await okValue<{ valid?: boolean }>(page, 'sign');
      if (chain === 'evm') expect(signed.valid).toBe(true);
      else expect(signed).toBeTruthy();
      await expect(card(page).filter({ hasText: 'Review in Journear Passport' })).toHaveCount(0);
    });
  }

  test('a popup zoomed to 400%, scrolled down: Approve still turns on, and the window scrolls back at most once', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EU');
    const win = await sign(page, 'evm');
    // 420 × 680 at 400%.
    await win.setViewportSize({ width: 105, height: 170 });
    await expect(win.locator('pre.message')).toHaveText(TEXT);
    await win.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect(win.locator('.own-account')).toBeVisible({ timeout: 30_000 });
    await undelay();
    let i = 0;
    await expect(async () => {
      await win.mouse.move(20 + (i++ % 30), 60);
      expect(await win.getByRole('button', { name: 'Approve', exact: true }).isEnabled({ timeout: 100 })).toBe(true);
    }).toPass({ timeout: 30_000, intervals: [40] });
    // The person scrolls down again, and stays there.
    const down = await win.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight);
      return scrollY;
    });
    await animationsDone(win);
    expect(await win.evaluate(() => scrollY)).toBe(down);
    await approve(win);
    expect(await okValue(page, 'sign')).toMatchObject({ valid: true });
  });

  test('pinch-zoomed on the message: the account is brought to the part on screen before Approve turns on', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EP');
    const win = await sign(page, 'evm');
    await win.setViewportSize(SIZES.phone);
    await expect(win.locator('pre.message')).toHaveText(TEXT);
    const cdp = await win.context().newCDPSession(win);
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZES.phone, deviceScaleFactor: 1, mobile: true });
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 3 });
    const where = () =>
      win.evaluate(() => {
        const v = visualViewport!;
        const b = document.querySelector('.own-account, .account-facts .early-bar')!.getBoundingClientRect();
        return { zoom: v.scale, seen: b.top >= v.offsetTop && b.bottom <= v.offsetTop + v.height && b.left >= v.offsetLeft && b.right <= v.offsetLeft + v.width };
      });
    await win.locator('.details-toggle, .request-details').first().evaluate((e) => e.scrollIntoView({ block: 'end' }));
    expect(await where()).toEqual({ zoom: 3, seen: false });
    await expect(win.locator('.own-account')).toBeAttached({ timeout: 30_000 });
    await undelay();
    const button = win.getByRole('button', { name: 'Approve', exact: true });
    let i = 0;
    await expect(async () => {
      await win.mouse.move(20 + (i++ % 30), 60);
      expect(await button.isEnabled({ timeout: 100 })).toBe(true);
    }).toPass({ timeout: 30_000, intervals: [40] });
    expect(await where()).toEqual({ zoom: 3, seen: true });
  });

  for (const size of ['popup', 'phone'] as const) {
    test(`a long message scrolled to its buttons, ${size}: the window goes back to the top for the account, and Approve turns on only with it in view`, async ({ page, google }) => {
      test.setTimeout(90_000);
      const undelay = await loading(page, google as never, 'EZ');
      const opened = page.waitForEvent('popup');
      await clickAction(page, 'sign', 'evmSignMessage', Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of the terms.`).join('\n'));
      const win = await opened;
      await win.setViewportSize(SIZES[size]);
      await expect(win.locator('pre.message')).toContainText('Line 90 of the terms.');
      await win.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await expect(win.locator('.account-facts')).not.toBeInViewport();
      // Where the account is each time Approve is on.
      await win.evaluate(() => {
        const log: boolean[] = [];
        new MutationObserver(() => {
          const b = document.querySelector<HTMLButtonElement>('button.primary');
          const own = document.querySelector('.own-account')?.getBoundingClientRect();
          if (b && !b.disabled) log.push(own !== undefined && own.top >= 0 && own.bottom <= innerHeight);
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
        (window as unknown as Record<string, unknown>).__log = log;
      });

      // The mouse keeps moving from before the account comes until Approve is on.
      const button = win.getByRole('button', { name: 'Approve', exact: true });
      let n = 0;
      await expect(async () => {
        n += 1;
        await win.mouse.move(40 + (n % 30), 200 + (n % 7));
        expect(await button.isEnabled({ timeout: 100 })).toBe(true);
      }).toPass({ timeout: 60_000, intervals: [40] });
      await undelay();
      expect(await win.evaluate(() => (window as unknown as { __log: boolean[] }).__log[0])).toBe(true);
      await expect(win.locator('.own-account')).toBeInViewport({ ratio: 1 });
      await okValue(page, 'login');
      await button.scrollIntoViewIfNeeded();
      await approve(win);
      expect(await okValue(page, 'sign')).toMatchObject({ valid: true });
    });
  }

  test('Reject while the wallet loads: 4001 at once, the window closes, the sign-in goes on and nothing asks again', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EW');
    const win = await sign(page, 'evm');
    await expect(win.locator('pre.message')).toHaveText(TEXT);
    const closed = closeOf(win);
    await win.getByRole('button', { name: 'Reject', exact: true }).click();
    await closed;
    expect(await errorOf(page, 'sign')).toMatchObject({ code: 4001 });
    await okValue(page, 'login');
    await undelay();
    await expect(card(page).filter({ hasText: 'Review in Journear Passport' })).toHaveCount(0);
  });

  for (const [old, only] of [['an old vault', 'auth'], ['old pages', 'vault']] as const) {
    test(`with ${old}: the text comes once the wallet is there, and is signed`, async ({ page, google }) => {
      test.setTimeout(90_000);
      const undelay = await loading(page, google as never, 'EX', only);
      const win = await sign(page, 'evm');
      await expect(win.getByText('Almost ready…').first()).toBeVisible();
      await expect(win.locator('pre.message')).toHaveCount(0);
      await okValue(page, 'login');
      await undelay();
      await expect(win.locator('pre.message')).toHaveText(TEXT);
      await approve(win);
      expect(await okValue(page, 'sign')).toMatchObject({ valid: true });
    });
  }
});

test.describe('pictures', () => {
  test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test('the message, then its account', async ({ page, google }) => {
    test.setTimeout(120_000);
    const undelay = await loading(page, google as never, 'EY');
    const win = await sign(page, 'evm');
    await expect(win.locator('pre.message')).toBeVisible();
    const all = async (name: string) => {
      for (const [size, box] of Object.entries(SIZES)) {
        await win.setViewportSize(box);
        for (const colorScheme of ['light', 'dark'] as const) {
          await win.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          await win.screenshot({ path: `${SHOTS}/early-message-${name}-${size}-${colorScheme}.png`, animations: 'disabled' });
        }
      }
    };
    await all('1-loading');
    await okValue(page, 'login');
    await undelay();
    await expect(win.locator('.own-account')).toBeVisible();
    await win.waitForTimeout(1_200);
    await all('2-ready');
  });
});
