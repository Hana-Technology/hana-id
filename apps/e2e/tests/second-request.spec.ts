// The fallback Google flow, second_request (D254, D264), end to end on the local stack. The flow in force is
// token_first (D270: the email scope on Google's one sign-in screen, then the silent ID request), compiled into every
// other spec's pages; here each test's browser context routes the e2e auth origin to the second_request env's pages
// (src/browser-routes.ts routeSecondRequest; src/stack.ts SECOND_REQUEST_ENV is E2E_ENV's pages with only
// GOOGLE_EMAIL_FLOW changed). So a Google sign-in of an app with email login asks Google for the openid-only ID token
// first (the chooser), relays it with `access: 'follow'`, then makes a second, silent request for the email scope
// (`response_type=token`, `scope=email`, `login_hint`, `prompt=none`), whose access token goes to follow-up slot 1 for
// google-match. When Google needs the user for it (the stub's `silentAccessError`), Hana's explainer comes first, then
// Google's screen (D264). Covered: a first sign-in to logged_in with the same wallet token_first opens for that account;
// the email permission declined (today's behaviour, asserted as it is); a returning linked account (case A); and the
// sign-in's pk_test_ timings and `hana-signin:*` marks under this flow.
import type { Browser, Page, TestInfo } from '@playwright/test';
import { TOKEN_CLAIM_ALLOW_LIST } from '@hana-id/core';
import { routeSecondRequest, routeStubs } from '../src/browser-routes.ts';
import { GOOGLE_AUTH_URL, GoogleStub, type StubAccount, stackGoogleKey } from '../src/google-stub.ts';
import { API_URL, ISSUER_URL } from '../src/stack.ts';
import { LOGIN_ENDPOINT, type RequestLog, chainView, clickAction, clickClosing, clickMayClose, clickUntilTaken, closeOf, directoryView, errorOf, expect, newApp, okValue, openPartner, runAction, status, test, vaultFrame, waitPersisted } from './fixtures.ts';

const MATCH = `${ISSUER_URL}/v1/email/google-match`;
/** The claims Google sends for `scope=openid` (the spike's set). */
const OPENID_CLAIMS = ['aud', 'azp', 'exp', 'iat', 'iss', 'jti', 'nbf', 'nonce', 'sub'];
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
/** A fresh Google `sub` (21 digits, as Google's). */
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
/** A Gmail address, unique per test and browser (no dots: the issuer mails the canonical form). */
const gmail = (info: TestInfo, tag: string): string => `e2esr${tag}${info.project.name}${rand()}@gmail.com`;

type Wallet = { stellar: string; evm: string };
type Mail = { text: string; kind: string };
const mails = async (to: string): Promise<Mail[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as Mail[];
const codeCount = async (to: string): Promise<number> => (await mails(to)).filter((m) => m.kind === 'code').length;

/** The second_request pages in this test's context, an app with email login, its partner page open. */
async function emailAppOnSecondRequest(page: Page): Promise<void> {
  await routeSecondRequest(page.context());
  await openPartner(page, await newApp({ loginMethods: 'google,email' }));
}

/** The partner's login button, the chooser's Google, Google's chooser: the popup there. */
async function toGoogle(page: Page, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  return popup;
}

/** A Google sign-in with the stub's first account; the popup, open or closed. */
async function googleStart(page: Page, name: string): Promise<Page> {
  const popup = await toGoogle(page, name);
  await clickMayClose(popup, '#account-0');
  return popup;
}

async function logout(page: Page, name: string): Promise<void> {
  await runAction(page, name, 'logout');
  await okValue(page, name);
}

/** The requests second_request makes for `sub`: the chooser's openid ID request, then the silent email-scope one. */
function expectSecondRequest(google: GoogleStub, sub: string, kinds: string[] = ['login', 'access']): void {
  expect(google.kinds).toEqual(kinds);
  const [login, access] = google.requests.map((r) => (r.ok ? r.request : null));
  expect(login).toMatchObject({ kind: 'login', scope: 'openid' });
  expect(login?.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(access).toMatchObject({ kind: 'access', scope: 'email', loginHint: sub, silent: true, nonce: '' });
  // No tokeninfo: the callback takes the account from the ID token it relayed (the issuer checks client and sub).
  expect(google.tokeninfoCalls).toEqual([]);
  // Every ID token Google issued is the spike's openid set: no email, no hd.
  for (const t of google.issued.filter((x) => x.sub === sub)) expect([...t.claims].sort()).toEqual(OPENID_CLAIMS);
}

/** Nothing on chain names the account beyond the allow-list: every token relayed for `sub` is openid-only. */
async function expectOpenidOnlyOnChain(sub: string): Promise<void> {
  const view = await chainView(sub);
  expect(view.relayed.length).toBeGreaterThan(0);
  for (const tx of view.relayed)
    for (const t of tx.tokens.filter((x) => x.provider === 'google')) expect(t.claims.filter((c) => !TOKEN_CLAIM_ALLOW_LIST.includes(c)), tx.method).toEqual([]);
}

/** The address screen: `to`, Send code, then the newest code typed in. */
async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  await popup.fill('#email-address', to);
  const before = await codeCount(to);
  await clickUntilTaken(popup, '#email-send');
  await expect(popup.locator('#email-code')).toBeVisible();
  await expect.poll(() => codeCount(to), { timeout: 10_000 }).toBeGreaterThan(before);
  const codes = (await mails(to)).filter((m) => m.kind === 'code');
  const m = /\b(\d{6})\b/u.exec(codes[codes.length - 1]!.text);
  if (!m) throw new Error('no code in the mail');
  await popup.fill('#email-code', m[1] as string);
  await clickMayClose(popup, '#email-verify');
}

/** A fresh browser context with token_first's pages (every other spec's), the same accounts at Google. */
async function tokenFirstContext(browser: Browser, accounts: readonly StubAccount[]) {
  const context = await browser.newContext();
  const google = new GoogleStub({ key: stackGoogleKey(API_URL) });
  google.accounts = accounts;
  await routeStubs(context, google);
  return { context, google, page: await context.newPage() };
}

const loginCount = (requests: RequestLog): number => requests.count(LOGIN_ENDPOINT);

test('a first Google sign-in: the openid ID token first, the email scope second and silent; logged_in, and token_first opens the same wallet for that account', async ({ page, google, requests, browser }) => {
  const sub = newSub();
  const email = `e2esr-first-${rand()}@gmail.com`;
  google.accounts = [{ sub, label: 'First', email, emailVerified: true }];
  await emailAppOnSecondRequest(page);
  const popup = await googleStart(page, 'login');
  await closeOf(popup);
  const wallet = await okValue<Wallet>(page, 'login');
  expect(wallet.evm).toMatch(/^0x/u);
  expect(await status(page)).toBe('logged_in');
  // No Hana explainer and no second Google screen: the email scope was already granted, so the silent request answered.
  expectSecondRequest(google, sub);
  // google-match had the access token (a new wallet: case C), and wrote the directory; the chain saw openid only.
  expect(requests.count(MATCH)).toBe(1);
  expect(loginCount(requests)).toBe(1);
  await expectOpenidOnlyOnChain(sub);
  await expect.poll(async () => (await directoryView(sub)).identities.length, { timeout: 10_000 }).toBe(1);
  expect((await directoryView(sub)).identities).toEqual([{ provider: 'google', sub, email, email_verified: 1, hosted: 1 }]);

  // The same Google account through the flow in force (token_first, a browser that never signed in here): the same
  // wallet, both addresses.
  const tf = await tokenFirstContext(browser, google.accounts);
  try {
    await openPartner(tf.page, await newApp({ loginMethods: 'google,email' }));
    const again = await googleStart(tf.page, 'login');
    await closeOf(again);
    expect(await okValue<Wallet>(tf.page, 'login')).toEqual(wallet);
    expect(tf.google.kinds).toEqual(['token_first', 'id']);
  } finally {
    await tf.context.close();
  }
});

test('Google needs the user for the email scope: Hana’s explainer, then Google’s screen with Continue; the sign-in finishes', async ({ page, google, requests }) => {
  const sub = newSub();
  google.accounts = [{ sub, label: 'Ask', email: `e2esr-ask-${rand()}@gmail.com`, emailVerified: true, silentAccessError: 'consent_required' }];
  await emailAppOnSecondRequest(page);
  const popup = await googleStart(page, 'login');
  await expect(popup.locator('h1')).toHaveText('One more step with Google');
  await expect(popup.locator('#email-prompt-text')).toContainText('Google will now ask to share your email address');
  await clickMayClose(popup, '#email-prompt-continue');
  await closeOf(popup);
  expect((await okValue<Wallet>(page, 'login')).evm).toMatch(/^0x/u);
  expectSecondRequest(google, sub, ['login', 'access', 'access']);
  const asked = google.requests[2]?.ok ? google.requests[2].request : null;
  expect(asked).toMatchObject({ kind: 'access', scope: 'email', loginHint: sub, silent: false });
  expect(requests.count(MATCH)).toBe(1);
  expect(loginCount(requests)).toBe(1);
});

test.describe('the email permission declined on the second request (today’s behaviour)', () => {
  test('a new Google identity, “Not now” on Hana’s explainer: “Your Google email address is needed”; Cancel ends the sign-in, nothing on chain', async ({ page, google, requests }) => {
    const sub = newSub();
    google.accounts = [{ sub, label: 'NotNow', email: `e2esr-notnow-${rand()}@gmail.com`, emailVerified: true, silentAccessError: 'consent_required' }];
    await emailAppOnSecondRequest(page);
    const popup = await googleStart(page, 'login');
    await expect(popup.locator('h1')).toHaveText('One more step with Google');
    await popup.click('#email-prompt-skip');
    // The vault's D264 screen: no new Google wallet without the email check.
    await expect(popup.locator('h1')).toHaveText('Your Google email address is needed');
    await expect(popup.locator('#consent-google')).toHaveText('Try Google again');
    await expect(popup.locator('#consent-email')).toHaveText('Sign in with email instead');
    await clickClosing(popup, '#email-cancel');
    expect(await errorOf(page, 'login')).toEqual({ code: 'login_cancelled', reason: 'email_consent_declined' });
    expect(await status(page)).toBe('logged_out');
    expect(google.kinds).toEqual(['login', 'access']);
    expect(requests.count(MATCH)).toBe(0);
    expect(loginCount(requests)).toBe(0);
    expect(await chainView(sub)).toEqual({ relayed: [], sessions: 0 });
    expect((await directoryView(sub)).identities).toEqual([]);
  });

  test('a new Google identity that cancels Google’s email screen every time: three “Try Google again” screens, then login_cancelled (email_consent_declined)', async ({ page, google, requests }) => {
    const sub = newSub();
    google.accounts = [{ sub, label: 'Deny', email: `e2esr-deny-${rand()}@gmail.com`, emailVerified: true, silentAccessError: 'consent_required', accessCancelled: true }];
    await emailAppOnSecondRequest(page);
    const popup = await googleStart(page, 'login');
    await expect(popup.locator('h1')).toHaveText('One more step with Google');
    await popup.click('#email-prompt-continue');
    for (let screen = 1; screen <= 3; screen++) {
      await expect(popup.locator('h1'), `screen ${screen}`).toHaveText('Your Google email address is needed');
      if (screen < 3) await popup.click('#consent-google');
      else await clickMayClose(popup, '#consent-google');
    }
    expect(await errorOf(page, 'login')).toEqual({ code: 'login_cancelled', reason: 'email_consent_declined' });
    expect(await status(page)).toBe('logged_out');
    // The silent request, the explainer's interactive one, then one per "Try Google again" (three).
    expect(google.kinds).toEqual(['login', 'access', 'access', 'access', 'access', 'access']);
    expect(requests.count(MATCH)).toBe(0);
    expect(loginCount(requests)).toBe(0);
    expect(await chainView(sub)).toEqual({ relayed: [], sessions: 0 });
  });

  test('a new Google identity, “Not now”, then “Sign in with email instead”: an email sign-in, the Google identity opens nothing', async ({ page, google, requests }, info) => {
    const sub = newSub();
    const to = gmail(info, 'instead');
    google.accounts = [{ sub, label: 'Instead', email: `e2esr-instead-${rand()}@gmail.com`, emailVerified: true, silentAccessError: 'consent_required' }];
    await emailAppOnSecondRequest(page);
    const popup = await googleStart(page, 'login');
    await popup.click('#email-prompt-skip');
    await expect(popup.locator('h1')).toHaveText('Your Google email address is needed');
    await popup.click('#consent-email');
    const closed = closeOf(popup);
    await emailCode(popup, to);
    await closed;
    expect((await okValue<Wallet>(page, 'login')).evm).toMatch(/^0x/u);
    expect(await status(page)).toBe('logged_in');
    expect(requests.count(MATCH)).toBe(0);
    expect(await chainView(sub)).toEqual({ relayed: [], sessions: 0 });
  });

  test('a returning Google user with a wallet: signed in while the explainer is still shown; “Not now” closes the window, and google-match is never asked', async ({ page, google, requests }) => {
    const sub = newSub();
    const account: StubAccount = { sub, label: 'Back', email: `e2esr-back-${rand()}@gmail.com`, emailVerified: true };
    google.accounts = [account];
    await emailAppOnSecondRequest(page);
    const first = await googleStart(page, 'first');
    await closeOf(first);
    const wallet = await okValue<Wallet>(page, 'first');
    await waitPersisted(page, wallet.evm);
    await logout(page, 'out');
    const matches = requests.count(MATCH);

    google.accounts = [{ ...account, silentAccessError: 'consent_required' }];
    const popup = await googleStart(page, 'again');
    await expect(popup.locator('h1')).toHaveText('One more step with Google');
    // Today: the sign-in went ahead without slot 1 (D995: its own opened wallet, both providers agree), so the app is
    // signed in while the window still shows the explainer, which stays until the user answers it.
    expect(await okValue<Wallet>(page, 'again')).toEqual(wallet);
    expect(await status(page)).toBe('logged_in');
    expect(popup.isClosed()).toBe(false);
    await expect(popup.locator('h1')).toHaveText('One more step with Google');
    await clickMayClose(popup, '#email-prompt-skip');
    await closeOf(popup);
    expect(await status(page)).toBe('logged_in');
    // Slot 1 said "not given": the background check had no access token to send.
    expect(requests.count(MATCH)).toBe(matches);
    expect(google.kinds.slice(2)).toEqual(['login', 'access']);
  });
});

test('a returning linked account: an email wallet, Google with the same Gmail joins it (case A); the next Google sign-ins open it with no screen', async ({ page, google, requests }, info) => {
  test.setTimeout(120_000);
  const to = gmail(info, 'linked');
  const sub = newSub();
  google.accounts = [{ sub, label: 'Linked', email: to, emailVerified: true }];
  await emailAppOnSecondRequest(page);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const emailPopup = await popupP;
  const closed = closeOf(emailPopup);
  await emailCode(emailPopup, to);
  await closed;
  const wallet = await okValue<Wallet>(page, 'email');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out0');

  // Google with that Gmail address: google-match (slot 1's access token, from the second request) joins it silently.
  const join = await googleStart(page, 'join');
  expect(await okValue<Wallet>(page, 'join', 30_000)).toEqual(wallet);
  await expect(join.locator('h1')).toHaveText('You can now sign in with Google too');
  await clickClosing(join, '#banner-done');
  expectSecondRequest(google, sub);
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out1');

  // Returning: twice, each the same two requests to Google, the same wallet, no screen.
  for (const name of ['second', 'third']) {
    const before = google.requests.length;
    const popup = await googleStart(page, name);
    await closeOf(popup);
    expect(await okValue<Wallet>(page, name), name).toEqual(wallet);
    expect(google.kinds.slice(before), name).toEqual(['login', 'access']);
    await waitPersisted(page, wallet.evm);
    await logout(page, `out-${name}`);
  }
  // Every sign-in's access token reached google-match (the join's, then the two returning ones).
  await expect.poll(() => requests.count(MATCH)).toBe(3);
});

test.describe('diagnostics', () => {
  /** Every `performance.mark` call of the sign-in window's pages, as `[path, name]`, in order. */
  async function recordWindowMarks(page: Page): Promise<[string, string][]> {
    const seen: [string, string][] = [];
    await page.context().exposeBinding('e2eSigninMark', (_source, path: string, name: string) => void seen.push([path, name]));
    await page.context().addInitScript(() => {
      if (window.opener === null || !('performance' in window)) return;
      const real = performance.mark.bind(performance);
      performance.mark = ((...args: Parameters<typeof performance.mark>) => {
        try {
          void (window as any).e2eSigninMark(location.pathname, String(args[0]));
        } catch {
          // The binding isn't there (a frame): the mark itself still goes through.
        }
        return real(...args);
      }) as typeof performance.mark;
    });
    return seen;
  }
  const vaultMarks = (page: Page): Promise<string[]> =>
    vaultFrame(page).evaluate(() => (performance.getEntriesByType('mark') as PerformanceMark[]).map((m) => m.name).filter((n) => n.startsWith('hana-signin:')));

  test('a pk_test_ app’s timings and marks under second_request: no first leg (firstLoad, firstPrep), slot 1 and google-match measured, the callback’s two runs marked', async ({ page, google }) => {
    const sub = newSub();
    const email = `e2esr-marks-${rand()}@gmail.com`;
    google.accounts = [{ sub, label: 'Marks', email, emailVerified: true }];
    const windowMarks = await recordWindowMarks(page);
    await emailAppOnSecondRequest(page);
    const popup = await googleStart(page, 'login');
    await closeOf(popup);
    expect((await okValue<Wallet>(page, 'login')).evm).toMatch(/^0x/u);

    const timings = await page.evaluate(() => (window as any).e2e.hana.lastLogin?.timings as Record<string, number>);
    for (const [k, ms] of Object.entries(timings)) expect(Number.isFinite(ms) && ms >= 0, k).toBe(true);
    for (const k of ['google', 'callbackFetch', 'callbackBoot', 'callbackPrep', 'relayHeld', 'accessRead', 'matchRtt', 'verify', 'chain']) expect(timings, k).toHaveProperty(k);
    // token_first's first leg (the access token's load and tokeninfo) does not exist here.
    for (const k of ['firstLoad', 'firstPrep']) expect(timings, k).not.toHaveProperty(k);
    const text = JSON.stringify(timings);
    for (const secret of [sub, email]) expect(text).not.toContain(secret);

    // The callback ran twice: the ID token relayed, then the access token sent to the email issuer (the head start) and relayed; no tokeninfo, no slot 1 side by side.
    const callback = windowMarks.filter(([path, name]) => path === '/login/callback' && name.startsWith('hana-signin:')).map(([, name]) => name);
    expect(callback).toEqual(['hana-signin:callback', 'hana-signin:relay', 'hana-signin:relayed', 'hana-signin:callback', 'hana-signin:google-seen', 'hana-signin:relay', 'hana-signin:relayed']);
    expect(windowMarks.filter(([path, name]) => path === '/login/email' && name.startsWith('hana-signin:'))).toEqual([['/login/email', 'hana-signin:follow-page']]);
    expect(await vaultMarks(page)).toEqual(['hana-signin:token', 'hana-signin:access-read', 'hana-signin:match', 'hana-signin:matched']);
  });
});
