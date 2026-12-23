// One wallet per person, end to end on the local stack, with the check turned on for the test's own app
// (src/server/one-wallet.ts): the real sign-in window, vault and SDK, the email issuer's own Worker with its tables, and
// the API's own check before a login that would open a wallet. Google one day and email the next, in either order, at the
// same moment, with the head start lost or the issuer unreachable: never a second, empty wallet.
import type { Page, TestInfo } from '@playwright/test';
import { ISSUER_URL } from '../src/stack.ts';
import { type App, type AppSpec, LOGIN_ENDPOINT, clickAction, clickClosing, clickMayClose, clickUntilTaken, closeOf, errorOf, expect, newApp, okValue, openPartner, runAction, test, waitPersisted } from './fixtures.ts';

const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const gmail = (info: TestInfo): string => `e2eow${info.project.name}${rand()}@gmail.com`;
const outside = (info: TestInfo): string => `e2e-ow-${info.project.name}-${rand()}@mail-e2e.example.com`;
/** An app of the test's own scope with the check on. */
const app = (spec: Partial<AppSpec> = {}): Promise<App> => newApp({ scopeId: `ow${rand()}`, loginMethods: 'google,email', oneWallet: 'complete', ...spec });

const codes = async (to: string): Promise<string[]> =>
  ((await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { kind: string; text: string }[]).filter((m) => m.kind === 'code').map((m) => /\b(\d{6})\b/u.exec(m.text)![1]!);

/** The address step and the code; the window then closes or shows its next screen. */
async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  await popup.fill('#email-address', to);
  const before = (await codes(to)).length;
  await clickUntilTaken(popup, '#email-send');
  await typeCode(popup, to, before);
}
async function typeCode(popup: Page, to: string, before: number): Promise<void> {
  await expect(popup.locator('#email-code')).toBeVisible();
  await expect.poll(async () => (await codes(to)).length, { timeout: 10_000 }).toBeGreaterThan(before);
  await popup.fill('#email-code', (await codes(to)).at(-1)!);
  await clickMayClose(popup, '#email-verify');
}
async function open(page: Page, name: string, method: 'google' | 'email'): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method });
  return popupP;
}
async function google(page: Page, name: string): Promise<Page> {
  const popup = await open(page, name, 'google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, '#account-0');
  return popup;
}
type Wallet = { stellar: string; evm: string };
async function wallet(page: Page, name: string): Promise<Wallet> {
  const w = await okValue<Wallet>(page, name);
  await waitPersisted(page, w.evm);
  return w;
}
async function logout(page: Page): Promise<void> {
  const name = `out-${rand()}`;
  await runAction(page, name, 'logout');
  await okValue(page, name);
}
/** What the vault sent to POST /v1/login, and what it was answered (codes only). */
function logins(page: Page): { sent: Record<string, unknown>[]; codes: (string | null)[] } {
  const log = { sent: [] as Record<string, unknown>[], codes: [] as (string | null)[] };
  page.context().on('response', async (r) => {
    if (!LOGIN_ENDPOINT.test(r.url()) || r.request().method() !== 'POST') return;
    const b = r.request().postDataJSON() as Record<string, unknown>;
    log.sent.push({ linked: b.linkJwt !== undefined, ahead: b.ahead, noGoogleHere: b.noGoogleHere });
    const answer = (await r.json().catch(() => ({}))) as { code?: string };
    log.codes.push(answer.code ?? null);
  });
  return log;
}

test('Google first, then email with the same address: the window goes on with Google, one wallet', async ({ page, google: stub }, info) => {
  const to = gmail(info);
  stub.accounts = [{ sub: newSub(), label: 'OW', email: to, emailVerified: true }];
  expect(await openPartner(page, await app())).toBe('ok');
  const log = logins(page);
  const popup = await google(page, 'google');
  await closeOf(popup);
  const first = await wallet(page, 'google');
  expect(log.codes).toEqual([null]);
  await logout(page);

  const again = await open(page, 'email', 'email');
  await emailCode(again, to);
  await expect(again.locator('h1')).toHaveText('Sign in with Google');
  await again.locator('button.primary').first().click();
  await again.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(again, '#account-0');
  expect(await okValue(page, 'email')).toEqual(first);
});

test('email first, then Google with the same address: Google joins the email wallet', async ({ page, google: stub }, info) => {
  const to = gmail(info);
  stub.accounts = [{ sub: newSub(), label: 'OW', email: to, emailVerified: true }];
  expect(await openPartner(page, await app())).toBe('ok');
  const popup = await open(page, 'email', 'email');
  await emailCode(popup, to);
  const first = await wallet(page, 'email');
  await logout(page);
  const log = logins(page);
  const again = await google(page, 'google');
  expect(await okValue(page, 'google')).toEqual(first);
  await clickClosing(again, '#banner-done');
  // Whatever was sent side by side with google-match, only a login that joins the wallet went through.
  expect(log.sent.at(-1)).toMatchObject({ linked: true });
});

test('both windows at once: the later one is asked to use the other sign-in, and ends in the same wallet', async ({ page, google: stub }, info) => {
  const to = gmail(info);
  stub.accounts = [{ sub: newSub(), label: 'OW', email: to, emailVerified: true }];
  const a = await app();
  expect(await openPartner(page, a)).toBe('ok');
  // The email sign-in stops right before its login is sent; meanwhile Google signs in and opens the wallet.
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  let waiting = false;
  await page.route(LOGIN_ENDPOINT, async (route) => {
    if (route.request().method() === 'POST' && !waiting) {
      waiting = true;
      await held;
    }
    await route.fallback();
  });
  const popup = await open(page, 'email', 'email');
  await emailCode(popup, to);
  await expect.poll(() => waiting).toBe(true);

  const other = await page.context().newPage();
  expect(await openPartner(other, a)).toBe('ok');
  const gp = await google(other, 'google');
  await closeOf(gp);
  const first = await okValue<Wallet>(other, 'google');

  go();
  await expect(popup.locator('h1')).toHaveText('Sign in with Google');
  await popup.click('#other-continue');
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, '#account-0');
  expect(await okValue(page, 'email')).toEqual(first);
});

test('the head start lost on the way: a new person still gets their wallet, with no screen of its own', async ({ page, google: stub }, info) => {
  stub.accounts = [{ sub: newSub(), label: 'OW', email: gmail(info), emailVerified: true }];
  let lost = 0;
  await page.context().route(`${ISSUER_URL}/v1/email/google-seen`, async (route) => {
    lost += 1;
    await route.abort();
  });
  expect(await openPartner(page, await app())).toBe('ok');
  const popup = await google(page, 'google');
  await closeOf(popup);
  expect((await okValue<Wallet>(page, 'google')).evm).toMatch(/^0x/u);
  expect(lost).toBe(1);
});

test('the issuer unreachable for the pages: no wallet is opened for a new person', async ({ page, google: stub }, info) => {
  stub.accounts = [{ sub: newSub(), label: 'OW', email: gmail(info), emailVerified: true }];
  await page.context().route(`${ISSUER_URL}/v1/email/google-*`, (route) => route.abort());
  expect(await openPartner(page, await app())).toBe('ok');
  const log = logins(page);
  await google(page, 'google');
  expect((await errorOf(page, 'google')).code).not.toBeNull();
  expect(log.codes).not.toContain(null);
  // Nothing about the reason reaches the partner's page.
  expect(JSON.stringify(await errorOf(page, 'google'))).not.toMatch(/other_sign_in|google_address|google_wallet|wallet_check/u);
});

test('an app without Google, on a scope older than the check: the question; "No" opens the wallet, "Yes" shows the way to Passport Home', async ({ page }, info) => {
  expect(await openPartner(page, await app({ loginMethods: 'email', noGoogleOnScope: true, oneWallet: 'older' }))).toBe('ok');
  const log = logins(page);
  const popup = await open(page, 'no', 'email');
  await emailCode(popup, outside(info));
  await expect(popup.locator('h1')).toHaveText('Used Google here before?');
  await expect(popup.locator('#google-yes')).toBeFocused();
  await clickMayClose(popup, '#google-no');
  expect((await wallet(page, 'no')).evm).toMatch(/^0x/u);
  expect(log.sent.map((b) => b.noGoogleHere)).toEqual([undefined, true]);
  await logout(page);

  const again = await open(page, 'yes', 'email');
  await emailCode(again, outside(info));
  await again.click('#google-yes');
  await expect(again.locator('h1')).toHaveText('This email already has a wallet.');
  await expect(again.locator('#go-home')).toHaveText('Passport Home');
});

test('an app without email, beside one with it: Google is linked to the email wallet, and email sign-in is never offered', async ({ page, google: stub }, info) => {
  const to = gmail(info);
  stub.accounts = [{ sub: newSub(), label: 'OW', email: to, emailVerified: true }];
  const scopeId = `ow${rand()}`;
  expect(await openPartner(page, await app({ scopeId }))).toBe('ok');
  const popup = await open(page, 'email', 'email');
  await emailCode(popup, to);
  const first = await wallet(page, 'email');

  const other = await page.context().newPage();
  expect(await openPartner(other, await app({ scopeId, loginMethods: 'google' }))).toBe('ok');
  const popupP = other.waitForEvent('popup');
  await clickAction(other, 'google', 'login');
  const gp = await popupP;
  await gp.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(gp, '#account-0');
  await expect(gp.locator('h1')).toHaveText('This email already has a wallet');
  await expect(gp.locator('#one-wallet-text')).toHaveText('Link Google to open it.');
  await expect(gp.locator('#link-continue')).toBeFocused();
  await expect(gp.getByText(/with email/iu)).toHaveCount(0);
  await clickMayClose(gp, '#link-continue');
  expect(await okValue(other, 'google')).toEqual(first);
});

test('the check off, as today: no question, nothing new in the login, the match asked before it', async ({ page, google: stub, requests }, info) => {
  const to = gmail(info);
  stub.accounts = [{ sub: newSub(), label: 'OW', email: to, emailVerified: true }];
  expect(await openPartner(page, await newApp({ scopeId: `ow${rand()}`, loginMethods: 'google,email' }))).toBe('ok');
  const log = logins(page);
  const popup = await google(page, 'google');
  await closeOf(popup);
  await okValue(page, 'google');
  expect(log.sent).toEqual([{ linked: false, ahead: undefined, noGoogleHere: undefined }]);
  expect(requests.count(`${ISSUER_URL}/v1/email/google-match`)).toBe(1);
});
