// Sign-in first, email permission second (D1057), end to end on the local stack, with the switch on. The switch is a
// code constant, on as it ships, so every spec's pages run this order on a browser's second Google sign-in; here each
// test's browser context still routes the e2e auth origin to the sign-in-first env's pages (src/browser-routes.ts
// routeSigninFirst; src/stack.ts SIGNIN_FIRST_ENV is E2E_ENV's pages with SIGNIN_FIRST_FOR_RETURNING on whatever the
// source says), so these tests keep the switch on if it is ever turned off again. The vault is E2E_ENV's.
//
// A new browser signs in as today (token_first: the email permission on Google's one screen, then the silent ID
// request) and is marked (the auth origin's localStorage: a version and a time, nothing else). On a marked browser a
// Google sign-in asks for the openid-only ID token first (`login`, the chooser) and the email permission second,
// silently (`access`, `login_hint`, `prompt=none`): the second_request order. When Google needs the user for the email
// permission (the stub's `silentAccessError`), the window shows nothing extra: a user with a wallet is signed in and the
// window closes by itself; only an identity with no wallet sees the vault's "Your Google email address is needed"
// (D264). The marker is then cleared, so the next sign-in is today's order again.
import type { Page, TestInfo } from '@playwright/test';
import { TOKEN_CLAIM_ALLOW_LIST } from '@hana-id/core';
import { routeSigninFirst } from '../src/browser-routes.ts';
import { GOOGLE_AUTH_URL, type GoogleStub, type StubAccount } from '../src/google-stub.ts';
import { AUTH_ORIGIN, ISSUER_URL } from '../src/stack.ts';
import { LOGIN_ENDPOINT, type RequestLog, chainView, clickAction, clickClosing, clickMayClose, closeOf, directoryView, errorOf, expect, newApp, okValue, openPartner, runAction, settled, status, test, waitPersisted } from './fixtures.ts';

const MATCH = `${ISSUER_URL}/v1/email/google-match`;
const RECORD = `${ISSUER_URL}/v1/email/google-record`;
/** The claims Google sends for `scope=openid` (the spike's set). */
const OPENID_CLAIMS = ['aud', 'azp', 'exp', 'iat', 'iss', 'jti', 'nbf', 'nonce', 'sub'];
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
/** A fresh Google `sub` (21 digits, as Google's). */
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const gmail = (info: TestInfo, tag: string): string => `e2esf${tag}${info.project.name}${rand()}@gmail.com`;
const account = (info: TestInfo, tag: string, over: Partial<StubAccount> = {}): StubAccount => ({ sub: newSub(), label: tag, email: gmail(info, tag), emailVerified: true, ...over });

type Wallet = { stellar: string; evm: string };

/** The sign-in-first pages in this test's context, an app (with email login unless `emailApp` is false), its page open. */
async function onSigninFirst(page: Page, o: { emailApp?: boolean } = {}): Promise<void> {
  await routeSigninFirst(page.context());
  await openPartner(page, await newApp(o.emailApp === false ? {} : { loginMethods: 'google,email' }));
}

/** The partner's login button, the chooser's Google (an app with email), Google's chooser: the popup there. */
async function toGoogle(page: Page, name: string, o: { emailApp?: boolean } = {}): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  if (o.emailApp !== false) await popup.click('#continue-google');
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  return popup;
}

/** A Google sign-in with the stub's account `index`; the popup, open or closed. */
async function googleStart(page: Page, name: string, o: { emailApp?: boolean; index?: number } = {}): Promise<Page> {
  const popup = await toGoogle(page, name, o);
  await clickMayClose(popup, `#account-${o.index ?? 0}`);
  return popup;
}

async function logout(page: Page, name: string): Promise<void> {
  await runAction(page, name, 'logout');
  await okValue(page, name);
}

/** A first sign-in in this (new) browser, as today: token_first. It marks the browser; then signed out. */
async function firstSignin(page: Page, google: GoogleStub, o: { emailApp?: boolean; index?: number } = {}): Promise<Wallet> {
  const before = google.requests.length;
  const popup = await googleStart(page, 'first', o);
  await closeOf(popup);
  const wallet = await okValue<Wallet>(page, 'first');
  expect(google.kinds.slice(before)).toEqual(['token_first', 'id']);
  expect(await marker(page)).toEqual({ v: 1, at: expect.any(Number) });
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out-first');
  return wallet;
}

/** The auth origin's marker entries in this browser context: `[key, value]`. */
async function markers(page: Page): Promise<[string, string][]> {
  const state = await page.context().storageState();
  const auth = state.origins.find((o) => o.origin === AUTH_ORIGIN);
  return (auth?.localStorage ?? []).filter((e) => e.name.startsWith('hana.signin-first.')).map((e) => [e.name, e.value]);
}
/** The one marker's value (every app here uses the shared Google client), or null. */
async function marker(page: Page): Promise<unknown> {
  const all = await markers(page);
  expect(all.length).toBeLessThanOrEqual(1);
  return all[0] ? JSON.parse(all[0][1]) : null;
}

/** The swapped order's two requests since `from`: the chooser's openid ID request, then the silent email-scope one. */
function expectSigninFirst(google: GoogleStub, from: number, sub: string): void {
  expect(google.kinds.slice(from)).toEqual(['login', 'access']);
  const [login, access] = google.requests.slice(from).map((r) => (r.ok ? r.request : null));
  expect(login).toMatchObject({ kind: 'login', scope: 'openid' });
  expect(login?.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(access).toMatchObject({ kind: 'access', scope: 'email', loginHint: sub, silent: true, nonce: '' });
  for (const t of google.issued.filter((x) => x.sub === sub)) expect([...t.claims].sort()).toEqual(OPENID_CLAIMS);
}

async function expectOpenidOnlyOnChain(sub: string): Promise<void> {
  const view = await chainView(sub);
  expect(view.relayed.length).toBeGreaterThan(0);
  for (const tx of view.relayed)
    for (const t of tx.tokens.filter((x) => x.provider === 'google')) expect(t.claims.filter((c) => !TOKEN_CLAIM_ALLOW_LIST.includes(c)), tx.method).toEqual([]);
}

const loginCount = (requests: RequestLog): number => requests.count(LOGIN_ENDPOINT);

test('a new browser signs in as today and is marked; the next sign-in there is ID token first, email permission second (silent, no tokeninfo); the same wallet', async ({ page, google, requests }, info) => {
  const a = account(info, 'back');
  google.accounts = [a];
  await onSigninFirst(page);
  expect(await markers(page)).toEqual([]);
  const wallet = await firstSignin(page, google);
  // The marker holds a version and a time: no sub, no address.
  const raw = JSON.stringify(await markers(page));
  for (const secret of [a.sub, a.email]) expect(raw).not.toContain(secret);
  const tokeninfo = google.tokeninfoCalls.length;

  const before = google.requests.length;
  const popup = await googleStart(page, 'again');
  await closeOf(popup);
  expect(await okValue<Wallet>(page, 'again')).toEqual(wallet);
  expect(await status(page)).toBe('logged_in');
  expectSigninFirst(google, before, a.sub);
  expect(google.tokeninfoCalls.length).toBe(tokeninfo);
  // The email check ran (in the background or awaited) with slot 1's access token; the chain saw openid only.
  await expect.poll(() => requests.count(MATCH)).toBe(2);
  expect(loginCount(requests)).toBe(2);
  await expectOpenidOnlyOnChain(a.sub);
  expect(await marker(page)).toEqual({ v: 1, at: expect.any(Number) });
});

test('a returning user whose email permission Google won’t give silently: no screen, signed in, the window closes by itself; the browser is back on today’s order', async ({ page, google, requests }, info) => {
  const a = account(info, 'nogrant');
  google.accounts = [a];
  await onSigninFirst(page);
  const wallet = await firstSignin(page, google);
  const matches = requests.count(MATCH);

  google.accounts = [{ ...a, silentAccessError: 'consent_required' }];
  const before = google.requests.length;
  const popup = await googleStart(page, 'again');
  // No click after Google's chooser: nothing is asked, and the window doesn't stay open (D1057 answer 3).
  await closeOf(popup);
  expect(await okValue<Wallet>(page, 'again')).toEqual(wallet);
  expect(await status(page)).toBe('logged_in');
  expectSigninFirst(google, before, a.sub);
  // Slot 1 said "not given": no access token for the email check.
  expect(requests.count(MATCH)).toBe(matches);
  expect(await marker(page)).toEqual({ v: 1, nb: expect.any(Number) });
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out-again');

  // The next sign-in: today's order (Google's one screen asks for the email), the same wallet.
  const third = google.requests.length;
  const last = await googleStart(page, 'third');
  await closeOf(last);
  expect(await okValue<Wallet>(page, 'third')).toEqual(wallet);
  expect(google.kinds.slice(third)).toEqual(['token_first', 'id']);
});

test.describe('a marked browser, another Google account with no wallet and no email permission (a shared computer)', () => {
  test('the vault’s “Your Google email address is needed” (D264); “Try Google again” asks Google’s email screen and the sign-in finishes', async ({ page, google, requests }, info) => {
    const a = account(info, 'owner');
    const b = account(info, 'guest', { silentAccessError: 'consent_required' });
    google.accounts = [a, b];
    await onSigninFirst(page);
    await firstSignin(page, google);

    const before = google.requests.length;
    const popup = await googleStart(page, 'guest', { index: 1 });
    await expect(popup.locator('h1')).toHaveText('Your Google email address is needed');
    await expect(popup.locator('#consent-google')).toHaveText('Try Google again');
    // Never Hana's explainer first.
    await expect(popup.locator('body')).not.toContainText('One more step with Google');
    await clickClosing(popup, '#consent-google');
    expect((await okValue<Wallet>(page, 'guest')).evm).toMatch(/^0x/u);
    expect(google.kinds.slice(before)).toEqual(['login', 'access', 'access']);
    const asked = google.requests[before + 2];
    expect(asked?.ok ? asked.request : null).toMatchObject({ kind: 'access', scope: 'email', loginHint: b.sub, silent: false });
    await expect.poll(() => requests.count(MATCH)).toBe(2);
    await expectOpenidOnlyOnChain(b.sub);
  });

  test('Cancel on that screen: login_cancelled (email_consent_declined), nothing on chain for that account', async ({ page, google, requests }, info) => {
    const a = account(info, 'owner2');
    const b = account(info, 'guest2', { silentAccessError: 'consent_required' });
    google.accounts = [a, b];
    await onSigninFirst(page);
    await firstSignin(page, google);
    const logins = loginCount(requests);

    const popup = await googleStart(page, 'guest', { index: 1 });
    await expect(popup.locator('h1')).toHaveText('Your Google email address is needed');
    await clickClosing(popup, '#email-cancel');
    expect(await errorOf(page, 'guest')).toEqual({ code: 'login_cancelled', reason: 'email_consent_declined' });
    expect(await status(page)).toBe('logged_out');
    expect(loginCount(requests)).toBe(logins);
    expect(await chainView(b.sub)).toEqual({ relayed: [], sessions: 0 });
  });
});

test('a lasting Google error on the silent email request (server_error): an identity with no wallet can’t be checked this once (email_match_unavailable); the browser is back on today’s order for a day, so the next try signs in', async ({ page, google }, info) => {
  const a = account(info, 'owner3');
  const b = account(info, 'guest3', { silentAccessError: 'server_error' });
  google.accounts = [a, b];
  await onSigninFirst(page);
  await firstSignin(page, google);

  const before = google.requests.length;
  const popup = await googleStart(page, 'guest', { index: 1 });
  expect(await errorOf(page, 'guest')).toEqual({ code: 'api_unavailable', reason: 'email_match_unavailable' });
  expect(google.kinds.slice(before)).toEqual(['login', 'access']);
  // A one-day "not before", not 30 days.
  const m = (await marker(page)) as { v: number; nb: number };
  expect(m).toEqual({ v: 1, nb: expect.any(Number) });
  expect(m.nb - Date.now()).toBeGreaterThan(23 * 60 * 60_000);
  expect(m.nb - Date.now()).toBeLessThanOrEqual(24 * 60 * 60_000);
  // The window is closed only once it shows its last screen. It is still moving there (from the callback to the page
  // that shows the stop) when the partner page already has its error: a close sent to Chromium in the instant that
  // page takes over is lost, and `close()` then never returns.
  await expect(popup.locator('h1')).toHaveText('Sign-in stopped');
  await expect(popup.locator('p.code')).toHaveText('Error code (for support): api_unavailable');
  await popup.close();

  // The next try: today's order (Google's one screen asks for the email), and a wallet opens.
  const again = google.requests.length;
  const next = await googleStart(page, 'guest-again', { index: 1 });
  await closeOf(next);
  expect((await okValue<Wallet>(page, 'guest-again')).evm).toMatch(/^0x/u);
  expect(google.kinds.slice(again)).toEqual(['token_first', 'id']);
  await expectOpenidOnlyOnChain(b.sub);
});

test('a token with the email in it, in the swapped order: refused before anything is relayed (token_has_pii); no email request, nothing on chain; the marker cleared, so the next sign-in is today’s order', async ({ page, google, requests }, info) => {
  const a = account(info, 'clean');
  const leaky = account(info, 'leaky', { emailInIdToken: true });
  google.accounts = [a, leaky];
  await onSigninFirst(page);
  await firstSignin(page, google);
  const logins = loginCount(requests);

  const before = google.requests.length;
  const popup = await toGoogle(page, 'leaky');
  await popup.click('#account-1');
  await expect(popup.locator('body')).toContainText('Error code (for support): token_has_pii');
  expect(await settled(page, 'leaky')).toMatchObject({ state: 'error', code: 'token_has_pii', data: { claim: 'email' } });
  expect(google.kinds.slice(before)).toEqual(['login']);
  expect(loginCount(requests)).toBe(logins);
  expect(await chainView(leaky.sub)).toEqual({ relayed: [], sessions: 0 });
  expect(await marker(page)).toEqual({ v: 1, nb: expect.any(Number) });
});

test('a cancel on Google’s chooser in the swapped order goes back to Hana’s choices (D341); Google again is today’s order and signs in', async ({ page, google }, info) => {
  const a = account(info, 'cancel');
  google.accounts = [a];
  await onSigninFirst(page);
  const wallet = await firstSignin(page, google);

  const before = google.requests.length;
  const popup = await toGoogle(page, 'again');
  await popup.click('#deny');
  await popup.waitForURL(/\/login\/email#/u);
  await expect(popup.locator('#google-cancelled')).toHaveText('Google sign-in was cancelled.');
  await popup.click('#continue-google');
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  await clickClosing(popup, '#account-0');
  expect(await okValue<Wallet>(page, 'again')).toEqual(wallet);
  expect(google.kinds.slice(before)).toEqual(['login', 'token_first', 'id']);
});

test('an app without email login: the swapped order too; the access token goes to the directory (google-record) after the sign-in', async ({ page, google, requests }, info) => {
  const a = account(info, 'record');
  google.accounts = [a];
  await onSigninFirst(page, { emailApp: false });
  const wallet = await firstSignin(page, google, { emailApp: false });
  await expect.poll(() => requests.count(RECORD)).toBe(1);

  const before = google.requests.length;
  const popup = await googleStart(page, 'again', { emailApp: false });
  await closeOf(popup);
  expect(await okValue<Wallet>(page, 'again')).toEqual(wallet);
  expectSigninFirst(google, before, a.sub);
  await expect.poll(() => requests.count(RECORD)).toBe(2);
  expect(requests.count(MATCH)).toBe(0);
  expect((await directoryView(a.sub)).identities).toEqual([{ provider: 'google', sub: a.sub, email: a.email, email_verified: 1, hosted: 1 }]);
});

test('diagnostics: a pk_test_ app’s timings for a swapped sign-in have the callback’s stages and no token_first first leg (firstLoad, firstPrep)', async ({ page, google }, info) => {
  const a = account(info, 'marks');
  google.accounts = [a];
  await onSigninFirst(page);
  await firstSignin(page, google);
  const first = await page.evaluate(() => (window as any).e2e.hana.lastLogin?.timings as Record<string, number> | undefined);
  expect(first).toHaveProperty('firstPrep');

  const popup = await googleStart(page, 'again');
  await closeOf(popup);
  await okValue(page, 'again');
  const timings = await page.evaluate(() => (window as any).e2e.hana.lastLogin?.timings as Record<string, number>);
  for (const [k, ms] of Object.entries(timings)) expect(Number.isFinite(ms) && ms >= 0, k).toBe(true);
  for (const k of ['google', 'callbackFetch', 'callbackBoot', 'callbackPrep', 'verify', 'chain']) expect(timings, k).toHaveProperty(k);
  for (const k of ['firstLoad', 'firstPrep']) expect(timings, k).not.toHaveProperty(k);
  const text = JSON.stringify(timings);
  for (const secret of [a.sub, a.email]) expect(text).not.toContain(secret);
});
