// D1061 (under D1059, passkey linking piece 3): a wallet made with a passkey takes no automatic link. On the whole
// stack (the partner page, the real vault, the sign-in window, the API, apps/email-issuer's own Worker and the mocked
// chain), both shapes where two of the wallet's would-be sign-ins share one address end signed in to the passkey's
// wallet, by the sign-in that already opens it, with no new member on chain:
// - A′: the address is the passkey wallet's email backup; Google signs in with that Gmail address. The issuer mints no
//   silent token: the window offers "Sign in with email" only, and that email sign-in (after the member's notice)
//   opens the passkey's wallet.
// - B′: the address's Google account is the passkey wallet's backup; the email signs in. The issuer gives no case-B
//   ticket and says `root: 'passkey'`: the window draws the Tech Lead's line with "Continue with Google" only, and that
//   Google sign-in opens the passkey's wallet.
//
// The passkey wallet is put on the mocked chain (`POST /__e2e/links/passkey-wallet`, as passkey-backup-signin.spec.ts).
import type { Page, TestInfo } from '@playwright/test';
import { ISSUER_URL } from '../src/stack.ts';
import { type App, chainView, clickAction, clickMayClose, clickUntilTaken, closeOf, expect, newApp, okValue, openPartner, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { control, nameSdk, newSub } from './instant-signin-steps.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the rule is the issuer’s and the vault’s, one browser is enough');
// Never retried (D985): a wallet's path, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });

const hex64 = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
/** A Gmail address (Google-hosted: the case the issuer would have linked silently), unique per test. No dots. */
const gmail = (info: TestInfo, tag: string): string => `e2epk${tag}${info.project.name}${rand()}@gmail.com`;

const mails = async (to: string): Promise<{ kind: string; text: string }[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { kind: string; text: string }[];
const codeCount = async (to: string): Promise<number> => (await mails(to)).filter((m) => m.kind === 'code').length;
async function codeFor(to: string, previous: number): Promise<string> {
  await expect.poll(() => codeCount(to), { timeout: 10_000 }).toBeGreaterThan(previous);
  const codes = (await mails(to)).filter((m) => m.kind === 'code');
  return /\b(\d{6})\b/u.exec(codes.at(-1)!.text)![1] as string;
}

/** The address screen: `to`, Send code, then the code and Continue (the window may close after it). */
async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  await popup.fill('#email-address', to);
  const before = await codeCount(to);
  await clickUntilTaken(popup, '#email-send');
  await expect(popup.locator('#email-code')).toBeVisible();
  await popup.fill('#email-code', await codeFor(to, before));
  await clickMayClose(popup, '#email-verify');
}

/** An app with Google, email and a passkey on a scope of its own. */
async function newScope(tag: string): Promise<{ app: App; scopeId: string }> {
  const scopeId = `pkna${tag}${newSub().slice(0, 10)}`;
  return { app: await newApp({ scopeId, loginMethods: 'google,email,passkey' }), scopeId };
}

/** A passkey wallet in `scopeId` with `member` as its active backup. */
async function passkeyWallet(scopeId: string, member: { provider: 'google' | 'email'; sub: string }): Promise<string> {
  const passkeySub = hex64();
  await control('/__e2e/links/passkey-wallet', { scopeId, passkeySub, member });
  return passkeySub;
}

async function account(page: Page, name: string): Promise<unknown> {
  await runAction(page, name, 'account');
  return okValue(page, name);
}
const ONE_BACKUP = (provider: string) => ({
  methods: [
    { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
    { provider, status: 'active', root: false },
  ],
});

test('A′: Google with the address of a passkey wallet’s email backup gets “Sign in with email” only; the email opens the passkey’s wallet, nothing joins', async ({ page, google }, info) => {
  test.setTimeout(150_000);
  const to = gmail(info, 'a');
  const gSub = newSub();
  google.accounts = [{ sub: gSub, label: 'A', email: to, emailVerified: true }];
  // The address's own `sub`, as the issuer names it (scope-independent): one email sign-in on a scope of its own.
  const probe = await newScope('p');
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, probe.app)).toBe('ok');
  const first = page.waitForEvent('popup');
  await clickAction(page, 'probe', 'loginWith', { method: 'email' });
  const probePopup = await first;
  const probeClosed = closeOf(probePopup);
  await emailCode(probePopup, to);
  await probeClosed;
  const own = await okValue<{ evm: string }>(page, 'probe', 60_000);
  await waitPersisted(page, own.evm);
  let eSub = '';
  await expect.poll(async () => (eSub = (await walletDirectory(own.evm)).flatMap((u) => u.identities).find((i) => i.provider === 'email')?.sub ?? ''), { timeout: 15_000 }).not.toBe('');

  // The passkey wallet, in a scope of its own, with that address as its email backup.
  const { app, scopeId } = await newScope('a');
  const passkeySub = await passkeyWallet(scopeId, { provider: 'email', sub: eSub });
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, app)).toBe('ok');
  const notices = async (): Promise<number> => (await mails(to)).filter((m) => m.kind === 'link_notice').length;
  const noticesBefore = await notices();
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  // The existing `use_email` screen, word for word: no silent link, no "Link and continue".
  await expect(popup.locator('h1')).toHaveText('Sign in with email');
  await expect(popup.getByText('Your Google account’s email already opens a wallet here, which can’t take a Google sign-in. Sign in with that email to open it.')).toBeVisible();
  await expect(popup.locator('#link-continue')).toHaveCount(0);
  // No link notice was mailed (the issuer minted nothing).
  expect(await notices()).toBe(noticesBefore);
  await popup.click('#link-use-email');
  await emailCode(popup, to);
  // The member's notice names the passkey, then the passkey's wallet opens.
  await expect(popup.locator('h1')).toHaveText('This email address and a passkey open the same wallet');
  const left = closeOf(popup);
  await popup.click('#member-was-me');
  await okValue(page, 'login', 60_000);
  await left;
  expect((await chainView(passkeySub)).sessions).toBe(1);
  expect((await chainView(gSub)).sessions).toBe(0);
  // Nothing relayed for the Google account, and no new member on chain.
  expect((await chainView(gSub)).relayed).toEqual([]);
  // The email's sign-ins: the probe's (its own scope), then this one, each its token alone (no link token).
  expect((await chainView(eSub)).relayed).toEqual([1, 2].map(() => ({ method: 'create_session_and_derive', tokens: [expect.objectContaining({ provider: 'email', sub: eSub })] })));
  expect(await account(page, 'acct')).toMatchObject(ONE_BACKUP('email'));
});

test('B′: the email whose Google account backs up a passkey wallet gets the Tech Lead’s line and “Continue with Google” only; Google opens the passkey’s wallet, nothing joins', async ({ page, google }, info) => {
  test.setTimeout(150_000);
  const to = gmail(info, 'b');
  const gSub = newSub();
  google.accounts = [{ sub: gSub, label: 'B', email: to, emailVerified: true }];
  const { app, scopeId } = await newScope('b');
  const passkeySub = await passkeyWallet(scopeId, { provider: 'google', sub: gSub });
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, app)).toBe('ok');
  // The backup's own Google sign-in (it writes the issuer's hint for the address): the passkey's wallet.
  const firstP = page.waitForEvent('popup');
  await clickAction(page, 'google', 'login');
  const first = await firstP;
  await first.click('#continue-google');
  await first.waitForURL(/accounts\.google\.com/u);
  await first.click('#account-0');
  await expect(first.locator('h1')).toHaveText('This Google account and a passkey open the same wallet');
  await first.click('#member-was-me');
  const wallet = await okValue<{ evm: string }>(page, 'google', 60_000);
  await waitPersisted(page, wallet.evm);
  await runAction(page, 'out', 'logout');
  await okValue(page, 'out');
  expect((await chainView(passkeySub)).sessions).toBe(1);

  // The same address by email: no token, no ticket; the passkey wallet's own sentence.
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const popup = await popupP;
  await emailCode(popup, to);
  await expect(popup.locator('#email-google')).toHaveText('Continue with Google');
  await expect(popup.getByText('This email’s Google account opens a wallet here. Continue with Google.')).toBeVisible();
  await expect(popup.locator('#email-link-google')).toHaveCount(0);
  await expect(popup.getByText('This email belongs to a wallet you created by signing in with Google.')).toHaveCount(0);
  await popup.click('#email-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, '#account-0');
  const again = await okValue<{ evm: string }>(page, 'email', 60_000);
  expect(again.evm).toBe(wallet.evm);
  expect((await chainView(passkeySub)).sessions).toBe(2);
  // Each Google sign-in relayed the Google token alone: no link token, no new member on chain.
  expect((await chainView(gSub)).relayed).toEqual([
    { method: 'create_session_and_derive', tokens: [expect.objectContaining({ provider: 'google', sub: gSub })] },
    { method: 'create_session_and_derive', tokens: [expect.objectContaining({ provider: 'google', sub: gSub })] },
  ]);
  expect(await account(page, 'acct')).toMatchObject(ONE_BACKUP('google'));
});
