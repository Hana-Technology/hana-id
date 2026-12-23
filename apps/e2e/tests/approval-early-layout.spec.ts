// The approval window's layout while the wallet loads (D1245), switched on, in a real browser with the real vault, SDK
// and pages: the e2e vault and auth origins are routed to EARLY_LAYOUT_ENV's (src/browser-routes.ts routeEarlyLayout;
// src/stack.ts), which is E2E_ENV with only the switch on.
//
// - a click on Sign, or prepareApproval(), while the wallet loads: the window has who is asking, grey bars, Cancel and a
//   picture of Approve; then the same window shows the request, and nothing the person could press has moved;
// - Cancel, or closing the window, refuses the request that follows by itself, once, with no button on the page;
// - in the minutes of a deploy one side is old: the wait's words alone, or the layout with a grey header, both working.
// With the switch off (every other spec), tests/quiet-signin-wait.spec.ts holds the window as it was.
//
// POST /v1/login is delayed by a fixed time (as a real derivation takes), never held on the test's own steps.
// Pictures, only with HANA_SHOTS_DIR set: the layout and the request that follows, on three sizes, light and dark.
import type { Page } from '@playwright/test';
import { routeEarlyLayout } from '../src/browser-routes.ts';
import { EVM_CHAIN_ID } from '../src/stack.ts';
import { LOGIN_ENDPOINT, animationsDone, approve, clickAction, closeOf, errorOf, expect, fontsLoaded, newApp, okValue, openPartner, peek, reject, runAction, test } from './fixtures.ts';
import { card, delay, googleStart, newSub } from './instant-signin-steps.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
/** How long POST /v1/login takes here: room for a person's click on Sign and the window's hello. */
const DERIVE_MS = 6_000;
const TEXT = 'Confirm my quote: 25 USDC for about 98 XLM.';
const TX = { type: '0x2', chainId: `0x${EVM_CHAIN_ID.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: '0x000000000000000000000000000000000000dEaD', value: '0x2386f26fc10000', data: '0x' };
const SIZES = { popup: { width: 420, height: 680 }, phone: { width: 390, height: 760 }, tablet: { width: 820, height: 900 } } as const;

type Google = { accounts: unknown[] };

/** A page whose sign-in window has just closed and whose wallet is loading, on the switch-on vault and pages. */
async function loading(page: Page, google: Google, label: string, only?: 'vault' | 'auth'): Promise<() => Promise<void>> {
  await routeEarlyLayout(page.context(), only ? { only } : {});
  const sub = newSub();
  google.accounts = [{ sub, label, email: `e2e-${label.toLowerCase()}-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  await openPartner(page, await newApp({ loginMethods: 'google,email' }));
  const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
  await closeOf(await googleStart(page, 'login'));
  expect((await peek(page, 'login'))?.state).toBe('pending');
  return undelay;
}

async function windowOf(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  const opened = page.waitForEvent('popup');
  await clickAction(page, name, action, ...args);
  return opened;
}

const layout = (win: Page) => win.locator('.panel.waited');
const cancel = (win: Page) => win.getByRole('button', { name: 'Cancel', exact: true });

/** The two places in the button row (Cancel, then Reject; the picture, then Approve), to the pixel. */
const places = (win: Page): Promise<number[][]> =>
  win.locator('.actions.decide').evaluate((row) => [...row.children].map((c) => c.getBoundingClientRect()).map((b) => [b.x, b.y + scrollY, b.width, b.height].map((n) => Math.round(n))));

test.describe('the layout while the wallet loads', () => {
  // Calls that overlap a sign-in: a pass on a second try has lost the race once.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  for (const [kind, size] of [['message', 'popup'], ['message', 'phone'], ['message', 'tablet'], ['transaction', 'popup'], ['transaction', 'phone']] as const) {
    test(`a ${kind}, ${size}: the layout at once; the request fills it in with the buttons where they were; Approve waits for its guard; it is signed`, async ({ page, google }) => {
      test.setTimeout(90_000);
      const undelay = await loading(page, google as never, 'EL');
      const win = await windowOf(page, 'sign', 'prepared', kind === 'message' ? TEXT : TX);
      await win.setViewportSize(SIZES[size]);
      await expect(layout(win)).toBeVisible();
      await expect(win.locator('header.app .app-name')).toContainText('From');
      await expect(win.locator('header.app .origin')).not.toBeEmpty();
      await expect(win.locator('.early-request')).toHaveText('Your account');
      // Cancel is the one thing to press; the picture of Approve is not a button, and pressing its place does nothing.
      await expect(win.getByRole('button')).toHaveCount(1);
      await expect(cancel(win)).toBeVisible();
      await expect(win.getByText('Almost ready…').first()).toBeVisible();
      await animationsDone(win);
      await fontsLoaded(win);
      const before = await places(win);
      expect(before).toHaveLength(2);
      const [x, y, w, h] = before[1] as [number, number, number, number];
      await win.mouse.move(x + 4, y + 4);
      await win.mouse.click(x + w / 2, y + h / 2);
      expect((await peek(page, 'sign'))?.state).toBe('pending');
      // The page never scrolls sideways, and the buttons are in the window.
      expect(await win.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(y + h).toBeLessThanOrEqual(SIZES[size].height);

      await okValue(page, 'login');
      await undelay();
      const button = win.getByRole('button', { name: 'Approve', exact: true });
      await expect(button).toBeVisible();
      await expect(win.locator('.early-request')).toHaveCount(0);
      await expect(win.locator('.own-account')).toBeVisible();
      if (kind === 'message') await expect(win.getByText(TEXT).first()).toBeVisible();
      await expect(button.locator('.spin')).toHaveCount(0);
      await animationsDone(win);
      if (await win.evaluate(() => document.documentElement.scrollHeight <= innerHeight)) expect(await places(win)).toEqual(before);
      else expect(kind).toBe('transaction');
      await approve(win);
      const signed = await okValue<{ valid?: boolean; raw?: string }>(page, 'sign');
      if (kind === 'message') expect(signed.valid).toBe(true);
      else expect(signed.raw).toMatch(/^0x02/u);
    });
  }

  test('a click on Sign without prepareApproval(): the same layout, and Reject in it is a rejection', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EM');
    const win = await windowOf(page, 'sign', 'stellarSignMessage', TEXT);
    await expect(cancel(win)).toBeVisible();
    await okValue(page, 'login');
    await undelay();
    await expect(win.getByRole('button', { name: 'Reject', exact: true })).toBeVisible();
    await reject(win);
    expect(await errorOf(page, 'sign')).toMatchObject({ code: 4001, reason: 'rejected' });
  });

  for (const how of ['Cancel', 'closing the window'] as const) {
    test(`${how}: the request that follows by itself is refused once, with no button on the page; a new click asks again`, async ({ page, google }) => {
      test.setTimeout(90_000);
      const undelay = await loading(page, google as never, 'EN');
      const win = await windowOf(page, 'sign', 'prepared', TEXT);
      await expect(cancel(win)).toBeVisible();
      if (how === 'Cancel') {
        const closed = closeOf(win);
        await cancel(win).click();
        await closed;
      } else await win.close();
      // The sign-in goes on.
      await okValue(page, 'login');
      await undelay();
      expect(await errorOf(page, 'sign')).toMatchObject({ code: 4001, reason: 'rejected' });
      await expect(card(page).filter({ hasText: 'Review in Journear Passport' })).toHaveCount(0);
      const again = await windowOf(page, 'again', 'personalSign', TEXT);
      await approve(again);
      expect(await okValue(page, 'again')).toMatchObject({ valid: true });
    });
  }

  test('Cancel on a waiting signing call: refused 4001 at once, and the next request without a click gets the page’s button', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EO');
    const win = await windowOf(page, 'sign', 'stellarSignMessage', TEXT);
    const closed = closeOf(win);
    await cancel(win).click();
    await closed;
    expect((await errorOf(page, 'sign')).code).toBe(4001);
    await okValue(page, 'login');
    await undelay();
    // Refused once by the same Cancel at most; the one after it is asked.
    await runAction(page, 'first', 'personalSign', TEXT);
    expect(await errorOf(page, 'first')).toMatchObject({ code: 4001, reason: 'rejected' });
    await runAction(page, 'second', 'personalSign', TEXT);
    await expect(card(page)).toContainText('Review in Journear Passport');
  });

  test('new pages with an old vault: the layout with a grey header, then the request', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EP', 'auth');
    const win = await windowOf(page, 'sign', 'prepared', TEXT);
    await expect(cancel(win)).toBeVisible();
    await expect(win.locator('header.app.early-head')).toBeAttached();
    await okValue(page, 'login');
    await undelay();
    await expect(win.locator('header.app .app-name')).toContainText('From');
    await approve(win);
    expect(await okValue(page, 'sign')).toMatchObject({ valid: true });
  });

  test('old pages with a new vault: the wait’s words alone, then the request, as before', async ({ page, google }) => {
    test.setTimeout(90_000);
    const undelay = await loading(page, google as never, 'EQ', 'vault');
    const win = await windowOf(page, 'sign', 'prepared', TEXT);
    await expect(win.getByRole('heading', { name: 'Almost ready…' })).toBeVisible();
    await expect(win.getByRole('button')).toHaveCount(0);
    await okValue(page, 'login');
    await undelay();
    await approve(win);
    expect(await okValue(page, 'sign')).toMatchObject({ valid: true });
  });
});

// Every browser: this is about which presses each one reports, on a button that is off too. The clock is the test's own
// (it moves only when told to), so the time between two presses is 200 ms on any machine.
test.describe('impatient presses on Approve', () => {
  test.describe.configure({ retries: 0 });
  for (const input of ['mouse', 'touch'] as const) {
    test.describe(input, () => {
      if (input === 'touch') test.use({ hasTouch: true });
      test(`${input}: presses every 200 ms that run on from the picture of Approve never approve the request; after a pause it is approved as usual`, async ({ page, google }) => {
        test.setTimeout(120_000);
        const undelay = await loading(page, google as never, input === 'mouse' ? 'EI' : 'ET');
        const win = await windowOf(page, 'sign', 'prepared', TX);
        await expect(cancel(win)).toBeVisible();
        await animationsDone(win);
        const [x, y, w, h] = (await places(win))[1] as [number, number, number, number];
        await page.clock.install({ time: Date.now() });
        await page.clock.pauseAt(Date.now() + 1_000);
        let n = 0;
        const press = async () => {
          await page.clock.runFor(200);
          n += 1;
          const at = [x + w / 2 + (n % 2), y + h / 2] as const;
          if (input === 'touch') return win.touchscreen.tap(...at);
          await win.mouse.move(...at);
          await win.mouse.click(...at);
        };
        const button = win.getByRole('button', { name: 'Approve', exact: true });
        await expect(async () => {
          await press();
          expect(await button.count()).toBe(1);
        }).toPass({ timeout: 60_000, intervals: [50] });
        await undelay();
        expect((await places(win))[1]).toEqual([x, y, w, h]);
        for (let i = 0; i < 25; i++) await press();
        expect(win.isClosed()).toBe(false);
        await expect(button).toBeDisabled();
        await expect(win.locator('#guard-hint')).toHaveText('One moment…');
        expect((await peek(page, 'sign'))?.state).toBe('pending');

        // The pause. Then a move (or a first tap) turns it on, and a press approves.
        await page.clock.runFor(1_000);
        if (input === 'touch') await win.touchscreen.tap(20, 200);
        else {
          await win.mouse.move(100, 200);
          await win.mouse.move(120, 210, { steps: 3 });
        }
        await expect(button).toBeEnabled();
        if (input === 'touch') await win.touchscreen.tap(x + w / 2, y + h / 2);
        else await win.mouse.click(x + w / 2, y + h / 2);
        await page.clock.resume();
        expect((await okValue<{ raw: string }>(page, 'sign')).raw).toMatch(/^0x02/u);
      });
    });
  }
});

test.describe('pictures', () => {
  test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  for (const kind of ['message', 'transaction'] as const) {
    test(`the layout, then the ${kind}`, async ({ page, google }) => {
      test.setTimeout(120_000);
      const undelay = await loading(page, google as never, 'ES');
      const win = await windowOf(page, 'sign', 'prepared', kind === 'message' ? TEXT : TX);
      await expect(cancel(win)).toBeVisible();
      const all = async (name: string) => {
        for (const [size, box] of Object.entries(SIZES)) {
          await win.setViewportSize(box);
          for (const colorScheme of ['light', 'dark'] as const) {
            await win.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
            await win.screenshot({ path: `${SHOTS}/${kind}-${name}-${size}-${colorScheme}.png`, animations: 'disabled' });
          }
        }
      };
      await all('1-waiting');
      await okValue(page, 'login');
      await undelay();
      await expect(win.locator('.own-account')).toBeVisible();
      await win.waitForTimeout(1_200);
      await all('2-request');
    });
  }
});
