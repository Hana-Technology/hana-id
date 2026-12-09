// Standard interfaces (docs/batch-b-spec.md "Standard interfaces"): viem and wagmi over the EIP-1193 provider (wagmi
// finds it through EIP-6963), and Stellar Wallets Kit 1.9.x and 2.x with HanaIdModule. Each signs through the approval
// popup. A disconnect signs the user out of Journear Passport for the site, on EVM (wagmi's disconnect sends
// wallet_revokePermissions) as on Stellar (SWK 2.x's disconnect is hana.logout()), so the next connect is a new
// sign-in (D949).
//
// The connect paths (wagmi connect, SWK getAddress/fetchAddress) call window.open after the libraries' own awaits.
// Safari blocks a popup there; Playwright's browsers never block popups, so in WebKit the partner page's window.open
// returns null instead (`blockPopups`), as Safari's blocker does, and the login goes through the vault's launcher.
import { type Page } from '@playwright/test';
import { type TransactionSerialized, keccak256, parseTransaction, recoverTransactionAddress } from 'viem';
import { EVM_CHAIN_ID } from '../src/stack.ts';
import { approve, chooseAccount, clickAction, clickLauncher, closeOf, errorCode, evmBroadcasts, expect, login, newApp, okValue, openPartner, runAction, shares, status, test, vaultRecordKeys, waitReady } from './fixtures.ts';

/**
 * Runs a connect action from a click, then finishes the login it starts: through the login popup, or (WebKit) through
 * the vault's "Sign in with Journear Passport" launcher.
 */
async function connectFromClick(page: Page, name: string, action: string, viaLauncher: boolean): Promise<void> {
  if (viaLauncher) {
    await clickAction(page, name, action);
    const popup = await clickLauncher(page, 'Sign in with Journear Passport');
    expect(new URL(popup.url()).search).toBe('?from=vault');
    await chooseAccount(popup);
  } else {
    const popupP = page.waitForEvent('popup');
    await clickAction(page, name, action);
    await chooseAccount(await popupP);
  }
}

async function approveNext(page: Page): Promise<void> {
  await approve(await clickLauncher(page, 'Review in Journear Passport'));
}

/** Counts the windows `page` opens from now on (a disconnect must open none). */
function countPopups(page: Page): { readonly n: number } {
  const seen = { n: 0 };
  page.on('popup', () => {
    seen.n++;
  });
  return seen;
}

/** The SDK's own `disconnect` events the partner page received (a logout of its own sends none). */
const sdkDisconnects = (page: Page): Promise<unknown[]> => page.evaluate(() => ((window as any).e2e.events as { name: string; data: unknown }[]).filter((e) => e.name === 'disconnect'));

test.describe('EVM', () => {
  test('viem signs a message and sends a transaction through approval', async ({ page }) => {
    const app = await newApp();
    await openPartner(page, app);
    const { evm } = await login(page);

    await runAction(page, 'msg', 'viemSignMessage', 'hello from viem');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await approve(popup);
    expect(await okValue(page, 'msg')).toEqual({ account: evm, valid: true });

    // Within 15 s the same popup shows the next request (filled from the chain RPC, then approved).
    await runAction(page, 'tx', 'viemSendTx');
    await approve(popup);
    const { hash } = await okValue<{ hash: string }>(page, 'tx');
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/u);
    // The mocked chain is shared by the parallel tests: find this broadcast by its hash.
    const raw = (await evmBroadcasts()).find((r) => keccak256(r) === hash);
    if (!raw) throw new Error('the transaction was not broadcast');
    const tx = parseTransaction(raw as TransactionSerialized);
    expect(tx).toMatchObject({ type: 'eip1559', chainId: EVM_CHAIN_ID, value: 1000n });
    expect(tx.to?.toLowerCase()).toBe('0x000000000000000000000000000000000000dead');
    expect(await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })).toBe(evm);
  });

  test('wagmi connects through EIP-6963 and signs through approval', async ({ page, browserName }) => {
    const webkit = browserName === 'webkit';
    const app = await newApp();
    await openPartner(page, app, { blockPopups: webkit });
    await connectFromClick(page, 'connect', 'wagmiConnect', webkit);
    const { accounts, chainId } = await okValue<{ accounts: string[]; chainId: number }>(page, 'connect');
    const evm = (await page.evaluate(() => (window as any).e2e.addresses().evm)) as string;
    expect(accounts).toEqual([evm]);
    expect(chainId).toBe(EVM_CHAIN_ID);

    await runAction(page, 'msg', 'wagmiSignMessage', 'hello from wagmi');
    await approveNext(page);
    expect(await okValue(page, 'msg')).toEqual({ valid: true });
  });

  test("wagmi's Disconnect signs the user out for the site; Connect again opens the sign-in window, not a silent reconnect (D949)", async ({ page, browserName }) => {
    const webkit = browserName === 'webkit';
    const app = await newApp();
    await openPartner(page, app, { blockPopups: webkit });
    await connectFromClick(page, 'connect', 'wagmiConnect', webkit);
    const { accounts } = await okValue<{ accounts: string[] }>(page, 'connect');

    const popups = countPopups(page);
    await runAction(page, 'off', 'wagmiDisconnect');
    await okValue(page, 'off');
    // wagmi waits 100 ms for the answer; the sign-out finishes on its own after that if it takes longer.
    await expect.poll(() => status(page)).toBe('logged_out');
    expect(await page.evaluate(() => (window as any).e2e.addresses())).toBeNull();
    await runAction(page, 'shown', 'wagmiAccount');
    expect(await okValue(page, 'shown')).toEqual({ status: 'disconnected', address: null });
    expect(popups.n).toBe(0);
    expect(await sdkDisconnects(page)).toEqual([]);

    // Connecting again goes through a real sign-in (the sign-in window, or the launcher in WebKit): connectFromClick
    // waits for it and picks the account, and would time out on a silent reconnect.
    await connectFromClick(page, 'again', 'wagmiConnect', webkit);
    expect((await okValue<{ accounts: string[] }>(page, 'again')).accounts).toEqual(accounts);
    expect(await status(page)).toBe('logged_in');
  });

  test.describe('never retried (D985)', () => {
    // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
    test.describe.configure({ retries: 0 });
    test("wagmi's Disconnect in one tab signs the site's other tabs out too, and the stored session goes (D949)", async ({ context }) => {
      const app = await newApp();
      const a = await context.newPage();
      await openPartner(a, app);
      const { evm } = await login(a); // waits until the session is stored, so the second tab unlocks
      // wagmi connects by itself on the sign-in (its EIP-6963 connector hears accountsChanged).
      await expect
        .poll(async () => {
          await runAction(a, 'shown', 'wagmiAccount');
          return okValue(a, 'shown');
        })
        .toEqual({ status: 'connected', address: evm });
      const b = await context.newPage();
      await openPartner(b, app);
      expect(await status(b)).toBe('logged_in');

      await runAction(a, 'off', 'wagmiDisconnect');
      await okValue(a, 'off');
      await expect.poll(() => status(a)).toBe('logged_out');
      await expect.poll(() => status(b)).toBe('logged_out');
      // In the other tab it is another tab's logout: a disconnect with no reason, as for hana.logout().
      expect(await b.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'disconnect').map((e: { data: unknown }) => e.data))).toEqual([{ code: 4900 }]);
      expect(await sdkDisconnects(a)).toEqual([]);
      expect(await vaultRecordKeys(a)).toEqual([]);
      // The API is told after the device is signed out (D949).
      await expect.poll(async () => (await shares(app)).every((x) => x.revoked)).toBe(true);
      await b.reload();
      await waitReady(b);
      expect(await status(b)).toBe('logged_out');
    });
  });

  test.describe('never retried (D985)', () => {
    // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
    test.describe.configure({ retries: 0 });
    test("wagmi's Disconnect while an approval window is open: the window closes and the request ends, as on a sign-out in another tab (D949)", async ({ page }) => {
      const app = await newApp();
      await openPartner(page, app);
      await connectFromClick(page, 'connect', 'wagmiConnect', false);
      await okValue(page, 'connect');

      await runAction(page, 'msg', 'wagmiSignMessage', 'never signed');
      const popup = await clickLauncher(page, 'Review in Journear Passport');
      await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      const closed = closeOf(popup);
      await runAction(page, 'off', 'wagmiDisconnect');
      await okValue(page, 'off');
      await closed;
      expect(await errorCode(page, 'msg')).toBe(4900);
      await expect.poll(() => status(page)).toBe('logged_out');
    });
  });
});

for (const kit of ['swk1', 'swk2'] as const) {
  test(`Stellar Wallets Kit ${kit === 'swk1' ? '1.9.x' : '2.x'} connects with HanaIdModule and signs through approval`, async ({ page, browserName }) => {
    const webkit = browserName === 'webkit';
    const app = await newApp();
    await openPartner(page, app, { blockPopups: webkit });
    await connectFromClick(page, 'connect', `${kit}Connect`, webkit);
    const { address } = await okValue<{ address: string }>(page, 'connect');
    expect(address).toMatch(/^G[A-Z2-7]{55}$/u);

    await runAction(page, 'tx', `${kit}SignTx`);
    await approveNext(page);
    expect(await okValue(page, 'tx')).toEqual({ signerAddress: address, valid: true });
  });
}

test("Stellar Wallets Kit 2.x's disconnect still signs the user out (hana.logout()); connecting again opens the sign-in window (D949: unchanged)", async ({ page, browserName }) => {
  const webkit = browserName === 'webkit';
  const app = await newApp();
  await openPartner(page, app, { blockPopups: webkit });
  await connectFromClick(page, 'connect', 'swk2Connect', webkit);
  const { address } = await okValue<{ address: string }>(page, 'connect');
  const popups = countPopups(page);
  await runAction(page, 'off', 'swk2Disconnect');
  await okValue(page, 'off');
  await expect.poll(() => status(page)).toBe('logged_out');
  expect(popups.n).toBe(0);
  expect(await sdkDisconnects(page)).toEqual([]);
  await connectFromClick(page, 'again', 'swk2Reconnect', webkit);
  expect((await okValue<{ address: string }>(page, 'again')).address).toBe(address);
});
