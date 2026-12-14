// The windows the line for queued requests changes (D1053), saved for the Tech Lead with the switch on (with "Reject"
// first on red windows on too, as QUEUE_LINE_ENV has it), at the real popup's size (420 × 680, the whole page) and at
// 320 px: a plain window first of three, a red one second of three, the third of three, the screens between two
// requests after Approve and after Reject, and a lone request (no line). Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-queue-line-shots.spec.ts
//
// What each window does is checked in tests/approvals-queue-line.spec.ts and packages/web's queue-line.test.ts.
import { type Page } from '@playwright/test';
import { evmTxSigningPayload, parseEvmTxRequest } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { routeQueueLine } from '../src/browser-routes.ts';
import { EVM_CHAIN_ID, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { approve, clickLauncher, errorCode, expect, fontsLoaded, login, newApp, okValue, openPartner, reject, runAction, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = { desktop: { width: 420, height: 680 }, narrow: { width: 320, height: 680 } } as const;

const UNLISTED = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x3333333333333333333333333333333333333333';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const evmTx = (over: { to?: string; value?: bigint; data?: string; nonce?: number } = {}) => ({
  type: '0x2',
  chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
  nonce: `0x${(over.nonce ?? 0).toString(16)}`,
  gas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: over.to ?? '0x000000000000000000000000000000000000dEaD',
  value: `0x${(over.value ?? 10n ** 16n).toString(16)}`,
  data: over.data ?? '0x',
});
const unlimited = () => evmTx({ to: UNLISTED, value: 0n, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n), nonce: 1 });

async function save(popup: Page, name: string): Promise<void> {
  for (const [size, viewport] of Object.entries(SIZES)) {
    await popup.setViewportSize(viewport);
    await fontsLoaded(popup);
    await popup.screenshot({ path: `${SHOTS}/${name}-${size}.png`, fullPage: true, animations: 'disabled' });
  }
}

/**
 * Posts a request to the window as its vault would (approvals-reject-first-shots.spec.ts), at `position` of `queued`:
 * the vault doesn't know it, so nothing follows its answer and the screen between two requests stays on show.
 */
async function inject(popup: Page, address: string, position: number, queued: number): Promise<void> {
  const { type: _t, ...tx } = evmTx({ nonce: 9 });
  const bytes = [...evmTxSigningPayload(parseEvmTxRequest(tx))];
  await popup.evaluate(
    ({ b, a, p, q, vaultOrigin, parentOrigin, chainId }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'E2E Partner', parentOrigin, kind: 'evm_tx', chain: 'evm', address: a, bytes: new Uint8Array(b), context: { chainId }, position: p, queued: q, testApp: true };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { b: bytes, a: address, p: position, q: queued, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN, chainId: EVM_CHAIN_ID },
  );
  await expect(popup.locator('header.app > p.queue-line')).toHaveText(position > 1 ? /^New request\./u : /more after this\.$/u);
}

test('the windows the queue line changes, switched on, at 420 and 320 px', async ({ page, browserName }) => {
  test.skip(!SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test.setTimeout(300_000);
  await routeQueueLine(page.context());
  await openPartner(page, await newApp());
  const { evm } = await login(page);

  // A lone request: no line (today's window).
  await runAction(page, 'lone', 'ethSignTx', evmTx({ nonce: 5 }));
  let popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('div.actions.decide')).toBeVisible();
  await save(popup, 'queue-lone-1of1');
  await reject(popup);
  expect(await errorCode(page, 'lone')).toBe(4001);
  await popup.close();

  // Three in one go.
  await runAction(page, 'one', 'ethSignTx', evmTx());
  await runAction(page, 'two', 'ethSignTx', unlimited());
  await runAction(page, 'three', 'ethSignTx', evmTx({ nonce: 2 }));
  popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('header.app > p.queue-line')).toHaveText('2 more after this.');
  await save(popup, 'queue-plain-1of3');
  await approve(popup);
  await okValue(page, 'one');
  await expect(popup.locator('header.app > p.queue-line')).toHaveText('New request. 1 more after this.');
  await save(popup, 'queue-red-2of3');
  await reject(popup);
  expect(await errorCode(page, 'two')).toBe(4001);
  await expect(popup.locator('header.app > p.queue-line')).toHaveText('New request.');
  await save(popup, 'queue-plain-3of3');
  await reject(popup);
  expect(await errorCode(page, 'three')).toBe(4001);

  // The screens between two requests (a request the vault doesn't know, answered: nothing follows it).
  await inject(popup, evm, 1, 2);
  await approve(popup);
  await expect(popup.getByText('Loading the request…')).toBeVisible();
  await save(popup, 'queue-between-approve');
  await inject(popup, evm, 1, 2);
  await reject(popup);
  await expect(popup.getByText('Loading the request…')).toBeVisible();
  await save(popup, 'queue-between-reject');
});
