// The member's own link notice (D865; words D961) and its "I didn't do this" step, saved for the Tech Lead's wording
// review: the email member, the Google member (a link chosen in a sign-in window), and the Google member whose link may
// have been made automatically (google-match unanswered for that sign-in, so the vault can't tell). Each at a phone's
// width and at the sign-in window's own (480 × 640), whole page; D961's also as the window shows it without scrolling
// (`-window`), with every button checked to be in view. Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/link-notice-shots.spec.ts
//
// What each screen says is checked in tests/linking.spec.ts and the unit tests; this spec only saves them. The
// selectors take D865's ids too (`#member-remove`), so the same spec saves the screens before D961.
import type { Page, TestInfo } from '@playwright/test';
import type { GoogleStub } from '../src/google-stub.ts';
import { ISSUER_URL } from '../src/stack.ts';
import { type App, clickAction, clickClosing, clickMayClose, clickUntilTaken, closeOf, expect, fontsLoaded, newApp, okValue, openPartner, runAction, test, waitPersisted } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const MATCH = `${ISSUER_URL}/v1/email/google-match`;
const SIZES = [
  ['narrow', { width: 390, height: 760 }],
  ['normal', { width: 480, height: 640 }],
] as const;

test.use({ locale: 'en-GB', timezoneId: 'Asia/Kuala_Lumpur' });
test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');

const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const gmail = (info: TestInfo, tag: string): string => `e2e${tag}${info.project.name}${rand()}@gmail.com`;
const outside = (info: TestInfo, tag: string): string => `e2e-${tag}-${info.project.name}-${rand()}@mail-e2e.example.com`;

type Mail = { text: string; kind: string };
const mails = async (to: string): Promise<Mail[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as Mail[];
const codeCount = async (to: string): Promise<number> => (await mails(to)).filter((m) => m.kind === 'code').length;
async function codeFor(to: string, previous: number): Promise<string> {
  await expect.poll(async () => (await mails(to)).filter((m) => m.kind === 'code').length, { timeout: 10_000 }).toBeGreaterThan(previous);
  const codes = (await mails(to)).filter((m) => m.kind === 'code');
  const m = /\b(\d{6})\b/u.exec(codes[codes.length - 1]!.text);
  if (!m) throw new Error('no code in the mail');
  return m[1] as string;
}
async function enterCode(popup: Page, to: string, before: number): Promise<void> {
  await expect(popup.locator('#email-code')).toBeVisible();
  await popup.fill('#email-code', await codeFor(to, before));
  await clickMayClose(popup, '#email-verify');
}
async function emailCode(popup: Page, to: string): Promise<void> {
  await expect(popup.locator('#email-address')).toBeVisible();
  await popup.fill('#email-address', to);
  const before = await codeCount(to);
  await clickUntilTaken(popup, '#email-send');
  await enterCode(popup, to, before);
}
async function emailApp(page: Page): Promise<App> {
  const app = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  return app;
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

/** The screen on show, at each size: `<n>-<name>-<size>.png`. */
async function save(popup: Page, n: string, name: string): Promise<void> {
  await fontsLoaded(popup);
  for (const [size, viewport] of SIZES) {
    await popup.setViewportSize(viewport);
    await popup.screenshot({ path: `${SHOTS}/${n}-${name}-${size}.png`, fullPage: true, animations: 'disabled' });
  }
  // What the sign-in window shows without scrolling, at its own size (D961: every button above the fold). Only with
  // D961's screens: D865's confirmation had its last button below the fold.
  if (await popup.locator('#member-not-me, #member-remove-later').count()) {
    await popup.setViewportSize(SIZES[1][1]);
    await popup.evaluate(() => window.scrollTo(0, 0));
    for (const b of await popup.locator('#member-link button, #member-confirm button').all()) await expect(b).toBeInViewport({ ratio: 1 });
    await popup.screenshot({ path: `${SHOTS}/${n}-${name}-window.png`, animations: 'disabled' });
  }
}

/** The notice, then (D865's Remove, D961's "I didn't do this") its confirmation. */
async function noticeAndConfirm(popup: Page, n: [string, string], name: string): Promise<void> {
  await expect(popup.locator('#member-link')).toBeVisible();
  await save(popup, n[0], `${name}-notice`);
  await popup.locator('#member-not-me, #member-remove').click();
  await expect(popup.locator('#member-confirm')).toBeVisible();
  await save(popup, n[1], `${name}-confirm`);
}

test('the email member (case B: the same Gmail linked to a Google wallet)', async ({ page, google }, info) => {
  const to = gmail(info, 'se');
  google.accounts = [{ sub: newSub(), label: 'SE', email: to, emailVerified: true }];
  await emailApp(page);
  const first = await googleStart(page, 'google');
  await closeOf(first);
  const wallet = await okValue<{ evm: string }>(page, 'google');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const linkP = page.waitForEvent('popup');
  await clickAction(page, 'link', 'loginWith', { method: 'email' });
  const linking = await linkP;
  await emailCode(linking, to);
  await linking.click('#email-link-google');
  await linking.waitForURL(/accounts\.google\.com/u);
  await linking.click('#account-0');
  await okValue(page, 'link');
  await clickClosing(linking, '#banner-done');
  await logout(page, 'out2');

  const p = page.waitForEvent('popup');
  await clickAction(page, 'member', 'loginWith', { method: 'email' });
  const popup = await p;
  await emailCode(popup, to);
  await noticeAndConfirm(popup, ['01', '02'], 'email-member');
});

/** Case A, not hosted: an email wallet, then a Google account with that address linked with "Link and continue". */
async function googleMember(page: Page, info: TestInfo, google: GoogleStub, tag: string): Promise<void> {
  const to = outside(info, tag);
  google.accounts = [{ sub: newSub(), label: tag.toUpperCase(), email: to, emailVerified: true }];
  await emailApp(page);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'email', 'loginWith', { method: 'email' });
  const emailPopup = await popupP;
  const closed = closeOf(emailPopup);
  await emailCode(emailPopup, to);
  await closed;
  const wallet = await okValue<{ evm: string }>(page, 'email');
  await waitPersisted(page, wallet.evm);
  await logout(page, 'out');
  const linking = await googleStart(page, 'google');
  await expect(linking.locator('#link-continue')).toBeVisible();
  const before = await codeCount(to);
  await linking.click('#link-continue');
  await enterCode(linking, to, before);
  await okValue(page, 'google');
  await clickClosing(linking, '#banner-done');
  await logout(page, 'out2');
}

test('the Google member (case A after Link and continue: a chosen link)', async ({ page, google }, info) => {
  await googleMember(page, info, google, 'sg');
  const popup = await googleStart(page, 'again');
  await expect(popup.locator('#member-link')).toHaveAttribute('data-how', 'chosen');
  await noticeAndConfirm(popup, ['03', '04'], 'google-member');
});

test('the Google member whose link may have been automatic (google-match unanswered: the vault can’t tell)', async ({ page, google }, info) => {
  await googleMember(page, info, google, 'sa');
  await page.context().route(MATCH, (r) => r.abort());
  const popup = await googleStart(page, 'again');
  await expect(popup.locator('#member-link')).toHaveAttribute('data-how', 'automatic');
  await noticeAndConfirm(popup, ['05', '06'], 'google-member-automatic');
});
