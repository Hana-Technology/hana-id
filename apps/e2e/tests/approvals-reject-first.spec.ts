// "Reject" first on red windows (simpler approvals piece 3, D1049), in a real browser, switched on: the e2e auth origin
// is routed to the reject-first env's pages (src/browser-routes.ts routeRejectFirst; src/stack.ts REJECT_FIRST_ENV is
// E2E_ENV with only the switch on), so the whole flow runs as usual: the partner page asks, the vault opens this window,
// and the partner gets the signature or 4001. On a window with a red line "Reject" is the filled button and the other
// reads "Approve anyway" (outlined), in the same places as on a plain window; Enter and Escape never approve; the guard
// is unchanged; at 320 px and at twice the text size the row still fits, in the same order. And with the switch off
// (E2E_ENV's own pages, every other spec) the window is as before.
import { type Locator, type Page } from '@playwright/test';
import { base64Encode, encodeNearTransaction, nearImplicitPublicKey } from '@hana-id/core';
import { parseFunctionSignature } from '@hana-id/core/decode';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-base';
import { routeRejectFirst } from '../src/browser-routes.ts';
import { EVM_CHAIN_ID, NEAR_RPC } from '../src/stack.ts';
import { animationsDone, approve, clickLauncher, closeAnswered, errorCode, expect, login, newApp, okValue, openPartner, peek, reject, runAction, test } from './fixtures.ts';

// Never retried (D985): the guard's timing on a red window (Enter, Escape and a click in the first second never
// approve), where a pass on a second try is a regression, not flakiness.
test.describe.configure({ retries: 0 });

const RECIPIENT = '0x000000000000000000000000000000000000dEaD';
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
  to: over.to ?? RECIPIENT,
  value: `0x${(over.value ?? 10n ** 16n).toString(16)}`,
  data: over.data ?? '0x',
});
/** A permission with no limit on a token Journear hasn't listed: a red window. */
const unlimited = () => evmTx({ to: UNLISTED, value: 0n, data: call('approve(address,uint256)', SPENDER, 2n ** 256n - 1n) });

/** A policy whose contract line lets the app name any address: the automatic-approvals window's red line. */
const RED_POLICY = {
  v: 1,
  label: 'Payments',
  maxConsentMs: 3_600_000,
  limits: { perDayCount: 3 },
  evm: {
    chains: [
      {
        chainId: 8453,
        maxValueWei: '1000',
        maxValueWeiPerDay: '3000',
        maxFeeWei: '1000',
        contracts: [{ address: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD', name: 'Example club', selectors: [{ selector: parseFunctionSignature('vote(address)').selector, signature: 'vote(address)', addressArgs: 'any' }] }],
      },
    ],
  },
};

const row = (popup: Page) => popup.locator('div.actions.decide');
const button = (popup: Page, name: string): Locator => popup.getByRole('button', { name, exact: true });

async function popupFor(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  await runAction(page, name, action, ...args);
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(row(popup)).toBeVisible();
  return popup;
}

/** Signed in on a test app, with this context's auth origin on the switch-on pages unless `off`. */
async function signedIn(page: Page, o: { off?: boolean; policy?: unknown } = {}): Promise<{ stellar: string; evm: string; near: string }> {
  if (!o.off) await routeRejectFirst(page.context());
  await openPartner(page, await newApp(o.policy ? { settings: { autoApprovePolicy: o.policy as never } } : {}));
  const { stellar, evm } = await login(page);
  const near = (await page.evaluate(() => (window as any).e2e.addresses().near)) as string;
  return { stellar, evm, near };
}

/** The decision row as the user sees it: each button's words, its look, and its box. */
async function decideRow(popup: Page): Promise<{ form: string | null; buttons: { text: string; filled: boolean; x: number; w: number }[] }> {
  await animationsDone(popup);
  return row(popup).evaluate((r) => ({
    form: r.getAttribute('data-form'),
    buttons: [...r.querySelectorAll('button')].map((b) => {
      const box = b.getBoundingClientRect();
      return { text: b.textContent ?? '', filled: b.classList.contains('jp-btn-primary'), x: Math.round(box.x), w: Math.round(box.width) };
    }),
  }));
}

test.describe('switched on', () => {
  test('a red window: "Reject" filled, "Approve anyway" outlined and named by the red reason; Enter and Escape never approve; the guarded click signs', async ({ page }) => {
    await signedIn(page);
    const popup = await popupFor(page, 'red', 'ethSignTx', unlimited());
    const shown = await decideRow(popup);
    expect(shown.form).toBe('red');
    expect(shown.buttons.map((b) => [b.text, b.filled])).toEqual([
      ['Reject', true],
      ['Approve anyway', false],
    ]);
    // A screen reader hears why it says "anyway": the red box's bold first sentence, then the guard's line.
    const anyway = button(popup, 'Approve anyway');
    await expect(anyway).toHaveAttribute('aria-describedby', 'red-reason guard-hint');
    await expect(popup.locator('.danger-box #red-reason')).toBeVisible();
    await expect(anyway).toHaveAccessibleDescription(/\S/u);

    // Straight after it opens: Enter, Escape, and Enter on the just-focused button: none approves.
    await popup.keyboard.press('Enter');
    await popup.keyboard.press('Escape');
    await anyway.focus().catch(() => undefined);
    await popup.keyboard.press('Enter');
    expect(await peek(page, 'red')).toEqual({ state: 'pending' });
    expect(popup.isClosed()).toBe(false);

    await approve(popup, 'Approve anyway');
    expect(await okValue(page, 'red')).toMatchObject({ valid: true });
    await closeAnswered(popup);
  });

  test('"Reject" on a red window: the partner gets 4001 and nothing is signed', async ({ page }) => {
    await signedIn(page);
    const popup = await popupFor(page, 'red', 'ethSignTx', unlimited());
    await reject(popup);
    expect(await errorCode(page, 'red')).toBe(4001);
    await expect(popup.getByRole('heading', { name: 'Rejected', exact: true })).toBeVisible();
  });

  test('a plain window as before ("Reject", "Approve" filled), and a red one in the same window keeps both buttons in their places', async ({ page }) => {
    await signedIn(page);
    const popup = await popupFor(page, 'plain', 'ethSignTx', evmTx());
    const plain = await decideRow(popup);
    expect(plain.form).toBe('plain');
    expect(plain.buttons.map((b) => [b.text, b.filled])).toEqual([
      ['Reject', false],
      ['Approve', true],
    ]);
    await expect(button(popup, 'Approve')).toHaveAttribute('aria-describedby', 'guard-hint');
    await approve(popup);
    await okValue(page, 'plain');

    // The next request in the same window, a red one: the same two places, only the looks and the words swap.
    await runAction(page, 'red', 'ethSignTx', unlimited());
    await expect(button(popup, 'Approve anyway')).toBeVisible();
    const red = await decideRow(popup);
    // Within a pixel: the two looks' borders round differently.
    for (const [i, b] of red.buttons.entries()) {
      expect(Math.abs(b.x - plain.buttons[i]!.x), `button ${i}'s left edge`).toBeLessThanOrEqual(1);
      expect(Math.abs(b.w - plain.buttons[i]!.w), `button ${i}'s width`).toBeLessThanOrEqual(1);
    }
    expect(red.buttons.map((b) => [b.text, b.filled])).toEqual([
      ['Reject', true],
      ['Approve anyway', false],
    ]);
    await reject(popup);
    expect(await errorCode(page, 'red')).toBe(4001);
  });

  test('at 320 px and at twice the text size the row fits, in the same order, words whole', async ({ page }) => {
    await signedIn(page);
    const popup = await popupFor(page, 'red', 'ethSignTx', unlimited());
    for (const [width, text] of [
      [320, '100%'],
      [420, '200%'],
      [320, '200%'],
    ] as const) {
      await popup.setViewportSize({ width, height: 680 });
      await popup.evaluate((t) => (document.documentElement.style.fontSize = t), text);
      await animationsDone(popup);
      const fit = await row(popup).evaluate((r) => {
        const page = document.documentElement;
        const bs = [...r.querySelectorAll('button')];
        return {
          noSideScroll: page.scrollWidth <= page.clientWidth,
          inRow: bs.every((b) => b.getBoundingClientRect().left >= r.getBoundingClientRect().left - 0.5 && b.getBoundingClientRect().right <= r.getBoundingClientRect().right + 0.5),
          wordsWhole: bs.every((b) => b.scrollWidth <= b.clientWidth),
          order: bs.map((b) => b.getAttribute('data-action')),
          rejectFirst: bs.length === 2 && (bs[0]!.getBoundingClientRect().right <= bs[1]!.getBoundingClientRect().left + 0.5 || bs[0]!.getBoundingClientRect().bottom <= bs[1]!.getBoundingClientRect().top + 0.5),
        };
      });
      expect(fit, `${width} px, text ${text}`).toEqual({ noSideScroll: true, inRow: true, wordsWhole: true, order: ['reject', 'approve'], rejectFirst: true });
    }
    await reject(popup);
    expect(await errorCode(page, 'red')).toBe(4001);
  });

  test('a red NEAR window and a red Stellar window: "Reject" first, "Approve anyway" signs', async ({ page }) => {
    const { stellar, near } = await signedIn(page);
    await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'e2e_near_activate', params: { account_id: near } }) });
    // A full-control key on the user's own NEAR account.
    const key = { type: 'ed25519' as const, bytes: nearImplicitPublicKey(near) };
    const addKey = { type: 'addKey', publicKey: { type: 'ed25519', bytes: new Uint8Array(32).fill(9) }, accessKey: { nonce: 0n, permission: { type: 'fullAccess' } } } as never;
    let popup = await popupFor(page, 'near', 'nearSignTx', base64Encode(encodeNearTransaction({ signerId: near, publicKey: key, nonce: 11n, receiverId: near, blockHash: new Uint8Array(32).fill(0x2a), actions: [addKey] })));
    expect((await decideRow(popup)).buttons.map((b) => [b.text, b.filled])).toEqual([
      ['Reject', true],
      ['Approve anyway', false],
    ]);
    await approve(popup, 'Approve anyway');
    await okValue(page, 'near');
    await closeAnswered(popup);

    // A new signer on the user's Stellar account.
    const xdr = new TransactionBuilder(new Account(stellar, '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.setOptions({ signer: { ed25519PublicKey: Keypair.random().publicKey(), weight: 1 } }))
      .setTimeout(300)
      .build()
      .toXDR();
    popup = await popupFor(page, 'stellar', 'stellarSignXdr', xdr);
    expect((await decideRow(popup)).buttons.map((b) => [b.text, b.filled])).toEqual([
      ['Reject', true],
      ['Approve anyway', false],
    ]);
    await approve(popup, 'Approve anyway');
    expect(await okValue(page, 'stellar')).toEqual({ signerAddress: stellar });
    await closeAnswered(popup);
  });

  test('the automatic-approvals window with a red line: "Don’t allow" filled, "Allow anyway" outlined; either answer reaches the app as before', async ({ page }) => {
    await signedIn(page, { policy: RED_POLICY });
    let popup = await popupFor(page, 'consent', 'requestAutoApprove');
    expect((await decideRow(popup)).buttons.map((b) => [b.text, b.filled])).toEqual([
      ['Don’t allow', true],
      ['Allow anyway', false],
    ]);
    await expect(button(popup, 'Allow anyway')).toHaveAttribute('aria-describedby', 'red-reason guard-hint');
    // "Don’t allow" answers as before: not granted.
    await button(popup, 'Don’t allow').click();
    expect(await okValue(page, 'consent')).toEqual({ granted: false });
    await closeAnswered(popup);

    popup = await popupFor(page, 'consent2', 'requestAutoApprove');
    await approve(popup, 'Allow anyway');
    expect(await okValue(page, 'consent2')).toMatchObject({ granted: true });
  });
});

test('switched off (every env today): a red window as before, "Approve" filled, no marks', async ({ page }) => {
  await signedIn(page, { off: true });
  const popup = await popupFor(page, 'red', 'ethSignTx', unlimited());
  await expect(popup.locator('.danger-box')).toBeVisible();
  const shown = await decideRow(popup);
  expect(shown.form).toBeNull();
  expect(shown.buttons.map((b) => [b.text, b.filled])).toEqual([
    ['Reject', false],
    ['Approve', true],
  ]);
  expect(await row(popup).evaluate((r) => r.outerHTML)).not.toMatch(/\bdata-(?:form|action)=|anyway/u);
  await expect(popup.locator('#red-reason')).toHaveCount(0);
  await approve(popup);
  expect(await okValue(page, 'red')).toMatchObject({ valid: true });
});
