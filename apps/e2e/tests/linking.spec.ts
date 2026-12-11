// Automatic linking between Google and email in the Hana popup (build plan batch 8b), end to end on the local stack:
// the real popup pages, vault and SDK, apps/email-issuer's own Worker (google-match, the `outbox` stub), Google's
// server-side answers for the issuer (src/server/google-backend.ts) and the browser's Google stub (src/google-stub.ts,
// the second, silent request for the email scope, proofs), and the mocked chain's accounts and links. One person, one
// wallet: every case opens the wallet that already exists (D119, D122). Each test has its own Google account and
// address (links are per scope, and the stack's apps share scope `e2e`).
import type { Page, TestInfo } from '@playwright/test';
import type { GoogleStub } from '../src/google-stub.ts';
import { API_URL, ISSUER_URL, NEAR_RPC, NEAR_RPC_FALLBACK } from '../src/stack.ts';
import { addressOfExport, base64Decode, fromUtf8 } from '@hana-id/core';
import { AFTERWORD_MS, type App, LOGIN_PENDING_MS, chooseAccount, clickAction, clickClosing, clickLauncher, clickMayClose, clickUntilTaken, closeOf, errorOf, expect, guardedClick, fontsLoaded, newApp, okValue, openPartner, peek, responsive, runAction, seenText, status, test, vaultFrame, waitPersisted, actionUnderSentence } from './fixtures.ts';

const MATCH = `${ISSUER_URL}/v1/email/google-match`;
const RECORD = `${ISSUER_URL}/v1/email/google-record`;
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
/** A fresh Google `sub` (21 digits, as Google's). */
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
/** A Gmail address (Google-hosted) or one on another domain (not hosted), unique per test and browser. */
/** (No dots: the issuer mails a Gmail address in its canonical form, which drops them.) */
const gmail = (info: TestInfo, tag: string): string => `e2e${tag}${info.project.name}${rand()}@gmail.com`;
const outside = (info: TestInfo, tag: string): string => `e2e-${tag}-${info.project.name}-${rand()}@mail-e2e.example.com`;

type Mail = { subject: string; text: string; kind: string };
const mails = async (to: string): Promise<Mail[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as Mail[];

/** The code of the newest code mail for `to` after `previous` mails. */
async function codeFor(to: string, previous: number): Promise<string> {
  await expect.poll(async () => (await mails(to)).filter((m) => m.kind === 'code').length, { timeout: 10_000 }).toBeGreaterThan(previous);
  const codes = (await mails(to)).filter((m) => m.kind === 'code');
  const m = /\b(\d{6})\b/u.exec(codes[codes.length - 1]!.text);
  if (!m) throw new Error('no code in the mail');
  return m[1] as string;
}
const codeCount = async (to: string): Promise<number> => (await mails(to)).filter((m) => m.kind === 'code').length;

/** The code screen: the newest code for `to`, typed in, Continue. */
async function enterCode(popup: Page, to: string, before: number): Promise<void> {
  await expect(popup.locator('#email-code')).toBeVisible();
  await popup.fill('#email-code', await codeFor(to, before));
  // An email login's popup closes once it relays; a link's shows its next screen.
  await clickMayClose(popup, '#email-verify');
}

/** The address screen: `to`, Send code, then the code. */
async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  await popup.fill('#email-address', to);
  const before = await codeCount(to);
  await clickUntilTaken(popup, '#email-send');
  await enterCode(popup, to, before);
}

/** An email login to `to` (the popup opens on the email step, `method: 'email'`); resolves with the wallet. */
async function emailLogin(page: Page, to: string, name: string): Promise<{ stellar: string; evm: string }> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method: 'email' });
  const popup = await popupP;
  await popup.waitForURL(/\/login\/email#/u);
  const closed = closeOf(popup);
  await emailCode(popup, to);
  await closed;
  const w = await okValue<{ stellar: string; evm: string }>(page, name);
  await waitPersisted(page, w.evm);
  return w;
}

/** A Google login through the chooser (`#continue-google`, the stub's account 0); returns the popup, still open or not. */
async function googleStart(page: Page, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, '#account-0');
  return popup;
}

async function logout(page: Page, name: string): Promise<void> {
  await runAction(page, name, 'logout');
  await okValue(page, name);
}

const linkEvents = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'linkChanged').map((e: { data: unknown }) => e.data));

async function emailApp(page: Page): Promise<App> {
  const app = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  return app;
}

test('case C: a Google login of an app with email asks google-match first, then opens the Google wallet', async ({ page, google, requests }, info) => {
  google.accounts = [{ sub: newSub(), label: 'C', email: gmail(info, 'c'), emailVerified: true }];
  await emailApp(page);
  const popup = await googleStart(page, 'login');
  await closeOf(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);
  expect(requests.count(MATCH)).toBe(1);
  // token_first (D270): the email scope on Google's one sign-in screen (an access token), then the silent
  // openid-only ID request whose token went on chain.
  expect(google.kinds).toEqual(['token_first', 'id']);
  expect(await linkEvents(page)).toEqual([]);
});

test('case A, Google-hosted: an email wallet, then Google with that Gmail address opens it silently', async ({ page, google }, info) => {
  const to = gmail(info, 'a');
  google.accounts = [{ sub: newSub(), label: 'A', email: to, emailVerified: true }];
  await emailApp(page);
  const wallet = await emailLogin(page, to, 'email');
  await logout(page, 'out');

  const popup = await googleStart(page, 'google');
  // No screen to decide on: the login opens the email wallet; the popup's banner says so.
  expect(await okValue(page, 'google')).toEqual(wallet);
  // D881: what happened, which wallet and why, under a heading that says so (and the window's title is the screen's).
  await expect(popup.locator('h1')).toHaveText('You can now sign in with Google too');
  await expect(popup).toHaveTitle('You can now sign in with Google too');
  await expect(popup.locator('#link-banners')).toContainText('You already have a wallet here, made when you signed in with your email address. Your Google account uses the same address, so signing in with Google now opens that same wallet.');
  await clickClosing(popup, '#banner-done');
  await expect.poll(() => linkEvents(page)).toContainEqual(expect.objectContaining({ provider: 'google', status: 'active' }));
  // A link notice went to the address.
  await expect.poll(async () => (await mails(to)).some((m) => m.kind === 'link_notice')).toBe(true);
  // D865: the link was automatic for the same person's Gmail (on chain `auto`; google-match: linked, Google-hosted), so
  // the next Google sign-in asks nothing and opens the wallet.
  await logout(page, 'out2');
  const again = await googleStart(page, 'again');
  await closeOf(again);
  expect(await okValue(page, 'again')).toEqual(wallet);
});

test('case A, not hosted: “Link and continue” sends a code to the address first, then opens the email wallet', async ({ page, google }, info) => {
  const to = outside(info, 'an');
  google.accounts = [{ sub: newSub(), label: 'AN', email: to, emailVerified: true }];
  await emailApp(page);
  const wallet = await emailLogin(page, to, 'email');
  await logout(page, 'out');

  const popup = await googleStart(page, 'google');
  await expect(popup.locator('#link-continue')).toBeVisible();
  await expect(popup.getByText(/^e…@mail-e2e\.example\.com$/u)).toBeVisible();
  const before = await codeCount(to);
  await popup.click('#link-continue');
  await enterCode(popup, to, before);
  expect(await okValue(page, 'google')).toEqual(wallet);
  // D881: the wallet named by the masked address the code screen showed.
  await expect(popup.locator('#link-banners')).toContainText('made when you signed in with e…@mail-e2e.example.com. You confirmed that address with a code, so signing in with Google now opens that same wallet.');
  await clickClosing(popup, '#banner-done');

  // Linked: the next Google login opens the email wallet, after the member's own notice (D865; D961: That was me); a
  // later one on this device with no screen at all.
  await logout(page, 'out2');
  const again = await googleStart(page, 'again');
  await expect(again.locator('h1')).toHaveText('This Google account and an email address open the same wallet');
  await expect(again.locator('#member-link-what')).toContainText('an email address opens the same wallet as this Google account. It may not be yours: we can’t show which one. Anyone who can sign in with it can use the money in this wallet.');
  await again.click('#member-was-me');
  expect(await okValue(page, 'again')).toEqual(wallet);
  await logout(page, 'out3');
  const third = await googleStart(page, 'third');
  await closeOf(third);
  expect(await okValue(page, 'third')).toEqual(wallet);
});

test('case A, not hosted: “Sign in with email” instead is an email login to that wallet, and links nothing', async ({ page, google }, info) => {
  const to = outside(info, 'ae');
  google.accounts = [{ sub: newSub(), label: 'AE', email: to, emailVerified: true }];
  await emailApp(page);
  const wallet = await emailLogin(page, to, 'email');
  await logout(page, 'out');

  const popup = await googleStart(page, 'google');
  await popup.click('#link-use-email');
  const closed = closeOf(popup);
  await emailCode(popup, to);
  await closed;
  expect(await okValue(page, 'google')).toEqual(wallet);
  expect(await runAccount(page, 'acct')).toEqual({ methods: [{ provider: 'email', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
});

async function runAccount(page: Page, name: string): Promise<unknown> {
  await runAction(page, name, 'account');
  return okValue(page, name);
}

test('case B, Google-hosted: a Google wallet, then the same Gmail by email: “Link and continue” joins it at once', async ({ page, google }, info) => {
  const to = gmail(info, 'b');
  google.accounts = [{ sub: newSub(), label: 'B', email: to, emailVerified: true }];
  await emailApp(page);
  // The Google login writes the hint (google-match).
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');

  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const popup = await popupP;
  await emailCode(popup, to);
  // This email belongs to the Google wallet: "Link and continue" (continue with Google) or "Sign in with Google".
  await expect(popup.locator('#email-google')).toBeVisible();
  await popup.click('#email-link-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  expect(await okValue(page, 'email')).toEqual(wallet);
  await expect(popup.locator('h1')).toHaveText('You can now sign in with email too');
  await expect(popup.locator('#link-banners')).toContainText('You already have a wallet here, made when you signed in with Google. You chose to link your email address, so signing in with it now opens the same wallet.');
  await clickClosing(popup, '#banner-done');
  await expect.poll(() => linkEvents(page)).toContainEqual(expect.objectContaining({ provider: 'email', status: 'active' }));

  // From now on the email alone opens the Google wallet: after its own notice the first time on this device (D865).
  await logout(page, 'out2');
  const p2 = page.waitForEvent('popup');
  await clickAction(page, 'again', 'loginWith', { method: 'email' });
  const second = await p2;
  await emailCode(second, to);
  await second.click('#member-was-me');
  expect(await okValue(page, 'again')).toEqual(wallet);
  await logout(page, 'out3');
  expect(await emailLogin(page, to, 'third')).toEqual(wallet);
});

test('case B, not hosted: the email joins pending 24 h; the partner sees it; it can’t log in yet; Cancel removes it', async ({ page, google }, info) => {
  const to = outside(info, 'bn');
  const sub = newSub();
  google.accounts = [{ sub, label: 'BN', email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');

  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const popup = await popupP;
  await emailCode(popup, to);
  await popup.click('#email-link-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  // The login opens the Google wallet at once; the email waits.
  expect(await okValue(page, 'email')).toEqual(wallet);
  const banner = popup.locator('#link-banners li[data-status="pending"]');
  await expect(banner).toContainText('will be able to open this wallet from');
  // D887: a link this sign-in just made: the small outlined button alone (no question), under its sentence, its name
  // its words and then whose link.
  await expect(popup.locator('#banner-cancel-0')).toHaveAccessibleName('Cancel this link for the email address');
  await expect.poll(() => seenText(banner.locator('.banner-action'))).toBe('Cancel this link');
  await expect(popup.locator('#banner-cancel-0')).toHaveClass('jp-btn jp-btn-secondary jp-btn-sm');
  await actionUnderSentence(popup, banner.locator('.banner-what'), popup.locator('#banner-cancel-0'));
  await expect.poll(() => linkEvents(page)).toContainEqual(expect.objectContaining({ provider: 'email', status: 'pending' }));
  const methods = (await runAccount(page, 'acct')) as { methods: { provider: string; status: string; effectiveAtMs: number | null; root: boolean }[] };
  expect(methods.methods).toEqual([
    { provider: 'google', status: 'active', effectiveAtMs: null, root: true },
    { provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number), root: false },
  ]);
  expect(methods.methods[1]!.effectiveAtMs! - Date.now()).toBeGreaterThan(23 * 3_600_000);

  // The banner's Cancel: a fresh Google sign-in of this account (the stub answers for it at once), then cancel_link;
  // the window comes back from Google and says what became of it (D881).
  await popup.click('#banner-cancel-0');
  await expect(popup.locator('#link-change-result')).toHaveAttribute('data-outcome', 'done');
  await expect(popup.locator('h1')).toHaveText('Link cancelled');
  await expect(popup.locator('#link-change-what')).toHaveText('The email address is no longer being linked to this wallet, so it won’t open it.');
  await clickClosing(popup, '#link-change-close');
  await expect.poll(() => linkEvents(page)).toContainEqual({ provider: 'email', status: 'removed', effectiveAtMs: null });
  expect(google.requests.filter((r) => r.ok && r.request.kind === 'proof').map((r) => r.ok && r.request.loginHint)).toEqual([sub]);
  expect(await runAccount(page, 'acct2')).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
});

test('case B, not hosted: while the link is pending, an email login of that address is refused (link_pending)', async ({ page, google }, info) => {
  const to = outside(info, 'bp');
  google.accounts = [{ sub: newSub(), label: 'BP', email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const popup = await popupP;
  await emailCode(popup, to);
  await popup.click('#email-link-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  expect(await okValue(page, 'email')).toEqual(wallet);
  await clickClosing(popup, '#banner-done');
  await logout(page, 'out2');

  const p2 = page.waitForEvent('popup');
  await clickAction(page, 'pending', 'loginWith', { method: 'email' });
  const second = await p2;
  await emailCode(second, to);
  expect((await errorOf(page, 'pending')).code).toBe('link_pending');
  // D864: the popup says the email waits to join a wallet, from when, and offers to cancel it.
  await expect(second.locator('#link-waiting-what')).toContainText('The link starts working on');
  await expect(second.locator('#link-cancel')).toHaveText('Cancel this link');
});

// D864: the email that waits to join a Google wallet (case B, not hosted) cancels the link from its own sign-in. The
// person who holds the mailbox signs in with the email during the wait: the login still ends `link_pending`, and the
// popup shows the waiting link with "Cancel this link" (one more code to the address, then cancel_link by the pending
// identity itself) or "Keep the link". With HANA_SHOTS_DIR (Chromium) the screens are saved at phone width.
const SHOTS = process.env.HANA_SHOTS_DIR;
/** A phone's width; the popup's own height. */
const PHONE = { width: 390, height: 760 };
async function shot(popup: Page, name: string, browser: string): Promise<void> {
  if (!SHOTS || browser !== 'chromium') return;
  await popup.setViewportSize(PHONE);
  await popup.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
}

/**
 * Case B, not hosted, up to the email login during the wait: a Google wallet, the email linked to it pending
 * ("Link and continue"), logged out, then an email login of that address. Returns the popup on the waiting screen.
 */
async function waitingLink(page: Page, info: TestInfo, google: GoogleStub, tag: string): Promise<{ popup: Page; to: string; sub: string; wallet: { stellar: string; evm: string } }> {
  const to = outside(info, tag);
  const sub = newSub();
  google.accounts = [{ sub, label: tag.toUpperCase(), email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const linkP = page.waitForEvent('popup');
  await clickAction(page, 'link', 'loginWith', { method: 'email' });
  const linking = await linkP;
  await emailCode(linking, to);
  await linking.click('#email-link-google');
  await linking.waitForURL(/accounts\.google\.com/u);
  await linking.click('#account-0');
  expect(await okValue(page, 'link')).toEqual(wallet);
  await clickClosing(linking, '#banner-done');
  await logout(page, 'out2');

  const p2 = page.waitForEvent('popup');
  await clickAction(page, 'pending', 'loginWith', { method: 'email' });
  const popup = await p2;
  await emailCode(popup, to);
  // The partner sees exactly what it saw before D864.
  expect((await errorOf(page, 'pending')).code).toBe('link_pending');
  await expect(popup.locator('#link-waiting')).toBeVisible();
  return { popup, to, sub, wallet };
}

/** The Google root's sign-in methods, read by a Google login (the stub's one account). */
async function googleMethods(page: Page, name: string): Promise<unknown> {
  await googleStart(page, name);
  await okValue(page, name);
  return runAccount(page, `${name}-acct`);
}

test('D864: the email’s own sign-in during the wait cancels the link; the email then never opens the Google wallet', async ({ page, google, requests, browserName }, info) => {
  const { popup, to, wallet } = await waitingLink(page, info, google, 'lc');
  await expect(popup.locator('h1')).toHaveText('A Google account is being linked to this email');
  await expect(popup.locator('#link-waiting-what')).toContainText('The link starts working on');
  await shot(popup, 'pending-screen', browserName);
  const before = await codeCount(to);
  await popup.click('#link-cancel');
  // One more code, to the same address, for removing a sign-in method (its own subject).
  await enterCode(popup, to, before);
  expect((await mails(to)).filter((m) => m.kind === 'code').at(-1)?.subject).toMatch(/^Your code to remove a sign-in method/u);
  await expect(popup.locator('#link-cancel-result')).toHaveAttribute('data-outcome', 'cancelled');
  await expect(popup.locator('h1')).toHaveText('Link cancelled');
  await expect(popup.locator('#link-cancel-what')).toContainText('Anyone signed in to that wallet will be asked to sign in again.');
  await shot(popup, 'cancelled-confirmation', browserName);
  // One cancel, from the vault (the stack's chain is shared by parallel tests: this context's requests only).
  expect(requests.count(`${API_URL}/v1/link/cancel`)).toBe(1);
  await clickClosing(popup, '#link-cancel-close');

  // The Google wallet has no email member left, and nothing is waiting to activate.
  expect(await googleMethods(page, 'g2')).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
  await logout(page, 'out3');
  // Past where the waiting period would have ended: still nothing to activate, and an email login never opens it.
  const sub = google.accounts[0]!.sub;
  expect((await (await fetch(`${API_URL}/__e2e/links/expire`, { method: 'POST', body: JSON.stringify({ rootSub: sub }) })).json()) as unknown).toEqual({ moved: 0 });
  const p3 = page.waitForEvent('popup');
  await clickAction(page, 'after', 'loginWith', { method: 'email' });
  const after = await p3;
  await emailCode(after, to);
  // The address still belongs to the Google wallet's account in the directory: the case-B choice again, never a login.
  await expect(after.locator('#email-google')).toBeVisible();
  expect(await peek(page, 'after')).toMatchObject({ state: 'pending' });
  expect(await peek(page, 'after')).not.toMatchObject({ value: wallet });
});

test('D864: “Keep the link” closes the window and the link stays pending', async ({ page, google, requests }, info) => {
  const { popup } = await waitingLink(page, info, google, 'lk');
  await clickClosing(popup, '#link-keep');
  const methods = (await googleMethods(page, 'g2')) as { methods: { provider: string; status: string }[] };
  expect(methods.methods.map((m) => [m.provider, m.status])).toEqual([
    ['google', 'active'],
    ['email', 'pending'],
  ]);
  expect(requests.count(`${API_URL}/v1/link/cancel`)).toBe(0);
});

test('D864/D865: the waiting period ends before the code is typed: “can’t be cancelled any more”, nothing cancelled; Remove this email right there', async ({ page, google, requests, browserName }, info) => {
  const { popup, to, sub } = await waitingLink(page, info, google, 'le');
  const before = await codeCount(to);
  await popup.click('#link-cancel');
  await expect(popup.locator('#email-code')).toBeVisible();
  expect((await (await fetch(`${API_URL}/__e2e/links/expire`, { method: 'POST', body: JSON.stringify({ rootSub: sub }) })).json()) as unknown).toEqual({ moved: 1 });
  await enterCode(popup, to, before);
  await expect(popup.locator('#link-cancel-result')).toHaveAttribute('data-outcome', 'now_active');
  await expect(popup.locator('h1')).toHaveText('This link can’t be cancelled any more');
  await expect(popup.locator('#link-cancel-what')).toHaveText('The waiting period has ended: this email address and that Google account now open the same wallet.');
  await expect(popup.locator('#link-cancel-advice')).toHaveText('If you didn’t set this up, don’t add money to it. Choose Remove this email address below, and change your email password.');
  await shot(popup, 'already-active', browserName);
  expect(requests.count(`${API_URL}/v1/link/cancel`)).toBe(0);
  // The member's own removal from here: its confirmation, one more code, unlink_identity.
  await popup.click('#link-active-remove');
  await expect(popup.locator('h1')).toHaveText('Remove this email address from this wallet?');
  await expect(popup.locator('#member-remove-later')).toHaveCount(0);
  const again = await codeCount(to);
  await popup.click('#member-remove-confirm');
  await enterCode(popup, to, again);
  await expect(popup.locator('#member-removed')).toHaveAttribute('data-outcome', 'removed');
  expect(requests.count(`${API_URL}/v1/link/unlink`)).toBe(1);
});

// D865: an email that is an active member of a Google wallet is asked, before its sign-in opens that wallet, whether
// to keep the link or remove itself (unlink_identity by the member, one more code). With HANA_SHOTS_DIR (Chromium) the
// screens are saved at phone width.

/** Case B, Google-hosted: a Google wallet, the Gmail address linked to it at once ("Link and continue"), logged out. */
async function activeMember(page: Page, info: TestInfo, google: GoogleStub, tag: string): Promise<{ to: string; sub: string; wallet: { stellar: string; evm: string } }> {
  const to = gmail(info, tag);
  const sub = newSub();
  google.accounts = [{ sub, label: tag.toUpperCase(), email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const linkP = page.waitForEvent('popup');
  await clickAction(page, 'link', 'loginWith', { method: 'email' });
  const linking = await linkP;
  await emailCode(linking, to);
  await linking.click('#email-link-google');
  await linking.waitForURL(/accounts\.google\.com/u);
  await linking.click('#account-0');
  expect(await okValue(page, 'link')).toEqual(wallet);
  await clickClosing(linking, '#banner-done');
  await logout(page, 'out2');
  return { to, sub, wallet };
}

/** An email login of `to` up to the member's own notice; the login waits on it. */
async function toMemberNotice(page: Page, to: string, name: string): Promise<Page> {
  const p = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method: 'email' });
  const popup = await p;
  await emailCode(popup, to);
  await expect(popup.locator('#member-link')).toBeVisible();
  expect(await peek(page, name)).toMatchObject({ state: 'pending' });
  return popup;
}

test('D865, D961: an active email member is asked first; I didn’t do this, then Sign in to move money out, opens the shared wallet and asks again next time; That was me doesn’t', async ({ page, google, browserName }, info) => {
  const { to, wallet } = await activeMember(page, info, google, 'mk');
  const popup = await toMemberNotice(page, to, 'member');
  await expect(popup.locator('h1')).toHaveText('This email address and a Google account open the same wallet');
  await expect(popup.locator('#member-link-what')).toContainText('a Google account opens the same wallet as this email address. It may not be yours: we can’t show which one. Anyone who can sign in with it can use the money in this wallet.');
  await expect(popup.locator('#member-was-me')).toHaveText('That was me');
  await expect(popup.locator('#member-not-me')).toHaveText('I didn’t do this');
  await expect(popup.locator('#member-not-now, #member-dont-ask')).toHaveCount(0);
  await shot(popup, 'member-notice', browserName);
  // To move money out first: I didn't do this, then Sign in to move money out (stores nothing).
  await popup.click('#member-not-me');
  await popup.click('#member-remove-later');
  expect(await okValue(page, 'member')).toEqual(wallet);
  await logout(page, 'out3');
  // Sign in to move money out stored nothing: asked again.
  const second = await toMemberNotice(page, to, 'member2');
  await second.click('#member-was-me');
  expect(await okValue(page, 'member2')).toEqual(wallet);
  await logout(page, 'out4');
  // The same browser after "That was me": no question, the shared wallet as before.
  expect(await emailLogin(page, to, 'again')).toEqual(wallet);
});

test('D961: That was me is kept for that one link: after a real removal and a new link of the same pair, the same browser is asked again', async ({ page, google }, info) => {
  test.setTimeout(150_000);
  const { to, sub, wallet } = await activeMember(page, info, google, 'ml');
  const first = await toMemberNotice(page, to, 'member');
  await first.click('#member-was-me');
  expect(await okValue(page, 'member')).toEqual(wallet);
  const kept = await page.context().storageState();
  expect(kept.origins.flatMap((o) => o.localStorage.map((x) => x.name)).filter((n) => n.startsWith('hana.ml.'))).toHaveLength(1);
  await logout(page, 'out3');
  // The same link, a second time: no question.
  expect(await emailLogin(page, to, 'kept')).toEqual(wallet);
  await logout(page, 'out4');

  // The wallet's own sign-in removes the email (its banner's Remove, unlink_identity on the stack's chain)...
  const root = await googleStart(page, 'root');
  await root.locator('#banner-unlink-0').click();
  await root.click('#banner-remove-confirm');
  await expect(root.locator('h1')).toHaveText('The email address was removed');
  await clickClosing(root, '#link-change-close');
  expect(await okValue(page, 'root')).toEqual(wallet);
  // ... and links it again by hand (hana.linkAccount: a code to the email, then this Google account again).
  const linkP = page.waitForEvent('popup');
  await clickAction(page, 'relink', 'linkAccount', 'email');
  const relink = await linkP;
  await emailCode(relink, to);
  // The root's proof is a fresh Google sign-in of the same account (the stub answers it, named by login_hint).
  await okValue(page, 'relink');
  expect(await runAccount(page, 'acct')).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }, { provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number), root: false }], passkeyRemoval: null });
  // The new link waits its 24 hours, then starts working (the stack's hook stands in for the wait).
  expect((await (await fetch(`${API_URL}/__e2e/links/expire`, { method: 'POST', body: JSON.stringify({ rootSub: sub }) })).json()) as unknown).toEqual({ moved: 1 });
  await logout(page, 'out5');

  // A new link: a new id, so this same browser is asked again.
  const popup = await toMemberNotice(page, to, 'member2');
  await expect(popup.locator('#member-was-me')).toBeVisible();
});

test('D865: Remove (confirm, one more code): the email leaves the Google wallet; its next sign-in opens a new wallet of its own', async ({ page, google, requests, browserName }, info) => {
  const { to, wallet } = await activeMember(page, info, google, 'mr');
  const popup = await toMemberNotice(page, to, 'member');
  await popup.click('#member-not-me');
  await expect(popup.locator('h1')).toHaveText('Remove this email address from this wallet?');
  await expect(popup.locator('#member-confirm-money')).toContainText('Added money to this wallet? Whoever can sign in with that Google account can take it.');
  // In the sign-in window's own size, every button shows without scrolling (fonts differ by browser: Chromium only).
  if (browserName === 'chromium') {
    await fontsLoaded(popup);
    await popup.setViewportSize({ width: 480, height: 640 });
    await popup.evaluate(() => window.scrollTo(0, 0));
    for (const b of await popup.locator('#member-confirm button').all()) await expect(b).toBeInViewport({ ratio: 1 });
  }
  await shot(popup, 'member-confirm', browserName);
  const before = await codeCount(to);
  await popup.click('#member-remove-confirm');
  // The sign-in ends at once; the removal goes on in the window.
  expect(await errorOf(page, 'member')).toEqual({ code: 'login_cancelled', reason: 'link_remove' });
  await enterCode(popup, to, before);
  expect((await mails(to)).filter((m) => m.kind === 'code').at(-1)?.subject).toMatch(/^Your code to remove a sign-in method/u);
  await expect(popup.locator('#member-removed')).toHaveAttribute('data-outcome', 'removed');
  await expect(popup.locator('h1')).toHaveText('This email address was removed');
  await shot(popup, 'member-removed', browserName);
  expect(requests.count(`${API_URL}/v1/link/unlink`)).toBe(1);
  await clickClosing(popup, '#member-removed-close');

  // The email's next sign-in: no question, no case-B choice (the pair is unlinked), a new wallet of its own.
  const own = await emailLogin(page, to, 'after');
  expect(own.evm).not.toBe(wallet.evm);
  await logout(page, 'out3');
  // The Google wallet has no email any more.
  await googleStart(page, 'g2');
  expect(await okValue(page, 'g2')).toEqual(wallet);
  expect(await runAccount(page, 'acct')).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
});

test('D865: a link that became active after its waiting period, long ago, is still offered for removal (no window on a member’s own removal)', async ({ page, google }, info) => {
  // Case B, not hosted: pending, then the waiting period ends (the stack's test hook).
  const to = outside(info, 'mo');
  const sub = newSub();
  google.accounts = [{ sub, label: 'MO', email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const linkP = page.waitForEvent('popup');
  await clickAction(page, 'link', 'loginWith', { method: 'email' });
  const linking = await linkP;
  await emailCode(linking, to);
  await linking.click('#email-link-google');
  await linking.waitForURL(/accounts\.google\.com/u);
  await linking.click('#account-0');
  expect(await okValue(page, 'link')).toEqual(wallet);
  await clickClosing(linking, '#banner-done');
  await logout(page, 'out2');
  expect((await (await fetch(`${API_URL}/__e2e/links/expire`, { method: 'POST', body: JSON.stringify({ rootSub: sub }) })).json()) as unknown).toEqual({ moved: 1 });
  const popup = await toMemberNotice(page, to, 'member');
  await expect(popup.locator('#member-not-me')).toHaveText('I didn’t do this');
});

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test('an email wallet’s key export: the export window’s child popup takes an email code, and the key is that wallet’s', async ({ page }, info) => {
    const to = outside(info, 'x');
    await emailApp(page);
    const wallet = await emailLogin(page, to, 'email');

    await runAction(page, 'export', 'exportKey', 'evm');
    const exportWindow = await clickLauncher(page, 'Export key in Journear Passport');
    expect(await okValue(page, 'export')).toBeNull();
    const childP = exportWindow.waitForEvent('popup');
    await exportWindow.getByRole('button', { name: 'Sign in again to continue' }).click();
    const child = await childP;
    await child.click('#continue-email');
    await child.waitForURL(/\/login\/email#/u);
    const closed = closeOf(child);
    await emailCode(child, to);
    await closed;

    await exportWindow.getByRole('textbox').fill('EXPORT');
    await guardedClick(exportWindow, 'Continue');
    const secret = exportWindow.locator('code.secret');
    await exportWindow.locator('.reveal-ack input').check();
    await guardedClick(exportWindow, 'Show key');
    await expect(secret).toHaveText(/^0x[0-9a-f]{64}$/u);
    const shown = (await secret.textContent()) ?? '';
    expect(addressOfExport('evm', shown)).toBe(wallet.evm);
  });
});

/** The NEAR view calls a page's requests got answers to, per provider: `{rpc, method, args}` (call_function only). */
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

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test('a linked identity’s key export: Google, a member of an email wallet, exports that wallet’s key, confirmed on both NEAR providers', async ({ page, google }, info) => {
    // Case A, Google-hosted: the email wallet first, then Google with that Gmail joins it as a member. Google's own path
    // is then the email root's, so the export window must confirm it on `rpc` and on `rpcFallback` separately (D263);
    // its CSP must let it reach both (a meta CSP without rpcFallback failed this with path_unconfirmed).
    expect(new URL(NEAR_RPC_FALLBACK).origin).not.toBe(new URL(NEAR_RPC).origin);
    const to = gmail(info, 'lx');
    const sub = newSub();
    google.accounts = [{ sub, label: 'LX', email: to, emailVerified: true }];
    await emailApp(page);
    const wallet = await emailLogin(page, to, 'email');
    await logout(page, 'out');
    const popup = await googleStart(page, 'google');
    expect(await okValue(page, 'google')).toEqual(wallet);
    await clickClosing(popup, '#banner-done');
    expect(await runAccount(page, 'acct')).toEqual({
      methods: [
        { provider: 'email', status: 'active', effectiveAtMs: null, root: true },
        { provider: 'google', status: 'active', effectiveAtMs: expect.any(Number), root: false },
      ],
      passkeyRemoval: null,
    });
    await waitPersisted(page, wallet.evm);

    await runAction(page, 'export', 'exportKey', 'evm');
    const exportWindow = await clickLauncher(page, 'Export key in Journear Passport');
    const views = nearViews(exportWindow);
    expect(await okValue(page, 'export')).toBeNull();
    await expect(exportWindow.getByText(wallet.evm)).toBeVisible();
    const childP = exportWindow.waitForEvent('popup');
    await exportWindow.getByRole('button', { name: 'Sign in again to continue' }).click();
    const child = await childP;
    await child.click('#continue-google');
    await chooseAccount(child);
    expect(google.requests.at(-1)).toMatchObject({ ok: true, request: { kind: 'login', maxAge: '0' } });

    await exportWindow.getByRole('textbox').fill('EXPORT');
    await guardedClick(exportWindow, 'Continue');
    const secret = exportWindow.locator('code.secret');
    await exportWindow.locator('.reveal-ack input').check();
    await guardedClick(exportWindow, 'Show key');
    await expect(secret).toHaveText(/^0x[0-9a-f]{64}$/u);
    // The key is the email wallet's: the root's path, not Google's own.
    expect(addressOfExport('evm', (await secret.textContent()) ?? '')).toBe(wallet.evm);

    // Both providers answered the member's `get_identity` and the root's (the root is an email identity).
    for (const rpc of [NEAR_RPC, NEAR_RPC_FALLBACK]) {
      const identities = views.filter((v) => v.rpc === rpc && v.method === 'get_identity').map((v) => ({ provider: v.args.provider, sub: v.args.sub }));
      expect(identities, rpc).toContainEqual({ provider: 'google', sub });
      expect(identities.filter((i) => i.provider === 'email'), rpc).toHaveLength(1);
    }
  });
});

test('a Google login on a Google-only app never runs google-match: token_first records the address with google-record only', async ({ page, google, requests }) => {
  const app = await newApp();
  await openPartner(page, app);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  await chooseAccount(await popupP);
  await okValue(page, 'login');
  expect(requests.count(MATCH)).toBe(0);
  await expect.poll(() => requests.count(RECORD)).toBe(1);
  expect(google.kinds).toEqual(['token_first', 'id']);
});

// The popup left open on a follow-up screen (build plan batch 8b): the vault waits on the popup's answer in the
// follow-up channel, and whatever ends that wait (the partner's cancelLogin, the login's 5-minute limit, the banners'
// own limit) must end the channel's relay poll too. It didn't: that poll checked only whether the channel was closed,
// and an aborted fetch rejects at once, so it spun on microtasks and froze the vault frame for good (on sandbox-dev,
// where the demo and the vault are one site, the demo tab with it), and the partner's login() never settled.

/** Case A, not hosted, up to the popup's "Link and continue" / "Sign in with email" screen. */
async function onLinkCode(page: Page, info: TestInfo, google: GoogleStub, tag: string): Promise<Page> {
  const to = outside(info, tag);
  google.accounts = [{ sub: newSub(), label: tag.toUpperCase(), email: to, emailVerified: true }];
  await emailApp(page);
  await emailLogin(page, to, 'email');
  await logout(page, 'out');
  const popup = await googleStart(page, 'google');
  await expect(popup.locator('#link-continue')).toBeVisible();
  return popup;
}

test('abandoned on the link code screen, the partner cancels: login_cancelled, the vault and the partner page stay responsive', async ({ page, google }, info) => {
  const popup = await onLinkCode(page, info, google, 'ac');
  await runAction(page, 'cancel', 'cancelLogin');
  // Both must still run: without the fix the vault's loop froze the partner page too, in all three browsers.
  expect(await responsive(vaultFrame(page)), 'the vault frame runs').toBe(true);
  expect(await responsive(page.mainFrame()), 'the partner page runs').toBe(true);
  expect((await errorOf(page, 'google', 10_000)).code).toBe('login_cancelled');
  // The vault still answers on its port (logged out: 4100).
  await runAction(page, 'acct', 'account');
  expect((await errorOf(page, 'acct', 5_000)).code).toBe(4100);
  // The popup waits on the user here, not on a notice: it hears the vault's `stop` after its next answer.
  await expect(popup.locator('#link-continue')).toBeVisible();
  expect(await status(page)).toBe('logged_out');
});

test('abandoned on the link code screen past the 5-minute limit: login_timeout, the vault stays responsive', async ({ page, google }, info) => {
  await page.clock.install();
  await onLinkCode(page, info, google, 'at');
  await page.clock.fastForward(LOGIN_PENDING_MS + 1_000);
  expect(await responsive(vaultFrame(page)), 'the vault frame runs').toBe(true);
  expect(await responsive(page.mainFrame()), 'the partner page runs').toBe(true);
  expect(await errorOf(page, 'google', 10_000)).toEqual({ code: 'login_timeout', reason: null });
  await runAction(page, 'acct', 'account');
  expect((await errorOf(page, 'acct', 5_000)).code).toBe(4100);
  expect(await status(page)).toBe('logged_out');
});

test('a banner with “Cancel this link” left open past its limit: the vault stays responsive and logged in', async ({ page, google }, info) => {
  await page.clock.install();
  const to = outside(info, 'bl');
  google.accounts = [{ sub: newSub(), label: 'BL', email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const popup = await popupP;
  await emailCode(popup, to);
  await popup.click('#email-link-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  expect(await okValue(page, 'email')).toEqual(wallet);
  // The vault now waits on the popup's answer to the banner (its Cancel), for AFTERWORD_MS.
  await expect(popup.locator('#banner-cancel-0')).toBeVisible();
  await page.clock.fastForward(AFTERWORD_MS + 1_000);
  expect(await responsive(vaultFrame(page)), 'the vault frame runs').toBe(true);
  expect(await responsive(page.mainFrame()), 'the partner page runs').toBe(true);
  await runAction(page, 'acct', 'account');
  expect(((await okValue(page, 'acct', 5_000)) as { methods: unknown[] }).methods).toHaveLength(2);
  expect(await status(page)).toBe('logged_in');
  expect(await peek(page, 'acct')).toMatchObject({ state: 'ok' });
});
