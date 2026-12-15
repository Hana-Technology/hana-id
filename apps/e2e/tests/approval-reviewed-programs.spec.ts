// Journear's reviewed program calls in the real approval window (D1078, simpler approvals piece 6, piece C), with the
// switch on and the window's list test-signed (src/stack.ts REVIEWED_PROGRAMS_ENV: reject-first on too; every real
// entry is unsigned, so no deployed window shows a card yet). The Sodax SDK's own requests
// (packages/core/test/fixtures/sodax-sdk-requests.json) are posted to the window as the vault posts them: with the
// user's own addresses beside them (piece B's ownAddresses) for the four cards, a partner fee and another network
// (both red as today), and without them where the vault sends none: a swap paying another account (today's red: the
// vault withholds ownAddresses, so no W8 there), one into another hub wallet (W8, from the bytes alone) and one to a
// chain Journear has no reading for (W7, from the bytes alone). With HANA_SHOTS_DIR set it also saves each window, at the popup's size (420 × 680)
// and at 320 px, details folded and open:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approval-reviewed-programs.spec.ts
//
// What each window says in detail is checked in packages/web's reviewed-programs.test.ts and packages/core's.
import { type Page } from '@playwright/test';
import type { ApprovalSubject } from '@hana-id/core';
import { routeReviewedPrograms } from '../src/browser-routes.ts';
import { EVM_CHAIN_ID, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { clickLauncher, expect, fontsLoaded, login, newApp, openPartner, runAction, test } from './fixtures.ts';
import { EVM_USER, SAMPLE_FIXTURES, WALLETS, baseDepositTo, baseSwapWith, bridgeFixture, evmSubject, subjectOf, swapFixture } from '../../../packages/core/test/sodax-subjects.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = { popup: { width: 420, height: 680 }, narrow: { width: 320, height: 680 } } as const;

/** Posts a request to the window as its vault would (origin vaultOrigin, source the opener), and waits for it. */
async function inject(popup: Page, s: ApprovalSubject, own: Record<string, string> | null): Promise<void> {
  await popup.evaluate(() => document.querySelector('div.request')?.setAttribute('data-shown', 'old'));
  await popup.evaluate(
    ({ kind, chain, address, bytes, context, own, vaultOrigin, parentOrigin }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'Sodax Sample', parentOrigin, kind, chain, address, bytes: new Uint8Array(bytes), context, position: 1, queued: 1, ...(own ? { ownAddresses: own } : {}) };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { kind: s.kind, chain: s.chain, address: s.address, bytes: Array.from(s.bytes), context: s.context as Record<string, unknown>, own, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN },
  );
  await expect(popup.locator('div.request:not([data-shown])')).toHaveCount(1);
  await expect(popup.locator('.summary-failed')).toHaveCount(0);
}

async function save(popup: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  for (const [size, viewport] of Object.entries(SIZES)) {
    await popup.setViewportSize(viewport);
    const details = popup.locator('details.request-details');
    await details.evaluate((d) => ((d as HTMLDetailsElement).open = false));
    await fontsLoaded(popup);
    await popup.screenshot({ path: `${SHOTS}/${name}-${size}-main.png`, fullPage: true, animations: 'disabled' });
    await details.evaluate((d) => ((d as HTMLDetailsElement).open = true));
    await fontsLoaded(popup);
    await popup.screenshot({ path: `${SHOTS}/${name}-${size}-details.png`, fullPage: true, animations: 'disabled' });
  }
}

test('reviewed program calls: the Sodax cards and their red lines in the real window', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium only: the window’s own logic is browser-independent and unit-tested');
  test.setTimeout(240_000);
  await routeReviewedPrograms(page.context());
  await openPartner(page, await newApp());
  await login(page);
  // A first request opens the window; each Sodax request then replaces what it shows.
  await runAction(page, 'opener', 'ethSignTx', { type: '0x2', chainId: `0x${EVM_CHAIN_ID.toString(16)}`, nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: '0x000000000000000000000000000000000000dEaD', value: '0x1', data: '0x' });
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  await popup.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const title = popup.locator('h2.summary-headline');
  const anyway = popup.getByRole('button', { name: 'Approve anyway', exact: true });

  const cards: [string, ApprovalSubject, string, string][] = [
    ['swap-base-usdc-to-stellar-xlm', subjectOf(swapFixture('Base USDC → Stellar XLM')), 'Swap on Sodax', 'On Stellar'],
    ['swap-stellar-xlm-to-base-usdc', subjectOf(swapFixture('Stellar XLM → Base USDC')), 'Swap on Sodax', 'On Base'],
    ['bridge-base-usdc-to-stellar', subjectOf(bridgeFixture('Base USDC → Stellar USDC')), 'Move USDC to Stellar', 'On Stellar'],
    ['bridge-stellar-usdc-to-base', subjectOf(bridgeFixture('Stellar USDC → Base USDC')), 'Move USDC to Base', 'On Base'],
    // The sample partner's own request (its buildSwap): 10 USDC for at least 9.8703 XLM.
    ['sample-swap-base-usdc-to-stellar-xlm', subjectOf(SAMPLE_FIXTURES.swaps.find((x) => x.name === 'Base USDC → Stellar XLM')!), 'Swap on Sodax', 'On Stellar'],
    ['sample-bridge-base-usdc-to-stellar', subjectOf(SAMPLE_FIXTURES.bridges[0]!), 'Move USDC to Stellar', 'On Stellar'],
  ];
  for (const [name, s, t, on] of cards) {
    await inject(popup, s, { ...WALLETS });
    await expect(title).toHaveText(t);
    await expect(popup.locator('section.moves')).toBeVisible();
    await expect(popup.locator('p.move-network')).toHaveText(on);
    await expect(popup.locator('section.moves')).toContainText('Your account');
    await expect(popup.locator('div.request')).toHaveAttribute('data-red', 'false');
    await expect(anyway).toHaveCount(0);
    await save(popup, `card-${name}`);
  }

  // A swap paying a Stellar account that isn't the user's: the vault sends no ownAddresses (it reads the receiver
  // against the session's own), so the window shows today's red, not W8.
  await inject(popup, subjectOf(swapFixture('Base USDC → Stellar XLM')), null);
  await expect(popup.locator('.risk-title').first()).toContainText('Journear can’t check what this does');
  await expect(popup.getByText('This pays someone else, not you.')).toHaveCount(0);
  await expect(popup.locator('section.moves')).toHaveCount(0);
  await expect(anyway).toBeVisible();
  await save(popup, 'red-today-receiver-not-yours');

  // W8: the deposit goes to a hub wallet that isn't the user's (from the bytes alone; the vault sends nothing).
  await inject(popup, evmSubject(baseDepositTo(swapFixture('Base USDC → Stellar XLM'), '0xe72338645575223efA8c6063246e07D952F2514C')), null);
  await expect(popup.locator('.risk-title').first()).toHaveText('This pays someone else, not you.');
  await expect(anyway).toBeVisible();
  await save(popup, 'red-w8-hub-wallet-not-yours');

  // W7: what it pays out arrives on a chain Journear has no reading for.
  await inject(popup, evmSubject(baseSwapWith(swapFixture('Base USDC → Stellar XLM'), (i) => ({ ...i, dstChain: 23n, dstAddress: EVM_USER.toLowerCase() as `0x${string}` }))), null);
  await expect(popup.locator('.risk-title').first()).toHaveText('Journear can’t check who gets paid.');
  await expect(anyway).toBeVisible();
  await save(popup, 'red-w7-chain-not-checked');

  // Red as today: a partner fee (piece D), and the same swap's bytes on another network (OP Mainnet).
  for (const [name, s] of [
    ['red-today-partner-fee', subjectOf(swapFixture('Base USDC → Stellar XLM', 'percentage'))],
    ['red-today-other-network', subjectOf(swapFixture('Base USDC → Stellar XLM'), { chainId: 10 })],
  ] as const) {
    await inject(popup, s, { ...WALLETS });
    await expect(title).not.toHaveText('Swap on Sodax');
    await expect(popup.locator('.risk-title').first()).toContainText('Journear can’t check what this does');
    await expect(anyway).toBeVisible();
    await save(popup, name);
  }
  await popup.close();
});
