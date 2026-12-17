// The test-app badge (2026-12-08, the Tech Lead's ok of that day): in a real browser, in all three, a test
// app's request window has a small "Sandbox" badge (the Tech Lead's word, 2026-12-08) right after the app's name instead
// of the long test-app notes; the note about the app is in the closed fold ("More details"); every note about the request itself stays in view (the amber
// line of typed data naming no network and its test-app note; the real-money demo's red banner and its why line). The
// badge has words and a name for screen readers, wraps whole beside a long name at 320 px without overflowing or
// meeting "2 of 2", reads in light and dark (contrast measured), doesn't move under reduced motion, and never moves
// Reject or Approve: it is there from the first frame. After the security review of PR 232: the badge is its own
// element after the name's paragraph and screen readers hear "Sandbox, marked by Journear Passport: …"; a relayed NEAR
// call keeps the test-app note in view (D729); a stored name with the badge's words reads "Unnamed app".
import { type Locator, type Page } from '@playwright/test';
import { type NearAction, base64Encode, encodeNearDelegateAction, nearImplicitPublicKey } from '@hana-id/core';
import { E2E_STAMPS, EVM_CHAIN_ID, NEAR_RPC } from '../src/stack.ts';
import { animationsDone, approve, clickLauncher, closeAnswered, expect, login, newApp, newLiveApp, okValue, openPartner, runAction, test } from './fixtures.ts';

const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
const TEST_APP_NOTE = 'Test app: test money only. Don’t keep real money in this account.';
const DEMO_NOTE_START = 'This app is a test version with Journear’s real-money demo on.';
const DEMO_DETAILS = 'Test app with Journear’s real-money demo on: real-money requests on Base, Arbitrum and Stellar, up to $9.99 each, always ask you first. Other real networks are refused. Its keys are test keys, so keep only small amounts in this account.';
const evmTx = () => ({
  type: '0x2',
  chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
  nonce: '0x0',
  gas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: RECIPIENT,
  value: `0x${(10n ** 16n).toString(16)}`,
  data: '0x',
});
const typedNoNetwork = JSON.stringify({
  types: { EIP712Domain: [{ name: 'name', type: 'string' }], Hello: [{ name: 'text', type: 'string' }] },
  primaryType: 'Hello',
  domain: { name: 'Stamp Trail' },
  message: { text: 'Hello from Stamp Trail' },
});

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  return popup;
}

const badge = (popup: Page): Locator => popup.locator('header.app-head .app-line > .test-app-badge');

/** WCAG's contrast ratio of two computed `rgb(…)` colours (opaque ones: the badge's are). */
function contrast(fg: string, bg: string): number {
  const lum = (c: string) => {
    const [r, g, b] = (c.match(/[\d.]+/gu) ?? []).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

test('a plain test app’s transfer: the badge in view, in words, with its meaning for screen readers; the note in the closed fold', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await expect(badge(popup)).toBeVisible();
  await expect(badge(popup)).toHaveText(/^Sandbox/u);
  // At the header's right edge, on the name's first line (the Tech Lead, 2026-12-08); with no "2 of 2" the website
  // runs under it, on one line.
  await animationsDone(popup);
  const at = await popup.evaluate(() => {
    const head = document.querySelector('header.app-head')!;
    const cs = getComputedStyle(head);
    const r = (sel: string) => head.querySelector(sel)!.getBoundingClientRect().toJSON() as DOMRect;
    return { edge: head.getBoundingClientRect().right - Number.parseFloat(cs.paddingRight) - Number.parseFloat(cs.borderRightWidth), badge: r('.test-app-badge'), name: r('p.app-name'), site: r('p.origin'), lineHeight: Number.parseFloat(getComputedStyle(head.querySelector('p.origin')!).lineHeight) };
  });
  expect(Math.abs(at.badge.right - at.edge)).toBeLessThanOrEqual(1);
  expect(Math.abs(at.badge.top - at.name.top)).toBeLessThanOrEqual(2);
  expect(at.name.right).toBeLessThanOrEqual(at.badge.left);
  expect(at.site.height).toBeLessThan(at.lineHeight * 1.5);
  // What screen readers hear: the app's name, then the badge's meaning (its shown words are hidden from them).
  await expect(popup.locator('header.app-head .app-line')).toMatchAriaSnapshot(`
    - paragraph:
      - text: From
      - strong: E2E Partner
    - text: "Sandbox, marked by Journear Passport: test app, test money only"
  `);
  // The long paragraph is gone; the note is in the closed fold, after the account, word for word.
  await expect(popup.locator('.note.test-app')).toHaveCount(0);
  const line = popup.getByText(TEST_APP_NOTE, { exact: true });
  await expect(line).toBeHidden();
  await popup.getByText('More details', { exact: true }).click();
  await expect(line).toBeVisible();
  expect(await line.evaluate((p) => p.previousElementSibling?.matches('dl.your-account') ?? false)).toBe(true);
  await approve(popup);
  await okValue(page, 'send');
  await closeAnswered(popup);
});

test('a live app’s window has no badge', async ({ page }) => {
  await openPartner(page, await newLiveApp(), { live: true });
  await login(page);
  const popup = await popupFor(page, 'msg', 'personalSign', 'hello');
  await expect(popup.locator('.test-app-badge')).toHaveCount(0);
  await expect(popup.getByText('Sandbox', { exact: false })).toHaveCount(0);
  await expect(popup.getByText('Test app', { exact: false })).toHaveCount(0);
});

test('a relayed NEAR call: the test-app note stays in view, word for word (D729; after the security review of PR 232)', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;
  await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'e2e_near_activate', params: { account_id: near } }) });
  const height = 200_000_000n;
  const collect: NearAction = { type: 'functionCall', methodName: 'collect', args: new TextEncoder().encode('{"stamp":"arrival"}'), gas: 30_000_000_000_000n, deposit: 0n };
  const delegate = encodeNearDelegateAction({ senderId: near, receiverId: E2E_STAMPS, actions: [collect], nonce: (height - 1n) * 1_000_000n + 5n, maxBlockHeight: height + 100n, publicKey: { type: 'ed25519', bytes: nearImplicitPublicKey(near) } });
  const popup = await popupFor(page, 'delegate', 'nearSignDelegate', base64Encode(delegate));
  await expect(popup.locator('.note.test-app')).toHaveText(TEST_APP_NOTE);
  await expect(popup.locator('.note.test-app')).toBeVisible();
  await expect(badge(popup)).toBeVisible();
  await expect(popup.locator('.test-app-details')).toHaveCount(0);
});

test('a live app whose stored name has the badge’s words reads “Unnamed app”, with no badge (after the security review of PR 232)', async ({ page }) => {
  await openPartner(page, await newLiveApp({ name: 'Coffee Club Sandbox: test app, test money only' }), { live: true });
  await login(page);
  const popup = await popupFor(page, 'msg', 'personalSign', 'hello');
  await expect(popup.locator('header.app-head p.app-name strong')).toHaveText('Unnamed app');
  await expect(popup.locator('.test-app-badge')).toHaveCount(0);
  await expect(popup.getByText('Sandbox', { exact: false })).toHaveCount(0);
});

test('typed data naming no network: the amber line and the test-app note about this signature stay in view, beside the badge', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'typed0', 'ethSignTypedData', typedNoNetwork);
  await expect(popup.locator('.risk-box.warning-box')).toContainText('This signature names no network, so it may work on any of them, real-money ones included.');
  await expect(popup.locator('.risk-box.warning-box')).toBeVisible();
  await expect(popup.getByText('Test app, but this signature isn’t limited to test money. Don’t keep real money in this account.', { exact: true })).toBeVisible();
  await expect(popup.locator('header.app-head .app-line')).toMatchAriaSnapshot(`
    - paragraph:
      - text: From
      - strong: E2E Partner
    - text: "Sandbox, marked by Journear Passport: test app, don’t keep real money in this account"
  `);
  await expect(popup.getByText('test money only', { exact: false })).toHaveCount(0);
});

test('the real-money demo: a test-money request has the badge and the demo’s line in the fold; a real-money one keeps the red banner and its why line', async ({ page }) => {
  test.setTimeout(120_000);
  await page.context().route('https://horizon.stellar.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ balances: [{ asset_type: 'native', balance: '25.0000000' }] }) }),
  );
  await page.context().route('https://mainnet.base.org/**', (route) => route.fulfill({ status: 500, body: 'not in this test' }));
  await openPartner(page, await newApp({ mainnetDemo: true }));
  await login(page);
  let popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await expect(badge(popup)).toBeVisible();
  await expect(popup.getByText(DEMO_NOTE_START, { exact: false })).toHaveCount(0);
  const line = popup.getByText(DEMO_DETAILS, { exact: true });
  await expect(line).toBeHidden();
  await popup.getByText('More details', { exact: true }).click();
  await expect(line).toBeVisible();
  await approve(popup);
  await okValue(page, 'send');
  await closeAnswered(popup);
  popup = await popupFor(page, 'pubnet', 'stellarSignPubnet', '2');
  const banner = popup.locator('.mainnet-demo[role="alert"]');
  await expect(banner).toBeVisible();
  await expect(banner.getByText('Real money, test system: you could lose it.', { exact: true })).toBeVisible();
  await expect(banner.getByText('This test app uses real money with Journear’s test keys, which can be reset or broken. Use small amounts only.', { exact: true })).toBeVisible();
  await expect(badge(popup)).toBeVisible();
  await approve(popup);
  await okValue(page, 'pubnet');
});

/** A long website in the header's website line, broken where the window breaks one (dom.ts `originText`). */
async function longWebsite(popup: Page): Promise<void> {
  await popup.evaluate(() => {
    const p = document.querySelector('header.app-head p.origin')!;
    p.replaceChildren();
    for (const [i, part] of ['https://', 'checkout', '.a-rather-long-partner-website-name', '.example-partner', '.co', '.uk'].entries()) {
      if (i > 0) p.append(document.createElement('wbr'));
      p.append(part);
    }
  });
}

for (const scheme of ['light', 'dark'] as const)
  test(`320 px, ${scheme}, reduced motion: at the header's right edge, above "2 of 2", beside a long name and website, the badge overflows nothing, reads clearly and never moves Approve`, async ({ page }) => {
    test.setTimeout(120_000);
    await openPartner(page, await newApp({ name: 'The Very Long Named Partner Application For Testing Wrapping' }));
    await login(page);
    const popup = await popupFor(page, 'first', 'ethSignTx', evmTx());
    await approve(popup);
    await okValue(page, 'first');
    // The second request in the same window: "2 of 2".
    await runAction(page, 'second', 'ethSignTx', evmTx());
    await expect(popup.getByText('Request 2 of 2', { exact: true })).toBeVisible();
    await popup.setViewportSize({ width: 320, height: 640 });
    await popup.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await longWebsite(popup);
    // What screen readers hear, in order: the name, the badge, the website, then "Request 2 of 2".
    await expect(popup.locator('header.app-head')).toMatchAriaSnapshot(`
      - paragraph:
        - text: From
        - strong: The Very Long Named Partner Application For Testing Wrapping
      - text: "Sandbox, marked by Journear Passport: test app, test money only"
      - paragraph: https://checkout.a-rather-long-partner-website-name.example-partner.co.uk
      - paragraph: Request 2 of 2
    `);
    const approveBtn = popup.getByRole('button', { name: 'Approve', exact: true });
    await animationsDone(popup);
    const first = await approveBtn.boundingBox();
    const geometry = await popup.evaluate(() => {
      const rect = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const b = document.querySelector('.test-app-badge')!;
      const cs = getComputedStyle(b);
      const parentBg = getComputedStyle(b.closest('header')!).backgroundColor;
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        badge: rect('.test-app-badge').toJSON() as DOMRect,
        header: rect('header.app-head').toJSON() as DOMRect,
        pill: rect('header.app-head .queue-pill').toJSON() as DOMRect,
        name: rect('header.app-head p.app-name').toJSON() as DOMRect,
        nameText: rect('header.app-head p.app-name strong').toJSON() as DOMRect,
        site: rect('header.app-head p.origin').toJSON() as DOMRect,
        padRight: Number.parseFloat(getComputedStyle(document.querySelector('header.app-head')!).paddingRight),
        borderRight: Number.parseFloat(getComputedStyle(document.querySelector('header.app-head')!).borderRightWidth),
        color: cs.color,
        background: cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? parentBg : cs.backgroundColor,
        animation: cs.animationName,
        transition: cs.transitionDuration,
      };
    });
    // Nothing wider than the window.
    expect(geometry.overflow).toBeLessThanOrEqual(0);
    // One line, whole, at the header's right edge on the name's first line (the Tech Lead, 2026-12-08), "2 of 2" under
    // it at the same edge; neither meets the name or the website, which wrap beside them.
    const edge = geometry.header.right - geometry.padRight - geometry.borderRight;
    const apart = (a: DOMRect, b: DOMRect) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
    expect(geometry.badge.height).toBeLessThanOrEqual(24);
    expect(Math.abs(geometry.badge.right - edge)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.pill.right - edge)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.badge.top - geometry.name.top)).toBeLessThanOrEqual(2);
    expect(geometry.badge.bottom).toBeLessThanOrEqual(geometry.pill.top);
    expect(geometry.badge.bottom).toBeLessThanOrEqual(geometry.header.bottom);
    for (const other of [geometry.name, geometry.nameText, geometry.site]) {
      expect(apart(geometry.badge, other)).toBe(true);
      expect(apart(geometry.pill, other)).toBe(true);
    }
    // The name and the website wrap in the space left of the column (the name over several lines here).
    expect(geometry.name.right).toBeLessThanOrEqual(geometry.badge.left);
    expect(geometry.site.right).toBeLessThanOrEqual(geometry.pill.left);
    expect(geometry.name.height).toBeGreaterThan(40);
    // Its words read clearly in both schemes (WCAG AA for small text), and nothing on it moves.
    expect(contrast(geometry.color, geometry.background)).toBeGreaterThanOrEqual(4.5);
    expect(geometry.animation).toBe('none');
    // No transition at all, or the brand's reduced-motion end (0.01 ms), however the browser writes it.
    expect(geometry.transition.split(',').every((t) => Number.parseFloat(t) <= 0.00001)).toBe(true);
    // Approve stays where it was first drawn (the badge was there from the first frame).
    await popup.waitForTimeout(1_500);
    expect(await approveBtn.boundingBox()).toEqual(first);
    await approve(popup);
    await okValue(page, 'second');
  });
