// D974 (phase 0, "at a glance"): in a real browser, with the fold closed, every fact the window must keep in view is
// visible: the title, the red or amber line, the "What changes" card (each row by its accessible name, the counterparty
// whole), the account, network and fee rows, the test-app badge; the fold is closed under "More details", and what
// moved into it (a "can't check" line's reason) is hidden until it is opened. In all three browsers.
import { type Page } from '@playwright/test';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { EVM_CHAIN_ID } from '../src/stack.ts';
import { clickLauncher, expect, login, newApp, openPartner, runAction, test } from './fixtures.ts';

const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
const TOKEN = '0x1111111111111111111111111111111111111111';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const evmTx = (over: { to?: string; value?: bigint; data?: string } = {}) => ({
  type: '0x2',
  chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
  nonce: '0x0',
  gas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: over.to ?? RECIPIENT,
  value: `0x${(over.value ?? 10n ** 16n).toString(16)}`,
  data: over.data ?? '0x',
});

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  return popup;
}

const closedFold = async (popup: Page) => {
  const fold = popup.locator('details.request-details');
  await expect(fold).not.toHaveAttribute('open', /.*/u);
  await expect(fold.locator('summary')).toHaveText('More details');
};

test('a coin send: the card, the recipient whole, the account, network and fee rows, all with the fold closed', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'send', 'ethSignTx', evmTx());
  await closedFold(popup);
  await expect(popup.locator('h2.summary-headline')).toBeVisible();
  const row = popup.getByRole('group', { name: /^You send 0\.01 [A-Z]+, to 0x0000…dEaD$/u });
  await expect(row).toBeVisible();
  await expect(popup.locator('section.moves h3')).toHaveText('You send');
  await expect(popup.locator('section.moves dl.id-rows dd')).toHaveText(RECIPIENT);
  await expect(popup.locator('section.moves dl.id-rows dd')).toBeVisible();
  const facts = popup.locator('div.request > dl.summary-facts');
  await expect(facts.locator('dt')).toHaveText(['Your account', 'Network', 'Network fee']);
  await expect(facts).toBeVisible();
  // The card comes right under the title (no red or amber line on a plain send).
  expect(await popup.evaluate(() => [...document.querySelector('div.request')!.children].slice(0, 2).map((c) => c.classList[0] ?? c.tagName.toLowerCase()))).toEqual(['summary-headline', 'moves']);
  // The test-app badge (2026-12-08, proposed) in view; the test app's note in the closed fold (tests/test-app-badge.spec.ts).
  await expect(popup.locator('header .test-app-badge')).toBeVisible();
  await expect(popup.getByText('Test app: test money only. Don’t keep real money in this account.', { exact: true })).toBeHidden();
});

test('an unknown program: the red line right under the title, without its bracket; the reason only in the opened fold', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'unknown', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: '0xdeadbeef00' }));
  await closedFold(popup);
  const red = popup.locator('div.request > h2.summary-headline + .danger-box');
  await expect(red).toBeVisible();
  await expect(red.locator('p.risk-lead')).toHaveText('Journear can’t check what this does. It could take your money or tokens. If you’re not sure, reject it.');
  await expect(red.locator('strong.risk-title')).toHaveText('Journear can’t check what this does.');
  const why = popup.locator('p.why-unchecked');
  await expect(why).toBeHidden();
  await popup.getByText('More details', { exact: true }).click();
  await expect(popup.locator('details.request-details summary')).toHaveText('Hide details');
  await expect(why).toBeVisible();
  await expect(why).toHaveText('Why Journear can’t check it: it asks for an action Journear doesn’t know');
});

test('an unlisted token transfer: units, the "?" disc, the recipient whole in the card, the token’s line in view', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'token', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: call('transfer(address,uint256)', RECIPIENT, 5n) }));
  await closedFold(popup);
  await expect(popup.getByRole('group', { name: 'You send 5 units of an unlisted token, to 0x0000…dEaD' })).toBeVisible();
  await expect(popup.locator('section.moves .tok')).toHaveText('?');
  await expect(popup.locator('section.moves dl.id-rows dd')).toHaveText(RECIPIENT);
  await expect(popup.getByText('Journear doesn’t know this token', { exact: false })).toBeVisible();
});

// D974's second pass: who is asking (the app's tile, name and website), and a kind that gains a card.
test('the header names the app beside its tile; a collection permission: the red line, then "You allow all your collectibles", who can take them', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'collection', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: call('setApprovalForAll(address,bool)', RECIPIENT, 1n) }));
  const head = popup.locator('section.panel.approve > header.app.app-head');
  await expect(head.locator('.app-tile')).toBeVisible();
  await expect(head.locator('.app-tile')).toHaveText('E');
  await expect(head.locator('p.app-name strong')).toHaveText('E2E Partner');
  // A test app: the test-app badge right after the name (2026-12-08, proposed; tests/test-app-badge.spec.ts).
  await expect(head.locator('.app-line')).toMatchAriaSnapshot(`
    - paragraph:
      - text: From
      - strong: E2E Partner
    - text: "Sandbox, marked by Journear Passport: test app, test money only"
  `);
  await expect(head.locator('.who .origin')).toBeVisible();
  const box = await head.locator('.app-tile').boundingBox();
  expect([Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]).toEqual([40, 40]);
  await closedFold(popup);
  await expect(popup.locator('div.request > h2.summary-headline + .danger-box p.risk-lead strong.risk-title')).toHaveText('No limit.');
  await expect(popup.getByRole('group', { name: 'You allow all your collectibles, who can take them 0x0000…dEaD' })).toBeVisible();
  await expect(popup.locator('section.moves dl.id-rows dt')).toHaveText('Who can take them');
  await expect(popup.locator('section.moves dl.id-rows dd')).toHaveText(RECIPIENT);
});
