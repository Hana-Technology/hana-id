// D974 (phase 0, "at a glance"): in a real browser, with the fold closed, every fact the window must keep in view is
// visible: the title, the red or amber line, the "What changes" card (each row by its accessible name, the counterparty
// whole), the account, network and fee rows, the test-app note; the fold is closed under "More details", and what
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
  // The test app's note, the new words, in view.
  await expect(popup.getByText('Test app: test money only. Don’t keep real money in this account.', { exact: true })).toBeVisible();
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

// D978: TOKEN is a contract Journear doesn't know (on the local chain nothing is on its list or verified). A transfer
// on it reads as what the call says, under the red box of a call Journear can't read, and gets no "What changes" card
// (the card of a token Journear knows but hasn't listed, "?" disc and units: approval-glance.test.ts).
test('a token transfer on a contract Journear doesn’t know: the red line under the title, no card, the recipient whole and the token’s line in view', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'token', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: call('transfer(address,uint256)', RECIPIENT, 5n) }));
  await closedFold(popup);
  await expect(popup.locator('div.request > h2.summary-headline + .danger-box p.risk-lead.cannot-explain strong.risk-title')).toHaveText('Journear can’t check what this does.');
  await expect(popup.locator('section.moves')).toHaveCount(0);
  await expect(popup.locator('div.request > dl.id-rows dd').first()).toHaveText(RECIPIENT);
  await expect(popup.getByText('Journear doesn’t know this token', { exact: false })).toBeVisible();
});

// D974's second pass: who is asking (the app's tile, name and website); D978: a grant on an unknown contract.
test('the header names the app beside its tile; a collection permission on an unknown contract: the red line, the permission as its bullet, who gets it', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'collection', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: call('setApprovalForAll(address,bool)', RECIPIENT, 1n) }));
  const head = popup.locator('section.panel.approve > header.app.app-head');
  await expect(head.locator('.app-tile')).toBeVisible();
  await expect(head.locator('.app-tile')).toHaveText('E');
  await expect(head.locator('p.app-name')).toHaveText('From E2E Partner');
  await expect(head.locator('.who .origin')).toBeVisible();
  const box = await head.locator('.app-tile').boundingBox();
  expect([Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]).toEqual([40, 40]);
  await closedFold(popup);
  // D978: on a contract Journear doesn't know, the red "can't check" line leads, the permission is its bullet with who
  // gets it written out, and there is no "What changes" card (its "You allow" row: approval-glance.test.ts).
  const red = popup.locator('div.request > h2.summary-headline + .danger-box');
  await expect(red.locator('p.risk-lead strong.risk-title')).toHaveText('Journear can’t check what this does.');
  await expect(red.locator('li.summary-warning.collection-operator')).toBeVisible();
  await expect(red.locator('dl.id-rows dt')).toHaveText('Who gets the permission');
  await expect(red.locator('dl.id-rows dd')).toHaveText(RECIPIENT);
  await expect(popup.locator('section.moves')).toHaveCount(0);
});
