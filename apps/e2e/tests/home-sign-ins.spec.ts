// Passport Home's "Ways to sign in" (D874) against the stack: the real Home page, its real NEAR reads of the mocked
// chain's accounts and links, and the sign-in window's own Cancel and Remove, which the section's lines point to (Home
// itself can't cancel or remove a sign-in: home-sign-ins.ts says why). Each test has a scope, a Google account and an
// address of its own. Every page on Journear's sign-in origin (Home and the sign-in windows) fails the test on a
// console error (but the two browser lines `ALLOWED_BROWSER_LINES` names exactly), an uncaught error or a CSP
// violation.
//
// Both NEAR providers are read, each alone, and must agree (D874 as amended); a failed read shows no list.
//
// With HANA_SHOTS_DIR set (Chromium only), the Tech Lead's screens are saved there at phone width (390), light:
// `home-sign-ins-one`, `home-sign-ins-several-waiting`, `home-sign-ins-member`, `remove-confirmation` and
// `remove-result` (the sign-in window's own screens the line points to), `home-sign-ins-after-remove`,
// `home-sign-ins-read-failed`, and D875's `home-sign-ins-member-older` and `sign-in-older-line` (the wallet's own
// sign-in, an added one past its first 7 days).
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import { fromHex, identityKeyHex, linkChangeNonce } from '@hana-id/core';
import type { GoogleStub } from '../src/google-stub.ts';
import { API_URL, AUTH_ORIGIN, E2E_ENV, ISSUER_URL, NEAR_RPC, NEAR_RPC_FALLBACK, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { type App, chooseAccount, clickAction, clickClosing, clickMayClose, actionUnderSentence, clickUntilTaken, closeOf, errorOf, expect, newApp, okValue, openPartner, peek, runAction, seenText, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { HOME_CORS, homeTab, signIn } from './home-steps.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const PHONE = { width: 390, height: 844 };
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const outside = (info: TestInfo, tag: string): string => `e2e-si${tag}-${info.project.name}-${rand()}@mail-e2e.example.com`;
const newScope = (browserName: string): string => `si${browserName}${rand()}`;

type Mail = { subject: string; text: string; kind: string };
const mails = async (to: string): Promise<Mail[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as Mail[];
const codeCount = async (to: string): Promise<number> => (await mails(to)).filter((m) => m.kind === 'code').length;
async function codeFor(to: string, previous: number): Promise<string> {
  await expect.poll(() => codeCount(to), { timeout: 10_000 }).toBeGreaterThan(previous);
  const codes = (await mails(to)).filter((m) => m.kind === 'code');
  const m = /\b(\d{6})\b/u.exec(codes[codes.length - 1]!.text);
  if (!m) throw new Error('no code in the mail');
  return m[1] as string;
}

/** Saves `page` at phone width, light (Chromium only, with HANA_SHOTS_DIR). */
async function shot(page: Page, name: string, browserName: string): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
  if (SHOTS && browserName === 'chromium') await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true, animations: 'disabled' });
}

const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
const RECIPIENTS = `(${[AUTH_ORIGIN, PARTNER_ORIGIN].map(esc).join('|')})`;
/**
 * The two browser lines the sign-in origin's pages are allowed, each named exactly:
 * - D347: the Google callback sends its signals with the vault's origin as the target (only a vault frame may read
 *   them); when its opener is Home or the partner page itself, the browser refuses the delivery and says so (WebKit on
 *   the opener, Firefox on the callback). By design (callback-page.ts), not the page's error.
 * - Firefox's "downloadable font: download failed" for the sign-in origin's own IBM Plex files, when a sign-in window
 *   closes while its fonts load.
 */
const ALLOWED_BROWSER_LINES: readonly RegExp[] = [
  new RegExp(`^Unable to post message to ${esc(VAULT_ORIGIN)}\\. Recipient has origin ${RECIPIENTS}\\.?\\s*$`, 'u'),
  new RegExp(`Failed to execute ‘postMessage’ on ‘DOMWindow’: The target origin provided \\(‘${esc(VAULT_ORIGIN)}’\\) does not match the recipient window’s origin \\(‘${RECIPIENTS}’\\)`, 'u'),
  new RegExp(`downloadable font: download failed \\(font-family: "IBM Plex Sans"[^)]*\\): status=\\d+ source: ${esc(AUTH_ORIGIN)}/assets/files/ibm-plex-sans-\\d+-[A-Z0-9]+\\.woff2`, 'u'),
];

/**
 * The one uncaught "error" allowed, as the whole message and nothing wider: the browser's own report that a resize
 * observer was left with a size change to deliver in the next frame. It is no exception in the page's code and nothing
 * is lost (the observation comes one frame later). Seen once in CI on Linux WebKit, on Home, as the sign-in window
 * closed and the cancel panel was redrawn: the bar kept its height, so Home's observers (home-page.ts `sizeWatch`)
 * wrote nothing in that frame; they only write when a watched height changes. Should one of them ever write to what
 * it watches on every call, this line would hide it here: look at `sizeWatch` first.
 */
const RESIZE_OBSERVER_DEFERRED = 'ResizeObserver loop completed with undelivered notifications.';

/**
 * Every page of the sign-in origin in this context (Passport Home and the sign-in windows): console errors other than
 * the two browser lines above, uncaught errors other than the one named above, and CSP violations (an init script reports each as a console error, and
 * none is ever allowed). Returns what was seen so far.
 */
async function watchAuthPages(context: BrowserContext): Promise<() => string[]> {
  const seen: string[] = [];
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.effectiveDirective} ${e.blockedURI}`));
  });
  const watch = (p: Page): void => {
    p.on('console', (m) => {
      if (m.type() !== 'error' || !p.url().startsWith(AUTH_ORIGIN)) return;
      const t = m.text();
      if (t.includes('CSP violation') || !ALLOWED_BROWSER_LINES.some((r) => r.test(t))) seen.push(`${p.url()}: ${t}`);
    });
    p.on('pageerror', (e) => {
      if (p.url().startsWith(AUTH_ORIGIN) && e.message !== RESIZE_OBSERVER_DEFERRED) seen.push(`${p.url()}: ${e.message}`);
    });
  };
  for (const p of context.pages()) watch(p);
  context.on('page', watch);
  return () => seen;
}

/** The NEAR view calls a page made, by method. */
function nearViews(page: Page): () => string[] {
  const out: string[] = [];
  const rpc = [new URL(NEAR_RPC).origin, new URL(NEAR_RPC_FALLBACK).origin];
  page.on('request', (r) => {
    if (r.method() !== 'POST' || !rpc.includes(new URL(r.url()).origin)) return;
    const m = /"method_name":"([a-z_]+)"/u.exec(r.postData() ?? '');
    if (m) out.push(m[1] as string);
  });
  return () => out;
}

async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  await popup.fill('#email-address', to);
  const before = await codeCount(to);
  await clickUntilTaken(popup, '#email-send');
  await expect(popup.locator('#email-code')).toBeVisible();
  await popup.fill('#email-code', await codeFor(to, before));
  await clickMayClose(popup, '#email-verify');
}

async function emailLogin(page: Page, to: string, name: string): Promise<{ stellar: string; evm: string }> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method: 'email' });
  const popup = await popupP;
  const closed = closeOf(popup);
  await emailCode(popup, to);
  await closed;
  const w = await okValue<{ stellar: string; evm: string }>(page, name);
  await waitPersisted(page, w.evm);
  return w;
}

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

/** A Google wallet in its own app, with the (not Google-hosted) address `to` linked to it, waiting 24 hours (case B). */
async function waitingEmail(page: Page, google: GoogleStub, info: TestInfo, browserName: string, tag: string): Promise<{ app: App; scopeId: string; name: string; sub: string; to: string; wallet: { stellar: string; evm: string } }> {
  const to = outside(info, tag);
  const sub = newSub();
  google.accounts = [{ sub, label: tag.toUpperCase(), email: to, emailVerified: true }];
  const scopeId = newScope(browserName);
  const name = `Sign-ins ${tag}`;
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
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
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBeGreaterThan(0);
  return { app, scopeId, name, sub, to, wallet };
}

async function homeEmailSignIn(home: Page, to: string): Promise<void> {
  await home.getByRole('button', { name: 'Continue with email' }).click();
  await home.fill('#home-email-address', to);
  const before = await codeCount(to);
  await home.locator('#home-email-send').click();
  await expect(home.locator('#home-email-code')).toBeVisible();
  await home.fill('#home-email-code', await codeFor(to, before));
  await home.locator('#home-email-verify').click();
  await expect(home.locator('#home-who')).toHaveText(`Signed in as ${to}`);
}

async function openApp(home: Page, scopeId: string, name: string): Promise<void> {
  await home.locator(`.home-row[data-scope="${scopeId}"]`).click();
  await homeTab(home, 'Security');
  await expect(home.locator('#home-sign-ins-title')).toHaveText('Ways to sign in');
}

const signInRows = (home: Page) => home.locator('#home-sign-ins-list > li');
const sectionButtons = async (home: Page): Promise<string[]> => home.locator('#home-sign-ins button').allTextContents();

test('an email-only wallet: Home reads nothing until asked, then shows one sign-in, the address in full, and nothing to remove', async ({ page, context, browserName }, info) => {
  test.setTimeout(150_000);
  const problems = await watchAuthPages(context);
  const scopeId = newScope(browserName);
  const name = 'Sign-ins one';
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
  const to = outside(info, 'one');
  const wallet = await emailLogin(page, to, 'login');
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);

  const home = await context.newPage();
  const views = nearViews(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await homeEmailSignIn(home, to);
  await openApp(home, scopeId, name);
  expect(views()).toEqual([]);
  expect(await sectionButtons(home)).toEqual(['Show ways to sign in']);
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(1);
  // Both providers, each alone (D874 as amended).
  expect(views().sort()).toEqual(['get_account', 'get_account', 'get_identity', 'get_identity']);
  const only = signInRows(home).first();
  await expect(only).toHaveAttribute('data-role', 'first');
  await expect(only).toHaveAttribute('data-you', 'true');
  await expect(only).toContainText(to);
  await expect(only).toContainText('You’re signed in with this now');
  await expect(only).toContainText('The wallet was made with this sign-in, so it can’t be removed.');
  expect(await sectionButtons(home)).toEqual(['Show again']);
  await shot(home, 'home-sign-ins-one', browserName);
  // Back to the list and in again: shown from memory, nothing read.
  await home.locator('#home-back').click();
  await openApp(home, scopeId, name);
  await expect(signInRows(home)).toHaveCount(1);
  expect(views()).toHaveLength(4);
  // Nothing in storage or the address (D619, D553).
  expect(await home.evaluate(() => location.href)).toBe(`${AUTH_ORIGIN}/home`);
  expect(problems()).toEqual([]);
});

test('a waiting link shows as waiting with where to cancel it; cancelled there (the sign-in window’s Cancel this link), Home shows one sign-in again', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(180_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name, sub } = await waitingEmail(page, google, info, browserName, 'w');

  const home = await context.newPage();
  const views = nearViews(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(2);
  expect(await signInRows(home).evaluateAll((els) => els.map((e) => [e.getAttribute('data-kind'), e.getAttribute('data-role'), e.getAttribute('data-you')]))).toEqual([
    ['google', 'first', 'true'],
    ['email', 'waiting', 'false'],
  ]);
  const waiting = home.locator('#home-sign-ins-list > li[data-role="waiting"]');
  await expect(waiting).toContainText('Another email address');
  await expect(waiting).toContainText('Waiting');
  await expect(waiting).toContainText('Starts opening this wallet on');
  // D902: a wallet on the shared Google client, viewed by its Google sign-in: Home's own Cancel this link (tested below).
  await expect(waiting.locator('.home-sign-in-risk p')).toHaveText(['Don’t recognise it? If you’re not sure, cancel it.', 'Cancel this link']);
  await expect(waiting.getByRole('button', { name: 'Cancel this link for the email address', exact: true })).toBeVisible();
  // The other sign-in's address is never on the page.
  expect(await home.locator('#home-sign-ins').textContent()).not.toContain('@');
  expect(await sectionButtons(home)).toEqual(['Cancel this link', 'Show again']);
  await shot(home, 'home-sign-ins-several-waiting', browserName);

  // Where the line points: a sign-in to the app with this Google account, and its banner's Cancel this link.
  const popup = await googleStart(page, 'g2');
  // D887: under its sentence, "Don't recognise it?" and a small outlined button whose name starts with its words and
  // says whose link it cancels.
  await expect(popup.getByRole('button', { name: 'Cancel this link for the email address', exact: true })).toHaveClass('jp-btn jp-btn-secondary jp-btn-sm');
  await expect.poll(() => seenText(popup.locator('#banner-cancel-0'))).toBe('Cancel this link');
  await expect.poll(() => seenText(popup.locator('#link-banners li[data-status="pending"] .banner-action'))).toBe('Don’t recognise it?Cancel this link');
  await actionUnderSentence(popup, popup.locator('#link-banners li[data-status="pending"] .banner-what'), popup.locator('#banner-cancel-0'));
  // D881: no confirmation for a cancel; the window says what became of it.
  await popup.getByRole('button', { name: 'Cancel this link for the email address', exact: true }).click();
  await expect(popup.locator('h1')).toHaveText('Link cancelled');
  await clickClosing(popup, '#link-change-close');
  await expect.poll(() => linkEvents(page)).toContainEqual({ provider: 'email', status: 'removed', effectiveAtMs: null });
  expect(google.requests.filter((r) => r.ok && r.request.kind === 'proof').map((r) => r.ok && r.request.loginHint)).toEqual([sub]);

  // Home, read again: one sign-in.
  await home.bringToFront();
  await home.locator('#home-sign-ins-again').click();
  await expect(signInRows(home)).toHaveCount(1);
  await expect(signInRows(home).first()).toHaveAttribute('data-role', 'first');
  expect(views()).toHaveLength(8);
  expect(problems()).toEqual([]);
});

test('a link that took effect: listed with where to remove it; removed from its own sign-in (D865), Home shows one, and that email then opens a new, empty wallet', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name, sub, to, wallet } = await waitingEmail(page, google, info, browserName, 'r');
  // The waiting period ends (the stack's test hook, as tests/linking.spec.ts does).
  expect((await (await fetch(`${API_URL}/__e2e/links/expire`, { method: 'POST', body: JSON.stringify({ rootSub: sub }) })).json()) as unknown).toEqual({ moved: 1 });

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(2);
  const member = home.locator('#home-sign-ins-list > li[data-role="member"]');
  await expect(member).toContainText('Another email address');
  await expect(member).toContainText('Opens this wallet since');
  await expect(member).toContainText('Added at a sign-in, after a code was sent to this email address.');
  await expect(member).toContainText('Don’t recognise it? Sign in to this app the way you signed in here, and choose “Remove it”. If you’re not sure, remove it.');
  await expect(member).not.toContainText('before');
  await expect(home.locator('#home-sign-ins-sign-out-first')).toHaveText('If you’re already signed in to this app, sign out of it first.');
  expect(await sectionButtons(home)).toEqual(['Show again']);
  await shot(home, 'home-sign-ins-member', browserName);

  // The email's own sign-in asks first (D865); "Remove this link" (D961), its confirmation, one more code.
  const p = page.waitForEvent('popup');
  await clickAction(page, 'member', 'loginWith', { method: 'email' });
  const popup = await p;
  await emailCode(popup, to);
  await expect(popup.locator('#member-link')).toBeVisible();
  expect(await peek(page, 'member')).toMatchObject({ state: 'pending' });
  await popup.click('#member-not-me');
  await expect(popup.locator('h1')).toHaveText('Remove this email address from this wallet?');
  await shot(popup, 'remove-confirmation', browserName);
  const before = await codeCount(to);
  await popup.click('#member-remove-confirm');
  expect(await errorOf(page, 'member')).toEqual({ code: 'login_cancelled', reason: 'link_remove' });
  await popup.fill('#email-code', await codeFor(to, before));
  await popup.click('#email-verify');
  await expect(popup.locator('#member-removed')).toHaveAttribute('data-outcome', 'removed');
  await shot(popup, 'remove-result', browserName);
  await clickClosing(popup, '#member-removed-close');

  // Home, read again: one sign-in.
  await home.bringToFront();
  await home.locator('#home-sign-ins-again').click();
  await expect(signInRows(home)).toHaveCount(1);
  await expect(signInRows(home).first()).toHaveAttribute('data-kind', 'google');
  await shot(home, 'home-sign-ins-after-remove', browserName);

  // That email now opens a new, empty wallet of its own, and Home, signed in with it, shows it alone.
  const own = await emailLogin(page, to, 'after');
  expect(own.evm).not.toBe(wallet.evm);
  expect(own.stellar).not.toBe(wallet.stellar);
  await expect.poll(async () => (await walletDirectory(own.stellar)).length, { timeout: 15_000 }).toBe(1);
  const home2 = await context.newPage();
  await home2.goto(`${AUTH_ORIGIN}/home`);
  await homeEmailSignIn(home2, to);
  await openApp(home2, scopeId, name);
  await expect(home2.locator('#home-address-hidden-stellar')).toHaveText('Stellar: hidden');
  await home2.locator('#home-sign-ins-show').click();
  await expect(signInRows(home2)).toHaveCount(1);
  await expect(signInRows(home2).first()).toHaveAttribute('data-kind', 'email');
  await expect(signInRows(home2).first()).toHaveAttribute('data-you', 'true');
  expect(problems()).toEqual([]);
});

test('D875: an added sign-in past its first 7 days: Home says where Remove is; the wallet’s own sign-in shows it as one quiet line until Done in this browser, and removes it there', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name, sub } = await waitingEmail(page, google, info, browserName, 'o');
  // The link took effect 8 days ago (the stack's test hook).
  const DAY = 24 * 3_600_000;
  expect((await (await fetch(`${API_URL}/__e2e/links/age`, { method: 'POST', body: JSON.stringify({ rootSub: sub, ageMs: 8 * DAY }) })).json()) as unknown).toEqual({ moved: 1 });

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(2);
  const member = home.locator('#home-sign-ins-list > li[data-role="member"]');
  await expect(member).toContainText('Opens this wallet since');
  await expect(member.locator('.home-sign-in-how')).toHaveText(
    'Don’t recognise it? Sign in to this app the way you signed in here, and choose “Remove it”. If you’re not sure, remove it.Once you press “Done” in the sign-in window, that browser stops offering to remove it. Not offered? Try signing in in a private window.',
  );
  await expect(member.locator('.home-sign-in-risk')).toHaveCount(0);
  await expect(home.locator('#home-sign-ins')).not.toContainText('Nothing can remove it');
  await expect(home.locator('#home-sign-ins-sign-out-first')).toHaveText('If you’re already signed in to this app, sign out of it first.');
  await shot(home, 'home-sign-ins-member-older', browserName);

  // Where the line points: a sign-in with this Google account. The app has its wallet at once; the window shows one
  // plain line, and under it "Didn't add it?" and a small outlined Remove it (D887).
  const popup = await googleStart(page, 'old1');
  await expect(popup.locator('#link-older .older-link-text')).toContainText('An email address also opens this wallet, since');
  await expect(popup.getByRole('button', { name: 'Remove it (the email address)', exact: true })).toBeVisible();
  await expect.poll(() => seenText(popup.locator('#link-older .older-link .banner-action'))).toBe('Don’t recognise it?Remove it');
  await expect.poll(() => seenText(popup.locator('#banner-unlink-0'))).toBe('Remove it');
  await expect(popup.locator('#banner-unlink-0')).toHaveClass('jp-btn jp-btn-secondary jp-btn-sm');
  await expect(popup.locator('#banner-unlink-0')).toHaveAccessibleDescription(/^An email address also opens this wallet, since /u);
  await actionUnderSentence(popup, popup.locator('#link-older .older-link-text'), popup.locator('#banner-unlink-0'));
  await expect(popup.locator('#link-banners')).toHaveCount(0);
  await expect(popup.locator('#link-older')).toContainText('After you press Done, this browser won’t show this again. Passport Home lists the ways to sign in to your wallet.');
  // No delay for the app: its sign-in has finished while the window still shows the line.
  await expect.poll(() => peek(page, 'old1')).toMatchObject({ state: 'ok' });
  await shot(popup, 'sign-in-older-line', browserName);
  await clickClosing(popup, '#banner-done');
  await logout(page, 'out-old1');

  // Done used it up in this browser: the next sign-in's window closes by itself, as with nothing to show.
  const second = await googleStart(page, 'old2');
  await closeOf(second);
  await okValue(page, 'old2');
  await logout(page, 'out-old2');

  // A private window keeps nothing: as there, the line is shown again (this browser's memory of it cleared), and
  // its Remove removes the email.
  await home.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('hana.ol.')) localStorage.removeItem(k);
  });
  const third = await googleStart(page, 'old3');
  await expect.poll(() => seenText(third.locator('#banner-unlink-0'))).toBe('Remove it');
  // D881: Remove asks first, then says what became of it.
  await third.getByRole('button', { name: 'Remove it (the email address)', exact: true }).click();
  await expect(third.locator('h1')).toHaveText('Remove the email address from this wallet?');
  await shot(third, 'sign-in-remove-confirm', browserName);
  await third.click('#banner-remove-confirm');
  await expect(third.locator('h1')).toHaveText('The email address was removed');
  await expect(third.locator('#link-change-what')).toHaveText('The email address no longer opens this wallet. Removing it didn’t move any money.');
  await shot(third, 'sign-in-removed', browserName);
  await clickClosing(third, '#link-change-close');
  await expect.poll(() => linkEvents(page)).toContainEqual({ provider: 'email', status: 'removed', effectiveAtMs: null });
  expect(google.requests.filter((r) => r.ok && r.request.kind === 'proof').map((r) => r.ok && r.request.loginHint)).toEqual([sub]);

  await home.bringToFront();
  await home.locator('#home-sign-ins-again').click();
  await expect(signInRows(home)).toHaveCount(1);
  await expect(signInRows(home).first()).toHaveAttribute('data-role', 'first');
  expect(problems()).toEqual([]);
});

test('a failed read (both providers, or only one) says so plainly with Try again, shows no list, and Try again reads it', async ({ page, context, browserName }, info) => {
  test.setTimeout(150_000);
  const problems = await watchAuthPages(context);
  const scopeId = newScope(browserName);
  const name = 'Sign-ins failed';
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
  const to = outside(info, 'fail');
  const wallet = await emailLogin(page, to, 'login');
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await homeEmailSignIn(home, to);
  await openApp(home, scopeId, name);
  // The providers in `downNow` answer the views with an error (as a provider that is down would, with a JSON-RPC
  // error); the others answer as they are. One route for the whole test, never removed while a read may still use it:
  // a read fails at its first error, so its other requests can still be in this handler when the test goes on, and a
  // route removed under one let the browser send it on before the handler answered it ("Route is already handled!",
  // which ended the test: D956).
  const rpc = [new URL(NEAR_RPC).origin, new URL(NEAR_RPC_FALLBACK).origin];
  let downNow: readonly string[] = rpc;
  const down = async (route: import('@playwright/test').Route): Promise<void> => {
    const r = route.request();
    if (r.method() !== 'POST' || !downNow.includes(new URL(r.url()).origin) || !/"method_name":"get_(identity|account)"/u.test(r.postData() ?? '')) return route.continue();
    const res = await route.fetch();
    return route.fulfill({ response: res, body: JSON.stringify({ jsonrpc: '2.0', id: 'hana-auth', error: { name: 'HANDLER_ERROR', cause: { name: 'UNKNOWN' }, message: 'down' } }) });
  };
  await home.route((u: URL): boolean => rpc.includes(u.origin), down);
  await home.locator('#home-sign-ins-show').click();
  const problem = home.locator('#home-sign-ins-problem');
  await expect(problem).toContainText('Passport Home couldn’t confirm the ways to sign in, so it shows none. Nothing was changed. Try again in a moment.');
  await expect(problem).toContainText('Error code (for support): sign_ins_unreadable');
  await expect(signInRows(home)).toHaveCount(0);
  expect(await sectionButtons(home)).toEqual(['Try again']);
  await shot(home, 'home-sign-ins-read-failed', browserName);
  // Only the second provider down: still no list (never one provider's word).
  downNow = [new URL(NEAR_RPC_FALLBACK).origin];
  await home.locator('#home-sign-ins-retry').click();
  await expect(problem).toContainText('Error code (for support): sign_ins_unreadable');
  await expect(signInRows(home)).toHaveCount(0);
  downNow = [];
  await home.locator('#home-sign-ins-retry').click();
  await expect(signInRows(home)).toHaveCount(1);
  await expect(problem).toHaveCount(0);
  // The failed reads' last requests, if any are still in the handler, are answered before the page closes.
  await home.unrouteAll({ behavior: 'wait' });
  expect(problems()).toEqual([]);
});

/** Where the waiting row sends the person in the D898 test: an https web address on Journear's record of the app. */
const CANCEL_HERE = 'https://cancel-here.example';
/** Before and after screenshots of D898 option A (Chromium only). */
const WAITING_SHOTS = process.env.HANA_WAITING_SHOTS_DIR;

test('D898 option A: a waiting link has “Open {App} to cancel it”, which opens exactly the app’s web address on record in a new tab with no opener', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(180_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name } = await waitingEmail(page, google, info, browserName, 'a');
  // Journear's record of the app, as the API answers it, with an https web address in place of the local stack's http one.
  await context.route(`${API_URL}/v1/home/apps**`, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { scopes?: { scopeId: string; apps: { origins: string[] }[] }[] };
    // D902: a wallet on its own Google client (not the shared one), so Home can't cancel it itself and option A applies.
    for (const s of (body.scopes ?? []) as { scopeId: string; coverage?: string; apps: { origins: string[] }[] }[]) if (s.scopeId === scopeId) {
      s.coverage = 'hana_client';
      for (const a of s.apps) a.origins = [CANCEL_HERE];
    }
    await route.fulfill({ response: res, json: body });
  });
  const opened: string[] = [];
  await context.route(`${CANCEL_HERE}/**`, async (route) => {
    opened.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>App</title><p>The app</p>' });
  });

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  const waiting = home.locator('#home-sign-ins-list > li[data-role="waiting"]');
  const link = waiting.getByRole('link', { name: `Open ${name} to cancel it (opens in a new tab)`, exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', CANCEL_HERE);
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAccessibleDescription(`Opens ${CANCEL_HERE} in a new tab.`);
  await expect(waiting.locator('.home-sign-in-risk p')).toHaveText([
    'Don’t recognise it? If you’re not sure, cancel it.',
    `Open ${name} to cancel it (opens in a new tab)`,
    `Opens ${CANCEL_HERE} in a new tab.`,
    'There, sign in the way you signed in here, and choose “Cancel this link”.',
  ]);
  // The summary line still says one is waiting; the section still says to sign out of the app first.
  await expect(home.locator('#home-sign-ins-waiting-line')).toHaveText('1 more starts opening it soon. Check it below.');
  await expect(home.locator('#home-sign-ins-sign-out-first')).toBeVisible();

  // At every width, light and dark: no sideways scroll, the link inside its box, at least 44 px tall on a phone.
  for (const width of [320, 360, 390, 430, 1280]) {
    for (const scheme of ['light', 'dark'] as const) {
      await home.setViewportSize({ width, height: 900 });
      await home.emulateMedia({ colorScheme: scheme });
      expect(await home.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width} ${scheme}: no sideways scroll`).toBe(true);
      const box = await link.boundingBox();
      const card = await waiting.locator('.home-sign-in-risk').boundingBox();
      expect(box && card && box.x >= card.x && box.x + box.width <= card.x + card.width + 0.5, `${width}: the link inside its box`).toBe(true);
      if (width <= 640) expect(box!.height, `${width}: 44 px`).toBeGreaterThanOrEqual(43.5);
      if (WAITING_SHOTS && browserName === 'chromium' && (width === 390 || width === 1280)) {
        await waiting.scrollIntoViewIfNeeded();
        await home.screenshot({ path: `${WAITING_SHOTS}/waiting-open-to-cancel-w${width}${scheme === 'dark' ? '-dark' : ''}.png`, fullPage: true, animations: 'disabled' });
      }
    }
  }
  await home.setViewportSize({ width: 1280, height: 800 });
  await home.emulateMedia({ colorScheme: 'light' });

  // The keyboard reaches it, with the focus ring.
  await link.focus();
  await expect(link).toBeFocused();

  // Opens a new tab at exactly the recorded address, with no opener and no referrer.
  const tabP = context.waitForEvent('page');
  await link.click();
  const tab = await tabP;
  await tab.waitForLoadState();
  expect(tab.url()).toBe(`${CANCEL_HERE}/`);
  expect(opened).toEqual([`${CANCEL_HERE}/`]);
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  expect(await tab.evaluate(() => document.referrer)).toBe('');
  await tab.close();
  // Home is where it was.
  await expect(link).toBeVisible();
  expect(problems()).toEqual([]);
});

// ---- D902 (D898 option B): Home's own "Cancel this link", for a wallet on the shared Google client ----

/** Screens of D902 at phone (390) and desktop (1280) width, light (Chromium only, with HANA_CANCEL_SHOTS_DIR). */
const CANCEL_SHOTS = process.env.HANA_CANCEL_SHOTS_DIR;
async function cancelShot(page: Page, name: string, browserName: string): Promise<void> {
  for (const [label, size] of [['phone', PHONE], ['desktop', { width: 1280, height: 800 }]] as const) {
    await page.setViewportSize(size);
    await page.emulateMedia({ colorScheme: 'light' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${label}: no sideways scroll`).toBe(true);
    if (CANCEL_SHOTS && browserName === 'chromium') {
      await page.locator('#home-sign-ins').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${CANCEL_SHOTS}/${name}-${label}.png`, fullPage: true, animations: 'disabled' });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

const CANCEL_ROUTE = `${API_URL}/v1/home/link/cancel`;
/** The POSTs Home made to its cancel route. */
function cancelPosts(page: Page): () => number {
  let n = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === CANCEL_ROUTE) n += 1;
  });
  return () => n;
}

test('D902: Cancel this link in Home: asks first, a fresh Google sign-in of the same account, one request, Link cancelled; the line and the row change without a reload; NEAR agrees', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(180_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name } = await waitingEmail(page, google, info, browserName, 'b');

  const home = await context.newPage();
  const posts = cancelPosts(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(2);
  await expect(home.locator('#home-sign-ins-waiting-line')).toHaveText('1 more starts opening it soon. Check it below.');
  const waiting = home.locator('#home-sign-ins-list > li[data-role="waiting"]');
  const offer = waiting.getByRole('button', { name: 'Cancel this link for the email address', exact: true });
  await expect(offer).toHaveText('Cancel this link');
  await expect(offer).toHaveClass(/jp-btn-secondary jp-btn-sm/u);
  // Nothing sends the person to the app any more for this row.
  await expect(home.locator('#home-sign-ins-sign-out-first')).toHaveCount(0);
  await expect(home.locator('#home-sign-ins-read-only')).toContainText('Passport Home can cancel a link that is still waiting, but can’t remove a sign-in yet.');
  await home.setViewportSize(PHONE);
  expect((await offer.boundingBox())!.height, 'the button is 44 px tall on a phone').toBeGreaterThanOrEqual(43.5);
  await cancelShot(home, 'cancel-offer', browserName);

  // 1. It asks first.
  await offer.click();
  const panel = home.locator('.home-sign-in-cancel');
  await expect(panel).toHaveAttribute('data-stage', 'confirm');
  await expect(home.locator('#home-sign-in-cancel-title')).toHaveText('Cancel this link?');
  await expect(panel).toContainText('The email address will never open this wallet. You can’t undo this: it can only be added again, and then it waits again.');
  await cancelShot(home, 'cancel-confirm', browserName);
  // Go back changes nothing.
  await home.locator('#home-sign-in-cancel-back').click();
  await expect(panel).toHaveCount(0);
  await offer.click();
  // D901's tabs and Back: another tab and back keeps the step (nothing has been opened or sent); the browser's Back leaves
  // the wallet's page and ends it; coming back shows the list from memory with the row as it was.
  await homeTab(home, 'Addresses');
  await homeTab(home, 'Security');
  await expect(panel).toHaveAttribute('data-stage', 'confirm');
  await home.goBack();
  await expect(home.locator('#home-sign-ins')).toHaveCount(0);
  await openApp(home, scopeId, name);
  await expect(signInRows(home)).toHaveCount(2);
  await expect(panel).toHaveCount(0);
  expect(home.context().pages().filter((p) => p.url().includes('/login'))).toEqual([]);
  await offer.click();
  await expect(panel).toHaveAttribute('data-stage', 'confirm');

  // The request is held until the "Cancelling the link" screen is seen (then sent on, unchanged).
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => {
    release = r;
  });
  await home.route(CANCEL_ROUTE, async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });

  // 2. Cancel the link: the child in the click, Google's chooser (shared client, max_age=0), the same account.
  const childP = home.waitForEvent('popup');
  await home.locator('#home-sign-in-cancel-go').click();
  const child = await childP;
  await child.waitForURL(/accounts\.google\.com/u);
  await expect(home.locator('#home-sign-in-cancel-title')).toHaveText('Sign in with Google to confirm it’s you');
  await cancelShot(home, 'cancel-signing-in', browserName);
  const login = google.requests.at(-1)!;
  expect(login.ok && [login.request.kind, login.request.maxAge]).toEqual(['login', '0']);
  await chooseAccount(child, 0);
  await expect(home.locator('#home-sign-in-cancel-title')).toHaveText('Cancelling the link');
  await expect(panel).toContainText('This takes a few seconds…');
  await cancelShot(home, 'cancel-working', browserName);
  release();

  // 3. Link cancelled; the line and the row at once.
  await expect(home.locator('#home-sign-in-cancel-title')).toHaveText('Link cancelled', { timeout: 30_000 });
  await expect(home.locator('#home-sign-in-cancel-what')).toHaveText('The email address won’t open this wallet.');
  await expect(panel).toContainText('Devices signed in to this wallet will be asked to sign in again.');
  await expect(home.locator('#home-sign-ins-summary')).toHaveText('1 sign-in opens this wallet.');
  await expect(home.locator('#home-sign-ins-waiting-line')).toHaveCount(0);
  await expect(home.locator('#home-sign-ins-list > li[data-role="cancelled"]')).toHaveCount(1);
  await cancelShot(home, 'cancel-done', browserName);
  await home.locator('#home-sign-in-cancel-close').click();
  await expect(signInRows(home)).toHaveCount(1);
  expect(posts()).toBe(1);
  // NEAR agrees: read again, one sign-in.
  await home.locator('#home-sign-ins-again').click();
  await expect(signInRows(home)).toHaveCount(1);
  await expect(signInRows(home).first()).toHaveAttribute('data-role', 'first');
  expect(posts()).toBe(1);
  expect(await home.evaluate(() => location.href)).toBe(`${AUTH_ORIGIN}/home`);
  expect(problems()).toEqual([]);
});

test('D902: another Google account at the check is never sent: Nothing changed, the link still waits, the row as it was', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(180_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name } = await waitingEmail(page, google, info, browserName, 'm');
  google.accounts = [...google.accounts, { sub: newSub(), label: 'OTHER', email: outside(info, 'other'), emailVerified: true }];

  const home = await context.newPage();
  const posts = cancelPosts(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  const waiting = home.locator('#home-sign-ins-list > li[data-role="waiting"]');
  await waiting.getByRole('button', { name: 'Cancel this link for the email address', exact: true }).click();
  const childP = home.waitForEvent('popup');
  await home.locator('#home-sign-in-cancel-go').click();
  await chooseAccount(await childP, 1);
  await expect(home.locator('#home-sign-in-cancel-title')).toHaveText('Nothing changed', { timeout: 30_000 });
  const panel = home.locator('.home-sign-in-cancel');
  await expect(panel).toContainText('The link is still waiting.');
  await expect(panel).toContainText('If you picked a different Google account, try again with the one you signed in with here.');
  await expect(panel).toContainText('Error code (for support): home_account_mismatch');
  await cancelShot(home, 'cancel-nothing-changed', browserName);
  expect(posts()).toBe(0);
  await home.locator('#home-sign-in-cancel-close').click();
  await expect(waiting).toHaveAttribute('data-role', 'waiting');
  await expect(home.locator('#home-sign-ins-waiting-line')).toBeVisible();
  // NEAR agrees: still two, one waiting.
  await home.locator('#home-sign-ins-again').click();
  await expect(home.locator('#home-sign-ins-list > li[data-role="waiting"]')).toHaveCount(1);
  expect(problems()).toEqual([]);
});

test('D902: an answer nobody can read: It may not have been cancelled, and Show again reads NEAR, where the link still waits', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(180_000);
  const problems = await watchAuthPages(context);
  const { scopeId, name } = await waitingEmail(page, google, info, browserName, 'u');

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  await home.locator('#home-sign-ins-show').click();
  // The API's answer is lost on the way (a gateway timeout instead of its JSON): nobody can say what happened.
  await home.route(CANCEL_ROUTE, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HOME_CORS });
    return route.fulfill({ status: 504, headers: { ...HOME_CORS, 'content-type': 'application/json' }, body: JSON.stringify({ error: 'Timed out', code: 'timeout' }) });
  });
  await home.locator('#home-sign-ins-list > li[data-role="waiting"]').getByRole('button', { name: 'Cancel this link for the email address', exact: true }).click();
  const childP = home.waitForEvent('popup');
  await home.locator('#home-sign-in-cancel-go').click();
  await chooseAccount(await childP, 0);
  await expect(home.locator('#home-sign-in-cancel-title')).toHaveText('It may not have been cancelled', { timeout: 30_000 });
  await expect(home.locator('.home-sign-in-cancel')).toContainText('Something went wrong, so we can’t tell whether the link was cancelled. Choose “Show again” to check.');
  await expect(home.locator('.home-sign-in-cancel')).toContainText('Error code (for support): timeout');
  // The row is not dropped on a guess.
  await expect(home.locator('#home-sign-ins-waiting-line')).toBeVisible();
  await cancelShot(home, 'cancel-unknown', browserName);
  await home.locator('#home-sign-in-cancel-again').click();
  await expect(home.locator('#home-sign-ins-list > li[data-role="waiting"]')).toHaveCount(1);
  await expect(home.locator('.home-sign-in-cancel')).toHaveCount(0);
  // The one line the routed 504 itself makes the browser print (the resource load), and nothing else.
  expect(problems().filter((p) => !p.endsWith('Failed to load resource: the server responded with a status of 504 (Gateway Timeout)'))).toEqual([]);
});

// ---- Removing a passkey: Home's lines (D1017, part 2; D1023) ----
//
// No page signs in with a passkey yet, so no wallet on the mocked chain is made with one. The stack's real Home page
// and its real two-provider read are used; only the two views' answers are rewritten on the way back (both providers,
// the same way) into what a layout v7 contract says of a wallet made with a passkey that this email opens too.
// HANA_PASSKEY_REMOVAL_SHOTS_DIR (Chromium only): every state at 1280 and 390, light.
const REMOVAL_SHOTS = process.env.HANA_PASSKEY_REMOVAL_SHOTS_DIR;
const DAY_MS = 86_400_000;
/** 17 December, at noon UTC (removal dates are written in UTC on every device: D1023). */
const DEC17 = Date.UTC(2026, 11, 17, 12, 0);
type Removal = { requested_by: string; requested_at_ms: number; effective_at_ms: number; in_force: boolean; in_force_at_ms: number | null; recorded: boolean };
interface PasskeyWalletState {
  /** A second sign-in of the wallet, of the other kind (Google for an email viewer, an email for a Google one). */
  other?: 'active' | 'none';
  /** The viewer is the older (default) or the newer of the two added sign-ins. */
  viewerOldest?: boolean;
  /** The viewer's own sign-in is still waiting. */
  viewerWaiting?: boolean;
  removal?: 'waiting' | 'in_force' | 'recorded';
  /** The removal waited 10 minutes (sandbox-dev's wait), not 7 days: its date then gives the time. */
  shortWait?: boolean;
  /** The removal was asked by Home's signed-in sign-in itself (default: by another sign-in). */
  removalByViewer?: boolean;
  /** `get_config` says the contract has removals, with this wait (layout v7's `retire_delay_ms`). */
  retireDelayMs?: number;
}

/** Rewrites `get_identity` and `get_account` for Home's signed-in sign-in on both providers. `set` changes the state. */
async function passkeyWalletViews(home: Page): Promise<{ set: (s: PasskeyWalletState | null) => void; done: () => Promise<void> }> {
  const rpc = [new URL(NEAR_RPC).origin, new URL(NEAR_RPC_FALLBACK).origin];
  let state: PasskeyWalletState | null = null;
  const OTHER = 'ab'.repeat(32);
  const handler = async (route: import('@playwright/test').Route): Promise<void> => {
    const r = route.request();
    const m = /"method_name":"(get_identity|get_account|get_config)"/u.exec(r.postData() ?? '');
    // The state as it is when the request arrives: an answer is never built from a state set while it was on its way.
    const s = state;
    if (r.method() !== 'POST' || !m || s === null) return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { result?: { result?: number[] } };
    if (m[1] === 'get_config') {
      // The contract's own settings, with layout v7's wait added (when the state has one).
      if (s.retireDelayMs === undefined || !body.result?.result) return route.fulfill({ response: res, body: JSON.stringify(body) });
      const config = JSON.parse(Buffer.from(body.result.result).toString()) as Record<string, unknown>;
      body.result = { ...body.result, result: [...Buffer.from(JSON.stringify({ ...config, retire_delay_ms: s.retireDelayMs, pending_retire_delay: null }))] };
      return route.fulfill({ response: res, body: JSON.stringify(body) });
    }
    // The email's own identity key, from the real identity view of this very request's arguments.
    const args = JSON.parse(Buffer.from((JSON.parse(r.postData() ?? '{}') as { params: { args_base64: string } }).params.args_base64, 'base64').toString()) as { scope_id: string; provider: string; sub: string };
    const real = await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: (r.postData() ?? '').replace(/"method_name":"get_account"/u, '"method_name":"get_identity"') });
    const mine = (JSON.parse(Buffer.from(((await real.json()) as { result: { result: number[] } }).result.result).toString()) as { key: string }).key;
    const removed = s.removal === 'in_force' || s.removal === 'recorded';
    const root = { provider: 'passkey', sub: 'cd'.repeat(32) };
    const viewerAt = DEC17 - (s.viewerOldest === false ? 20 : 40) * DAY_MS;
    const members = [
      { key: mine, provider: args.provider, effective_at_ms: s.viewerWaiting ? DEC17 + DAY_MS : viewerAt, active: !s.viewerWaiting, auto: false },
      ...(s.other === 'active' ? [{ key: OTHER, provider: args.provider === 'email' ? 'google' : 'email', effective_at_ms: DEC17 - 30 * DAY_MS, active: true, auto: false }] : []),
    ];
    const removal: Removal | null =
      s.removal === undefined
        ? null
        : { requested_by: s.removalByViewer ? mine : OTHER, requested_at_ms: DEC17 - (s.shortWait ? 600_000 : 7 * DAY_MS), effective_at_ms: DEC17, in_force: removed, in_force_at_ms: removed ? DEC17 : null, recorded: s.removal === 'recorded' };
    const view =
      m[1] === 'get_identity'
        ? { key: mine, status: s.viewerWaiting ? 'pending' : 'member', opened: false, root, effective_at_ms: members[0]!.effective_at_ms, account_epoch: 4 }
        : { root, members, epoch: 4, unlinked: [], retirement: removal };
    body.result = { ...(body.result ?? {}), result: [...Buffer.from(JSON.stringify(view))] };
    return route.fulfill({ response: res, body: JSON.stringify(body) });
  };
  await home.route((u: URL): boolean => rpc.includes(u.origin), handler);
  return {
    set: (s) => {
      state = s;
    },
    done: () => home.unrouteAll({ behavior: 'wait' }),
  };
}

/** Every request any page of the context makes to a removal route (`/v1/link/retire`, `/v1/home/link/retire/cancel`, …). */
function watchRemovalRoutes(context: import('@playwright/test').BrowserContext): () => string[] {
  const seen: string[] = [];
  context.on('request', (r) => {
    if (new URL(r.url()).pathname.includes('/link/retire')) seen.push(`${r.method()} ${r.url()}`);
  });
  return () => seen;
}

async function removalShot(home: Page, name: string, browserName: string): Promise<void> {
  for (const width of [1280, 390]) {
    await home.setViewportSize({ width, height: 900 });
    await home.emulateMedia({ colorScheme: 'light' });
    expect(await home.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${width}: no sideways scroll`).toBe(true);
    if (REMOVAL_SHOTS && browserName === 'chromium') {
      await home.locator('#home-sign-ins-title').scrollIntoViewIfNeeded();
      await home.screenshot({ path: `${REMOVAL_SHOTS}/${name}-w${width}.png`, fullPage: true, animations: 'disabled' });
    }
  }
}

test('D1017: a wallet made with a passkey: Home’s six chosen lines, each in its state; nothing is offered; a wallet without a passkey shows none of them', async ({ page, context, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const removalCalls = watchRemovalRoutes(context);
  const scopeId = newScope(browserName);
  const name = 'Passkey lines';
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
  const to = outside(info, 'pk');
  await emailLogin(page, to, 'login');

  const home = await context.newPage();
  const stub = await passkeyWalletViews(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await homeEmailSignIn(home, to);
  await openApp(home, scopeId, name);
  const MONEY = 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.';
  const CHOSEN = ['This wallet was made with this passkey.', 'This passkey stops working on', 'Passkey removed on', MONEY, 'A wallet must keep one sign-in.', 'Only your oldest sign-in, or this sign-in itself, can remove it.', 'Only the passkey this wallet was made with can cancel this.'];
  const section = home.locator('#home-sign-ins');
  const see = async (s: PasskeyWalletState | null, first: boolean): Promise<void> => {
    stub.set(s);
    await home.locator(first ? '#home-sign-ins-show' : '#home-sign-ins-again').click();
    await expect(home.locator('#home-sign-ins-again')).toBeVisible();
    await expect(home.locator('#home-sign-ins-problem')).toHaveCount(0);
  };
  const passkeyRow = home.locator('#home-sign-ins-list > li[data-kind="other"][data-role="first"]');
  const facts = (row: import('@playwright/test').Locator): Promise<string[]> => row.locator('.home-sign-in-fact').allTextContents();

  // The real wallet (made with this email, a contract with no removals): none of the lines.
  await see(null, true);
  for (const t of CHOSEN) await expect(section).not.toContainText(t);

  // 1. The passkey's own row, titled "A passkey" (D1023).
  await see({ other: 'active' }, false);
  await expect(passkeyRow.locator('.home-device-name')).toHaveText('A passkey');
  expect(await facts(passkeyRow)).toEqual(['This wallet was made with this passkey.']);
  await expect(signInRows(home)).toHaveCount(3);
  await removalShot(home, '01-home-passkey-row', browserName);

  // 2. A removal waiting: when it stops working. The passkey keeps its row; Home offers no button on it.
  await see({ other: 'active', removal: 'waiting' }, false);
  expect(await facts(passkeyRow)).toEqual(['This wallet was made with this passkey.', 'This passkey stops working on 17 December.']);
  await expect(passkeyRow.locator('button, a')).toHaveCount(0);
  await removalShot(home, '02-home-removal-waiting', browserName);

  // In force but not yet recorded: the same line, with the day it took force, then the "move your money" warning
  // (D1023); the passkey has no row. Here after a 10-minute wait (sandbox-dev's), so the date gives the time, in UTC.
  await see({ other: 'active', removal: 'in_force', shortWait: true }, false);
  await expect(passkeyRow).toHaveCount(0);
  await expect(home.locator('#home-sign-ins-passkey-removed')).toHaveText('Passkey removed on 17 December, 12:00 UTC');
  await expect(home.locator('#home-sign-ins-passkey-removed-money')).toHaveText(MONEY);
  await removalShot(home, '03-home-removal-in-force-not-recorded', browserName);

  // 3 and 5. Removed, recorded; the other sign-in's row, seen by the one that is not the oldest.
  await see({ other: 'active', viewerOldest: false, removal: 'recorded' }, false);
  await expect(home.locator('#home-sign-ins-passkey-removed')).toHaveText('Passkey removed on 17 December');
  await expect(home.locator('#home-sign-ins-passkey-removed-money')).toHaveText(MONEY);
  await expect(home.locator('#home-sign-ins-list > li[data-you="false"] .home-sign-in-how')).toHaveText('Only your oldest sign-in, or this sign-in itself, can remove it.');
  await removalShot(home, '04-home-passkey-removed-other-row', browserName);

  // 4. The last sign-in left.
  await see({ other: 'none', removal: 'recorded' }, false);
  await expect(home.locator('#home-sign-ins-list > li[data-you="true"] .home-sign-in-how')).toHaveText('A wallet must keep one sign-in.');
  await expect(section).not.toContainText('can’t be removed');
  await removalShot(home, '05-home-last-sign-in', browserName);

  // No route of Home's was called for any of it, and nothing was asked of the API about a removal.
  expect(await sectionButtons(home)).toEqual(['Show again']);
  await stub.done();
  expect(removalCalls()).toEqual([]);
  expect(problems()).toEqual([]);
});

test('D1017: a waiting Google account in a wallet only a passkey opens: “Only the passkey this wallet was made with can cancel this.”, then the warning, in the amber box; with another sign-in that opens it, the warning alone', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const removalCalls = watchRemovalRoutes(context);
  const sub = newSub();
  google.accounts = [{ sub, label: 'PKW', email: outside(info, 'pkw'), emailVerified: true }];
  const scopeId = newScope(browserName);
  const name = 'Passkey waiting';
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);

  const home = await context.newPage();
  const stub = await passkeyWalletViews(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  // Only the passkey opens the wallet: the line is true (`cancel_link`: besides itself, only the passkey may cancel it).
  stub.set({ other: 'none', viewerWaiting: true });
  await home.locator('#home-sign-ins-show').click();
  const box = home.locator('#home-sign-ins-list > li[data-you="true"] .home-sign-in-risk');
  await expect(box.locator('p')).toHaveText(['Only the passkey this wallet was made with can cancel this.', 'If you didn’t set this up, don’t add money to that wallet.']);
  await expect(home.locator('#home-sign-ins')).not.toContainText('Only the email this wallet was made with');
  await removalShot(home, '06-home-waiting-google-own-row', browserName);
  // An email already opens it and may cancel it too: the line would be untrue, so the warning alone.
  stub.set({ other: 'active', viewerWaiting: true });
  await home.locator('#home-sign-ins-again').click();
  await expect(signInRows(home)).toHaveCount(3);
  await expect(box.locator('p')).toHaveText(['If you didn’t set this up, don’t add money to that wallet.']);
  await expect(home.locator('#home-sign-ins')).not.toContainText('Only the passkey this wallet was made with can cancel this.');
  await removalShot(home, '07-home-waiting-google-own-row-email-opens', browserName);
  await stub.done();
  expect(removalCalls()).toEqual([]);
  expect(problems()).toEqual([]);
});

// ---- "Remove this passkey" in Home, for a backup (the Tech Lead's decision of 2026-12-11, D1042) ----
//
// The stack's real Home page, its real Google sign-in child and login relay, and its real two-provider read, whose
// answers are rewritten as above into a wallet made with a passkey that Home's Google account opens too, on a layout
// v7 contract (`retire_delay_ms`). The mocked chain has no such wallet, so `POST /v1/home/link/retire` is answered
// here (the route's own checks are apps/api/test/retire.test.ts's): the test checks what the page sent (the fresh
// Google token over the `retire-root` nonce of the root, this sign-in, the epoch and the salt) and moves the chain.
// HANA_HOME_REMOVE_SHOTS_DIR (Chromium only): every new screen at the desktop and the narrow size, light.
const HOME_REMOVE_SHOTS = process.env.HANA_HOME_REMOVE_SHOTS_DIR;
const HOME_RETIRE_ROUTE = `${API_URL}/v1/home/link/retire`;
const WEEK_MS = 7 * DAY_MS;
const REMOVE_MONEY = 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.';

async function homeRemoveShot(home: Page, name: string, browserName: string): Promise<void> {
  for (const [label, size] of [['desktop', { width: 1280, height: 800 }], ['narrow', PHONE]] as const) {
    await home.setViewportSize(size);
    await home.emulateMedia({ colorScheme: 'light' });
    expect(await home.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${label}: no sideways scroll`).toBe(true);
    if (HOME_REMOVE_SHOTS && browserName === 'chromium') {
      await home.locator('#home-sign-ins-title').scrollIntoViewIfNeeded();
      await home.screenshot({ path: `${HOME_REMOVE_SHOTS}/home-remove-${name}-${label}.png`, fullPage: true, animations: 'disabled' });
    }
  }
  await home.setViewportSize({ width: 1280, height: 800 });
}

type RetireBody = { jwt: string; epoch: number; salt: number[]; scopeId: string };
/** Answers Home's retire route (and its preflight) and keeps what was sent. `answer` runs once the POST may go on. */
async function playHomeRetire(home: Page, answer: (body: RetireBody) => { status: number; body: unknown }, hold?: Promise<void>): Promise<{ posts: RetireBody[] }> {
  const posts: RetireBody[] = [];
  await home.route(HOME_RETIRE_ROUTE, async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HOME_CORS });
    expect(r.headers()['x-hana-home']).toMatch(/^[A-Za-z0-9_-]{200,}$/u);
    const body = JSON.parse(r.postData() ?? '{}') as RetireBody;
    posts.push(body);
    if (hold) await hold;
    const a = answer(body);
    return route.fulfill({ status: a.status, headers: { ...HOME_CORS, 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(a.body) });
  });
  return { posts };
}

/** A Google wallet of the stack, Home signed in with that account, the wallet's page open; the views not yet rewritten. */
async function googleHome(page: Page, context: BrowserContext, google: GoogleStub, info: TestInfo, browserName: string, tag: string) {
  const sub = newSub();
  google.accounts = [{ sub, label: 'PKR', email: outside(info, tag), emailVerified: true }];
  const scopeId = newScope(browserName);
  const name = 'Passkey remove';
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
  await closeOf(await googleStart(page, 'google'));
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'google');
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);
  const home = await context.newPage();
  const stub = await passkeyWalletViews(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await openApp(home, scopeId, name);
  return { home, stub, sub, scopeId };
}

const jwtClaims = (jwt: string): Record<string, unknown> => JSON.parse(Buffer.from(jwt.split('.')[1] as string, 'base64url').toString()) as Record<string, unknown>;

test('D1042: Remove this passkey in Home: asks first in the chosen words, a fresh Google sign-in of the same account, one request over the retire-root nonce, and “Removal started” once NEAR shows it waiting', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const { home, stub, sub, scopeId } = await googleHome(page, context, google, info, browserName, 'pkr');
  const passkeyRow = home.locator('#home-sign-ins-list > li[data-kind="other"][data-role="first"]');
  const panel = home.locator('#home-passkey-remove');
  const title = home.locator('#home-passkey-remove-title');

  // A contract before layout v7 (no wait in its settings): nothing is offered.
  stub.set({ other: 'active' });
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(3);
  expect(await sectionButtons(home)).toEqual(['Show again']);

  // Layout v7: the passkey's row offers it, and only that row.
  stub.set({ other: 'active', retireDelayMs: WEEK_MS });
  await home.locator('#home-sign-ins-again').click();
  const offer = passkeyRow.getByRole('button', { name: 'Remove this passkey', exact: true });
  await expect(offer).toBeVisible();
  await expect(offer).toHaveClass(/jp-btn-secondary jp-btn-sm/u);
  expect(await sectionButtons(home)).toEqual(['Remove this passkey', 'Show again']);
  await expect(home.locator('#home-sign-ins')).not.toContainText('can’t cancel or remove a sign-in yet');
  await home.setViewportSize(PHONE);
  expect((await offer.boundingBox())!.height, 'the button is 44 px tall on a phone').toBeGreaterThanOrEqual(43.5);
  await homeRemoveShot(home, '01-offer', browserName);

  // 1. It asks first: the title, the contract's wait, the "move your money" line, the Google check.
  await offer.click();
  await expect(panel).toHaveAttribute('data-stage', 'confirm');
  await expect(title).toHaveText('Remove this passkey');
  await expect(panel.locator('p')).toHaveText(['Takes 7 days. You can stop it until then.', REMOVE_MONEY, 'Google will ask you to sign in again to check it’s you.']);
  await expect(panel.locator('button')).toHaveText(['Start removal', 'Go back']);
  await homeRemoveShot(home, '02-confirm', browserName);
  // Go back changes nothing, opens nothing, sends nothing.
  await home.locator('#home-passkey-remove-back').click();
  await expect(panel).toHaveCount(0);
  expect(context.pages().filter((p) => p.url().includes('/login'))).toEqual([]);
  await offer.click();

  // The request is held until "Starting the removal" is seen; then the chain moves and the API says yes.
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const { posts } = await playHomeRetire(
    home,
    () => {
      stub.set({ other: 'active', retireDelayMs: WEEK_MS, removal: 'waiting', removalByViewer: true });
      return { status: 200, body: { result: { effectiveAtMs: DEC17 }, nearTx: 'tx_e2e', sharesRevoked: true, requestId: 'req_e2e' } };
    },
    held,
  );

  // 2. Start removal: the child in the click, Google's chooser (shared client, max_age=0), the same account.
  const childP = home.waitForEvent('popup');
  await home.locator('#home-passkey-remove-go').click();
  const child = await childP;
  await child.waitForURL(/accounts\.google\.com/u);
  await expect(title).toHaveText('Sign in with Google to confirm it’s you');
  await expect(panel).toContainText('A Google window is open. Choose the Google account you signed in with here.');
  await homeRemoveShot(home, '03-signing-in', browserName);
  const login = google.requests.at(-1)!;
  expect(login.ok && [login.request.kind, login.request.maxAge]).toEqual(['login', '0']);
  await chooseAccount(child, 0);
  await expect(title).toHaveText('Starting the removal');
  await expect(panel).toContainText('This takes a few seconds…');
  await homeRemoveShot(home, '04-starting', browserName);
  release();

  // 3. Removal started, with the date NEAR gives.
  await expect(title).toHaveText('Removal started', { timeout: 30_000 });
  await expect(panel.locator('p')).toHaveText(['This passkey stops working on 17 December.', 'Devices signed in to this wallet will be asked to sign in again.']);
  await homeRemoveShot(home, '05-started', browserName);
  // What was sent: exactly four fields; the token is this account's, over the retire-root nonce of the passkey (the
  // root), this sign-in (the actor), the epoch and the salt.
  expect(posts).toHaveLength(1);
  const sent = posts[0]!;
  expect(Object.keys(sent).sort()).toEqual(['epoch', 'jwt', 'salt', 'scopeId']);
  expect([sent.epoch, sent.scopeId, sent.salt.length]).toEqual([4, scopeId, 32]);
  const claims = jwtClaims(sent.jwt);
  expect(claims.sub).toBe(sub);
  const root = fromHex(identityKeyHex(scopeId, 'passkey', 'cd'.repeat(32)));
  const actor = fromHex(identityKeyHex(scopeId, 'google', sub));
  expect(claims.nonce).toBe(linkChangeNonce(E2E_ENV.signer, scopeId, 'retire-root', root, actor, 4, Uint8Array.from(sent.salt)));
  // Close reads the list again: the row says when the passkey stops working, and offers nothing.
  await home.locator('#home-passkey-remove-close').click();
  await expect(panel).toHaveCount(0);
  await expect(passkeyRow.locator('.home-sign-in-fact')).toHaveText(['This wallet was made with this passkey.', 'This passkey stops working on 17 December.']);
  expect(await sectionButtons(home)).toEqual(['Show again']);
  await homeRemoveShot(home, '06-after-close', browserName);
  expect(posts).toHaveLength(1);
  expect(await home.evaluate(() => location.href)).toBe(`${AUTH_ORIGIN}/home`);
  await stub.done();
  expect(problems()).toEqual([]);
});

test('D1042: another Google account at the check is never sent (“Removal not started”); a yes the chain doesn’t show is “We couldn’t check the removal”; a removal already waiting or in force is said as NEAR has it', async ({ page, context, google, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const { home, stub } = await googleHome(page, context, google, info, browserName, 'pkn');
  google.accounts = [...google.accounts, { sub: newSub(), label: 'OTHER', email: outside(info, 'pko'), emailVerified: true }];
  const passkeyRow = home.locator('#home-sign-ins-list > li[data-kind="other"][data-role="first"]');
  const offer = passkeyRow.getByRole('button', { name: 'Remove this passkey', exact: true });
  const panel = home.locator('#home-passkey-remove');
  const title = home.locator('#home-passkey-remove-title');
  const offered = { other: 'active', retireDelayMs: WEEK_MS } as const;
  // The API says yes, but the chain never shows a removal.
  const { posts } = await playHomeRetire(home, () => ({ status: 200, body: { result: { effectiveAtMs: DEC17 }, nearTx: 'tx_e2e', sharesRevoked: true, requestId: 'req_e2e' } }));
  const start = async (account: number | null): Promise<void> => {
    await offer.click();
    const childP = home.waitForEvent('popup');
    await home.locator('#home-passkey-remove-go').click();
    const child = await childP;
    if (account !== null) await chooseAccount(child, account);
  };

  stub.set(offered);
  await home.locator('#home-sign-ins-show').click();

  // Another Google account: nothing is sent.
  await start(1);
  await expect(title).toHaveText('Removal not started', { timeout: 30_000 });
  await expect(panel.locator('p')).toHaveText(['We couldn’t check it was you.', 'If you picked a different Google account, try again with the one you signed in with here.', 'Error code (for support): home_account_mismatch']);
  await homeRemoveShot(home, '07-not-started', browserName);
  expect(posts).toHaveLength(0);
  await home.locator('#home-passkey-remove-close').click();
  await expect(offer).toBeVisible();

  // The right account, a yes from the API, and no removal on NEAR: never "Removal started".
  await start(0);
  await expect(title).toHaveText('We couldn’t check the removal', { timeout: 30_000 });
  await expect(panel).toContainText('Something went wrong, so we can’t tell whether the removal started. Sign in again to check.');
  await expect(panel).not.toContainText('Removal started');
  await expect(panel.locator('button')).toHaveText(['Show again', 'Close']);
  await homeRemoveShot(home, '08-could-not-check', browserName);
  expect(posts).toHaveLength(1);
  await home.locator('#home-passkey-remove-again').click();
  await expect(panel).toHaveCount(0);
  await expect(offer).toBeVisible();

  // A removal another sign-in asked for began since the list was shown: the fresh read says so; nothing is sent.
  stub.set({ ...offered, removal: 'waiting' });
  await start(null);
  await expect(title).toHaveText('Another sign-in asked to remove the passkey. It stops working on 17 December.', { timeout: 30_000 });
  await homeRemoveShot(home, '09-another-asked', browserName);
  await home.locator('#home-passkey-remove-close').click();
  await expect(passkeyRow.locator('.home-sign-in-fact')).toHaveText(['This wallet was made with this passkey.', 'This passkey stops working on 17 December.']);
  await expect(offer).toHaveCount(0);

  // One this sign-in asked for.
  stub.set(offered);
  await home.locator('#home-sign-ins-again').click();
  await expect(offer).toBeVisible();
  stub.set({ ...offered, removal: 'waiting', removalByViewer: true });
  await start(null);
  await expect(title).toHaveText('You asked to remove this passkey. It stops working on 17 December.', { timeout: 30_000 });
  await homeRemoveShot(home, '10-you-asked', browserName);
  await home.locator('#home-passkey-remove-close').click();
  // Close reads the list again. Wait for that read's own rows before the stub changes: no offer is also true while
  // it is still reading, and a state changed between the two providers' answers is a list they disagree on (no list,
  // "Try again" where "Show again" would be).
  await expect(passkeyRow.locator('.home-sign-in-fact')).toHaveText(['This wallet was made with this passkey.', 'This passkey stops working on 17 December.']);
  await expect(offer).toHaveCount(0);

  // Already in force.
  stub.set(offered);
  await home.locator('#home-sign-ins-again').click();
  await expect(offer).toBeVisible();
  stub.set({ ...offered, removal: 'in_force' });
  await start(null);
  await expect(title).toHaveText('Too late. Passkey removed on 17 December', { timeout: 30_000 });
  await homeRemoveShot(home, '11-too-late', browserName);
  await home.locator('#home-passkey-remove-close').click();
  await expect(home.locator('#home-sign-ins-passkey-removed')).toHaveText('Passkey removed on 17 December');
  expect(posts).toHaveLength(1);
  await stub.done();
  expect(problems()).toEqual([]);
});

// ---- Passport Home's "Remove this passkey" for an email backup (D1046) ----
//
// Home signed in by email (the stack's real issuer: Home's own sign-in code), in a wallet whose scope lists its email
// client. The two NEAR views are rewritten for the page as above (the wallet made with a passkey, this email one of its
// backups, the contract with removals). The stack's chain has no such wallet, and the issuer reads the chain itself,
// so the test answers the issuer's removal code (`POST /v1/email/home/start` with `kind: 'retire'`, and that
// challenge's `verify`) as the issuer would for it, checking exactly what the page sent; apps/email-issuer's own tests
// cover the issuer's side. `POST /v1/home/link/retire` is answered by the test as above.
// HANA_HOME_REMOVE_SHOTS_DIR (Chromium only): every screen at the desktop and the narrow size, light (`home-remove-email-…`).
const ISSUER_CORS = { 'access-control-allow-origin': AUTH_ORIGIN, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-expose-headers': 'retry-after', vary: 'Origin' };
const RETIRE_CHALLENGE = 'R'.repeat(43);
type RetireStart = { email: string; kind: string; commitment: { scopeId: string; rootIk: string; epoch: number; salt: number[] }; identity: string };
const jwsClaims = (token: string): Record<string, unknown> => JSON.parse(Buffer.from((JSON.parse(token) as { payload: string }).payload, 'base64url').toString()) as Record<string, unknown>;

/**
 * Answers the issuer's removal code for `home`: `start` with `refuse` (a status and a code) or a challenge, and that
 * challenge's `verify` with a token built from what `start` was sent (`claims` changes it). Every other issuer request
 * (Home's own sign-in) goes to the stack's issuer.
 */
async function playRetireCode(home: Page, sub: () => string, o: { refuse?: { status: number; code: string }; claims?: Record<string, unknown> } = {}): Promise<{ starts: RetireStart[]; codes: string[]; tokens: string[] }> {
  const seen = { starts: [] as RetireStart[], codes: [] as string[], tokens: [] as string[] };
  const json = (status: number, body: unknown) => ({ status, headers: { ...ISSUER_CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: JSON.stringify(body) });
  await home.route(`${ISSUER_URL}/v1/email/home/start`, async (route) => {
    const r = route.request();
    const body = r.method() === 'POST' ? (JSON.parse(r.postData() ?? '{}') as RetireStart) : null;
    if (!body || body.kind !== 'retire') return route.continue();
    seen.starts.push(body);
    if (o.refuse) return route.fulfill(json(o.refuse.status, { error: 'refused', code: o.refuse.code }));
    return route.fulfill(json(202, { challengeId: RETIRE_CHALLENGE, expiresAtMs: Date.now() + 600_000, resendAfterMs: Date.now() + 30_000 }));
  });
  await home.route(`${ISSUER_URL}/v1/email/verify`, async (route) => {
    const r = route.request();
    const body = r.method() === 'POST' ? (JSON.parse(r.postData() ?? '{}') as { challengeId: string; code: string }) : null;
    if (!body || body.challengeId !== RETIRE_CHALLENGE) return route.continue();
    seen.codes.push(body.code);
    const c = seen.starts.at(-1)!.commitment;
    const actor = fromHex(identityKeyHex(c.scopeId, 'email', sub()));
    const nonce = linkChangeNonce(E2E_ENV.signer, c.scopeId, 'retire-root', fromHex(c.rootIk), actor, c.epoch, Uint8Array.from(c.salt));
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: E2E_ENV.emailIss, aud: `email:${c.scopeId}`, sub: sub(), iat: now, exp: now + 600, nonce, jti: `home-retire.${'A'.repeat(22)}`, ...(o.claims ?? {}) };
    const token = JSON.stringify({ payload: Buffer.from(JSON.stringify(claims)).toString('base64url'), signatures: [{ protected: 'e30', signature: 'c2ln' }] });
    seen.tokens.push(token);
    return route.fulfill(json(200, { idToken: token }));
  });
  return seen;
}

/** An email wallet of the stack, Home signed in with that address, the wallet's page open; the views not yet rewritten. */
async function emailHome(page: Page, context: BrowserContext, info: TestInfo, browserName: string, tag: string) {
  const scopeId = newScope(browserName);
  const name = 'Passkey remove';
  const app = await newApp({ name, scopeId, loginMethods: 'google,email' });
  await openPartner(page, app);
  const to = outside(info, tag);
  const wallet = await emailLogin(page, to, 'login');
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);
  const home = await context.newPage();
  const stub = await passkeyWalletViews(home);
  // Home's own sign-in token (the issuer's JWS JSON): its `sub` is this address's, which the removal's token must carry.
  let sub = '';
  home.on('response', (res) => {
    if (res.url() !== `${ISSUER_URL}/v1/email/verify` || res.status() !== 200) return;
    void res
      .json()
      .then((b: { idToken?: string }) => {
        if (b.idToken && sub === '') sub = String(jwsClaims(b.idToken).sub);
      })
      .catch(() => undefined);
  });
  await home.goto(`${AUTH_ORIGIN}/home`);
  await homeEmailSignIn(home, to);
  await expect.poll(() => sub).toMatch(/^e1\./u);
  await openApp(home, scopeId, name);
  return { home, stub, scopeId, to, sub: () => sub };
}

const emailRemoveShot = (home: Page, name: string, browserName: string): Promise<void> => homeRemoveShot(home, `email-${name}`, browserName);

test('D1046: Remove this passkey in Home for an email sign-in: asks first, a code to the address Home is signed in as, one request over the retire-root nonce with the issuer’s token, and “Removal started” once NEAR shows it waiting', async ({ page, context, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const { home, stub, scopeId, to, sub } = await emailHome(page, context, info, browserName, 'pke');
  const passkeyRow = home.locator('#home-sign-ins-list > li[data-kind="other"][data-role="first"]');
  const panel = home.locator('#home-passkey-remove');
  const title = home.locator('#home-passkey-remove-title');
  const codeTitle = home.locator('#home-passkey-remove-email-title');

  // A contract before layout v7 (no wait in its settings): nothing is offered.
  stub.set({ other: 'active' });
  await home.locator('#home-sign-ins-show').click();
  await expect(signInRows(home)).toHaveCount(3);
  expect(await sectionButtons(home)).toEqual(['Show again']);

  // Layout v7: the passkey's row offers it, and only that row.
  stub.set({ other: 'active', retireDelayMs: WEEK_MS });
  await home.locator('#home-sign-ins-again').click();
  const offer = passkeyRow.getByRole('button', { name: 'Remove this passkey', exact: true });
  await expect(offer).toBeVisible();
  expect(await sectionButtons(home)).toEqual(['Remove this passkey', 'Show again']);
  await emailRemoveShot(home, '01-offer', browserName);

  // 1. It asks first: the title, the contract's wait, the "move your money" line, the code check.
  const seen = await playRetireCode(home, sub);
  const mailsBefore = await codeCount(to);
  await offer.click();
  await expect(panel).toHaveAttribute('data-stage', 'confirm');
  await expect(title).toHaveText('Remove this passkey');
  await expect(panel.locator('p')).toHaveText(['Takes 7 days. You can stop it until then.', REMOVE_MONEY, 'We’ll send one more code to your email address to check it’s you.']);
  await expect(panel.locator('button')).toHaveText(['Start removal', 'Go back']);
  await emailRemoveShot(home, '02-confirm', browserName);
  // Go back changes nothing and asks nothing of the issuer.
  await home.locator('#home-passkey-remove-back').click();
  await expect(panel).toHaveCount(0);
  expect(seen.starts).toEqual([]);
  await offer.click();

  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const { posts } = await playHomeRetire(
    home,
    () => {
      stub.set({ other: 'active', retireDelayMs: WEEK_MS, removal: 'waiting', removalByViewer: true });
      return { status: 200, body: { result: { effectiveAtMs: DEC17 }, nearTx: 'tx_e2e', sharesRevoked: true, requestId: 'req_e2e' } };
    },
    held,
  );

  // 2. Start removal: no window opens; the code's screen, for the address Home is signed in as.
  await home.locator('#home-passkey-remove-go').click();
  await expect(codeTitle).toHaveText('Check your email');
  await expect(panel).toHaveAttribute('data-stage', 'code');
  await expect(home.locator('#home-passkey-remove-email-to')).toHaveText(to);
  expect(context.pages().filter((p) => p.url().includes('/login'))).toEqual([]);
  await emailRemoveShot(home, '03-code', browserName);
  // What the issuer was asked: the address, the kind, the root, the epoch and a salt, and Home's own sign-in. No
  // action, no actor and no nonce (the issuer decides those).
  expect(seen.starts).toHaveLength(1);
  const asked = seen.starts[0]!;
  expect(Object.keys(asked).sort()).toEqual(['commitment', 'email', 'identity', 'kind']);
  expect([asked.email, asked.kind]).toEqual([to, 'retire']);
  expect(Object.keys(asked.commitment).sort()).toEqual(['epoch', 'rootIk', 'salt', 'scopeId']);
  expect([asked.commitment.scopeId, asked.commitment.rootIk, asked.commitment.epoch, asked.commitment.salt.length]).toEqual([scopeId, identityKeyHex(scopeId, 'passkey', 'cd'.repeat(32)), 4, 32]);
  expect(jwsClaims(asked.identity).aud).toBe('hana-home');
  expect(jwsClaims(asked.identity).sub).toBe(sub());
  // The stack's issuer mailed nothing for it (the test answered): the page asked once, and only through that route.
  expect(await codeCount(to)).toBe(mailsBefore);

  await home.fill('#home-passkey-remove-email-code', '246810');
  await home.locator('#home-passkey-remove-email-verify').click();
  await expect(title).toHaveText('Starting the removal');
  await expect(panel).toContainText('This takes a few seconds…');
  await emailRemoveShot(home, '04-starting', browserName);
  release();

  // 3. Removal started, with the date NEAR gives.
  await expect(title).toHaveText('Removal started', { timeout: 30_000 });
  await expect(panel.locator('p')).toHaveText(['This passkey stops working on 17 December.', 'Devices signed in to this wallet will be asked to sign in again.']);
  await emailRemoveShot(home, '05-started', browserName);
  expect(seen.codes).toEqual(['246810']);
  // What was sent: exactly four fields; the token is the issuer's own, as it came.
  expect(posts).toHaveLength(1);
  const sent = posts[0]!;
  expect(Object.keys(sent).sort()).toEqual(['epoch', 'jwt', 'salt', 'scopeId']);
  expect(sent.jwt).toBe(seen.tokens[0]);
  expect([sent.epoch, sent.scopeId, sent.salt]).toEqual([4, scopeId, asked.commitment.salt]);
  await home.locator('#home-passkey-remove-close').click();
  await expect(panel).toHaveCount(0);
  await expect(passkeyRow.locator('.home-sign-in-fact')).toHaveText(['This wallet was made with this passkey.', 'This passkey stops working on 17 December.']);
  expect(await sectionButtons(home)).toEqual(['Show again']);
  await emailRemoveShot(home, '06-after-close', browserName);
  expect(posts).toHaveLength(1);
  expect(await home.evaluate(() => location.href)).toBe(`${AUTH_ORIGIN}/home`);
  await stub.done();
  expect(problems()).toEqual([]);
});

test('D1046: the issuer refuses the code (“Removal not started”, nothing sent); a token for another address is never sent; Cancel on the code’s screen puts the row back', async ({ page, context, browserName }, info) => {
  test.setTimeout(240_000);
  const problems = await watchAuthPages(context);
  const { home, stub, sub } = await emailHome(page, context, info, browserName, 'pkf');
  const passkeyRow = home.locator('#home-sign-ins-list > li[data-kind="other"][data-role="first"]');
  const offer = passkeyRow.getByRole('button', { name: 'Remove this passkey', exact: true });
  const panel = home.locator('#home-passkey-remove');
  const title = home.locator('#home-passkey-remove-title');
  const { posts } = await playHomeRetire(home, () => ({ status: 200, body: { result: { effectiveAtMs: DEC17 }, nearTx: 'tx_e2e', sharesRevoked: true, requestId: 'req_e2e' } }));
  stub.set({ other: 'active', retireDelayMs: WEEK_MS });
  await home.locator('#home-sign-ins-show').click();

  // The issuer's one refusal (the wallet doesn't stand as the page read it): nothing reaches the API.
  const refused = await playRetireCode(home, sub, { refuse: { status: 409, code: 'retire_refused' } });
  await offer.click();
  await home.locator('#home-passkey-remove-go').click();
  await expect(title).toHaveText('Removal not started', { timeout: 30_000 });
  await expect(panel.locator('p')).toHaveText(['The ways to sign in to this wallet may have changed since this page showed them.', 'Close this, then choose “Show again” to see them as they are now.', 'Error code (for support): retire_refused']);
  await emailRemoveShot(home, '07-not-started', browserName);
  expect(refused.starts).toHaveLength(1);
  expect(posts).toHaveLength(0);
  await home.locator('#home-passkey-remove-close').click();
  await expect(offer).toBeVisible();
  await home.unroute(`${ISSUER_URL}/v1/email/home/start`);
  await home.unroute(`${ISSUER_URL}/v1/email/verify`);

  // A token of another address (another `sub`): never sent.
  const other = await playRetireCode(home, sub, { claims: { sub: `e1.${'B'.repeat(43)}` } });
  await offer.click();
  await home.locator('#home-passkey-remove-go').click();
  await expect(home.locator('#home-passkey-remove-email-title')).toHaveText('Check your email');
  // Cancel first: the row is as it was, nothing sent.
  await home.locator('#home-passkey-remove-email-cancel').click();
  await expect(panel).toHaveCount(0);
  await expect(offer).toBeVisible();
  await offer.click();
  await home.locator('#home-passkey-remove-go').click();
  await home.fill('#home-passkey-remove-email-code', '135790');
  await home.locator('#home-passkey-remove-email-verify').click();
  await expect(title).toHaveText('Removal not started', { timeout: 30_000 });
  await expect(panel.locator('p')).toHaveText(['We couldn’t check it was you.', 'Error code (for support): home_account_mismatch']);
  await emailRemoveShot(home, '08-not-you', browserName);
  expect(other.starts).toHaveLength(2);
  expect(posts).toHaveLength(0);
  await stub.done();
  // The browser's own line for the refusal the test answered with (the 409), and nothing else.
  expect(problems().filter((p) => !p.endsWith('Failed to load resource: the server responded with a status of 409 (Conflict)'))).toEqual([]);
});
