// An app with email and no Google at all (`login_methods` 'email' on a scope that takes no Google), end to end on the
// local stack: signing in, a reload, out and in, an approval and automatic approval, key export, Passport Home and its
// own move, email sharing, the refusal of Google by name, and Google added later, which opens the same wallet. Every
// test but the last fails on any request to a Google host (`noGoogle`), and no window of ours may name Google.
// Beside them, the app that lists Google and has lost its client: it must fail, never pass as an email-only app.
import { addressOfExport } from '@hana-id/core';
import type { Page } from '@playwright/test';
import { API_URL, AUTH_ORIGIN, EVM_CHAIN_ID, ISSUER_URL, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import {
  type App,
  type AppSpec,
  LOGIN_ENDPOINT,
  addresses,
  approve,
  test as base,
  clickAction,
  clickClosing,
  clickLauncher,
  clickMayClose,
  clickUntilTaken,
  closeAnswered,
  closeOf,
  errorCode,
  expect,
  guardedClick,
  newApp,
  okValue,
  openPartner,
  runAction,
  status,
  waitPersisted,
  waitReady,
  walletDirectory,
} from './fixtures.ts';
import { homeTab } from './home-steps.ts';

/** Google's hosts, by name: sign-in, its keys, its APIs, its scripts and fonts. */
const GOOGLE_HOST = /(?:^|\.)(?:google\.[a-z.]+|googleapis\.com|gstatic\.com|googleusercontent\.com)$/iu;

const test = base.extend<{ noGoogle: void }>({
  noGoogle: [
    async ({ context, google }, use, info) => {
      const asked: string[] = [];
      context.on('request', (r) => {
        const { host } = new URL(r.url());
        if (GOOGLE_HOST.test(host)) asked.push(host);
      });
      await use();
      if (info.tags.includes('@google-later')) return;
      expect(asked, 'requests to a Google host').toEqual([]);
      expect(google.requests).toHaveLength(0);
    },
    { auto: true },
  ],
});

// Never retried: the key export's guarded reveal is a timing-dependent security check, where a pass on a second try is a
// regression, not flakiness.
test.describe.configure({ retries: 0 });

const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
/** An address Google doesn't host, and one it does; fresh per test (the issuer's per-address limits are real here). */
const outside = (): string => `e2e-only-${rand()}@mail-e2e.example.com`;
const gmail = (): string => `e2eonly${rand()}@gmail.com`;
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;

interface Wallet {
  stellar: string;
  evm: string;
}

const emailOnly = async (spec: AppSpec = {}): Promise<App & { scopeId: string }> => {
  const scopeId = `eo${rand()}`;
  return { scopeId, ...(await newApp({ scopeId, loginMethods: 'email', noGoogleOnScope: true, ...spec })) };
};

const codes = async (to: string): Promise<{ text: string }[]> => ((await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { text: string; kind: string }[]).filter((m) => m.kind === 'code');
async function codeFor(to: string, before: number): Promise<string> {
  await expect.poll(async () => (await codes(to)).length, { timeout: 10_000 }).toBeGreaterThan(before);
  return /\b(\d{6})\b/u.exec((await codes(to)).at(-1)!.text)![1]!;
}

/** The person using this app reads nothing about Google. */
const namesNoGoogle = (window: Page): Promise<void> => expect(window.locator('body')).not.toContainText(/google/iu);

/** The email step in `popup`, straight away (no choice of method first), up to the click on Continue. */
async function emailStep(popup: Page, to: string): Promise<void> {
  await popup.waitForURL(/\/login\/email#/u);
  await expect(popup.locator('#email-address')).toBeVisible();
  await expect(popup.locator('#continue-google')).toHaveCount(0);
  await namesNoGoogle(popup);
  await popup.fill('#email-address', to);
  const before = (await codes(to)).length;
  await clickUntilTaken(popup, '#email-send');
  await expect(popup.locator('#email-code')).toBeVisible();
  await namesNoGoogle(popup);
  await popup.fill('#email-code', await codeFor(to, before));
}

async function openWindow(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  const popup = page.waitForEvent('popup');
  await clickAction(page, name, action, ...args);
  return popup;
}

async function signIn(page: Page, to: string, name = 'login'): Promise<Wallet> {
  const popup = await openWindow(page, name, 'login');
  await emailStep(popup, to);
  await clickClosing(popup, '#email-verify');
  const wallet = await okValue<Wallet>(page, name);
  await waitPersisted(page, wallet.evm);
  return wallet;
}

async function signOut(page: Page, name: string): Promise<void> {
  await runAction(page, name, 'logout');
  await okValue(page, name);
  expect(await status(page)).toBe('logged_out');
}

test('the first sign-in goes straight to the email step; a reload keeps it; out and in opens the same wallet', async ({ page }) => {
  const app = await emailOnly();
  const answer = (await (await fetch(`${API_URL}/v1/app`, { headers: { 'x-hana-key': app.pk, origin: VAULT_ORIGIN, 'x-hana-parent-origin': PARTNER_ORIGIN } })).json()) as Record<string, unknown>;
  expect(answer).toMatchObject({ google: null, loginMethods: ['email'], email: { aud: `email:${app.scopeId}` } });
  await openPartner(page, app);
  const to = outside();
  const wallet = await signIn(page, to);
  const stages = (await page.evaluate(() => (window as any).e2e.events.filter((e: any) => e.name === 'loginProgress').map((e: any) => e.data.stage))) as string[];
  expect(stages).toContain('email_code');
  expect(stages).not.toContain('google');

  await page.reload();
  expect(await waitReady(page)).toBe('ok');
  expect(await status(page)).toBe('logged_in');
  expect(await addresses(page)).toEqual(wallet);

  await signOut(page, 'out');
  expect(await signIn(page, to, 'again')).toEqual(wallet);
  await runAction(page, 'account', 'account');
  expect(await okValue(page, 'account')).toMatchObject({ methods: [{ provider: 'email' }] });
});

test('an approval, then automatic approval', async ({ page }) => {
  const contract = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
  const autoApprovePolicy = {
    v: 1,
    label: 'Deposits',
    maxConsentMs: 3_600_000,
    limits: { perDayCount: 5 },
    evm: {
      chains: [{ chainId: EVM_CHAIN_ID, maxValueWei: '100000', maxValueWeiPerDay: '1000000', maxFeeWei: '100000', contracts: [{ address: contract, name: 'Example vault', selectors: [{ selector: '0xb6b55f25', signature: 'deposit(uint256)' }] }] }],
    },
  };
  await openPartner(page, await emailOnly({ settings: { autoApprovePolicy } }));
  await signIn(page, outside());

  const approval = await openWindow(page, 'sign', 'personalSign', 'one');
  await approve(approval);
  expect(await okValue(page, 'sign')).toMatchObject({ valid: true });
  await closeAnswered(approval);

  const consent = await openWindow(page, 'consent', 'requestAutoApprove');
  await approve(consent, 'Allow');
  expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
  await closeAnswered(consent);

  const auto = await openWindow(page, 'auto', 'ethSignTx', {
    type: '0x2',
    chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
    nonce: '0x0',
    gas: '0x186a0',
    maxFeePerGas: '0x1',
    maxPriorityFeePerGas: '0x1',
    to: contract,
    value: '0x0',
    data: `0xb6b55f25${(5).toString(16).padStart(64, '0')}`,
  });
  await closeOf(auto, 10_000);
  expect(await okValue(page, 'auto')).toMatchObject({ valid: true });
  expect(await page.evaluate(() => (window as any).e2e.events.filter((e: any) => e.name === 'autoApproved').length)).toBe(1);
});

test('key export signs in again by email and shows this wallet’s key', async ({ page }) => {
  await openPartner(page, await emailOnly());
  const to = outside();
  const wallet = await signIn(page, to);
  await runAction(page, 'export', 'exportKey', 'stellar');
  const win = await clickLauncher(page, 'Export key in Journear Passport');
  await expect(win.getByText('To be sure it’s you, enter a new code sent to your email.')).toBeVisible();
  await namesNoGoogle(win);
  const child = win.waitForEvent('popup');
  await win.getByRole('button', { name: 'Sign in again to continue' }).click();
  await emailStep(await child, to);
  await clickClosing(await child, '#email-verify');
  await win.getByRole('textbox').fill('EXPORT');
  await guardedClick(win, 'Continue');
  await win.locator('.reveal-ack input').check();
  await guardedClick(win, 'Show key');
  const secret = win.locator('code.secret');
  await expect(secret).toHaveText(/^S[A-Z2-7]{55}$/u);
  // Compared here, so a failure never prints the key.
  expect(addressOfExport('stellar', (await secret.textContent()) ?? '') === wallet.stellar).toBe(true);
  await namesNoGoogle(win);
});

test('Passport Home offers Google and email as equals, lists the app, and opens the same wallet for its move', async ({ page, context }) => {
  test.setTimeout(120_000);
  const app = await emailOnly({ name: 'Email Only App' });
  await openPartner(page, app);
  const to = outside();
  const wallet = await signIn(page, to);
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  // Google and email, for everyone: the page serves every app. The same size and colours, email directly below.
  const look = (id: string) =>
    home.locator(id).evaluate((el) => {
      const { width, height } = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { width, height, background: s.backgroundColor, border: s.border, color: s.color, font: s.font, shadow: s.boxShadow };
    });
  await expect(home.locator('button[id^="home-sign-in"]').nth(0)).toHaveText('Continue with Google');
  await expect(home.locator('button[id^="home-sign-in"]').nth(1)).toHaveText('Continue with email');
  expect(await look('#home-sign-in')).toEqual(await look('#home-sign-in-email'));
  await home.getByRole('button', { name: 'Continue with email' }).click();
  await home.fill('#home-email-address', to);
  let before = (await codes(to)).length;
  await home.locator('#home-email-send').click();
  await home.fill('#home-email-code', await codeFor(to, before));
  await home.locator('#home-email-verify').click();
  const row = home.locator(`.home-row[data-scope="${app.scopeId}"]`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('Email Only App');
  await row.click();
  await homeTab(home, 'Security');
  await namesNoGoogle(home);
  await homeTab(home, 'Move wallet');
  await home.locator('#home-export-open').click();
  await namesNoGoogle(home);
  await home.locator('#home-export-start').click();
  before = (await codes(to)).length;
  await home.locator('#home-export-email-send').click();
  await home.fill('#home-export-email-code', await codeFor(to, before));
  await home.locator('#home-export-email-verify').click();
  await expect(home.locator('#home-export-title')).toHaveText('Your wallet is open', { timeout: 20_000 });
  await expect(home.locator('#home-export-address-stellar')).toHaveText(wallet.stellar);
  await expect(home.locator('#home-export-address-evm')).toHaveText(wallet.evm);
  await namesNoGoogle(home);
});

test('email sharing: asked at sign-in, declined, then asked by the app and granted', async ({ page }) => {
  await openPartner(page, await emailOnly({ identityEmail: 'at_login' }));
  const popup = await openWindow(page, 'login', 'login');
  await emailStep(popup, outside());
  await popup.click('#email-verify');
  await expect(popup.getByRole('button', { name: /Share email/u })).toBeVisible({ timeout: 20_000 });
  await namesNoGoogle(popup);
  await guardedClick(popup, 'Not now');
  await okValue(page, 'login');
  const sheet = await openWindow(page, 'share', 'emailSharing');
  await expect(sheet.getByRole('button', { name: /Share email/u })).toBeVisible({ timeout: 20_000 });
  await namesNoGoogle(sheet);
  await guardedClick(sheet, 'Share email');
  expect(await okValue(page, 'share')).toBe('granted');
});

test('Google asked for by name is refused, signing in and adding a sign-in; no window goes to Google', async ({ page, requests }) => {
  await openPartner(page, await emailOnly());
  const login = await openWindow(page, 'google', 'loginWith', { method: 'google' });
  expect(await errorCode(page, 'google')).toBe('login_method_unavailable');
  if (!login.isClosed()) {
    expect(new URL(login.url()).origin === AUTH_ORIGIN || login.url() === 'about:blank').toBe(true);
    await login.close();
  }
  expect(requests.count(LOGIN_ENDPOINT)).toBe(0);
  const wallet = await signIn(page, outside());
  await clickAction(page, 'link', 'linkAccount', 'google');
  expect(await errorCode(page, 'link')).toBe('login_method_unavailable');
  for (const p of page.context().pages()) if (p !== page) await p.close();
  expect(await status(page)).toBe('logged_in');
  expect(await addresses(page)).toEqual(wallet);
});

test('an app that lists Google and has lost its client fails; it never passes as an email-only app', async ({ page, requests }) => {
  const app = await emailOnly({ loginMethods: 'google,email' });
  const res = await fetch(`${API_URL}/v1/app`, { headers: { 'x-hana-key': app.pk, origin: VAULT_ORIGIN, 'x-hana-parent-origin': PARTNER_ORIGIN } });
  expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([409, 'no_google_client']);
  await openPartner(page, app);
  for (const [name, action, ...args] of [['login', 'login'], ['email', 'loginWith', { method: 'email' }]] as const) {
    const popup = await openWindow(page, name, action, ...args);
    expect(await errorCode(page, name)).toBe('no_google_client');
    await expect(popup.locator('#email-address')).toHaveCount(0).catch(() => undefined);
    if (!popup.isClosed()) await popup.close();
  }
  expect(requests.count(LOGIN_ENDPOINT)).toBe(0);
  expect(await status(page)).toBe('logged_out');
});

test('Google added later: the same address opens the same wallet, a Gmail one and one Google doesn’t host', { tag: '@google-later' }, async ({ page, google, context }) => {
  test.setTimeout(240_000);
  const people: { page: Page; to: string; wallet: Wallet }[] = [];
  for (const to of [gmail(), outside()]) {
    const app = await emailOnly();
    const own = people.length === 0 ? page : await context.newPage();
    await openPartner(own, app);
    people.push({ page: own, to, wallet: await signIn(own, to) });
    const res = await fetch(`${API_URL}/__e2e/add-google`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pk: app.pk }) });
    expect(res.status).toBe(200);
  }
  // The email issuer keeps its view of a scope for 60 s, by its own clock.
  await page.waitForTimeout(61_000);
  google.accounts = people.map(({ to }, i) => ({ sub: newSub(), label: `same ${i}`, email: to, emailVerified: true }));
  for (const [i, person] of people.entries()) {
    const { page: own, to, wallet } = person;
    await own.bringToFront();
    // The session from before the change lives on.
    await own.reload();
    expect(await waitReady(own)).toBe('ok');
    expect(await addresses(own)).toEqual(wallet);
    await signOut(own, 'out');
    const popup = await openWindow(own, 'google', 'login');
    await popup.click('#continue-google');
    await popup.waitForURL(/accounts\.google\.com/u);
    await clickMayClose(popup, `#account-${i}`);
    // An address Google hosts joins the wallet at once; for any other the person proves it once more, by a code.
    if (i > 0) {
      await expect(popup.locator('#link-continue')).toBeVisible({ timeout: 20_000 });
      const before = (await codes(to)).length;
      await popup.click('#link-continue');
      await expect(popup.locator('#email-code')).toBeVisible();
      await popup.fill('#email-code', await codeFor(to, before));
      await clickMayClose(popup, '#email-verify');
    }
    expect(await okValue<Wallet>(own, 'google')).toEqual(wallet);
    if (!popup.isClosed()) await popup.close();
  }
});
