// The windows "Reject" first on red windows changes (D1049), saved for the Tech Lead with the switch on, at the real
// popup's size (420 × 680, the whole page) and at 320 px: a red EVM window and a plain one, a red NEAR and Stellar
// window, raw signing, a request the window can't read, a red one in a queue, and the automatic-approvals window with
// a red line. Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/approvals-reject-first-shots.spec.ts
//
// What each window does is checked in tests/approvals-reject-first.spec.ts and packages/web's reject-first.test.ts.
import { type Page } from '@playwright/test';
import { base64Encode, encodeNearTransaction, nearImplicitPublicKey } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-base';
import { routeRejectFirst } from '../src/browser-routes.ts';
import { EVM_CHAIN_ID, NEAR_RPC, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { approve, clickLauncher, closeAnswered, errorCode, expect, fontsLoaded, login, newApp, okValue, openPartner, reject, runAction, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = { desktop: { width: 420, height: 680 }, narrow: { width: 320, height: 680 } } as const;

const UNLISTED = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x3333333333333333333333333333333333333333';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase().padStart(64, '0') : v.toString(16).padStart(64, '0'));
const call = (sig: string, ...args: (bigint | string)[]) => `${parseFunctionSignature(sig).selector}${args.map(word).join('')}`;
const evmTx = (over: { to?: string; value?: bigint; data?: string } = {}) => ({
  type: '0x2',
  chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
  nonce: '0x0',
  gas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x1',
  to: over.to ?? '0x000000000000000000000000000000000000dEaD',
  value: `0x${(over.value ?? 10n ** 16n).toString(16)}`,
  data: over.data ?? '0x',
});
const RED_POLICY = {
  v: 1,
  label: 'Payments',
  maxConsentMs: 3_600_000,
  limits: { perDayCount: 3 },
  evm: { chains: [{ chainId: 8453, maxValueWei: '1000', maxValueWeiPerDay: '3000', maxFeeWei: '1000', contracts: [{ address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', name: 'Example club', selectors: [{ selector: parseFunctionSignature('vote(address)').selector, signature: 'vote(address)', addressArgs: 'any' }] }] }] },
};

async function save(popup: Page, name: string): Promise<void> {
  for (const [size, viewport] of Object.entries(SIZES)) {
    await popup.setViewportSize(viewport);
    await fontsLoaded(popup);
    await popup.screenshot({ path: `${SHOTS}/${name}-${size}.png`, fullPage: true, animations: 'disabled' });
  }
}

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('div.actions.decide')).toBeVisible();
  return popup;
}

/** Posts a request to the window as its vault would (approval-dividers.spec.ts): for the kinds a test app can't send. */
async function inject(popup: Page, req: { kind: string; chain: string; address: string; bytes: number[]; context: Record<string, unknown>; position?: number; queued?: number }): Promise<void> {
  await popup.evaluate(() => document.querySelector('div.actions.decide')?.setAttribute('data-old', ''));
  await popup.evaluate(
    ({ r, vaultOrigin, parentOrigin }) => {
      const id = crypto.randomUUID().replace(/-/gu, '');
      const data = { v: 1, t: 'hana:approve-request', id, appName: 'E2E Partner', parentOrigin, kind: r.kind, chain: r.chain, address: r.address, bytes: new Uint8Array(r.bytes), context: r.context, position: r.position ?? 1, queued: r.queued ?? 1, testApp: true };
      const event = new MessageEvent('message', { data, origin: vaultOrigin });
      Object.defineProperty(event, 'source', { value: window.opener });
      window.dispatchEvent(event);
    },
    { r: req, vaultOrigin: VAULT_ORIGIN, parentOrigin: PARTNER_ORIGIN },
  );
  await expect(popup.locator('div.actions.decide:not([data-old])')).toHaveCount(1);
}

test('the windows "Reject" first changes, switched on, at 420 and 320 px', async ({ page, browserName }) => {
  test.skip(!SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test.setTimeout(300_000);
  await routeRejectFirst(page.context());
  await openPartner(page, await newApp({ settings: { autoApprovePolicy: RED_POLICY as never } }));
  const { stellar, evm } = await login(page);
  const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;
  await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'e2e_near_activate', params: { account_id: near } }) });

  let popup = await popupFor(page, 'plain', 'ethSignTx', evmTx());
  await save(popup, 'evm-plain');
  await approve(popup);
  await okValue(page, 'plain');

  await runAction(page, 'red', 'ethSignTx', evmTx({ to: UNLISTED, value: 0n, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) }));
  await expect(popup.getByRole('button', { name: 'Approve anyway', exact: true })).toBeVisible();
  await save(popup, 'evm-red-unlimited-permission');
  await runAction(page, 'unknown', 'ethSignTx', evmTx({ to: UNLISTED, value: 0n, data: '0xdeadbeef00' }));
  await expect(popup.getByText('Request 2 of 2', { exact: true })).toBeVisible();
  await save(popup, 'evm-red-queued');
  await reject(popup);
  await errorCode(page, 'red');
  await expect(popup.getByRole('button', { name: 'Approve anyway', exact: true })).toBeVisible();
  await reject(popup);
  await errorCode(page, 'unknown');

  // Raw signing and a request the window can't read: posted as the vault would (a test app can't send them).
  await inject(popup, { kind: 'raw', chain: 'evm', address: evm, bytes: Array.from(new Uint8Array(32).fill(7)), context: {} });
  await save(popup, 'raw-signing');
  await inject(popup, { kind: 'evm_tx', chain: 'evm', address: evm, bytes: [0x02, 0xc0], context: { chainId: EVM_CHAIN_ID } });
  await save(popup, 'unreadable-request');
  await popup.close();

  const key = { type: 'ed25519' as const, bytes: nearImplicitPublicKey(near) };
  const addKey = { type: 'addKey', publicKey: { type: 'ed25519', bytes: new Uint8Array(32).fill(9) }, accessKey: { nonce: 0n, permission: { type: 'fullAccess' } } } as never;
  popup = await popupFor(page, 'near', 'nearSignTx', base64Encode(encodeNearTransaction({ signerId: near, publicKey: key, nonce: 11n, receiverId: near, blockHash: new Uint8Array(32).fill(0x2a), actions: [addKey] })));
  await save(popup, 'near-red-full-control-key');
  await reject(popup);
  await errorCode(page, 'near');

  const xdr = new TransactionBuilder(new Account(stellar, '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.setOptions({ signer: { ed25519PublicKey: Keypair.random().publicKey(), weight: 1 } }))
    .setTimeout(300)
    .build()
    .toXDR();
  await runAction(page, 'stellar', 'stellarSignXdr', xdr);
  await expect(popup.locator('div.actions.decide[data-form="red"]')).toBeVisible();
  await save(popup, 'stellar-red-new-signer');
  await reject(popup);
  await errorCode(page, 'stellar');
  await closeAnswered(popup);

  popup = await popupFor(page, 'consent', 'requestAutoApprove');
  await save(popup, 'consent-red');
  await popup.getByRole('button', { name: 'Don’t allow', exact: true }).click();
  await okValue(page, 'consent');
});
