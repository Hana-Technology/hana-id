// The shorter automatic-approvals window (simpler approvals piece 5, D1058), in a real browser, switched on: the e2e
// auth origin is routed to the switch-on pages (src/browser-routes.ts routeSimplerConsent; src/stack.ts
// SIMPLER_CONSENT_ENV is E2E_ENV with only the switch on), so the whole flow runs as usual: the partner page asks, the
// vault opens this window, and the partner gets `granted: true` or `false`. "More details" is closed at first; the red
// lines, the end time and the amounts come in the order of the design; opening it shows today's rows and the explorer
// links; the toggle never moves when pressed and no button ever comes under the pointer; the guard is unchanged.
// tests/consent.spec.ts keeps the switch off (E2E_ENV's own pages).
import { type Locator, type Page } from '@playwright/test';
import { routeSimplerConsent } from '../src/browser-routes.ts';
import { CONSENT_POLICIES, IMPOSTOR, OTHER, SODAX } from '../../../packages/web/test/auth/consent-fold-fixtures.ts';
import { approve, clickLauncher, closeAnswered, expect, login, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';

// Never retried (D985): the Allow guard through the fold's opening and closing, where a pass on a second try is a
// regression, not flakiness.
test.describe.configure({ retries: 0 });

const row = (popup: Page) => popup.locator('div.actions.decide');
const button = (popup: Page, name: string): Locator => popup.getByRole('button', { name, exact: true });
const toggle = (popup: Page) => popup.locator('details.request-details > summary.details-toggle');
const fold = (popup: Page) => popup.locator('details.request-details');

async function consentWindow(page: Page, policy: string, o: { rejectFirst?: boolean } = {}): Promise<Page> {
  await routeSimplerConsent(page.context(), o);
  await openPartner(page, await newApp({ settings: { autoApprovePolicy: CONSENT_POLICIES[policy] as never } }));
  await login(page);
  await runAction(page, 'consent', 'requestAutoApprove');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(row(popup)).toBeVisible();
  await settled(popup);
  return popup;
}

/**
 * Waits for the window's opening rise to end (the brand's modal animation, `jp-modal-in`: 320 ms from 10 px lower and
 * 98 % size), so a box measured afterwards is where it stays. Measured during it, everything on the card is still
 * moving into place: on a loaded machine the toggle was measured mid-rise and "moved" 3 to 6 px with no press involved.
 * An endless animation (a spinner) is not waited for.
 */
const settled = (popup: Page) =>
  popup.evaluate(() => Promise.all(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)).map((a) => a.finished)).then(() => undefined));

/** A box on screen (viewport coordinates). */
const boxOf = (l: Locator) => l.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});

/** How far a box moved, in CSS pixels (it doesn't: up to 2 px is WebKit's and Chromium's rounding of the scroll position). */
const moved = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Whether any of the window's buttons covers the viewport point (x, y), and what is under it. */
const underPointer = (popup: Page, x: number, y: number) =>
  popup.evaluate(({ x, y }) => {
    const over = [...document.querySelectorAll('div.actions.decide button')].some((b) => {
      const r = b.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
    const at = document.elementFromPoint(x, y);
    return { overButton: over, atButton: at?.closest('button') !== null && at?.closest('button') !== undefined };
  }, { x, y });

test('the fold is closed at first; the red lines, end time and amounts are in view, in order; opening it shows today’s rows and the explorer links', async ({ page }) => {
  const popup = await consentWindow(page, 'multi');
  await popup.setViewportSize({ width: 420, height: 680 });
  await expect(fold(popup)).not.toHaveAttribute('open');
  await expect(toggle(popup)).toHaveText('More details');
  await expect(popup.locator('details.request-details .details-body')).toBeHidden();
  // The explorer links are only in the fold: there, and out of reach while it is closed.
  await expect(popup.locator('a.explorer')).toHaveCount(4);
  await expect(popup.locator('details.request-details a.explorer')).toHaveCount(4);
  await expect(popup.getByRole('link', { name: 'View on Basescan' })).toHaveCount(0);

  // The order a person reads it in (top to bottom): the red lines, the amber line, the end time, the first network's
  // amounts and "No limit", the note, the toggle, the buttons.
  const ys = await popup.evaluate(() => {
    const y = (e: Element | null | undefined) => (e ? e.getBoundingClientRect().top + window.scrollY : Number.NaN);
    const view = document.querySelector('div.consent-simple')!;
    const dd = (term: string) => [...view.querySelectorAll(':scope > dl dt')].find((t) => t.textContent === term)?.nextElementSibling;
    const reds = [...view.querySelectorAll(':scope > .jp-alert-danger')];
    return [y(reds[0]), y(reds[1]), y(view.querySelector(':scope > .jp-alert-warning')), y(dd('Until')), y(dd('Most it can send each time')), y(dd('Tokens')), y(view.querySelector(':scope > .note.lingering')), y(view.querySelector(':scope > details > summary')), y(document.querySelector('div.actions.decide'))];
  });
  expect(ys.every((v) => Number.isFinite(v))).toBe(true);
  expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  // The end time is on the first screen (it is never pushed down by the programs any more).
  const until = popup.locator('div.consent-simple > dl dt', { hasText: 'Until' });
  await expect(until).toBeInViewport();

  // Opened: the label, how to stop, then today's rows with their explorer links (as tests/consent.spec.ts checks
  // them with the switch off).
  await toggle(popup).click();
  await expect(toggle(popup)).toHaveText('Hide details');
  const body = popup.locator('details.request-details .details-body');
  await expect(body.locator('p').first()).toHaveText('E2E Partner calls this “Swaps and deposits on Example”.');
  await expect(body).toContainText('You can stop this at any time from any Journear Passport window.');
  const lines = body.locator('.contracts p.contract');
  await expect(lines).toHaveCount(5);
  const verified = lines.nth(0);
  await expect(verified.locator('.verified')).toHaveText('✓ Sodax Asset Manager');
  await expect(verified).not.toContainText('Whatever the partner says');
  await expect(verified.locator('code')).toHaveText('0x348B…7Bc3');
  await expect(verified.locator('code')).toHaveAttribute('title', SODAX);
  const link = verified.getByRole('link', { name: 'View on Basescan' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', `https://basescan.org/address/${SODAX}`);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(lines.nth(2)).toContainText('Example vault · named by E2E Partner');
  await expect(lines.nth(2).getByRole('link')).toHaveAttribute('href', `https://basescan.org/address/${OTHER}`);
  await expect(lines.nth(3)).toContainText('Sodax Asset Manager · named by E2E Partner — not the Sodax Asset Manager Journear checked');
  await expect(lines.nth(3).locator('code')).toHaveAttribute('title', IMPOSTOR);
  // An unknown chain: the short address, no link.
  await expect(lines.nth(4)).toContainText('Example vault · named by E2E Partner');
  await expect(lines.nth(4).getByRole('link')).toHaveCount(0);
  await expect(body).toContainText('Action vote(address,uint256): can send to anyone');
  await expect(body).toContainText('0.001 ETH (1000000000000000 wei)');
  await expect(body).toContainText('or earlier if you sign out or stop it');
  await expect(body).toContainText('Approvals made under these rules go to E2E Partner.');
  // The red line's id stays on the line in view.
  await expect(popup.locator('details #red-reason')).toHaveCount(0);

  await toggle(popup).click();
  await expect(toggle(popup)).toHaveText('More details');
  await approve(popup, 'Allow');
  expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
  await closeAnswered(popup);
});

test('the toggle never moves when pressed, and after an open or a close no button is under the pointer (page scrolled to the bottom, a long fold)', async ({ page }) => {
  const popup = await consentWindow(page, 'multi');
  for (const size of [{ width: 420, height: 680 }, { width: 320, height: 680 }]) {
    await popup.setViewportSize(size);
    await popup.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const before = await boxOf(toggle(popup));
    const x = before.x + 20;
    const y = before.y + before.h / 2;
    await popup.mouse.move(x, y);
    // Open: the toggle stays where it was; the buttons move down, away from the pointer.
    await popup.mouse.down();
    await popup.mouse.up();
    await expect(fold(popup)).toHaveAttribute('open', '');
    const opened = await boxOf(toggle(popup));
    expect(moved(opened, before), 'the toggle moved').toBeLessThanOrEqual(2);
    expect(await underPointer(popup, x, y)).toEqual({ overButton: false, atButton: false });
    // Close, in place: the toggle stays; the buttons come back up, never past it.
    await popup.mouse.down();
    await popup.mouse.up();
    await expect(fold(popup)).not.toHaveAttribute('open');
    const closed = await boxOf(toggle(popup));
    expect(moved(closed, before), 'the toggle moved').toBeLessThanOrEqual(2);
    expect(await underPointer(popup, x, y)).toEqual({ overButton: false, atButton: false });

    // Open, then scroll until the toggle is at the top of the window and close it there: the page gets shorter than
    // the scroll, the browser scrolls back, and what lands under the pointer is content from above the toggle.
    await popup.mouse.down();
    await popup.mouse.up();
    await expect(fold(popup)).toHaveAttribute('open', '');
    await toggle(popup).evaluate((t) => window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 4));
    const top = await boxOf(toggle(popup));
    await popup.mouse.move(top.x + 20, top.y + top.h / 2);
    await popup.mouse.down();
    await popup.mouse.up();
    await expect(fold(popup)).not.toHaveAttribute('open');
    expect(await underPointer(popup, top.x + 20, top.y + top.h / 2)).toEqual({ overButton: false, atButton: false });
  }
  await button(popup, 'Don’t allow').click();
  expect(await okValue(page, 'consent')).toEqual({ granted: false });
});

test('the guard: Allow stays disabled through an open and a close in the first second, and a mouse that only clicks the toggle never turns it on', async ({ page }) => {
  const popup = await consentWindow(page, 'plain');
  const allow = button(popup, 'Allow');
  // In the first second: onto the toggle, open, close.
  const t = await boxOf(toggle(popup));
  await popup.mouse.move(t.x + 20, t.y + t.h / 2, { steps: 2 });
  await popup.mouse.down();
  await popup.mouse.up();
  await popup.mouse.down();
  await popup.mouse.up();
  await expect(allow).toBeDisabled();
  // After the second: clicks in place on the toggle (open, close, open, close) never arm it.
  await popup.waitForTimeout(1_100);
  for (let i = 0; i < 4; i++) {
    await popup.mouse.down();
    await popup.mouse.up();
  }
  await expect(allow).toBeDisabled();
  await expect(popup.locator('#guard-hint')).toContainText('Allow turns on when you move your mouse.');
  // A real move turns it on; Allow then answers as before.
  await approve(popup, 'Allow');
  expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
});

test('the guard by keyboard only: Tab to the toggle, Enter opens it, Tab on to Allow, the dwell, then Enter allows', async ({ page, browserName }) => {
  // WebKit's Tab skips buttons and links unless the person turns on full keyboard access (as Safari does): its
  // keyboard path is the other browsers'.
  test.skip(browserName === 'webkit', 'WebKit tabs only to fields by default');
  const popup = await consentWindow(page, 'plain');
  await popup.waitForTimeout(1_100);
  // Tab until the toggle has focus (page order: the toggle comes before the buttons).
  for (let i = 0; i < 20 && !(await toggle(popup).evaluate((e) => e === document.activeElement)); i++) await popup.keyboard.press('Tab');
  await expect(toggle(popup)).toBeFocused();
  await popup.keyboard.press('Enter');
  await expect(fold(popup)).toHaveAttribute('open', '');
  expect(await page.evaluate(() => (window as any).e2e.peek?.('consent') ?? null)).not.toEqual({ state: 'done' });
  // Tab on through the fold's links to "Don't allow", then to Allow.
  for (let i = 0; i < 20 && !(await button(popup, 'Allow').evaluate((e) => e === document.activeElement)); i++) await popup.keyboard.press('Tab');
  await expect(button(popup, 'Allow')).toBeFocused();
  await expect(button(popup, 'Allow')).toBeEnabled();
  await popup.waitForTimeout(600);
  await popup.keyboard.press('Enter');
  expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
});

test('with "Reject" first on too: a red policy shows "Don’t allow" filled and "Allow anyway" outlined, the same with the fold open', async ({ page }) => {
  const popup = await consentWindow(page, 'red', { rejectFirst: true });
  const forms = () => row(popup).evaluate((r) => ({ form: r.getAttribute('data-form'), buttons: [...r.querySelectorAll('button')].map((b) => [b.textContent, b.classList.contains('jp-btn-primary')]) }));
  const red = { form: 'red', buttons: [['Don’t allow', true], ['Allow anyway', false]] };
  expect(await forms()).toEqual(red);
  await expect(button(popup, 'Allow anyway')).toHaveAttribute('aria-describedby', 'red-reason guard-hint');
  await expect(popup.locator('div.consent-simple > #red-reason')).toBeVisible();
  await toggle(popup).click();
  expect(await forms()).toEqual(red);
  await toggle(popup).click();
  await approve(popup, 'Allow anyway');
  expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
});

for (const policy of ['multi', 'stellar-red-and-evm']) {
  test(`at 320 px nothing scrolls sideways, closed or open: ${policy}`, async ({ page }) => {
    const popup = await consentWindow(page, policy);
    await popup.setViewportSize({ width: 320, height: 680 });
    const sideways = () => popup.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(await sideways(), 'closed').toBe(false);
    await toggle(popup).click();
    expect(await sideways(), 'open').toBe(false);
    await button(popup, 'Don’t allow').click();
    expect(await okValue(page, 'consent')).toEqual({ granted: false });
  });
}
