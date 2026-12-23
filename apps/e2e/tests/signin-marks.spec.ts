// D994, measuring a sign-in in real browsers (docs/operations.md "Sign-in marks"): a pk_test_ app's timings carry the
// first Google leg (`firstLoad`, `firstPrep`) and the issuer as the browser saw it (`accessRead`, `matchRtt`); the
// callback page and the vault frame set their `hana-signin:*` marks, and the follow page (`/login/email` after the Google
// leg) sets its own once (2026-12-09); and no mark or timing holds anything but a fixed name and a number.
import type { Page } from '@playwright/test';
import { LOGIN_TIMING_DETAILS, LOGIN_TIMING_STAGES } from '@hana-id/core';
import { GOOGLE_AUTH_URL } from '../src/google-stub.ts';
import { clickAction, clickMayClose, closeOf, expect, newApp, okValue, openPartner, test, vaultFrame } from './fixtures.ts';

const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const RELAY_LEG = ['hana-signin:callback', 'hana-signin:relay', 'hana-signin:relayed'];

/**
 * The callback page's two runs: the first leg (the head start sent to the email issuer, tokeninfo asked and slot 1 sent side by side, their two answers in
 * whichever order they came, then leaving for Google), then the leg that relays.
 */
function expectCallbackMarks(names: string[]): void {
  expect(names.slice(0, 4)).toEqual(['hana-signin:callback', 'hana-signin:google-seen', 'hana-signin:tokeninfo', 'hana-signin:slot1']);
  expect([...names.slice(4, 6)].sort()).toEqual(['hana-signin:slot1-done', 'hana-signin:tokeninfo-done']);
  expect(names.slice(6)).toEqual(['hana-signin:to-google', ...RELAY_LEG]);
}

/** Every `performance.mark` call of the sign-in window's pages, as `[path, name, argument count]`, in order. */
async function recordWindowMarks(page: Page): Promise<[string, string, number][]> {
  const seen: [string, string, number][] = [];
  await page.context().exposeBinding('e2eSigninMark', (_source, path: string, name: string, args: number) => void seen.push([path, name, args]));
  await page.context().addInitScript(() => {
    if (window.opener === null || !('performance' in window)) return;
    const real = performance.mark.bind(performance);
    performance.mark = ((...args: Parameters<typeof performance.mark>) => {
      try {
        void (window as any).e2eSigninMark(location.pathname, String(args[0]), args.length);
      } catch {
        // The binding isn't there (a frame): the mark itself still goes through.
      }
      return real(...args);
    }) as typeof performance.mark;
  });
  return seen;
}

async function googleLogin(page: Page, name: string, emailApp: boolean): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  if (emailApp) await popup.click('#continue-google');
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  await clickMayClose(popup, '#account-0');
  return popup;
}

/** The follow page's own mark: once per sign-in, when `/login/email` starts reading the vault's notices; a name and nothing else. */
function expectFollowMark(windowMarks: [string, string, number][]): void {
  expect(windowMarks.filter(([path, name]) => path === '/login/email' && name.startsWith('hana-signin:'))).toEqual([['/login/email', 'hana-signin:follow-page', 1]]);
}

const timingsOf = (page: Page): Promise<Record<string, number>> => page.evaluate(() => (window as any).e2e.hana.lastLogin?.timings as Record<string, number>);
/** The vault frame's own `hana-signin:*` marks, in order, with whether any carries a detail. */
const vaultMarks = (page: Page): Promise<{ names: string[]; details: number }> =>
  vaultFrame(page).evaluate(() => {
    const marks = (performance.getEntriesByType('mark') as PerformanceMark[]).filter((m) => m.name.startsWith('hana-signin:'));
    return { names: marks.map((m) => m.name), details: marks.filter((m) => m.detail !== null && m.detail !== undefined).length };
  });

test('an app with email login, Google: the first leg and the issuer are in the timings, and both pages set their marks', async ({ page, google }) => {
  const sub = newSub();
  const email = `e2e-marks-${rand()}@mail-e2e.example.com`;
  google.accounts = [{ sub, label: 'Marks', email, emailVerified: true }];
  const windowMarks = await recordWindowMarks(page);
  const app = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  const popup = await googleLogin(page, 'login', true);
  await closeOf(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);

  const timings = await timingsOf(page);
  const known: readonly string[] = [...LOGIN_TIMING_STAGES, ...LOGIN_TIMING_DETAILS];
  for (const [k, ms] of Object.entries(timings)) {
    expect(known, k).toContain(k);
    expect(Number.isFinite(ms) && ms >= 0, k).toBe(true);
  }
  // The first leg (the access token's load), the callback's own stages, and google-match as the vault saw it.
  for (const k of ['firstLoad', 'firstPrep', 'callbackFetch', 'callbackBoot', 'callbackPrep', 'accessRead', 'matchRtt', 'verify']) expect(timings, k).toHaveProperty(k);
  expect(timings.matchRtt!).toBeLessThanOrEqual(timings.verify! + 1);
  // Nothing of the account in them.
  const text = JSON.stringify(timings);
  for (const secret of [sub, email]) expect(text).not.toContain(secret);

  // The callback page ran twice (Google's two answers): each run's marks in order, a name and nothing else.
  const callback = windowMarks.filter(([path, name]) => path === '/login/callback' && name.startsWith('hana-signin:'));
  expectCallbackMarks(callback.map(([, name]) => name));
  for (const [, , args] of callback) expect(args).toBe(1);
  expectFollowMark(windowMarks);

  // The vault frame: the token, slot 1's answer, google-match sent and answered.
  const vault = await vaultMarks(page);
  expect(vault.names).toEqual(['hana-signin:token', 'hana-signin:access-read', 'hana-signin:match', 'hana-signin:matched']);
  expect(vault.details).toBe(0);
});

test('a Google-only app: the first leg is still measured (its address goes to the directory), with no issuer part', async ({ page, google }) => {
  const sub = newSub();
  google.accounts = [{ sub, label: 'MarksRec', email: `e2e-marks-rec-${rand()}@gmail.com`, emailVerified: true }];
  const windowMarks = await recordWindowMarks(page);
  const app = await newApp();
  await openPartner(page, app);
  const popup = await googleLogin(page, 'login', false);
  await closeOf(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);
  const timings = await timingsOf(page);
  for (const k of ['firstLoad', 'firstPrep', 'callbackPrep']) expect(timings, k).toHaveProperty(k);
  for (const k of ['accessRead', 'matchRtt']) expect(timings, k).not.toHaveProperty(k);
  const callback = windowMarks.filter(([path, name]) => path === '/login/callback' && name.startsWith('hana-signin:'));
  expectCallbackMarks(callback.map(([, name]) => name));
  expectFollowMark(windowMarks);
  // D1006: the record leaves once the sign-in has succeeded, so its two marks come after the answer above.
  await expect.poll(async () => (await vaultMarks(page)).names).toEqual(['hana-signin:token', 'hana-signin:record', 'hana-signin:recorded']);
  expect((await vaultMarks(page)).details).toBe(0);
});
