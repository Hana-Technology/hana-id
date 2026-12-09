// The test-app badge's screens for the Tech Lead's review (2026-12-08): a test app's approval window, light and dark, at
// 320 px and at the desktop popup's size (420 × 680), each whole page with the fold closed, and the fold open for the
// screens whose fold gained the test-app line. Runs only with HANA_SHOTS_DIR set, in Chromium; `HANA_SHOTS_LABEL`
// ("after" by default) ends each name, so a "before" run of the same spec on a build without the badge sits beside it:
//
//   HANA_SHOTS_DIR=<dir> HANA_SHOTS_LABEL=after corepack pnpm exec playwright test --project=chromium tests/test-app-badge-shots.spec.ts
//
// What each screen says is checked in tests/test-app-badge.spec.ts and the unit tests; this spec only saves them. The
// badge says "Sandbox" (the Tech Lead's choice of 2026-12-08, from "Test app", "Testnet" and "Sandbox"). After the
// security review of PR 232: a relayed NEAR call (its note in view), typed data naming no network with the demo on, a
// live app whose stored name has the badge's words ("Unnamed app"). The badge sits at the header's right edge (the
// Tech Lead's answer of 2026-12-08), with "2 of 2" under it on a queued request: shown on its own and with a long name
// and a long website (set in the page, as the e2e stack serves the partner on localhost).
import { type Page } from '@playwright/test';
import { type NearAction, base64Encode, encodeNearDelegateAction, nearImplicitPublicKey } from '@hana-id/core';
import { E2E_STAMPS, EVM_CHAIN_ID, NEAR_RPC } from '../src/stack.ts';
import { approve, closeAnswered, expect, fontsLoaded, login, newApp, newLiveApp, okValue, openPartner, reject, runAction, test, clickLauncher } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const LABEL = process.env.HANA_SHOTS_LABEL ?? 'after';
const SIZES = { '320': { width: 320, height: 640 }, desktop: { width: 420, height: 680 } } as const;
const SCHEMES = ['light', 'dark'] as const;
const RECIPIENT = '0x000000000000000000000000000000000000dEaD';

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

test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  return popup;
}

/** Every size and colour scheme, fold closed; then, with `open`, the fold open at the desktop size in both schemes. */
async function shots(popup: Page, name: string, open = false): Promise<void> {
  const fold = popup.locator('details.request-details');
  for (const [size, viewport] of Object.entries(SIZES))
    for (const scheme of SCHEMES) {
      await popup.setViewportSize(viewport);
      await popup.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await fontsLoaded(popup);
      await popup.screenshot({ path: `${SHOTS}/${name}-${size}-${scheme}-${LABEL}.png`, fullPage: true, animations: 'disabled' });
    }
  if (!open) return;
  await popup.locator('summary.details-toggle').click();
  await expect(fold).toHaveJSProperty('open', true);
  for (const scheme of SCHEMES) {
    await popup.setViewportSize(SIZES.desktop);
    await popup.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await fontsLoaded(popup);
    await popup.screenshot({ path: `${SHOTS}/${name}-details-desktop-${scheme}-${LABEL}.png`, fullPage: true, animations: 'disabled' });
  }
  await popup.locator('summary.details-toggle').click();
}

async function done(page: Page, popup: Page, name: string): Promise<void> {
  await approve(popup);
  await okValue(page, name);
  await closeAnswered(popup);
}

test('a plain test app: a transfer', async ({ page }) => {
  test.setTimeout(120_000);
  await openPartner(page, await newApp({ name: 'Stamp Trail' }));
  await login(page);
  const popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await shots(popup, 'plain-transfer', true);
  await done(page, popup, 'send');
});

test('a plain test app with a long name: the name wraps beside the badge', async ({ page }) => {
  test.setTimeout(120_000);
  await openPartner(page, await newApp({ name: 'The Very Long Named Partner Application For Testing Wrapping' }));
  await login(page);
  const popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await shots(popup, 'long-name-transfer');
  await done(page, popup, 'send');
});

test('a plain test app: typed data that names no network (amber stays)', async ({ page }) => {
  test.setTimeout(120_000);
  await openPartner(page, await newApp({ name: 'Stamp Trail' }));
  await login(page);
  const popup = await popupFor(page, 'typed0', 'ethSignTypedData', typedNoNetwork);
  await shots(popup, 'typed-data-no-network');
  await done(page, popup, 'typed0');
});

test('a test app with the real-money demo on: a test-money request, then a real-money one (banner stays)', async ({ page }) => {
  test.setTimeout(150_000);
  await page.context().route('https://horizon.stellar.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ balances: [{ asset_type: 'native', balance: '25.0000000' }] }) }),
  );
  await page.context().route('https://mainnet.base.org/**', (route) => route.fulfill({ status: 500, body: 'not in this test' }));
  await openPartner(page, await newApp({ name: 'Sodax Demo', mainnetDemo: true }));
  await login(page);
  let popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await shots(popup, 'demo-on-test-money', true);
  await done(page, popup, 'send');
  popup = await popupFor(page, 'pubnet', 'stellarSignPubnet', '2');
  await expect(popup.getByText('Real money, test system: you could lose it.')).toBeVisible();
  // The balance line has its final words before any screen is saved.
  await expect(popup.locator('.demo-balance')).not.toHaveText('Reading this account’s balance…');
  await shots(popup, 'demo-on-real-money');
  await done(page, popup, 'pubnet');
});

test('a plain test app: a relayed NEAR call (the test-app note stays in view, D729)', async ({ page }) => {
  test.setTimeout(120_000);
  await openPartner(page, await newApp({ name: 'Stamp Trail' }));
  await login(page);
  const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;
  await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'e2e_near_activate', params: { account_id: near } }) });
  const height = 200_000_000n;
  const collect: NearAction = { type: 'functionCall', methodName: 'collect', args: new TextEncoder().encode('{"stamp":"arrival"}'), gas: 30_000_000_000_000n, deposit: 0n };
  const delegate = encodeNearDelegateAction({ senderId: near, receiverId: E2E_STAMPS, actions: [collect], nonce: (height - 1n) * 1_000_000n + 5n, maxBlockHeight: height + 100n, publicKey: { type: 'ed25519', bytes: nearImplicitPublicKey(near) } });
  const popup = await popupFor(page, 'delegate', 'nearSignDelegate', base64Encode(delegate));
  await expect(popup.locator('.note.test-app')).toBeVisible();
  await shots(popup, 'near-relayed');
  await done(page, popup, 'delegate');
});

test('a test app with the real-money demo on: typed data that names no network (its note in view)', async ({ page }) => {
  test.setTimeout(120_000);
  await openPartner(page, await newApp({ name: 'Sodax Demo', mainnetDemo: true }));
  await login(page);
  const popup = await popupFor(page, 'typed0', 'ethSignTypedData', typedNoNetwork);
  await expect(popup.locator('.note.test-app')).toBeVisible();
  await shots(popup, 'demo-on-typed-data-no-network');
  await done(page, popup, 'typed0');
});

test('a live app whose stored name has the badge’s words: “Unnamed app”', async ({ page }) => {
  test.setTimeout(120_000);
  await openPartner(page, await newLiveApp({ name: 'Coffee Club Sandbox' }), { live: true });
  await login(page);
  const popup = await popupFor(page, 'msg', 'personalSign', 'hello');
  await expect(popup.locator('header.app-head p.app-name strong')).toHaveText('Unnamed app');
  await shots(popup, 'live-app-named-sandbox');
  await reject(popup);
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

for (const [label, name, long] of [
  ['queued', 'Stamp Trail', false],
  ['queued-long-name-and-website', 'The Very Long Named Partner Application For Testing Wrapping', true],
] as const)
  test(`a queued request: the badge and "2 of 2" together at the right edge (${label})`, async ({ page }) => {
    test.setTimeout(150_000);
    await openPartner(page, await newApp({ name }));
    await login(page);
    const popup = await popupFor(page, 'first', 'ethSignTx', evmTx());
    await approve(popup);
    await okValue(page, 'first');
    await runAction(page, 'second', 'ethSignTx', evmTx());
    await expect(popup.getByText('Request 2 of 2', { exact: false })).toBeVisible();
    await expect(popup.locator('h2.summary-headline')).toBeVisible();
    if (long) await longWebsite(popup);
    await shots(popup, label);
    await done(page, popup, 'second');
  });
