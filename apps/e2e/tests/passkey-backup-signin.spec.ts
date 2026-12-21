// D1045 (docs/passkey-spec.md "Linking and recovery": "a backup opens the passkey wallet's existing path"; "A lost
// passkey": "The backup opens the same wallet"): a wallet made with a passkey has a Google account as its backup, and
// that Google sign-in opens the wallet, on the whole stack: the partner page, the real vault, the sign-in window, the
// API and the mocked chain and MPC.
//
// The account is put on the mocked chain (`POST /__e2e/links/passkey-wallet`): the chain there makes no passkey
// sign-in (the window's passkey screens have their own specs, passkey-window.spec.ts and passkey-backup.spec.ts).
// Everything after that is the product's: the vault reads the backup's standing and the passkey root's on both NEAR
// providers, shows the member's notice, and asks for a session; the chain gives the session the passkey's own path.
//
// Proof it is the same wallet and no new one: the session is on `{scope}#passkey#{sub}#0` (none on the Google
// account's own path), and the addresses the page gets are the ones this test works out from the test MPC for that
// path alone.
//
// The contrast: a page on SDK 0.7.0 (which holds no passkey wallet's session) is refused as before, nothing opened.
import type { Page } from '@playwright/test';
import { addressOfExport, addressesFromCkdSecret, base64Decode, ckdAppId, decryptCkd, fromUtf8, newAppKey } from '@hana-id/core';
import { mpcAnswer } from '../src/server/chain.ts';
import { E2E_ENV, NEAR_RPC, NEAR_RPC_FALLBACK } from '../src/stack.ts';
import { type App, chainView, chooseAccount, clickAction, clickLauncher, errorOf, expect, guardedClick, newApp, okValue, openPartner, runAction, test, waitPersisted } from './fixtures.ts';
import { control, nameSdk, namedSdk, newSub } from './instant-signin-steps.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the rule is the vault’s, one browser is enough');
// Never retried (D985): a wallet's path and a key's reveal, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });

const hex64 = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

/** The wallet's addresses on `path`, from the test MPC alone: no vault, API or chain code. */
function addressesOf(path: string): { stellar: string; evm: string } {
  const key = newAppKey();
  const a = addressesFromCkdSecret(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(E2E_ENV.signer, path), E2E_ENV.ckdNetworkKey));
  return { stellar: a.stellar, evm: a.evm };
}

function nearViews(p: Page): { rpc: string; method: string; args: Record<string, unknown> }[] {
  const seen: { rpc: string; method: string; args: Record<string, unknown> }[] = [];
  p.on('response', (res) => {
    const rpc = [NEAR_RPC, NEAR_RPC_FALLBACK].find((o) => res.url() === o || res.url().startsWith(`${o}/`));
    if (!rpc || res.request().method() !== 'POST') return;
    const params = (res.request().postDataJSON() as { params?: { request_type?: string; method_name?: string; args_base64?: string } } | null)?.params;
    if (params?.request_type !== 'call_function' || typeof params.method_name !== 'string') return;
    seen.push({ rpc, method: params.method_name, args: JSON.parse(fromUtf8(base64Decode(params.args_base64 ?? ''))) as Record<string, unknown> });
  });
  return seen;
}

/** An app with Google, email and a passkey on a scope of its own, and a passkey wallet there backed up by `sub`. */
async function walletWithBackup(sub: string): Promise<{ app: App; passkeySub: string; path: string }> {
  const scopeId = `pkbs${newSub().slice(0, 12)}`;
  const app = await newApp({ scopeId, loginMethods: 'google,email,passkey' });
  const passkeySub = hex64();
  await control('/__e2e/links/passkey-wallet', { scopeId, passkeySub, member: { provider: 'google', sub } });
  return { app, passkeySub, path: `${scopeId}#passkey#${passkeySub}#0` };
}

async function googleToWindow(page: Page, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  return popup;
}

test('a Google backup opens the passkey’s wallet: the passkey’s own path and addresses, after the member’s notice; then exports its key', async ({ page, google }) => {
  test.setTimeout(120_000);
  expect(new URL(NEAR_RPC_FALLBACK).origin).not.toBe(new URL(NEAR_RPC).origin);
  const sub = newSub();
  google.accounts = [{ sub, label: 'Backup', email: `e2e-pkbs-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  const { app, passkeySub, path } = await walletWithBackup(sub);
  const expected = addressesOf(path);

  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, app)).toBe('ok');
  expect(await namedSdk(page)).toBe('0.8.0');
  const vaultViews = nearViews(page);

  const popup = await googleToWindow(page, 'login');
  // The member's own notice (chosen wording, with "a passkey" as the wallet's other sign-in), before anything opens.
  await expect(popup.locator('h1')).toHaveText('This Google account and a passkey open the same wallet');
  await expect(popup.locator('#member-link-what')).toContainText('a passkey opens the same wallet as this Google account.');
  expect((await chainView(passkeySub)).sessions).toBe(0);
  await popup.click('#member-was-me');
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'login', 60_000);

  // The same wallet: the passkey path's addresses, one session on that path, none on the Google account's own.
  expect({ stellar: wallet.stellar, evm: wallet.evm }).toEqual(expected);
  expect((await chainView(passkeySub)).sessions).toBe(1);
  expect((await chainView(sub)).sessions).toBe(0);
  // What reached the chain: the Google token alone, in the session call.
  expect((await chainView(sub)).relayed).toEqual([{ method: 'create_session_and_derive', tokens: [expect.objectContaining({ provider: 'google', sub })] }]);
  // Both providers answered for the backup and for the passkey root before the session was asked for.
  for (const rpc of [NEAR_RPC, NEAR_RPC_FALLBACK]) {
    const identities = vaultViews.filter((v) => v.rpc === rpc && v.method === 'get_identity').map((v) => ({ provider: v.args.provider, sub: v.args.sub }));
    expect(identities, rpc).toContainEqual({ provider: 'google', sub });
    expect(identities, rpc).toContainEqual({ provider: 'passkey', sub: passkeySub });
  }
  await runAction(page, 'acct', 'account');
  expect(await okValue(page, 'acct')).toMatchObject({
    methods: [
      { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
      { provider: 'google', status: 'active', root: false },
    ],
  });
  await waitPersisted(page, wallet.evm);

  // Key export is a sign-in: the backup signs in again in the export window and gets this wallet's key.
  await runAction(page, 'export', 'exportKey', 'evm');
  const exportWindow = await clickLauncher(page, 'Export key in Journear Passport');
  const exportViews = nearViews(exportWindow);
  expect(await okValue(page, 'export')).toBeNull();
  await expect(exportWindow.getByText(wallet.evm)).toBeVisible();
  const childP = exportWindow.waitForEvent('popup');
  await exportWindow.getByRole('button', { name: 'Sign in again to continue' }).click();
  const child = await childP;
  await child.click('#continue-google');
  await chooseAccount(child);
  await exportWindow.getByRole('textbox').fill('EXPORT');
  await guardedClick(exportWindow, 'Continue');
  const secret = exportWindow.locator('code.secret');
  await exportWindow.locator('.reveal-ack input').check();
  await guardedClick(exportWindow, 'Show key');
  await expect(secret).toHaveText(/^0x[0-9a-f]{64}$/u);
  expect(addressOfExport('evm', (await secret.textContent()) ?? '')).toBe(expected.evm);
  for (const rpc of [NEAR_RPC, NEAR_RPC_FALLBACK]) {
    const identities = exportViews.filter((v) => v.rpc === rpc && v.method === 'get_identity').map((v) => ({ provider: v.args.provider, sub: v.args.sub }));
    expect(identities, rpc).toContainEqual({ provider: 'google', sub });
    expect(identities, rpc).toContainEqual({ provider: 'passkey', sub: passkeySub });
  }
});

test('a page on SDK 0.7.0: the same backup is refused as before, and nothing opens on either path', async ({ page, google }) => {
  test.setTimeout(90_000);
  const sub = newSub();
  google.accounts = [{ sub, label: 'Backup', email: `e2e-pkbs-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  const { app, passkeySub } = await walletWithBackup(sub);
  await nameSdk(page, '0.7.0');
  expect(await openPartner(page, app)).toBe('ok');
  expect(await namedSdk(page)).toBe('0.7.0');
  const popup = await googleToWindow(page, 'login');
  expect(await errorOf(page, 'login', 60_000)).toEqual({ code: 'login_method_unavailable', reason: 'root_unsupported' });
  expect((await chainView(passkeySub)).sessions).toBe(0);
  expect((await chainView(sub)).sessions).toBe(0);
  expect((await chainView(sub)).relayed).toEqual([]);
  // Closed only once it shows its last screen: it is still moving there when the partner page has its error, and a
  // close sent to Chromium in the instant that page takes over is lost (`close()` then never returns).
  await expect(popup.locator('h1')).toHaveText('Sign-in stopped');
  await expect(popup.locator('p.code')).toHaveText('Error code (for support): login_method_unavailable');
  await popup.close();
});
