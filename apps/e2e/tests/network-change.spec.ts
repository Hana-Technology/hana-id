// D1118: a window whose script or stylesheet files fail to load (a network change, PR 467's incident: Chromium's
// net::ERR_NETWORK_CHANGED on the callback page's scripts) reloads itself once, then shows "Couldn’t load." and "Try
// again". Playwright can't raise ERR_NETWORK_CHANGED itself; `route.abort('internetdisconnected')` on the chosen
// requests gives the same failed load. The `hostNetwork` fixture stays quiet: the error text differs.
//
// Except for the stylesheet's ordering: an aborted route fires the link's `error` before the module runs, a really
// dropped connection often after it (Firefox and WebKit every time, Chromium at times: PR 481's review). The two
// `dropStylesheet` cases drop the stylesheet's real connection on the stack's server (src/server/drop-stylesheet.ts),
// asked for by a cookie of the test's context.
//
// Part B (the end of this file): once the callback has started, its relay write that gets no answer is sent once more
// after 1 s, and then waits on "Try again" (packages/web/src/auth/api.ts `writeRelay`, callback-page.ts `writeLeg`).
//
// Never retried, and no longer waits (D985): the reload's timing (once, after 1 s) is what is tested.
import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page, Request } from '@playwright/test';
import { DROP_STYLESHEET_COOKIE } from '../src/server/drop-stylesheet.ts';
import { GOOGLE_AUTH_URL } from '../src/google-stub.ts';
import { API_URL, AUTH_ORIGIN } from '../src/stack.ts';
import { RELAY_FIXED_ROUTE, chooseAccount, clickAction, clickClosing, clickLauncher, closeOf, expect, launcher, login, newApp, okValue, openPartner, peek, runAction, test, approve } from './fixtures.ts';

test.describe.configure({ retries: 0 });

// No Hana origin may keep a cookie after a test (the noCookies fixture): the dropped-stylesheet cases' rule goes, even
// when one fails.
test.afterEach(async ({ context }) => context.clearCookies({ name: DROP_STYLESHEET_COOKIE }));

interface FailRule {
  /** The page whose files fail. */
  path: string;
  /** Which of its files: its scripts (the module and its chunks) or its stylesheet. */
  kind: 'script' | 'stylesheet';
  /** On the page's first load only, or on every load until `stop()`. */
  loads: 'first' | 'all';
}

/** The auth origin's top-level document requests of the context, in order (each a path). */
function documents(context: BrowserContext): string[] {
  const docs: string[] = [];
  context.on('request', (r: Request) => {
    if (!r.isNavigationRequest()) return;
    const u = new URL(r.url());
    if (u.origin === AUTH_ORIGIN) docs.push(u.pathname);
  });
  return docs;
}

/** Fails the files of `rule.path` as a dropped connection would, as the rule says; `stop()` lets them through. */
async function failLoads(context: BrowserContext, rule: FailRule): Promise<{ loads: () => number; aborted: () => number; stop: () => void }> {
  const docs = documents(context);
  const loads = () => docs.filter((p) => p === rule.path).length;
  let on = true;
  let aborted = 0;
  await context.route(`${AUTH_ORIGIN}/assets/**`, async (route) => {
    const req = route.request();
    let page = '';
    try {
      page = new URL(req.frame().url()).pathname;
    } catch {
      // No frame (not a page's request): let it through.
    }
    if (on && page === rule.path && req.resourceType() === rule.kind && (rule.loads === 'all' || loads() === 1)) {
      aborted += 1;
      await route.abort('internetdisconnected');
      return;
    }
    await route.continue();
  });
  return { loads, aborted: () => aborted, stop: () => (on = false) };
}

/** Every POST to the login relay in the context: its slot (`x-hana-relay-id`) and the answer's status. */
function relayWrites(context: BrowserContext): { id: string; status: number }[] {
  const writes: { id: string; status: number }[] = [];
  context.on('response', (r) => {
    const req = r.request();
    if (req.method() !== 'POST' || !req.url().startsWith(`${API_URL}/v1/login-relay`)) return;
    writes.push({ id: req.headers()['x-hana-relay-id'] ?? '', status: r.status() });
  });
  return writes;
}

/** Each slot written once, and every write taken (204: no 409 relay_used, so nothing was sent twice). */
function expectEachSlotOnce(writes: { id: string; status: number }[]): void {
  expect(writes.length).toBeGreaterThan(0);
  expect(writes.map((w) => w.status)).toEqual(writes.map(() => 204));
  expect(new Set(writes.map((w) => w.id)).size).toBe(writes.length);
}

const line = (popup: Page) => popup.locator('#load-failed');

// WebKit keeps a failed script or `modulepreload` in its memory cache and can hand it, without asking, to the next
// load of the same URL: the reloaded page then fails again. The watcher's reloads (its one reload and each Try again)
// first ask for each of the page's own files once more, which replaces what WebKit kept (load-watch.ts `fresh`), so a
// reload recovers in all three browsers. The first load of a window is unchanged: a new window may still take a closed
// one's kept failures in WebKit, and then its one reload recovers.

/** The line, with its words and button. */
async function expectLine(popup: Page): Promise<void> {
  await expect(line(popup)).toBeVisible();
  await expect(line(popup).locator('p')).toHaveText('Couldn’t load.');
  await expect(line(popup).getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
}

test('the incident: the callback’s scripts fail on its first load; it reloads once and the sign-in completes', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const fail = await failLoads(context, { path: '/login/callback', kind: 'script', loads: 'first' });
  const writes = relayWrites(context);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await chooseAccount(popup);
  const addresses = await okValue<{ stellar: string; evm: string }>(page, 'login');
  expect(addresses.evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expect(fail.aborted()).toBeGreaterThan(0);
  // The failed load, its one reload, and (token_first) the callback's own return from Google's silent step.
  expect(fail.loads()).toBeGreaterThanOrEqual(2);
  expectEachSlotOnce(writes);
  expect(popup.isClosed()).toBe(true);
});

test('the callback’s scripts fail on every load: one reload, then the line; the sign-in waits, and Try again completes it', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const fail = await failLoads(context, { path: '/login/callback', kind: 'script', loads: 'all' });
  const writes = relayWrites(context);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  await popup.locator('#account-0').click();
  await expectLine(popup);
  // No loop: 3 s on, still the failed load and its one reload.
  await popup.waitForTimeout(3_000);
  expect(fail.loads()).toBe(2);
  expect(await peek(page, 'login')).toEqual({ state: 'pending' });
  expect(writes).toEqual([]);
  fail.stop();
  // The network is back; the person presses Try again: the page starts, and the sign-in completes.
  await clickClosing(popup, '#load-failed button', 30_000);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expectEachSlotOnce(writes);
});

test('/login’s scripts fail on its first load: it reloads and the chooser comes inside the 15 s connect limit', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const fail = await failLoads(context, { path: '/login', kind: 'script', loads: 'first' });
  const started = Date.now();
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await chooseAccount(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expect(fail.aborted()).toBeGreaterThan(0);
  expect(fail.loads()).toBe(2);
  expect(Date.now() - started).toBeLessThan(15_000);
});

test('/approve’s scripts fail on its first load: it reloads, the request shows, and Approve signs it once', async ({ page, context }) => {
  await openPartner(page, await newApp());
  await login(page);
  const fail = await failLoads(context, { path: '/approve', kind: 'script', loads: 'first' });
  await runAction(page, 'sig', 'personalSign', 'hello');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await approve(popup);
  expect(await okValue(page, 'sig')).toMatchObject({ valid: true });
  expect(fail.aborted()).toBeGreaterThan(0);
  expect(fail.loads()).toBe(2);
  // Answered once: the window says so.
  await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
});

test('/approve’s scripts fail every time: the line; the request waits; closed, the launcher is back; it still signs once', async ({ page, context, browserName }) => {
  await openPartner(page, await newApp());
  await login(page);
  const fail = await failLoads(context, { path: '/approve', kind: 'script', loads: 'all' });
  await runAction(page, 'sig', 'personalSign', 'hello');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expectLine(popup);
  await popup.waitForTimeout(3_000);
  expect(fail.loads()).toBe(2);
  expect(await peek(page, 'sig')).toEqual({ state: 'pending' });
  // Closed: a window that never said hello showed nothing, so nothing is rejected; the request waits for the launcher,
  // as it did before D1118 for a window that never loaded.
  const closed = closeOf(popup);
  await popup.close();
  await closed;
  fail.stop();
  await expect(launcher(page).getByRole('button', { name: 'Review in Journear Passport' })).toBeVisible();
  expect(await peek(page, 'sig')).toEqual({ state: 'pending' });
  const again = await clickLauncher(page, 'Review in Journear Passport');
  await approve(again);
  expect(await okValue(page, 'sig')).toMatchObject({ valid: true });
  // The new window's first load. WebKit may hand it the closed window's kept failures; its one reload then recovers.
  if (browserName === 'webkit') expect([3, 4]).toContain(fail.loads());
  else expect(fail.loads()).toBe(3);
});

test('the Safari hand check (D1128, D1155): a request on show, a reload whose scripts fail, the line; the network back, Try again shows the same request, still pending, and it signs once', async ({ page, context }) => {
  await openPartner(page, await newApp());
  await login(page);
  // As the demo's sign button does: the window opened in the click, with the request on show.
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'sig', 'personalSign', 'hand check');
  const popup = await popupP;
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  // From here every /approve load's scripts fail; the person reloads the window (Cmd+R).
  const fail = await failLoads(context, { path: '/approve', kind: 'script', loads: 'all' });
  await popup.reload();
  // The reload fails, the watcher's one reload fails too: the line.
  await expectLine(popup);
  await popup.waitForTimeout(3_000);
  expect(fail.loads()).toBe(2);
  // The reload ended nothing (before D1155, WebKit's Reject at `pagehide` gave the partner 4001 here).
  expect(await peek(page, 'sig')).toEqual({ state: 'pending' });
  fail.stop();
  await line(popup).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect.poll(() => fail.loads()).toBe(3);
  // In all three browsers, WebKit too. Before Try again asked for the page's files once more, WebKit could hand the
  // third load the failures it kept, and the window still said "Couldn't load." (Linux WebKit on GitHub CI, and about 1
  // run in 11 in macOS WebKit under load): see the note above the line helpers.
  // The same request, again in the same window: the only call the page made, so Approve signs that one.
  await expect(popup.getByText('hand check').first()).toBeVisible();
  await approve(popup);
  expect(await okValue(page, 'sig')).toMatchObject({ valid: true });
  await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
});

test('Try again asks for the page’s own files once more, and a changed copy of its scripts is still refused: the line again, the request pending', async ({ page, context }) => {
  await openPartner(page, await newApp());
  await login(page);
  const fail = await failLoads(context, { path: '/approve', kind: 'script', loads: 'all' });
  await runAction(page, 'sig', 'personalSign', 'tampered');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expectLine(popup);
  expect(fail.loads()).toBe(2);
  // The watcher's own requests for the files: images of the build's tags' URLs, never anything else.
  const fresh: string[] = [];
  context.on('request', (r) => {
    if (r.resourceType() === 'image' && r.url().startsWith(`${AUTH_ORIGIN}/assets/`)) fresh.push(new URL(r.url()).pathname);
  });
  const own = await popup.evaluate(() => [...document.querySelectorAll('script[data-hana], link[data-hana]')].map((t) => ({ url: new URL((t as HTMLScriptElement).src || (t as HTMLLinkElement).href).pathname, integrity: t.getAttribute('integrity') })));
  expect(own.length).toBeGreaterThan(1);
  expect(own.every((t) => /^sha384-/u.test(t.integrity ?? ''))).toBe(true);
  // The network back, but every script the page loads comes changed, and so do the retry's own image requests for the
  // same files (so whatever a browser keeps from them is changed too): the integrity values refuse each copy. The changed
  // bytes, if they ever ran, would mark the window.
  fail.stop();
  let changed = 0;
  let changedImages = 0;
  const changedBody = (text: string): string => `${text}\n;window.__e2eChangedRan = true;`;
  await context.route(`${AUTH_ORIGIN}/assets/**`, async (route) => {
    const req = route.request();
    let path = '';
    try {
      path = new URL(req.frame().url()).pathname;
    } catch {
      // No frame: not a page's request.
    }
    if (path !== '/approve' || (req.resourceType() !== 'script' && req.resourceType() !== 'image')) return route.fallback();
    const res = await route.fetch();
    if (req.resourceType() === 'image') changedImages += 1;
    else changed += 1;
    await route.fulfill({ response: res, body: changedBody(await res.text()) });
  });
  await line(popup).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect.poll(() => fail.loads()).toBe(3);
  await expect.poll(() => changed).toBeGreaterThan(0);
  expect(changedImages).toBeGreaterThan(0);
  // Never the changed code: the page either loads genuine bytes (it can't here: every copy is changed) or shows the line.
  await expectLine(popup);
  expect(await popup.evaluate(() => (window as unknown as { __e2eChangedRan?: boolean }).__e2eChangedRan === true)).toBe(false);
  await popup.waitForTimeout(2_000);
  expect(fail.loads()).toBe(3);
  expect(await peek(page, 'sig')).toEqual({ state: 'pending' });
  // One request per own file, at the tag's own URL; the reloaded page's tags carry the same integrity values.
  expect([...new Set(fresh)].sort()).toEqual([...new Set(own.map((t) => t.url))].sort());
  const after = await popup.evaluate(() => [...document.querySelectorAll('script[data-hana], link[data-hana]')].map((t) => ({ url: new URL((t as HTMLScriptElement).src || (t as HTMLLinkElement).href).pathname, integrity: t.getAttribute('integrity') })));
  expect(after).toEqual(own);
  expect(await popup.evaluate(() => (window as unknown as { __e2eChangedRan?: boolean }).__e2eChangedRan === true)).toBe(false);
});

test('the stylesheet fails on /login’s first load: one reload, then a styled page', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const fail = await failLoads(context, { path: '/login', kind: 'stylesheet', loads: 'first' });
  // Each /login document's body layout once it is read (a module script runs only after the stylesheet settled, and
  // DOMContentLoaded after it): `flex` only with the stylesheet (base.css body.popup).
  const styled: string[] = [];
  await context.exposeBinding('__e2eLoginStyle', (_source, display: string) => void styled.push(display));
  await context.addInitScript((origin) => {
    if (location.origin !== origin || location.pathname !== '/login') return;
    addEventListener('DOMContentLoaded', () => (window as unknown as { __e2eLoginStyle: (d: string) => void }).__e2eLoginStyle(getComputedStyle(document.body).display));
  }, AUTH_ORIGIN);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await chooseAccount(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expect(fail.aborted()).toBe(1);
  expect(fail.loads()).toBe(2);
  // The failed load (unstyled), then the reloaded one (styled).
  expect(styled).toEqual(['block', 'flex']);
});

test('a script and a stylesheet someone else adds (an extension’s) fail on a healthy page: it neither reloads nor shows the line', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const docs = documents(context);
  let foreign = 0;
  await context.route(new RegExp(`^${AUTH_ORIGIN.replace(/[.]/gu, '\\.')}/ext-injected\\.(?:js|css)$`, 'u'), async (route) => {
    foreign += 1;
    await route.abort('internetdisconnected');
  });
  // As an extension does: tags of its own, added from the document's start, before the page's module runs. Same origin
  // here, so the page's policy lets them load (and fail).
  await context.addInitScript((origin) => {
    if (location.origin !== origin || location.pathname !== '/login') return;
    const add = () => {
      const root = document.head ?? document.documentElement;
      const s = document.createElement('script');
      s.src = '/ext-injected.js';
      root.appendChild(s);
      const l = document.createElement('link');
      l.rel = 'stylesheet';
      l.href = '/ext-injected.css';
      root.appendChild(l);
    };
    if (document.documentElement) add();
    else
      new MutationObserver((_, o) => {
        if (!document.documentElement) return;
        o.disconnect();
        add();
      }).observe(document, { childList: true });
  }, AUTH_ORIGIN);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await chooseAccount(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expect(foreign).toBe(2);
  // One /login: no reload.
  expect(docs.filter((p) => p === '/login')).toHaveLength(1);
});

/**
 * Drops the real connection of `path`'s stylesheet requests in this context, on that path's first `loads` document
 * loads (src/server/drop-stylesheet.ts); `stop()` lets them through. Also counts the stylesheet loads that failed.
 */
async function dropStylesheet(context: BrowserContext, path: string, loads: number): Promise<{ failed: () => number; stop: () => Promise<void> }> {
  let failed = 0;
  context.on('requestfailed', (r) => {
    if (r.url().startsWith(`${AUTH_ORIGIN}/assets/`) && r.resourceType() === 'stylesheet') failed += 1;
  });
  await context.addCookies([{ name: DROP_STYLESHEET_COOKIE, value: `${randomUUID()}~${path}~${loads}`, url: AUTH_ORIGIN }]);
  return { failed: () => failed, stop: () => context.clearCookies({ name: DROP_STYLESHEET_COOKIE }) };
}

/** Each /login document's body layout once it is read: `flex` only with the stylesheet (base.css body.popup). */
async function loginLayouts(context: BrowserContext): Promise<string[]> {
  const styled: string[] = [];
  await context.exposeBinding('__e2eLoginStyle', (_source, display: string) => void styled.push(display));
  await context.addInitScript((origin) => {
    if (location.origin !== origin || location.pathname !== '/login') return;
    addEventListener('DOMContentLoaded', () => (window as unknown as { __e2eLoginStyle: (d: string) => void }).__e2eLoginStyle(getComputedStyle(document.body).display));
  }, AUTH_ORIGIN);
  return styled;
}

test('a dropped connection on /login’s stylesheet, first load (its error after the module ran): one reload, then a styled page that signs in', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const docs = documents(context);
  const drop = await dropStylesheet(context, '/login', 1);
  const styled = await loginLayouts(context);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await chooseAccount(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expect(drop.failed()).toBeGreaterThan(0);
  // The failed load (unstyled; its page never started), then the reloaded one (styled), and no third.
  expect(docs.filter((p) => p === '/login')).toHaveLength(2);
  expect(styled).toEqual(['block', 'flex']);
});

test('a dropped connection on /login’s stylesheet, every load: one reload, then the line and nothing started; Try again signs in', async ({ page, context }) => {
  const app = await newApp();
  expect(await openPartner(page, app)).toBe('ok');
  const docs = documents(context);
  const drop = await dropStylesheet(context, '/login', 1_000);
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await expectLine(popup);
  // No loop, and the page never ran: no hello, so no chooser, and the app's call waits.
  await popup.waitForTimeout(3_000);
  expect(docs.filter((p) => p === '/login')).toHaveLength(2);
  expect(drop.failed()).toBeGreaterThanOrEqual(2);
  expect(await popup.evaluate(() => (window as unknown as { __hanaLoad: unknown }).__hanaLoad)).toEqual({ failed: true, started: false });
  // Nothing drawn: #app holds only its static <noscript>.
  await expect(popup.locator('#app > :not(noscript)')).toHaveCount(0);
  expect(await peek(page, 'login')).toEqual({ state: 'pending' });
  // The network is back; the person presses Try again: a styled page that starts, and the sign-in completes.
  await drop.stop();
  await line(popup).getByRole('button', { name: 'Try again', exact: true }).click();
  await chooseAccount(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
  expect(docs.filter((p) => p === '/login')).toHaveLength(3);
});

// ---- D1118 Part B: the callback's relay write, once its page has started ----

interface RelayFailRule {
  /** `abort`: the POST never reaches the API. `lose-answer`: it reaches the API (and is stored), its answer is dropped. */
  how: 'abort' | 'lose-answer';
  /** How many of the ID leg's relay POSTs fail: the first only, or every one until `stop()`. */
  writes: 'first' | 'all';
}

/**
 * Fails the relay POSTs of the callback's ID leg (token_first's second callback load: its write is relayLeg's, of the
 * login's own slot) as a dropped connection would, as the rule says; `stop()` lets them through.
 */
async function failRelayWrites(context: BrowserContext, rule: RelayFailRule): Promise<{ failed: () => number; stop: () => void }> {
  const docs = documents(context);
  let on = true;
  let failed = 0;
  await context.route(RELAY_FIXED_ROUTE, async (route) => {
    const req = route.request();
    let page = '';
    try {
      page = new URL(req.frame().url()).pathname;
    } catch {
      // No frame: let it through.
    }
    const idLeg = page === '/login/callback' && docs.filter((p) => p === '/login/callback').length >= 2;
    if (on && req.method() === 'POST' && idLeg && (rule.writes === 'all' || failed === 0)) {
      failed += 1;
      if (rule.how === 'lose-answer') await route.fetch();
      await route.abort('internetdisconnected');
      return;
    }
    await route.fallback();
  });
  return { failed: () => failed, stop: () => (on = false) };
}

const relayLine = (popup: Page) => popup.locator('#relay-failed');

test.describe('the relay write sent again (D1118 Part B)', () => {
  test('the write gets no answer once: it is sent again after 1 s and the sign-in completes', async ({ page, context }) => {
    const app = await newApp();
    expect(await openPartner(page, app)).toBe('ok');
    const fail = await failRelayWrites(context, { how: 'abort', writes: 'first' });
    const writes = relayWrites(context);
    await login(page);
    expect(fail.failed()).toBe(1);
    // The resend was taken (204), and nothing was written twice.
    expectEachSlotOnce(writes);
  });

  test('the write reaches the API but its answer is lost: the resend’s relay_used counts as written', async ({ page, context }) => {
    const app = await newApp();
    expect(await openPartner(page, app)).toBe('ok');
    const fail = await failRelayWrites(context, { how: 'lose-answer', writes: 'first' });
    const writes = relayWrites(context);
    const addresses = await login(page);
    expect(addresses.evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
    expect(fail.failed()).toBe(1);
    // The one 409: the ID leg's resend, to a slot already holding its ciphertext. Every other write once, taken.
    expect(writes.filter((w) => w.status === 409)).toHaveLength(1);
    expectEachSlotOnce(writes.filter((w) => w.status !== 409));
  });

  test('every write gets no answer: the line; the sign-in waits; the network back, Try again completes it', async ({ page, context }) => {
    const app = await newApp();
    expect(await openPartner(page, app)).toBe('ok');
    const fail = await failRelayWrites(context, { how: 'abort', writes: 'all' });
    const writes = relayWrites(context);
    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'login', 'login');
    const popup = await popupP;
    await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
    await popup.locator('#account-0').click();
    await expect(relayLine(popup)).toBeVisible();
    await expect(relayLine(popup).locator('p')).toHaveText('Couldn’t load.');
    await expect(relayLine(popup).getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    // The write and its one resend; nothing more until the press.
    expect(fail.failed()).toBe(2);
    await popup.waitForTimeout(2_000);
    expect(fail.failed()).toBe(2);
    expect(await peek(page, 'login')).toEqual({ state: 'pending' });
    fail.stop();
    await clickClosing(popup, '#relay-try-again', 30_000);
    expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
    expectEachSlotOnce(writes);
  });
});
