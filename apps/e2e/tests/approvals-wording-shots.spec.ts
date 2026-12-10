// D1007 piece 1 (the wording pass on request windows): the changed windows, saved for the Tech Lead at the real
// popup's size (420 × 680, the whole page). Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-wording-shots.spec.ts
//
// What each screen says is checked in the unit tests and tests/approval-summary.spec.ts; this spec only saves them.
import { type Page } from '@playwright/test';
import { type NearAction, base64Encode, encodeNearDelegateAction, nearImplicitPublicKey } from '@hana-id/core';
import { EVM_CHAIN_ID, NEAR_RPC } from '../src/stack.ts';
import { approve, clickLauncher, expect, fontsLoaded, login, newApp, newLiveApp, okValue, openPartner, runAction, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const POPUP = { width: 420, height: 680 } as const;
const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
const NEAR_HEIGHT = 200_000_000n;
/** A program Journear hasn't reviewed: its relayed call carries the amber "done in your name" line. */
const OTHER_PROGRAM = 'guestbook-other.testnet';
const call: NearAction = { type: 'functionCall', methodName: 'add_note', args: new TextEncoder().encode('{"text":"hello"}'), gas: 30_000_000_000_000n, deposit: 0n };

const evmTx = () => ({ type: '0x2', chainId: `0x${EVM_CHAIN_ID.toString(16)}`, nonce: '0x0', gas: '0x186a0', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x1', to: RECIPIENT, value: `0x${(10n ** 16n).toString(16)}`, data: '0x' });

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  return popup;
}

async function shot(popup: Page, name: string): Promise<void> {
  await popup.setViewportSize(POPUP);
  await fontsLoaded(popup);
  await popup.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
}

async function openFold(popup: Page): Promise<void> {
  await popup.locator('details.request-details > summary.details-toggle').click();
  await expect(popup.locator('details.request-details')).toHaveJSProperty('open', true);
}

async function nearRpc(method: string, params: Record<string, unknown>): Promise<void> {
  await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
}

async function windows(page: Page, tag: 'test-app' | 'live-app'): Promise<void> {
  const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;

  // 1. A message: the new note; then the fold, where the "every network" fact is.
  let popup = await popupFor(page, 'msg', 'personalSign', 'Welcome to Stamp Trail!\n\nSign this message to prove you own this wallet.');
  await expect(popup.locator('.message-agree')).toContainText(tag === 'live-app' ? 'It counts everywhere, not only in ' : 'your signature counts with real money too');
  await shot(popup, `1-message-${tag}`);
  await openFold(popup);
  await expect(popup.locator('details p.no-network-detail')).toHaveText('Your signature counts on every network, real-money ones included.');
  await shot(popup, `2-message-fold-open-${tag}`);
  // 2. After Approve.
  await approve(popup);
  await okValue(page, 'msg');
  await expect(popup.getByText('Go back to ')).toBeVisible();
  await shot(popup, `3-approved-${tag}`);
  await popup.close();

  // 3. A send on an Ethereum-style network: the account row without "(Ethereum-style)", the Network row under it.
  popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await expect(popup.locator('dl.account-facts')).not.toContainText('Ethereum-style');
  await shot(popup, `4-send-account-row-${tag}`);
  await popup.close();
  await okValue(page, 'send').catch(() => undefined);

  // 4. A relayed NEAR call to a program Journear hasn't reviewed: "This is done in your name."
  await nearRpc('e2e_near_activate', { account_id: near });
  const delegate = encodeNearDelegateAction({ senderId: near, receiverId: OTHER_PROGRAM, actions: [call], nonce: (NEAR_HEIGHT - 1n) * 1_000_000n + 5n, maxBlockHeight: NEAR_HEIGHT + 100n, publicKey: { type: 'ed25519', bytes: nearImplicitPublicKey(near) } });
  popup = await popupFor(page, 'delegate', 'nearSignDelegate', base64Encode(delegate));
  await expect(popup.locator('.risk-box.warning-box')).toContainText('This is done in your name.');
  await shot(popup, `5-near-relayed-${tag}`);
  await popup.close();
}

test.describe('D1007 piece 1: the wording pass, its windows', () => {
  test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test.setTimeout(300_000);

  test('a test app', async ({ page }) => {
    await openPartner(page, await newApp());
    await login(page);
    await windows(page, 'test-app');
  });

  test('a live app', async ({ page }) => {
    await openPartner(page, await newLiveApp(), { live: true });
    await login(page);
    await windows(page, 'live-app');
  });
});
