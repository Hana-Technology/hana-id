// D974 (phase 0, "at a glance"): in a real browser, with the fold closed, every fact the window must keep in view is
// visible: the title, the red or amber line, the "What changes" card (each row by its accessible name, the counterparty
// whole), the account, network and fee rows, the test-app badge; the fold is closed under "More details", and what
// moved into it (a "can't check" line's reason) is hidden until it is opened. In all three browsers.
import { type Page } from '@playwright/test';
import { approvalContent } from '@hana-id/core';
import { parseFunctionSignature, shortId } from '@hana-id/core/decode';
import { EVM_CHAIN_ID, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { animationsDone, clickLauncher, expect, login, newApp, newLiveApp, openPartner, runAction, test, whoWhereOnFirstScreen } from './fixtures.ts';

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
  await whoWhereOnFirstScreen(popup);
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
  // The account and the network first, under the app's header (the Tech Lead's decision of 2026-12-09, D976); the fee
  // among the facts after the card.
  await expect(popup.locator('div.request > dl.account-facts dt')).toHaveText(['Your account', 'Network']);
  const facts = popup.locator('div.request > dl.summary-facts');
  await expect(facts.locator('dt')).toHaveText(['Network fee']);
  await expect(facts).toBeVisible();
  // The card comes right under the title (no red or amber line on a plain send).
  expect(await popup.evaluate(() => [...document.querySelector('div.request')!.children].slice(0, 3).map((c) => (c.matches('dl') ? c.classList[2] : c.classList[0]) ?? c.tagName.toLowerCase()))).toEqual(['account-facts', 'summary-headline', 'moves']);
  // The test-app badge (2026-12-08) in view; the test app's note in the closed fold (tests/test-app-badge.spec.ts).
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
test('the header names the app beside its tile; a collection permission on an unknown contract: "No limit." first, the can’t-check line as its bullet, who gets it', async ({ page }) => {
  await openPartner(page, await newApp());
  await login(page);
  const popup = await popupFor(page, 'collection', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: call('setApprovalForAll(address,bool)', RECIPIENT, 1n) }));
  const head = popup.locator('section.panel.approve > header.app.app-head');
  await expect(head.locator('.app-tile')).toBeVisible();
  await expect(head.locator('.app-tile')).toHaveText('E');
  await expect(head.locator('p.app-name strong')).toHaveText('E2E Partner');
  // A test app: the test-app badge right after the name (2026-12-08; tests/test-app-badge.spec.ts).
  await expect(head.locator('.app-line')).toMatchAriaSnapshot(`
    - paragraph:
      - text: From
      - strong: E2E Partner
    - text: "Sandbox, marked by Journear Passport: test app, test money only"
  `);
  await expect(head.locator('.who .origin')).toBeVisible();
  await animationsDone(popup);
  const box = await head.locator('.app-tile').boundingBox();
  expect([Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]).toEqual([40, 40]);
  await closedFold(popup);
  // D978 (after the review of PR 234): on a contract Journear doesn't know, the permission with no limit leads the red
  // box in full, the "can't check" line is its bullet, who gets it is written out, and there is no "What changes" card
  // (its "You allow" row: approval-glance.test.ts).
  const red = popup.locator('div.request > h2.summary-headline + .danger-box');
  await expect(red.locator('p.risk-lead.collection-operator strong.risk-title')).toHaveText('No limit.');
  // Its bullet in full, naming the program (the Tech Lead's wording, 2026-12-08); read aloud as a whole sentence.
  await expect(red.locator('li.summary-warning.cannot-explain > span[aria-hidden="true"]')).toHaveText(`Journear doesn’t know the program ${shortId(TOKEN)}. It could take your money or tokens.`);
  await expect(red.locator('li.summary-warning.cannot-explain > span.sr-only')).toHaveText('Journear doesn’t know this program. It could take your money or tokens.');
  await expect(red.locator('dl.id-rows dt')).toHaveText('Who gets the permission');
  await expect(red.locator('dl.id-rows dd')).toHaveText(RECIPIENT);
  await expect(popup.locator('section.moves')).toHaveCount(0);
});

// The red box's opening line is the danger colour and has no margin of its own (review of PR 234: a CSS rule inserted
// into the middle of `.danger-box p.risk-lead, .danger-box ul.risk-more {…}` turned every red lead the page's text
// colour). Checked on raw signing, a listed token's unlimited permission and a contract Journear doesn't know.
const redLead = (popup: Page) =>
  popup.locator('.danger-box p.risk-lead').evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--jp-danger)';
    document.body.append(probe);
    const danger = getComputedStyle(probe).color;
    probe.remove();
    const s = getComputedStyle(el);
    return { color: s.color === danger, colorValue: s.color, margin: [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft] };
  });
const RED_LEAD_STYLE = { color: true, margin: ['0px', '0px', '0px', '0px'] };

test('the red box\'s opening line: the danger colour, no margin of its own (raw signing, a listed unlimited permission, an unknown contract)', async ({ page }) => {
  await openPartner(page, await newLiveApp({ settings: { rawSign: 'approval' } }), { live: true });
  await login(page);
  await page.evaluate(() => (window as any).e2e.run('raw', 'signRaw', { chain: 'evm', digest: new Uint8Array(32).fill(3) }));
  let popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('.danger-box p.risk-lead.raw-signing')).toBeVisible();
  expect(await redLead(popup)).toMatchObject(RED_LEAD_STYLE);
  await popup.close();

  await openPartner(page, await newApp());
  const { evm: address } = await login(page);
  popup = await popupFor(page, 'unknown', 'ethSignTx', evmTx({ to: TOKEN, value: 0n, data: call('transfer(address,uint256)', RECIPIENT, 5n) }));
  await expect(popup.locator('.danger-box p.risk-lead.cannot-explain')).toBeVisible();
  expect(await redLead(popup)).toMatchObject(RED_LEAD_STYLE);
  // A listed token (USDC on Base Sepolia), posted to the popup as its vault would.
  const BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
  const bytes = approvalContent({ v: 1, id: 'red', method: 'eth_signTransaction', params: { tx: { ...evmTx({ to: BASE_SEPOLIA_USDC, value: 0n, data: call('approve(address,uint256)', RECIPIENT, 2n ** 256n - 1n) }), chainId: '0x14a34' } as never } }).bytes;
  await popup.evaluate(
    ({ bytes, address, vaultOrigin, parentOrigin }) => {
      const data = { v: 1, t: 'hana:approve-request', id: crypto.randomUUID().replace(/-/gu, ''), appName: 'E2E Partner', parentOrigin, kind: 'evm_tx', chain: 'evm', address, bytes: new Uint8Array(bytes), context: { chainId: 84532 }, position: 1, queued: 1, testApp: true };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { bytes: Array.from(bytes), address, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN },
  );
  await expect(popup.locator('.danger-box p.risk-lead.unlimited-spend')).toBeVisible();
  expect(await redLead(popup)).toMatchObject(RED_LEAD_STYLE);
});
