// One wallet per person, where a second sign-in is added to a wallet (`hana.linkAccount()`), end to end on the local
// stack with the check turned on for the test's own app (src/server/one-wallet.ts): the partner page, the real vault and
// sign-in window, the email issuer's own Worker, and the API's own check before a link. What each answer shows in the
// window, how it ends, and that the partner's page learns no more than a plain cancel.
//
// Never retried: a wallet's sign-ins, where a pass on a second try is a regression.
import type { Page, TestInfo } from '@playwright/test';
import { API_URL, ISSUER_URL, VAULT_ORIGIN } from '../src/stack.ts';
import { type App, type AppSpec, chainView, clickAction, clickClosing, clickMayClose, clickUntilTaken, closeOf, errorOf, expect, newApp, okValue, openPartner, peek, runAction, test, waitPersisted } from './fixtures.ts';

test.describe.configure({ retries: 0 });
test.setTimeout(120_000);

const TAKEN = 'This email already has a wallet here. Use another one.';
const TAKEN_GOOGLE = 'This Google account already has a wallet here. Use another one.';
const LATER = 'Journear couldn’t do this just now. Try again later.';
const ANOTHER_GOOGLE = 'Used another Google account here with the email you’re adding?';
const CANCELLED = { code: 'login_cancelled', reason: null };
const LINK_ENDPOINT = `${API_URL}/v1/link`;
const SEEN_ENDPOINT = `${ISSUER_URL}/v1/email/google-seen`;

const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const gmail = (info: TestInfo): string => `e2eowl${info.project.name}${rand()}@gmail.com`;
const outside = (info: TestInfo): string => `e2e-owl-${info.project.name}-${rand()}@mail-e2e.example.com`;
const account = (email: string) => ({ sub: newSub(), label: email, email, emailVerified: true });
/** An app of the test's own scope with the check on. */
const app = (spec: Partial<AppSpec> = {}): Promise<App> => newApp({ scopeId: `owl${rand()}`, loginMethods: 'google,email', oneWallet: 'complete', ...spec });

const codes = async (to: string): Promise<string[]> =>
  ((await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { kind: string; text: string }[]).filter((m) => m.kind === 'code').map((m) => /\b(\d{6})\b/u.exec(m.text)![1]!);

/** The address step and the code; the window then closes or shows its next screen. */
async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  // A proof of the wallet's own address has it filled in and fixed.
  if (await popup.locator('#email-address').isEditable()) await popup.fill('#email-address', to);
  const before = (await codes(to)).length;
  await clickUntilTaken(popup, '#email-send');
  await expect(popup.locator('#email-code')).toBeVisible();
  await expect.poll(async () => (await codes(to)).length, { timeout: 10_000 }).toBeGreaterThan(before);
  await popup.fill('#email-code', (await codes(to)).at(-1)!);
  await clickMayClose(popup, '#email-verify');
}

type Wallet = { stellar: string; evm: string };
async function start(page: Page, name: string, action: string, ...args: unknown[]): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, action, ...args);
  return popupP;
}
async function chooseGoogle(popup: Page, n = 0): Promise<void> {
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, `#account-${n}`);
}
async function signedIn(page: Page, name: string): Promise<Wallet> {
  const w = await okValue<Wallet>(page, name);
  await waitPersisted(page, w.evm);
  return w;
}
async function emailWallet(page: Page, to: string, name = 'email'): Promise<Wallet> {
  await emailCode(await start(page, name, 'loginWith', { method: 'email' }), to);
  return signedIn(page, name);
}
async function googleWallet(page: Page, name = 'google', n = 0): Promise<Wallet> {
  await chooseGoogle(await start(page, name, 'loginWith', { method: 'google' }), n);
  return signedIn(page, name);
}
async function logout(page: Page): Promise<void> {
  const name = `out-${rand()}`;
  await runAction(page, name, 'logout');
  await okValue(page, name);
}

/** What was sent to POST /v1/link and what it was answered, and the google-seen calls (never a token). */
function traffic(page: Page): { links: { no: unknown; code: string | null }[]; seen: string[][] } {
  const log = { links: [] as { no: unknown; code: string | null }[], seen: [] as string[][] };
  page.context().on('request', (r) => {
    if (r.url() === SEEN_ENDPOINT && r.method() === 'POST') log.seen.push(Object.keys(r.postDataJSON() as object));
  });
  page.context().on('response', async (r) => {
    if (r.url() !== LINK_ENDPOINT || r.request().method() !== 'POST') return;
    const no = (r.request().postDataJSON() as Record<string, unknown>).noGoogleHere;
    log.links.push({ no, code: ((await r.json().catch(() => ({}))) as { code?: string }).code ?? null });
  });
  return log;
}

/** The window says why it stopped, offers Close, and the page hears a plain cancel (or `told`) once it has gone. */
async function stopped(page: Page, popup: Page, name: string, text: string, told: { code: string; reason: string | null } = CANCELLED): Promise<void> {
  await expect(popup.getByText(text)).toBeVisible();
  expect((await peek(page, name))?.state).toBe('pending');
  await clickClosing(popup, '#stop-close');
  expect(await errorOf(page, name)).toEqual(told);
}
const linksOf = async (sub: string): Promise<number> => (await chainView(sub)).relayed.filter((t) => t.method === 'link_identity').length;
const PENDING = (provider: string) => ({ provider, status: 'pending', effectiveAtMs: expect.any(Number) as unknown });

test('Google added to an email wallet: its address is given to the email service once, and it is added', async ({ page, google: stub }, info) => {
  const g = account(gmail(info));
  stub.accounts = [g];
  expect(await openPartner(page, await app())).toBe('ok');
  const to = outside(info);
  await emailWallet(page, to);
  const log = traffic(page);
  const popup = await start(page, 'link', 'linkAccount', 'google');
  await chooseGoogle(popup);
  await emailCode(popup, to);
  expect(await okValue(page, 'link')).toEqual(PENDING('google'));
  await expect.poll(() => log.links).toEqual([{ no: undefined, code: null }]);
  expect(log.seen).toEqual([['accessToken']]);
  expect(await linksOf(g.sub)).toBe(1);
});

for (const added of ['google', 'email'] as const) {
  test(`${added} of the wallet’s own address, added seconds after signing in: it is added, with nothing asked`, async ({ page, google: stub }, info) => {
    const g = account(gmail(info));
    stub.accounts = [g];
    expect(await openPartner(page, await app())).toBe('ok');
    if (added === 'google') await emailWallet(page, g.email);
    else await googleWallet(page);
    const popup = await start(page, 'link', 'linkAccount', added);
    if (added === 'google') await chooseGoogle(popup);
    await emailCode(popup, g.email);
    expect(await okValue(page, 'link', 30_000)).toEqual(PENDING(added));
    expect(await linksOf(g.sub)).toBe(1);
  });
}

test('Google whose email has a wallet of its own: the window says so, nothing is added, and another account can be', async ({ page, google: stub }, info) => {
  const theirs = gmail(info);
  const g = account(theirs);
  const free = account(gmail(info));
  stub.accounts = [g, free];
  expect(await openPartner(page, await app())).toBe('ok');
  await emailWallet(page, theirs, 'theirs');
  await logout(page);
  const to = outside(info);
  await emailWallet(page, to);
  const popup = await start(page, 'link', 'linkAccount', 'google');
  await chooseGoogle(popup);
  await emailCode(popup, to);
  await stopped(page, popup, 'link', TAKEN_GOOGLE);
  expect(await linksOf(g.sub)).toBe(0);

  const again = await start(page, 'again', 'linkAccount', 'google');
  await chooseGoogle(again, 1);
  await emailCode(again, to);
  expect(await okValue(page, 'again')).toEqual(PENDING('google'));
});

test('the address lost on the way: the window asks Google once more, and the same link goes through', async ({ page, google: stub }, info) => {
  const g = account(gmail(info));
  stub.accounts = [g];
  let lost = 0;
  await page.context().route(SEEN_ENDPOINT, async (route) => {
    if (lost++ === 0) return route.abort();
    return route.fallback();
  });
  expect(await openPartner(page, await app())).toBe('ok');
  const to = outside(info);
  await emailWallet(page, to);
  const log = traffic(page);
  const popup = await start(page, 'link', 'linkAccount', 'google');
  await chooseGoogle(popup);
  await emailCode(popup, to);
  await expect(popup.getByText('Without it you can’t add this Google account.')).toBeVisible();
  await expect(popup.getByRole('button', { name: /email instead/u })).toHaveCount(0);
  await clickMayClose(popup, 'button.primary');
  expect(await okValue(page, 'link')).toEqual(PENDING('google'));
  await expect.poll(() => log.links.map((l) => l.code)).toEqual(['google_address_needed', null]);
  expect(await linksOf(g.sub)).toBe(1);
});

test('Google hasn’t confirmed the account’s address: asked for once more, then the window says so', async ({ page, google: stub }, info) => {
  const g = { ...account(gmail(info)), emailVerified: false };
  stub.accounts = [g];
  expect(await openPartner(page, await app())).toBe('ok');
  const to = outside(info);
  await emailWallet(page, to);
  const popup = await start(page, 'link', 'linkAccount', 'google');
  await chooseGoogle(popup);
  await emailCode(popup, to);
  await expect(popup.getByText('Without it you can’t add this Google account.')).toBeVisible();
  await clickMayClose(popup, 'button.primary');
  await expect(popup.locator('h1')).toHaveText('Google hasn’t confirmed this email.');
  await stopped(page, popup, 'link', 'Confirm it with Google, then try again.', { code: 'api_unavailable', reason: null });
  expect(await linksOf(g.sub)).toBe(0);
});

test('email added to a Google wallet: added; one whose Google has a wallet: refused in the window', async ({ page, google: stub }, info) => {
  const [mine, theirs] = [account(outside(info)), account(gmail(info))];
  stub.accounts = [mine, theirs];
  expect(await openPartner(page, await app())).toBe('ok');
  await googleWallet(page, 'theirs', 1);
  await logout(page);
  await googleWallet(page, 'mine');
  const taken = await start(page, 'taken', 'linkAccount', 'email');
  await emailCode(taken, theirs.email);
  await stopped(page, taken, 'taken', TAKEN);
  expect(await linksOf(mine.sub)).toBe(0);
  const free = await start(page, 'free', 'linkAccount', 'email');
  await emailCode(free, outside(info));
  expect(await okValue(page, 'free')).toEqual(PENDING('email'));
  expect(await linksOf(mine.sub)).toBe(1);
});

test('email added to a Google wallet, on a scope older than the check: asked about another Google account; "Yes" stops, "No" adds it', async ({ page, google: stub }, info) => {
  const mine = account(gmail(info));
  stub.accounts = [mine];
  expect(await openPartner(page, await app({ oneWallet: 'older' }))).toBe('ok');
  await googleWallet(page);
  const log = traffic(page);
  const yes = await start(page, 'yes', 'linkAccount', 'email');
  await emailCode(yes, outside(info));
  await expect(yes.locator('h1')).toHaveText(ANOTHER_GOOGLE);
  await clickMayClose(yes, '#google-yes');
  await stopped(page, yes, 'yes', TAKEN);
  expect(await linksOf(mine.sub)).toBe(0);

  const no = await start(page, 'no', 'linkAccount', 'email');
  await emailCode(no, outside(info));
  await expect(no.locator('h1')).toHaveText(ANOTHER_GOOGLE);
  await clickMayClose(no, '#google-no');
  expect(await okValue(page, 'no')).toEqual(PENDING('email'));
  await expect.poll(() => log.links).toEqual([
    { no: undefined, code: 'google_wallet_unknown' },
    { no: undefined, code: 'google_wallet_unknown' },
    { no: true, code: null },
  ]);
});

test('the window closed at the question: nothing is added, the page hears a cancel, and the next try works', async ({ page, google: stub }, info) => {
  const mine = account(gmail(info));
  stub.accounts = [mine];
  expect(await openPartner(page, await app({ oneWallet: 'older' }))).toBe('ok');
  const wallet = await googleWallet(page);
  const popup = await start(page, 'closed', 'linkAccount', 'email');
  await emailCode(popup, outside(info));
  await expect(popup.locator('h1')).toHaveText(ANOTHER_GOOGLE);
  await popup.close();
  // What a window closed at any other moment is answered with.
  expect(await errorOf(page, 'closed')).toEqual({ code: 'login_cancelled', reason: 'popup_closed' });
  expect(await linksOf(mine.sub)).toBe(0);
  const again = await start(page, 'again', 'linkAccount', 'email');
  await emailCode(again, outside(info));
  await clickMayClose(again, '#google-no');
  expect(await okValue(page, 'again')).toEqual(PENDING('email'));
  await logout(page);
  const back = await start(page, 'back', 'loginWith', { method: 'google' });
  await chooseGoogle(back);
  expect(await okValue(page, 'back')).toEqual(wallet);
});

test('the other sign-in used a moment ago: the window keeps on, asks once more by itself, and it is added', async ({ page, google: stub }, info) => {
  const mine = account(gmail(info));
  stub.accounts = [mine];
  expect(await openPartner(page, await app())).toBe('ok');
  await googleWallet(page);
  const at: number[] = [];
  await page.context().route(LINK_ENDPOINT, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    at.push(Date.now());
    if (at.length > 1) return route.fallback();
    return route.fulfill({ status: 409, headers: { 'access-control-allow-origin': VAULT_ORIGIN }, contentType: 'application/json', body: JSON.stringify({ code: 'other_sign_in_in_use', error: 'Try again shortly', method: 'google' }) });
  });
  const popup = await start(page, 'link', 'linkAccount', 'email');
  await emailCode(popup, outside(info));
  await expect.poll(() => at.length).toBe(1);
  await expect(popup.getByRole('alert')).toHaveCount(0);
  await expect(popup.locator('#stop-close')).toHaveCount(0);
  expect(await okValue(page, 'link', 30_000)).toEqual(PENDING('email'));
  expect(at).toHaveLength(2);
  expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(7_900);
});

test('used a moment ago, and the window closed while it waits: nothing more is sent; refused twice: "try again later"', async ({ page, google: stub }, info) => {
  const mine = account(gmail(info));
  stub.accounts = [mine];
  expect(await openPartner(page, await app())).toBe('ok');
  await googleWallet(page);
  let sent = 0;
  await page.context().route(LINK_ENDPOINT, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent += 1;
    return route.fulfill({ status: 409, headers: { 'access-control-allow-origin': VAULT_ORIGIN }, contentType: 'application/json', body: JSON.stringify({ code: 'other_sign_in_in_use', error: 'Try again shortly', method: 'google' }) });
  });
  const left = await start(page, 'left', 'linkAccount', 'email');
  await emailCode(left, outside(info));
  await expect.poll(() => sent).toBe(1);
  await left.close();
  expect(await errorOf(page, 'left')).toEqual({ code: 'login_cancelled', reason: 'popup_closed' });
  await page.waitForTimeout(9_000);
  expect(sent).toBe(1);

  const twice = await start(page, 'twice', 'linkAccount', 'email');
  await emailCode(twice, outside(info));
  await expect(twice.getByText(LATER)).toBeVisible({ timeout: 20_000 });
  await stopped(page, twice, 'twice', LATER);
  expect(sent).toBe(3);
  expect(await linksOf(mine.sub)).toBe(0);
});

test('the email signs in by itself while it is being added: it keeps its own wallet, and the window says so', async ({ page, google: stub }, info) => {
  const mine = account(gmail(info));
  stub.accounts = [mine];
  const scopeId = `owl${rand()}`;
  expect(await openPartner(page, await app({ scopeId }))).toBe('ok');
  await googleWallet(page);
  const to = outside(info);
  // The link stops right before it is sent; meanwhile the same address opens a wallet of its own.
  let go!: () => void;
  const held = new Promise<void>((r) => (go = r));
  let waiting = false;
  await page.context().route(LINK_ENDPOINT, async (route) => {
    if (route.request().method() === 'POST' && !waiting) {
      waiting = true;
      await held;
    }
    await route.fallback();
  });
  const popup = await start(page, 'link', 'linkAccount', 'email');
  await emailCode(popup, to);
  await expect.poll(() => waiting).toBe(true);
  const other = await page.context().newPage();
  expect(await openPartner(other, await app({ scopeId }))).toBe('ok');
  const own = await emailWallet(other, to);
  await page.bringToFront();
  go();
  // The added sign-in's own wallet: the page hears of it as it always did.
  await stopped(page, popup, 'link', TAKEN, { code: 'link_refused', reason: 'has_wallet' });
  expect(await linksOf(mine.sub)).toBe(0);
  await logout(other);
  expect(await emailWallet(other, to, 'after')).toEqual(own);
});

test('an added email cancelled again, then signing in by itself: a wallet of its own, and it can’t be added any more', async ({ page, google: stub }, info) => {
  const mine = account(gmail(info));
  stub.accounts = [mine];
  expect(await openPartner(page, await app())).toBe('ok');
  const wallet = await googleWallet(page);
  const to = outside(info);
  const popup = await start(page, 'link', 'linkAccount', 'email');
  await emailCode(popup, to);
  expect(await okValue(page, 'link')).toEqual(PENDING('email'));
  await logout(page);
  const root = await start(page, 'root', 'loginWith', { method: 'google' });
  await chooseGoogle(root);
  expect(await okValue(page, 'root')).toEqual(wallet);
  await root.click('#banner-cancel-0');
  await expect(root.locator('h1')).toHaveText('Link cancelled');
  await clickClosing(root, '#link-change-close');
  await logout(page);

  const own = await emailWallet(page, to, 'own');
  expect(own.evm).not.toBe(wallet.evm);
  await logout(page);
  await googleWallet(page, 'back');
  const again = await start(page, 'again', 'linkAccount', 'email');
  await emailCode(again, to);
  await stopped(page, again, 'again', TAKEN, { code: 'link_refused', reason: 'has_wallet' });
});

test('the check off, as today: the link asks Google for a sign-in only, and nothing new is sent or shown', async ({ page, google: stub }, info) => {
  const theirs = gmail(info);
  const g = account(theirs);
  stub.accounts = [g];
  expect(await openPartner(page, await newApp({ scopeId: `owl${rand()}`, loginMethods: 'google,email' }))).toBe('ok');
  const to = outside(info);
  await emailWallet(page, to);
  const log = traffic(page);
  const popup = await start(page, 'link', 'linkAccount', 'google');
  await chooseGoogle(popup);
  await emailCode(popup, to);
  expect(await okValue(page, 'link')).toEqual(PENDING('google'));
  expect(stub.kinds).toEqual(['login']);
  await expect.poll(() => log.links).toEqual([{ no: undefined, code: null }]);
  expect(log.seen).toEqual([]);
});
