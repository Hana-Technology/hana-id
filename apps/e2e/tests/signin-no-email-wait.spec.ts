// D995 (sign-in step 4) on the local stack, with the real vault, sign-in pages, API Worker, email issuer Worker and
// both mocked NEAR providers: a returning Google user's sign-in, on an app with email login, no longer waits for the
// issuer's google-match; the match still runs (`link: false`) and still writes the user directory row and the hint.
// A first-ever user waits as before, a first-time Google user with an email wallet is still joined to it (case A),
// and with staff's switch off (GET /v1/app `lateMatch: false`) everyone waits as before. D1043: a Google member of an
// email wallet goes ahead too, from the sign-in after the one that remembered its link's word.
//
// google-match is never held until something happened: it is delayed by a fixed time, as the real one takes (2.4 s
// median on sandbox-dev, 2026-12-08), and the tests read the order things then happen in.
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import { API_URL, ISSUER_URL } from '../src/stack.ts';
import { LOGIN_ENDPOINT, clickAction, clickMayClose, clickUntilTaken, closeOf, directoryView, expect, newApp, okValue, openPartner, runAction, test, vaultFrame, waitPersisted } from './fixtures.ts';
import { delay, patientVault, waitWordRemembered } from './instant-signin-steps.ts';

const MATCH = `${ISSUER_URL}/v1/email/google-match`;
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const MATCH_ROUTE = new RegExp(`^${escaped(MATCH)}$`, 'u');
const APP_ROUTE = new RegExp(`^${escaped(API_URL)}/v1/app(\\?.*)?$`, 'u');
/** How long google-match takes where a test reads only the order of the requests. */
const MATCH_MS = 3_000;
/**
 * How long it takes where a test says the window closed and login() resolved before it answered: several times a whole
 * local sign-in, also in the slowest browser on a busy machine, so "before" is never luck and never the machine.
 */
const SLOW_MATCH_MS = 10_000;

const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
/** (No dots: the issuer mails a Gmail address in its canonical form, which drops them.) */
const gmail = (info: TestInfo, tag: string): string => `e2enw${tag}${info.project.name}${rand()}@gmail.com`;

type Wallet = { stellar: string; evm: string };
type Mail = { subject: string; text: string; kind: string };
const mails = async (to: string): Promise<Mail[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as Mail[];
const codeCount = async (to: string): Promise<number> => (await mails(to)).filter((m) => m.kind === 'code').length;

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

/** A Google sign-in through the partner's button: the stub's first account. `emailApp`: the chooser's Google button first. */
async function googleStart(page: Page, name: string, emailApp: boolean): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  if (emailApp) await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, '#account-0');
  return popup;
}

async function logout(page: Page, name: string): Promise<void> {
  await runAction(page, name, 'logout');
  await okValue(page, name);
}

/** What the browser sent google-match and when it was answered; when POST /v1/login was sent. In order, as it happened. */
function watch(context: BrowserContext) {
  const seen = { links: [] as unknown[], answered: 0, order: [] as string[] };
  context.on('request', (r) => {
    if (r.method() !== 'POST') return;
    if (r.url() === MATCH) {
      seen.links.push((r.postDataJSON() as { link?: unknown }).link);
      seen.order.push('match sent');
    } else if (LOGIN_ENDPOINT.test(r.url())) seen.order.push('login sent');
  });
  context.on('response', (r) => {
    if (r.request().method() !== 'POST' || r.url() !== MATCH) return;
    seen.answered += 1;
    seen.order.push('match answered');
  });
  return seen;
}

/**
 * A sign-in that went ahead: POST /v1/login went out with the match unanswered. (Which of the two requests leaves
 * first is not fixed: the match waits for Google's access token in the window's second slot, the sign-in does not.)
 */
function expectAhead(order: string[]): void {
  const login = order.indexOf('login sent');
  const answered = order.indexOf('match answered');
  expect(login, `no POST /v1/login in ${JSON.stringify(order)}`).toBeGreaterThanOrEqual(0);
  expect(answered === -1 || login < answered, `POST /v1/login waited for google-match: ${JSON.stringify(order)}`).toBe(true);
}

const timings = (page: Page): Promise<Record<string, number>> => page.evaluate(() => (window as any).e2e.hana.lastLogin?.timings as Record<string, number>);
const linkEvents = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'linkChanged').map((e: { data: unknown }) => e.data));

test.describe('never retried (D985)', () => {
  /** The vault frame's `hana-match:*` marks, in order (D995, D1010: fixed names). */
  const matchMarks = (page: Page): Promise<string[]> =>
    vaultFrame(page).evaluate(() =>
      performance
        .getEntriesByType('mark')
        .map((m) => m.name)
        .filter((n) => n.startsWith('hana-match:')),
    );
  const whyMarks = async (page: Page): Promise<string[]> => (await matchMarks(page)).filter((n) => n.startsWith('hana-match:why-'));

  // What a sign-in waits for is an ordering guard: a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });
  // Whether a sign-in goes ahead is decided by what the store and the providers say, never by this machine's speed.
  test.beforeEach(({ page }) => patientVault(page));

  test('a returning Google user: the window closes and login() resolves with google-match still unanswered; the match (link: false) then writes the directory row and the hint', async ({ page, google, context }, info) => {
    test.setTimeout(90_000);
    const sub = newSub();
    const to = gmail(info, 'ret');
    google.accounts = [{ sub, label: 'Ret', email: to, emailVerified: true }];
    const seen = watch(context);

    // The wallet is opened in an app of the same scope that has no email login: no google-match at all (and so no
    // hint: google-record writes none), which is also T2 of security.md's table.
    const plain = await newApp();
    await openPartner(page, plain);
    await closeOf(await googleStart(page, 'first', false));
    const wallet = await okValue<Wallet>(page, 'first');
    await waitPersisted(page, wallet.evm);
    expect(seen.links).toEqual([]);

    // The same person on an app with email login: both NEAR providers say the Google identity has its own opened
    // wallet, so nothing waits for the match.
    const app = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app);
    const undelay = await delay(page, MATCH_ROUTE, SLOW_MATCH_MS);
    const popup = await googleStart(page, 'again', true);
    await closeOf(popup);
    expect(seen.answered, 'the window closed only after google-match answered').toBe(0);
    expect(await okValue<Wallet>(page, 'again')).toEqual(wallet);
    expect(seen.answered, 'login() resolved only after google-match answered').toBe(0);
    await expect.poll(() => seen.links).toEqual([false]);
    expect(seen.order[0]).toBe('login sent');
    expectAhead(seen.order.slice(1));
    // The sign-in's own account of it: it asked the two providers, and its `verify` stage did not contain the match.
    const t = await timings(page);
    expect(t).toHaveProperty('standing');
    expect(t.verify!).toBeLessThan(SLOW_MATCH_MS);
    expect(t).not.toHaveProperty('matchLate');

    // The match was not skipped: it answers, and the directory has this app's row (only google-match could write it).
    await expect.poll(() => seen.answered, { timeout: SLOW_MATCH_MS + 10_000 }).toBe(1);
    await undelay();
    await expect.poll(async () => (await directoryView(sub)).apps.map((a) => a.app_id).sort(), { timeout: 10_000 }).toEqual([plain.appId, app.appId].sort());
    expect((await directoryView(sub)).identities).toEqual([{ provider: 'google', sub, email: to, email_verified: 1, hosted: 1 }]);

    // And the hint (only google-match writes one): the same address by email is told it belongs to the Google wallet.
    await logout(page, 'out');
    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'email', 'loginWith', { method: 'email' });
    const second = await popupP;
    await emailCode(second, to);
    await expect(second.locator('#email-google')).toBeVisible();
    await second.close();
  });

  test('a first-ever Google user waits for google-match as before (link: true); the next sign-in does not; with staff’s switch off it waits again', async ({ page, google, context }, info) => {
    test.setTimeout(90_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'New', email: gmail(info, 'new'), emailVerified: true }];
    const seen = watch(context);
    const app = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app);
    const undelay = await delay(page, MATCH_ROUTE, MATCH_MS);

    // First ever: no wallet yet (`opened: false` on both providers), so it might be case A: the match decides first.
    await closeOf(await googleStart(page, 'first', true), MATCH_MS + 20_000);
    const wallet = await okValue<Wallet>(page, 'first');
    await waitPersisted(page, wallet.evm);
    expect(seen.links).toEqual([true]);
    expect(seen.order).toEqual(['match sent', 'match answered', 'login sent']);
    expect((await timings(page)).verify!).toBeGreaterThanOrEqual(MATCH_MS - 100);
    // D1010: the vault frame says why it waited, as a mark's name.
    expect(await whyMarks(page)).toEqual(['hana-match:why-not-opened']);
    await logout(page, 'out1');

    // Returning: the wallet is opened now, so the sign-in goes ahead and the match runs behind it.
    const mark = seen.order.length;
    await closeOf(await googleStart(page, 'second', true));
    expect(await okValue<Wallet>(page, 'second')).toEqual(wallet);
    await expect.poll(() => seen.links).toEqual([true, false]);
    // (Whether the match has answered by now is the machine's speed; the first test is the one that says it hasn't.)
    expectAhead(seen.order.slice(mark));
    await expect.poll(() => seen.answered, { timeout: MATCH_MS + 10_000 }).toBe(2);
    // The sign-in that went ahead added no reason.
    expect(await whyMarks(page)).toEqual(['hana-match:why-not-opened']);
    await logout(page, 'out2');

    // Staff's switch off, as GET /v1/app tells the vault (`lateMatch: false`): exactly as before D995.
    await page.route(APP_ROUTE, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...((await res.json()) as Record<string, unknown>), lateMatch: false } });
    });
    await openPartner(page, app);
    const off = seen.order.length;
    await closeOf(await googleStart(page, 'third', true), MATCH_MS + 20_000);
    expect(await okValue<Wallet>(page, 'third')).toEqual(wallet);
    expect(seen.links).toEqual([true, false, true]);
    expect(seen.order.slice(off)).toEqual(['match sent', 'match answered', 'login sent']);
    expect(await timings(page)).not.toHaveProperty('standing');
    // Off is exactly as before D995: this page's frame has no `hana-match:` mark at all.
    expect(await matchMarks(page)).toEqual([]);
    await undelay();
  });

  test('case A is still decided by the match: a first-time Google user whose Gmail address has an email wallet is joined to it (link: true), however slow the match', async ({ page, google, context }, info) => {
    test.setTimeout(90_000);
    const to = gmail(info, 'a');
    google.accounts = [{ sub: newSub(), label: 'A', email: to, emailVerified: true }];
    const seen = watch(context);
    const app = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app);

    // An email wallet first.
    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'email', 'loginWith', { method: 'email' });
    const emailPopup = await popupP;
    const closed = closeOf(emailPopup);
    await emailCode(emailPopup, to);
    await closed;
    const wallet = await okValue<Wallet>(page, 'email');
    await waitPersisted(page, wallet.evm);
    await logout(page, 'out');

    // Then Google with that address: the Google identity has no wallet, so the sign-in waits for the match, which
    // joins it to the email wallet. Never a second wallet.
    const undelay = await delay(page, MATCH_ROUTE, MATCH_MS);
    const popup = await googleStart(page, 'google', true);
    expect(await okValue<Wallet>(page, 'google', MATCH_MS + 30_000)).toEqual(wallet);
    await undelay();
    expect(seen.links).toEqual([true]);
    expect(seen.order).toEqual(['login sent', 'match sent', 'match answered', 'login sent']);
    await expect(popup.locator('h1')).toHaveText('You can now sign in with Google too');
    await expect.poll(() => linkEvents(page)).toContainEqual(expect.objectContaining({ provider: 'google', status: 'active' }));
    await popup.close();
  });

  test('D1043: a Google member of an email wallet (joined automatically, the same Gmail address): the next Google sign-in on this browser waits and remembers; the one after goes ahead with google-match still unanswered, to the same wallet', async ({ page, google, context }, info) => {
    test.setTimeout(150_000);
    const to = gmail(info, 'mem');
    google.accounts = [{ sub: newSub(), label: 'M', email: to, emailVerified: true }];
    const seen = watch(context);
    const app = await newApp({ loginMethods: 'google,email' });
    await openPartner(page, app);

    // An email wallet, then Google with that address: joined to it (case A), as the test above.
    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'email', 'loginWith', { method: 'email' });
    const emailPopup = await popupP;
    const closed = closeOf(emailPopup);
    await emailCode(emailPopup, to);
    await closed;
    const wallet = await okValue<Wallet>(page, 'email');
    await waitPersisted(page, wallet.evm);
    await logout(page, 'out0');
    const joined = await googleStart(page, 'join', true);
    expect(await okValue<Wallet>(page, 'join', 30_000)).toEqual(wallet);
    await expect(joined.locator('h1')).toHaveText('You can now sign in with Google too');
    await joined.close();
    await waitPersisted(page, wallet.evm);
    await logout(page, 'out1');
    expect(seen.links).toEqual([true]);

    // The next Google sign-in: this browser's pin names the email wallet's root and nothing is remembered yet, so it
    // waits for the match exactly as before. The match says "linked, Google-hosted": no notice, and that is remembered.
    const undelay = await delay(page, MATCH_ROUTE, MATCH_MS);
    const second = seen.order.length;
    await closeOf(await googleStart(page, 'second', true), MATCH_MS + 20_000);
    expect(await okValue<Wallet>(page, 'second')).toEqual(wallet);
    expect(seen.links).toEqual([true, true]);
    expect(seen.order.slice(second)).toEqual(['match sent', 'match answered', 'login sent']);
    expect((await whyMarks(page)).at(-1)).toBe('hana-match:why-pin-other-root');
    expect(await matchMarks(page)).not.toContain('hana-match:ahead-member');
    await waitPersisted(page, wallet.evm);
    await waitWordRemembered(page);
    await logout(page, 'out2');
    await undelay();

    // The one after: both providers agree on the member and its account, the pin names that root and the link's word
    // is remembered: it goes ahead. The window closes and login() resolves with the match still unanswered.
    const whys = await whyMarks(page);
    const answered = seen.answered;
    const undelaySlow = await delay(page, MATCH_ROUTE, SLOW_MATCH_MS);
    const third = seen.order.length;
    await closeOf(await googleStart(page, 'third', true));
    expect(seen.answered, 'the window closed only after google-match answered').toBe(answered);
    expect(await okValue<Wallet>(page, 'third')).toEqual(wallet);
    expect(seen.answered, 'login() resolved only after google-match answered').toBe(answered);
    await expect.poll(() => seen.links).toEqual([true, true, false]);
    expectAhead(seen.order.slice(third));
    expect(await matchMarks(page)).toEqual(expect.arrayContaining(['hana-match:ahead', 'hana-match:ahead-member']));
    // It added no reason to wait, and the late answer (still "linked, Google-hosted") contradicts nothing.
    expect(await whyMarks(page)).toEqual(whys);
    await expect.poll(() => seen.answered, { timeout: SLOW_MATCH_MS + 10_000 }).toBe(answered + 1);
    await undelaySlow();
    expect(await matchMarks(page)).not.toContain('hana-match:disagreed');
  });
});
