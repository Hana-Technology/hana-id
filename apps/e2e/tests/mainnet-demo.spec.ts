// The mainnet demo exception to D39 (D428, D429) and the key export additions (D430), in the real pages: a test app
// with Hana's demo switch on signs a small Stellar public-network payment through the approval popup, which shows the
// red banner, the request's value and the wallet's balance (read from Hana's pinned Horizon, routed here); a payment
// over the $9.99 cap is refused before any popup, with the launcher saying why; an app without the switch is refused
// as D39 says. The export window's guarded reveal hides the key again after 60 s.
//
// Prices (D436): the stack's CoinGecko answers live prices (src/server/google-backend.ts `coingeckoAnswer`, equal to the
// fixed table to the cent), so these run on any date. Two tests pin their clock (fixtures.ts `pinClock`), which takes
// CoinGecko down for them: the fixed table still values a request before its end date (core mainnet-demo.ts
// `validUntilMs`), and after it every request is refused as stale.
//
// With HANA_SHOTS_DIR set (Chromium only) it also saves the screens for review; a shown key is masked in them.
import { addressOfExport } from '@hana-id/core';
import { MAINNET_DEMO, type MainnetDemoPriceBook, fixedMainnetDemoPrices } from '@hana-id/core/mainnet-demo';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { e2eNow } from '../src/clock-offset.ts';
import { API_URL } from '../src/stack.ts';
import { approve, chooseAccount, clickLauncher, errorOf, expect, guardedClick, launcher, login, newApp, okValue, openPartner, pinClock, runAction, test } from './fixtures.ts';

// Never retried (D985): timing-dependent security checks (the Approve guard, the double-click, the reused popup), where
// a pass on a second try is a regression, not flakiness. `pnpm verify` gives every other spec one retry.
test.describe.configure({ retries: 0 });

const SHOTS = process.env.HANA_SHOTS_DIR;

async function shot(page: Page, name: string, browserName: string, mask: Locator[] = []): Promise<void> {
  if (!SHOTS || browserName !== 'chromium') return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, mask, animations: 'disabled' });
}

/** Horizon's account answer for the approval popup's balance line (never the real network in a test). */
async function routeHorizon(context: BrowserContext, xlm: string): Promise<void> {
  await context.route('https://horizon.stellar.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ balances: [{ asset_type: 'native', balance: xlm }] }) }),
  );
  await context.route('https://mainnet.base.org/**', (route) => route.fulfill({ status: 500, body: 'not in this test' }));
}

/** Every price book the API's GET /v1/app answered this context with (the vault's reads), in order. */
function priceBooks(context: BrowserContext): MainnetDemoPriceBook[] {
  const books: MainnetDemoPriceBook[] = [];
  context.on('response', (r) => {
    if (r.request().method() !== 'GET' || !r.url().startsWith(`${API_URL}/v1/app`) || r.status() !== 200) return;
    void r
      .json()
      .then((b: { mainnetDemoPrices?: MainnetDemoPriceBook }) => b.mainnetDemoPrices && books.push(b.mainnetDemoPrices))
      .catch(() => undefined);
  });
  return books;
}

const DAY = 86_400_000;

test('a demo app signs a small Stellar public-network payment behind the red banner, with the balance warning', async ({ page, browserName }) => {
  await routeHorizon(page.context(), '25.0000000');
  const books = priceBooks(page.context());
  const app = await newApp({ mainnetDemo: true });
  await openPartner(page, app);
  const { stellar } = await login(page);
  // Live prices (the stack's CoinGecko), so nothing here depends on the fixed table's end date.
  await expect.poll(() => books.at(-1)?.assets.XLM.source).toBe('live');
  // The page learns the exception and its rules from the vault (hana.mainnetDemo).
  const demo = await page.evaluate(() => (window as unknown as { e2e: { hana: { mainnetDemo: unknown } } }).e2e.hana.mainnetDemo);
  // This SDK's hello names its own version (0.9.0 from the 0.9.0 release on), at MAINNET_DEMO_ARBITRUM_SDK_MIN: Base
  // and Arbitrum. An older SDK is told Base alone (the unit tests cover it).
  expect(demo).toMatchObject({ evmChains: [8453, 42161], stellarNetworkPassphrase: 'Public Global Stellar Network ; September 2015', txCapUsd: '9.99' });
  await runAction(page, 'sig', 'stellarSignPubnet', '2');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByText('Real money, test system: you could lose it.')).toBeVisible();
  await expect(popup.getByText('This can move about $2.01 with fees. Journear’s limit is $9.99 each time.')).toBeVisible();
  await expect(popup.getByText('This account holds about $25.00. Keep less than $10.00 here and move the rest out.')).toBeVisible();
  await shot(popup, 'mainnet-1-approval-banner', browserName);
  await approve(popup);
  expect(await okValue(page, 'sig')).toEqual({ signerAddress: stellar });
});

test('CoinGecko down, a day before the fixed table ends: the payment is valued with the fixed table and signed', async ({ page, google }) => {
  await pinClock(page, google, MAINNET_DEMO.validUntilMs - DAY);
  await routeHorizon(page.context(), '25.0000000');
  const books = priceBooks(page.context());
  await openPartner(page, await newApp({ mainnetDemo: true }));
  const { stellar } = await login(page);
  await expect.poll(() => books.at(-1)).toEqual(fixedMainnetDemoPrices());
  expect(await page.evaluate(() => Date.now())).toBeLessThan(MAINNET_DEMO.validUntilMs);
  await runAction(page, 'sig', 'stellarSignPubnet', '2');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByText('This can move about $2.01 with fees. Journear’s limit is $9.99 each time.')).toBeVisible();
  await approve(popup);
  expect(await okValue(page, 'sig')).toEqual({ signerAddress: stellar });
});

test('CoinGecko down, a day after the fixed table ends: refused as stale before any popup', async ({ page, google }) => {
  await pinClock(page, google, MAINNET_DEMO.validUntilMs + DAY);
  await routeHorizon(page.context(), '25.0000000');
  const books = priceBooks(page.context());
  await openPartner(page, await newApp({ mainnetDemo: true }));
  await login(page);
  await expect.poll(() => books.at(-1)).toEqual(fixedMainnetDemoPrices());
  await runAction(page, 'stale', 'stellarSignPubnet', '2');
  expect(await errorOf(page, 'stale')).toMatchObject({ code: 4100, reason: 'mainnet_demo_prices_stale' });
  await expect(launcher(page).getByText('Refused: Journear’s mainnet demo prices need a review')).toBeVisible();
});

test('over the cap: refused before any popup, and the launcher says why; without the switch, D39 refuses', async ({ page, browserName }) => {
  await routeHorizon(page.context(), '5.0000000');
  const app = await newApp({ mainnetDemo: true });
  await openPartner(page, app);
  await login(page);
  await runAction(page, 'big', 'stellarSignPubnet', '20');
  expect(await errorOf(page, 'big')).toMatchObject({ code: 4100, reason: 'mainnet_demo_over_cap' });
  await expect(launcher(page).getByText('Refused: over Journear’s $9.99 mainnet demo limit per transaction')).toBeVisible();
  await shot(page, 'mainnet-2-cap-refusal', browserName);

  const plain = await newApp();
  await openPartner(page, plain);
  await login(page);
  expect(await page.evaluate(() => (window as unknown as { e2e: { hana: { mainnetDemo: unknown } } }).e2e.hana.mainnetDemo)).toBeNull();
  await runAction(page, 'off', 'stellarSignPubnet', '1');
  expect(await errorOf(page, 'off')).toMatchObject({ code: 4100, reason: 'mainnet_not_allowed' });
});

test('key export: plain warnings, a fresh sign-in, a guarded reveal that hides again after 60 s', async ({ page, browserName }) => {
  await page.clock.install({ time: e2eNow() });
  const app = await newApp();
  await openPartner(page, app);
  const addresses = await login(page);
  await runAction(page, 'export', 'exportKey', 'stellar');
  const exportWindow = await clickLauncher(page, 'Export key in Journear Passport');
  await expect(exportWindow.getByText('Anyone with this key controls your funds', { exact: false })).toBeVisible();
  await shot(exportWindow, 'export-1-warnings', browserName);

  const childP = exportWindow.waitForEvent('popup');
  await exportWindow.getByRole('button', { name: 'Sign in with Google to continue' }).click();
  const child = await childP;
  await shot(child, 'export-2-reauth', browserName);
  await chooseAccount(child);

  await exportWindow.getByRole('textbox').fill('EXPORT');
  await shot(exportWindow, 'export-3-confirm', browserName);
  await guardedClick(exportWindow, 'Continue');
  const secret = exportWindow.locator('code.secret');
  await expect(secret).toHaveText('••••••••');
  await exportWindow.locator('.reveal-ack input').check();
  await guardedClick(exportWindow, 'Show key');
  await expect(secret).toHaveText(/^S[A-Z2-7]{55}$/u);
  expect(addressOfExport('stellar', (await secret.textContent()) ?? '')).toBe(addresses.stellar);
  // The key itself is masked in the saved screen.
  await shot(exportWindow, 'export-4-reveal-masked', browserName, [secret]);
  await exportWindow.clock.fastForward(60_000);
  await expect(secret).toHaveText('••••••••');
  await expect(exportWindow.getByRole('button', { name: 'Show key' })).toBeVisible();
  await shot(exportWindow, 'export-5-auto-hidden', browserName);
});

// Sonic (146) is built but off: the e2e build has no `evm.mainnet.preview` block naming it, so a demo app's 146
// request is any other mainnet's, refused before any popup, and the page is told Base and Arbitrum only.
test('Sonic mainnet (146) without the build’s Sonic block: refused before any popup, as any other mainnet', async ({ page }) => {
  const app = await newApp({ mainnetDemo: true });
  await openPartner(page, app, { rawPort: true });
  await login(page);
  const demo = await page.evaluate(() => (window as unknown as { e2e: { hana: { mainnetDemo: { evmChains: number[] } | null } } }).e2e.hana.mainnetDemo);
  expect(demo?.evmChains).toEqual([8453, 42161]);
  // Every new window counts (an approval window opens as about:blank before its /approve URL).
  let windows = 0;
  page.context().on('page', () => void (windows += 1));
  const tx = { chainId: '0x92', nonce: '0x1', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', to: '0x4444444444444444444444444444444444444444', value: '0x38d7ea4c68000', data: '0x' };
  await runAction(page, 'sonic', 'portRequest', 'eth_signTransaction', { tx });
  expect(await errorOf(page, 'sonic')).toMatchObject({ code: 4100, reason: 'mainnet_not_allowed' });
  await page.waitForTimeout(500);
  expect(windows).toBe(0);
});
