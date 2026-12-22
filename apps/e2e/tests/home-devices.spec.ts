// Hana Home's "Devices and auto-approve" (H9, docs/hana-home-spec.md F5 and "Tests → Playwright"):
//
// - "stopping auto-approve…": the real Worker end to end. A partner tab signs in through the real vault and grants an
//   auto-approve consent; Hana Home, in another tab, lists that device (its label from the vault, its consent's label)
//   through `GET /v1/home/devices`, stops the consent, and the partner tab's next covered request shows the approval
//   screen instead of signing by itself within about 10 seconds (the vault's status read, D465). Then "Sign out this
//   device" ends it: the partner's reload asks to sign in again.
// - "signing a device out … an app with no policy": the same sign-out in an app with no auto-approve policy, whose open
//   tab (that just signed a message) ends by itself within about a minute too (the vault's minute check, D680), with no
//   request and no reload.
// - "every screen": the section's states over routed answers (the sign-in is still the real one). With HANA_SHOTS_DIR
//   set (Chromium only) each screen is saved there at desktop and phone width, light and dark.
import type { BrowserContext, Page } from '@playwright/test';
import type { GoogleStub } from '../src/google-stub.ts';
import { API_URL, AUTH_ORIGIN, EVM_CHAIN_ID } from '../src/stack.ts';
import { ageLastApproved, approve, clickAction, closeOf, errorCode, errorOf, expect, fontsLoaded, login, newApp, okValue, openPartner, runAction, shares, status, test, waitPersisted, waitReady, walletDirectory } from './fixtures.ts';
import { HOME_CORS, homeTab, routeApps, shots, signIn } from './home-steps.ts';

/**
 * A Google account of the test's own for the stub's chooser (D939). "Devices and auto-approve" lists the account's
 * scopes ten at a time in scope order (`HOME_DEVICES_PAGE`, then "Show more"), and the stub's default first account signs
 * in on dozens of scopes across the suite and its three browser projects: in the full run, other specs' and browsers'
 * scopes that sort before this test's (`homechromium`, `hoch…`, …) pushed `homeoutwebkit` onto the second page. With an
 * account of its own, the test's scope is the account's only one.
 */
function ownAccount(google: GoogleStub, tag: string): void {
  const sub = `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
  google.accounts = [{ sub, label: `H9 ${tag}`, email: `e2eh9${tag}${crypto.randomUUID().slice(0, 8)}@gmail.com`, emailVerified: true }];
}

/** Where the screenshots go (Chromium only), as in home-steps.ts. */
const SHOTS = process.env.HANA_SHOTS_DIR;

/**
 * A screen at the narrow widths web addresses must wrap well at (320, 375, 420 px), light and dark: no sideways scroll, and
 * no `.origin` broken inside a label (each line of it ends at a break point: `://`, or before `.`, `:` or `/`).
 */
async function narrow(page: Page, name: string, browserName: string): Promise<void> {
  for (const width of [320, 375, 420]) {
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${width}: no sideways scroll`).toBe(true);
      const cut = await page.evaluate(() => {
        const bad: string[] = [];
        for (const el of document.querySelectorAll('.origin')) {
          const text = el.textContent ?? '';
          const range = document.createRange();
          let lastTop: number | null = null;
          // Walk the characters; where a new line starts, the character before must be a break point's.
          let offset = 0;
          for (const node of el.childNodes) {
            if (node.nodeType !== Node.TEXT_NODE) continue;
            const t = node.textContent ?? '';
            for (let i = 0; i < t.length; i++) {
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const top = range.getClientRects()[0]?.top ?? null;
              if (top !== null && lastTop !== null && top > lastTop + 2) {
                const prev = text[offset + i - 1] ?? '';
                const here = text[offset + i] ?? '';
                if (!(prev === '/' && text.slice(0, offset + i).endsWith('://')) && !'.:/'.includes(here)) bad.push(`${text} @${offset + i}`);
              }
              if (top !== null) lastTop = top;
            }
            offset += t.length;
          }
        }
        return bad;
      });
      expect(cut, `${name} ${width}: an origin broken inside a label`).toEqual([]);
      if (SHOTS && browserName === 'chromium') await page.screenshot({ path: `${SHOTS}/${name}-w${width}-${scheme}.png`, fullPage: true, animations: 'disabled' });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** The partner page's `disconnect` events, as the SDK gave them (D695: `reason: 'signed_out'` after a sign-out). */
const disconnects = (page: Page): Promise<unknown[]> =>
  page.evaluate(() => ((window as unknown as { e2e: { events: { name: string; data: unknown }[] } }).e2e.events ?? []).filter((e) => e.name === 'disconnect').map((e) => e.data));

const DEPOSIT_CONTRACT = '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD';
const AUTO_POLICY = {
  v: 1,
  label: 'Deposits to Example vault',
  maxConsentMs: 3_600_000,
  limits: { perDayCount: 5 },
  evm: {
    chains: [
      {
        chainId: EVM_CHAIN_ID,
        maxValueWei: '100000',
        maxValueWeiPerDay: '1000000',
        maxFeeWei: '100000',
        contracts: [{ address: DEPOSIT_CONTRACT, name: 'Example vault', selectors: [{ selector: '0xb6b55f25', signature: 'deposit(uint256)' }] }],
      },
    ],
  },
};
/** deposit(5) to the listed contract, fully filled (no RPC). */
const depositTx = (nonce: number) => ({
  type: '0x2',
  chainId: `0x${EVM_CHAIN_ID.toString(16)}`,
  nonce: `0x${nonce.toString(16)}`,
  gas: '0x186a0',
  maxFeePerGas: '0x1',
  maxPriorityFeePerGas: '0x1',
  to: DEPOSIT_CONTRACT,
  value: '0x0',
  data: `0xb6b55f25${(5).toString(16).padStart(64, '0')}`,
});

/** The approval window's line for a covered request that is asked only because auto-approve is paused (D971). */
const PAUSED_LINE = '.note.auto-approve-paused';
const PAUSED_TEXT = 'Auto-approve is paused. Approving this turns it back on.';

/** One covered request from a click: auto-signed (the popup opens and closes by itself) or shown for approval. */
async function deposit(page: Page, name: string, nonce: number): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'ethSignTx', depositTx(nonce));
  return popupP;
}

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test('stopping auto-approve in Hana Home stops auto-signing in the open partner tab within about 10 s; signing the device out ends it', async ({ page, context, browserName, google }) => {
    test.setTimeout(240_000);
    ownAccount(google, 'dev');
    const scopeId = `homedev${browserName}`;
    const app = await newApp({ name: 'Devices E2E', scopeId, settings: { autoApprovePolicy: AUTO_POLICY } });
    await openPartner(page, app);
    const addresses = await login(page);
    await waitPersisted(page, addresses.evm);
    await expect.poll(async () => (await walletDirectory(addresses.stellar)).length, { timeout: 15_000 }).toBe(1);

    // The partner tab: Allow, then a covered request signs by itself.
    const consentP = page.waitForEvent('popup');
    await clickAction(page, 'consent', 'requestAutoApprove');
    const consent = await consentP;
    await narrow(consent, 'h9-16-consent-origin', browserName);
    await approve(consent, 'Allow');
    expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
    await consent.close();
    await page.waitForTimeout(800); // the vault polls its window every 0.5 s
    await closeOf(await deposit(page, 'auto1', 0), 10_000);
    expect(await okValue(page, 'auto1')).toMatchObject({ valid: true });

    // Hana Home, in another tab of the same browser: the device, its label and its consent.
    const home = await context.newPage();
    await home.goto(`${AUTH_ORIGIN}/home`);
    await signIn(home);
    // D893: "Devices and auto-approve" is a row under "Your account"; opening its view reads the devices once.
    const devicesRead = home.waitForResponse((r) => r.url() === `${API_URL}/v1/home/devices` && r.request().method() === 'GET');
    await home.locator('#home-open-devices').click();
    await expect(home.getByRole('heading', { level: 1, name: 'Devices and auto-approve' })).toBeVisible();
    expect((await devicesRead).status()).toBe(200);
    const group = home.locator(`#home-devices .home-devices-group[data-scope="${scopeId}"]`);
    const item = group.locator('.home-device');
    await expect(item).toHaveCount(1);
    await expect(group.locator('.home-devices-apps')).toContainText('Devices E2E');
    // The vault's own word for the browser: a family and a system, nothing finer.
    await expect(item.locator('.home-device-name strong')).toHaveText(/^(Chrome|Safari|Firefox|Edge) on (Windows|macOS|Linux)$/u);
    await expect(item.locator('.home-device-name .origin')).toHaveText(new URL(page.url()).origin);
    await expect(item.locator('.home-policy-label')).toHaveText('Deposits to Example vault');
    // D971: on the default limits (the idle limit as long as the session) the device still says when it was last
    // opened or approved, from the time the API stores with the share (here the Allow, a moment ago).
    await expect(item.locator('.home-device-facts > p')).toHaveCount(3);
    // Whatever the day reads as (a run across local midnight says "yesterday"): the line is there, with a time.
    await expect(item.locator('.home-device-facts > p').nth(0)).toHaveText(/^Signed in .+\.$/u);
    await expect(item.locator('.home-device-facts > p').nth(1)).toHaveText(/^Last opened or approved here .+\.$/u);
    await expect(item.locator('.home-device-facts > p').nth(1).locator('time')).toHaveCount(1);
    await expect(home.locator('#home-devices .home-last-used-note').first()).toHaveText('“Last opened or approved here” doesn’t count requests the app signed by itself.');

    // Stop auto-approving: asked first, then one request.
    await item.getByRole('button', { name: 'Stop auto-approving' }).click();
    await expect(home.locator('.home-confirm')).toContainText('Automatic signing stops within about 10 seconds.');
    const stopped = home.waitForResponse((r) => r.url() === `${API_URL}/v1/home/consents/revoke` && r.request().method() === 'POST');
    await home.locator('.home-confirm').getByRole('button', { name: 'Stop auto-approving' }).click();
    expect((await stopped).status()).toBe(200);
    const stoppedAt = Date.now();
    await expect(group.locator('.home-devices-note')).toContainText('Auto-approve stopped.');
    await expect(item).toContainText('Auto-approve is off');

    // The partner tab's next covered request, once its last status read is 10 s old: the approval screen, not a signature.
    await page.bringToFront();
    await page.waitForTimeout(Math.max(0, stoppedAt + 10_500 - Date.now()));
    const shown = await deposit(page, 'after', 1);
    await expect(shown.getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 10_000 });
    expect(Date.now() - stoppedAt).toBeLessThan(25_000);
    // Stopped is not paused: the window doesn't say that an Approve would turn auto-approve back on.
    await expect(shown.locator(PAUSED_LINE)).toHaveCount(0);
    await shown.getByRole('button', { name: 'Reject', exact: true }).click();
    expect(await errorCode(page, 'after')).toBe(4001);

    // Sign out this device: gone from Home, and the partner's next load asks to sign in again.
    await home.bringToFront();
    await item.getByRole('button', { name: 'Sign out this device' }).click();
    await expect(home.locator('.home-confirm')).toContainText('A tab already open there can keep signing for up to about a minute.');
    // The detail is behind "More", which opens from the keyboard.
    await home.locator('.home-confirm summary').focus();
    await home.keyboard.press('Enter');
    await expect(home.locator('.home-confirm details')).toHaveAttribute('open', '');
    await expect(home.locator('.home-confirm details')).toContainText('for up to about a minute, or for up to about 3 minutes while that device can’t reach Journear');
    const signedOut = home.waitForResponse((r) => r.url() === `${API_URL}/v1/home/shares/revoke` && r.request().method() === 'POST');
    await home.locator('.home-confirm').getByRole('button', { name: 'Sign out', exact: true }).click();
    expect((await signedOut).status()).toBe(200);
    await expect(group.locator('.home-devices-note')).toContainText('Signed out.');
    await expect(item).toHaveCount(0);
    const outAt = Date.now();
    // The open partner tab ends by itself at its next periodic read (an app with a policy reads every minute), no reload,
    // no request.
    await page.bringToFront();
    await expect.poll(() => status(page), { timeout: 75_000, intervals: [1000] }).toBe('logged_out');
    expect(Date.now() - outAt).toBeLessThan(75_000);
    // The page is told it was signed out, not that the vault was lost.
    expect(await disconnects(page)).toEqual([{ code: 4900, reason: 'signed_out' }]);
    // And a reload stays signed out.
    await page.reload();
    await waitReady(page);
    expect(await status(page)).toBe('logged_out');
  });
});

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test('auto-approve needs a person (D971): with the API’s time of the last press 2 h 1 min old, the next covered request is asked in the approval window; Approve brings auto-approve back with no sign-out and no new Allow, and the same after a reload', async ({ page, browserName, google }) => {
    test.setTimeout(180_000);
    ownAccount(google, 'idle');
    const app = await newApp({ name: 'Person check E2E', scopeId: `homeidle${browserName}`, settings: { autoApprovePolicy: AUTO_POLICY } });
    await openPartner(page, app);
    const addresses = await login(page);
    await waitPersisted(page, addresses.evm);
    const consentP = page.waitForEvent('popup');
    await clickAction(page, 'consent', 'requestAutoApprove');
    const consent = await consentP;
    await approve(consent, 'Allow');
    expect(await okValue(page, 'consent')).toMatchObject({ granted: true });
    await consent.close();
    await page.waitForTimeout(800); // the vault polls its window every 0.5 s
    await closeOf(await deposit(page, 'auto1', 0), 10_000);
    expect(await okValue(page, 'auto1')).toMatchObject({ valid: true });
    // The API stored the sign-in and the Allow (its own clock), and the auto-signature moved neither.
    const [row] = await shares(app);
    expect(row!.lastOpenedAtMs).not.toBeNull();
    expect(row!.lastApprovedAtMs).toBeGreaterThanOrEqual(row!.lastOpenedAtMs!);
    expect(Date.now() - row!.lastApprovedAtMs!).toBeLessThan(120_000);
    const autoApprove = () => page.evaluate(() => (window as unknown as { e2e: { hana: { autoApproveStatus(): Promise<unknown> } } }).e2e.hana.autoApproveStatus());
    const lastApprovedAgeMs = async () => Date.now() - ((await shares(app))[0]!.lastApprovedAtMs ?? 0);

    /**
     * The paused window at the popup's size and a phone's, light theme: the line is in view with no sideways scroll, and
     * with HANA_SHOTS_DIR (Chromium, the first paused request) saved as `paused-line-{window,phone}-light.png`.
     */
    const pausedShots = async (asked: Page, name: string) => {
      await asked.emulateMedia({ colorScheme: 'light' });
      for (const [size, viewport] of Object.entries({ window: { width: 420, height: 680 }, phone: { width: 390, height: 844 } })) {
        await asked.setViewportSize(viewport);
        await fontsLoaded(asked);
        expect(await asked.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${size}: no sideways scroll`).toBe(true);
        await expect(asked.locator(PAUSED_LINE)).toBeVisible();
        if (SHOTS && browserName === 'chromium' && name === 'asked1') await asked.screenshot({ path: `${SHOTS}/paused-line-${size}-light.png`, fullPage: true, animations: 'disabled' });
      }
    };

    /** A covered request that is asked: the normal approval window (no consent screen), approved by the person. */
    const askedAndApproved = async (name: string, nonce: number) => {
      const asked = await deposit(page, name, nonce);
      await expect(asked.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);
      // The window says why it asks, in one line, and nothing else of auto-approve (no out-of-policy note).
      await expect(asked.locator(PAUSED_LINE)).toHaveText(PAUSED_TEXT);
      await expect(asked.locator(PAUSED_LINE)).toHaveCount(1);
      await expect(asked.locator(PAUSED_LINE)).toBeVisible();
      await expect(asked.locator('.note.out-of-policy')).toHaveCount(0);
      await pausedShots(asked, name);
      await approve(asked);
      expect(await okValue(page, name)).toMatchObject({ valid: true });
      // The press is told to the API at once, whatever the tab's 10-minute window.
      await expect.poll(lastApprovedAgeMs, { timeout: 10_000 }).toBeLessThan(60_000);
      await asked.close().catch(() => undefined);
      await page.waitForTimeout(800);
    };

    // 2 h 1 min with nobody pressing anything (the stored time is moved back: a test can't wait). The vault's last
    // `active` answer is good for 10 s, so the next request is sent after that.
    expect(await ageLastApproved(app, 2 * 3_600_000 + 60_000)).toBe(1);
    await page.waitForTimeout(10_500);
    // Still shown as granted: it now means "will ask once".
    expect(await autoApprove()).not.toBeNull();
    await askedAndApproved('asked1', 1);
    // Auto-approve works again under the same consent: signed with nobody asked.
    await closeOf(await deposit(page, 'auto2', 2), 10_000);
    expect(await okValue(page, 'auto2')).toMatchObject({ valid: true });
    // An ordinary approval (a deposit that sends more than the policy allows, so it is asked with auto-approve on):
    // the out-of-policy note, and no word of a pause.
    const ordinaryP = page.waitForEvent('popup');
    await clickAction(page, 'ordinary', 'ethSignTx', { ...depositTx(9), value: '0x30d40' });
    const ordinary = await ordinaryP;
    await expect(ordinary.getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(ordinary.locator('.note.out-of-policy')).toHaveCount(1);
    await expect(ordinary.locator(PAUSED_LINE)).toHaveCount(0);
    await expect(ordinary.getByText('Auto-approve is paused')).toHaveCount(0);
    await ordinary.getByRole('button', { name: 'Reject', exact: true }).click();
    expect(await errorCode(page, 'ordinary')).toBe(4001);
    await ordinary.close().catch(() => undefined);
    await page.waitForTimeout(800);

    // Again 2 h 1 min with nobody, and the user comes back to the page (a reload: opening the app is no press). Still
    // signed in, auto-approve still shown as granted; the next covered request is asked, once.
    expect(await ageLastApproved(app, 2 * 3_600_000 + 60_000)).toBe(1);
    await page.reload();
    await waitReady(page);
    expect(await status(page)).toBe('logged_in');
    expect(await lastApprovedAgeMs()).toBeGreaterThan(2 * 3_600_000);
    expect(await autoApprove()).not.toBeNull();
    await askedAndApproved('asked2', 3);
    await closeOf(await deposit(page, 'auto3', 4), 10_000);
    expect(await okValue(page, 'auto3')).toMatchObject({ valid: true });

    // Nobody was signed out at any point: the same sign-in (one share, not revoked), no disconnect told to the page,
    // and one more reload is still signed in with auto-approve working.
    expect(await status(page)).toBe('logged_in');
    expect(await disconnects(page)).toEqual([]);
    const after = await shares(app);
    expect(after).toHaveLength(1);
    expect(after[0]!.revoked).toBe(false);
    await page.reload();
    await waitReady(page);
    expect(await status(page)).toBe('logged_in');
    await closeOf(await deposit(page, 'auto4', 5), 10_000);
    expect(await okValue(page, 'auto4')).toMatchObject({ valid: true });
  });
});

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test('signing a device out in Hana Home ends an open tab of an app with no policy within about a minute, by itself', async ({ page, context, browserName, google }) => {
    test.setTimeout(180_000);
    ownAccount(google, 'out');
    const scopeId = `homeout${browserName}`;
    const app = await newApp({ name: 'Sign-out E2E', scopeId });
    // The vault's light share read (POST /v1/vault/share-status) against the real API: every answer it gets.
    const statusAnswers: number[] = [];
    context.on('response', (r) => {
      if (r.url() === `${API_URL}/v1/vault/share-status` && r.request().method() === 'POST') statusAnswers.push(r.status());
    });
    await openPartner(page, app);
    const addresses = await login(page);
    await waitPersisted(page, addresses.evm);
    await expect.poll(async () => (await walletDirectory(addresses.stellar)).length, { timeout: 15_000 }).toBe(1);
    // The open tab signs a message (the approval popup), as the tab of someone holding the device would.
    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'before', 'personalSign', 'before the sign-out');
    await approve(await popupP);
    expect(await okValue(page, 'before')).toMatchObject({ valid: true });

    const home = await context.newPage();
    await home.goto(`${AUTH_ORIGIN}/home`);
    await signIn(home);
    const devicesRead = home.waitForResponse((r) => r.url() === `${API_URL}/v1/home/devices` && r.request().method() === 'GET');
    await home.locator('#home-open-devices').click();
    expect((await devicesRead).status()).toBe(200);
    const group = home.locator(`#home-devices .home-devices-group[data-scope="${scopeId}"]`);
    const item = group.locator('.home-device');
    await expect(item).toHaveCount(1);
    await item.getByRole('button', { name: 'Sign out this device' }).click();
    await expect(home.locator('.home-confirm')).toContainText('A tab already open there can keep signing for up to about a minute.');
    const signedOut = home.waitForResponse((r) => r.url() === `${API_URL}/v1/home/shares/revoke` && r.request().method() === 'POST');
    await home.locator('.home-confirm').getByRole('button', { name: 'Sign out', exact: true }).click();
    expect((await signedOut).status()).toBe(200);
    const outAt = Date.now();
    await expect(group.locator('.home-devices-note')).toContainText('a tab already open there can’t sign after about a minute');

    // The partner tab, shown, ends by itself at its next minute's read: no request, no reload.
    await page.bringToFront();
    await expect.poll(() => status(page), { timeout: 75_000, intervals: [1000] }).toBe('logged_out');
    expect(Date.now() - outAt).toBeLessThan(75_000);
    expect(await disconnects(page)).toEqual([{ code: 4900, reason: 'signed_out' }]);
    // Nothing more can be signed there, and a reload stays signed out.
    await runAction(page, 'after', 'personalSign', 'after the sign-out');
    await errorOf(page, 'after');
    await page.reload();
    await waitReady(page);
    expect(await status(page)).toBe('logged_out');
    // The tab learned it from the light read, which only ever answered 200.
    expect(statusAnswers.length).toBeGreaterThan(0);
    expect(new Set(statusAnswers)).toEqual(new Set([200]));
  });
});

// ---- every screen, over routed answers ----

const ID = (n: number): string => `${String(n).padStart(2, '0')}${'Qx7'.repeat(6)}AB`;
const HOUR = 3_600_000;

/** Answers `GET /v1/home/devices` and the three stops (and their preflights) as the API would to the auth origin. */
async function routeDevices(context: BrowserContext, answer: (method: string, url: URL, body: unknown) => { status: number; body: unknown }): Promise<void> {
  await context.route(new RegExp(`^${API_URL.replace(/[.]/gu, '\\.')}/v1/home/(devices|consents/revoke|shares/revoke|email-sharing/revoke)`, 'u'), async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: HOME_CORS });
    expect(req.headers()['x-hana-home']).toMatch(/^[A-Za-z0-9_-]{200,}$/u);
    const { status: code, body } = answer(req.method(), new URL(req.url()), req.postData() ? JSON.parse(req.postData() as string) : null);
    return route.fulfill({ status: code, headers: { ...HOME_CORS, 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': 'req_e2e' }, body: JSON.stringify(body) });
  });
}

const homeApp = (appId: string, name: string) => ({ appId, name, status: 'active', environment: 'live', origins: [`https://${name.toLowerCase().replace(/[^a-z]+/gu, '')}.example`], logoUrl: null });
const LIST = {
  scopes: [
    { scopeId: 's1', mine: true, coverage: 'shared', googleClientId: 'x', supportId: 'HANA-7K2M-Q9XD', addresses: [], apps: [homeApp('app_sodax1', 'Sodax'), homeApp('app_sodax2', 'Sodax Earn')] },
    { scopeId: 's2', mine: true, coverage: 'shared', googleClientId: 'x', supportId: 'HANA-3F8T-W1NB', addresses: [], apps: [homeApp('app_lumen1', 'Lumen Pay')] },
  ],
  nextCursor: null,
};

function devicesFixture(now: number) {
  const dev = (n: number, over: Record<string, unknown>) => ({
    shareId: ID(n),
    appId: 'app_sodax1',
    partnerOrigin: 'https://sodax.example',
    label: 'Chrome on macOS',
    signedInAtMs: now - 3 * HOUR,
    lastUsedAtMs: now - 20 * 60_000,
    idleUntilMs: now + 100 * 60_000,
    expiresAtMs: now + 9 * HOUR,
    consent: null,
    ...over,
  });
  return {
    s1: {
      scopeId: 's1',
      apps: [
        { appId: 'app_sodax1', name: 'Sodax', status: 'active' },
        { appId: 'app_sodax2', name: 'Sodax Earn', status: 'active' },
      ],
      devices: [
        dev(1, { consent: { consentId: ID(11), label: 'Swaps up to 50 USDC a day on Base, to Sodax’s own contracts', grantedAtMs: now - 2 * HOUR, expiresAtMs: now + HOUR } }),
        dev(2, { label: 'Safari on iOS', partnerOrigin: 'https://earn.sodax.example', appId: 'app_sodax2', lastUsedAtMs: null, signedInAtMs: now - 26 * 60_000, idleUntilMs: now + 94 * 60_000 }),
        dev(3, { label: null, signedInAtMs: now - 8 * HOUR, lastUsedAtMs: now - 7 * HOUR, idleUntilMs: now + 4 * HOUR, expiresAtMs: now + 4 * HOUR }),
      ],
      consents: [],
      email: [{ appId: 'app_sodax1', addresses: ['ada.lovelace@example.com'] }],
      more: false,
      canStop: true,
    },
    s2: {
      scopeId: 's2',
      apps: [{ appId: 'app_lumen1', name: 'Lumen Pay', status: 'active' }],
      devices: [],
      consents: [{ consentId: ID(21), appId: 'app_lumen1', partnerOrigin: 'https://lumenpay.example', label: 'Payments under 10 XLM', grantedAtMs: now - 10 * 60_000, expiresAtMs: now + 50 * 60_000 }],
      email: [],
      more: false,
      canStop: true,
    },
  };
}

test('every screen: devices with their auto-approve and email sharing, each confirmation, after stopping, empty, errors', async ({ page, context, browserName }) => {
  test.setTimeout(240_000);
  const now = Date.now();
  let data = devicesFixture(now);
  let mode: 'list' | 'empty' | 'error' | 'unconfirmed' = 'list';
  let stopAnswer: { status: number; body: unknown } | null = null;
  const stops: { path: string; body: unknown }[] = [];
  await routeApps(context, () => ({ status: 200, body: LIST }));
  await routeDevices(context, (method, url, body) => {
    if (method === 'POST') {
      stops.push({ path: url.pathname, body });
      if (stopAnswer) return stopAnswer;
      const b = body as Record<string, string>;
      if (b.shareId) data = { ...data, s1: { ...data.s1, devices: data.s1.devices.filter((x) => x.shareId !== b.shareId) } };
      if (url.pathname.endsWith('/email-sharing/revoke')) return { status: 200, body: { state: 'declined', revoked: 1 } };
      return { status: 200, body: { revoked: true } };
    }
    if (mode === 'error') return { status: 503, body: { error: 'D1 failed', code: 'home_directory_unavailable', requestId: 'req_e2e' } };
    // A linked account NEAR couldn't confirm (D661): its devices, no stop, no addresses.
    if (mode === 'unconfirmed') return { status: 200, body: { scopes: [{ ...data.s1, email: null, canStop: false }], nextCursor: null } };
    const scope = url.searchParams.get('scopeId');
    if (mode === 'empty') return { status: 200, body: { scopes: scope ? [{ scopeId: scope, apps: [], devices: [], consents: [], email: [], more: false, canStop: true }] : [], nextCursor: null } };
    if (scope === 's1') return { status: 200, body: { scopes: [data.s1], nextCursor: null } };
    if (scope === 's2') return { status: 200, body: { scopes: [data.s2], nextCursor: null } };
    return { status: 200, body: { scopes: [data.s1, data.s2], nextCursor: null } };
  });

  await context.clock.install();
  await page.goto(`${AUTH_ORIGIN}/home`);
  await signIn(page);
  // D893: on the front page, "Devices and auto-approve" is a row under "Your account"; its view is its own page.
  await expect(page.locator('#home-open-devices')).toContainText('Devices and auto-approve');
  // The row is there while the wallets still load, and their arrival redraws the whole front page (renderContent in
  // home-page.ts): the group found before it is not the one in the page after. So the list first, then the scroll.
  await expect(page.locator('#home-mine-list .home-row[data-scope]')).toHaveCount(LIST.scopes.length);
  await page.locator('#home-your-account').scrollIntoViewIfNeeded();
  await shots(page, 'h9-01-front-closed', browserName);

  // Several devices in two apps: labels, origins, times, a consent with the app's own words, an open tab, email shared.
  // Opening the view reads them (once).
  await page.locator('#home-open-devices').click();
  const section = page.locator('#home-devices');
  await expect(section.getByRole('heading', { level: 1, name: 'Devices and auto-approve' })).toBeFocused();
  await expect(section.locator('.home-device')).toHaveCount(4);
  await expect(section.locator('.home-device-name strong')).toHaveText(['Chrome on macOS', 'Safari on iOS', 'A browser (not named)', 'A tab (may be closed)']);
  await expect(section.locator('.home-policy-label').first()).toHaveText('Swaps up to 50 USDC a day on Base, to Sodax’s own contracts');
  await expect(section.locator('.home-email')).toContainText('ada.lovelace@example.com');
  // Partner names are values in the neutral box, never headings.
  await expect(page.getByRole('heading', { name: 'Sodax' })).toHaveCount(0);
  await shots(page, 'h9-02-devices-list', browserName);
  await narrow(page, 'h9-02-devices-list', browserName);

  // Each confirmation.
  await section.locator(`#home-stop-consent-front-${ID(11)}`).click();
  await expect(section.locator('.home-confirm')).toContainText('Stop auto-approving on this device?');
  await shots(page, 'h9-03-confirm-stop-auto-approve', browserName);
  await section.locator(`#home-stop-consent-front-${ID(11)}-confirm-cancel`).click();
  await section.locator(`#home-stop-share-front-${ID(1)}`).click();
  await expect(section.locator('.home-confirm')).toContainText('Sign out this device?');
  await shots(page, 'h9-04-confirm-sign-out', browserName);
  await section.locator(`#home-stop-share-front-${ID(1)}-confirm-cancel`).click();
  await section.locator('#home-stop-email-front-s1-app_sodax1').click();
  await expect(section.locator('.home-confirm')).toContainText('Stop sharing your email with this app?');
  await shots(page, 'h9-05-confirm-stop-email', browserName);
  await section.locator('#home-stop-email-front-s1-app_sodax1-confirm-cancel').click();
  expect(stops).toEqual([]);

  // After stopping: auto-approve, then the device, then email sharing.
  await section.locator(`#home-stop-consent-front-${ID(11)}`).click();
  await section.locator(`#home-stop-consent-front-${ID(11)}-confirm-go`).click();
  await expect(section.locator('#home-devices-note-front-s1')).toContainText('Auto-approve stopped.');
  await shots(page, 'h9-06-after-stop-auto-approve', browserName);
  await section.locator(`#home-stop-share-front-${ID(1)}`).click();
  await section.locator(`#home-stop-share-front-${ID(1)}-confirm-go`).click();
  await expect(section.locator('#home-devices-note-front-s1')).toContainText('Signed out.');
  await expect(section.locator('.home-device')).toHaveCount(3);
  await section.locator('#home-stop-email-front-s1-app_sodax1').click();
  await section.locator('#home-stop-email-front-s1-app_sodax1-confirm-go').click();
  await expect(section.locator('#home-devices-note-front-s1')).toContainText('Your email is no longer shared with this app.');
  await expect(section.locator('.home-email')).toHaveCount(0);
  await shots(page, 'h9-07-after-sign-out-and-stop-email', browserName);
  expect(stops.map((s) => s.path)).toEqual(['/v1/home/consents/revoke', '/v1/home/shares/revoke', '/v1/home/email-sharing/revoke']);

  // A refused stop: Hana's sentence, the code and the request id; the device stays.
  stopAnswer = { status: 404, body: { error: 'Unknown device', code: 'unknown_share', requestId: 'req_e2e' } };
  await section.locator(`#home-stop-share-front-${ID(2)}`).click();
  await section.locator(`#home-stop-share-front-${ID(2)}-confirm-go`).click();
  await expect(section.locator('#home-devices-problem-front')).toContainText('Passport Home couldn’t find that device among yours');
  await expect(section.locator('#home-devices-problem-front')).toContainText('Error code (for support): unknown_share');
  await shots(page, 'h9-08-stop-refused', browserName);
  stopAnswer = null;

  // A wallet's page: its own devices; its email sharing on, in "What these apps get from you" (D901).
  data = devicesFixture(now);
  await page.getByRole('button', { name: 'Your wallets' }).click();
  await page.locator('.home-row[data-scope="s1"]').click();
  await homeTab(page, 'Security');
  await page.locator('#home-app-devices-show').click();
  const appSection = page.locator('#home-app-devices');
  await expect(appSection.locator('.home-device')).toHaveCount(3);
  await expect(appSection.locator('.home-device-app')).toHaveText(['Sodax', 'Sodax Earn', 'Sodax']);
  await expect(appSection.locator('.home-email')).toHaveCount(0);
  const card = page.locator('#home-app-gets');
  await expect(card).toHaveAccessibleName('What these apps get from you');
  await expect(page.locator('#home-app-email-summary')).toHaveText('Your email is shared with Sodax.');
  await expect(card.locator('.home-email')).toHaveCount(0);
  await page.locator('#home-app-email-show').click();
  await expect(page.locator('#home-app-email-title')).toBeFocused();
  await expect(card.locator('.home-email')).toContainText('ada.lovelace@example.com');
  await appSection.scrollIntoViewIfNeeded();
  await shots(page, 'h9-09-app-page-devices-email-on', browserName);
  // Its stop asks first, in the card; Cancel sends nothing; the stop's outcome is said there.
  const emailStops = stops.length;
  await page.locator('#home-stop-email-app-s1-app_sodax1').click();
  await expect(card.locator('.home-confirm')).toContainText('Stop sharing your email with this app?');
  await expect(page.locator('#home-stop-email-app-s1-app_sodax1-confirm-title')).toBeFocused();
  await page.locator('#home-stop-email-app-s1-app_sodax1-confirm-cancel').click();
  expect(stops.length).toBe(emailStops);
  await page.locator('#home-stop-email-app-s1-app_sodax1').click();
  await page.locator('#home-stop-email-app-s1-app_sodax1-confirm-go').click();
  await expect(page.locator('#home-app-email-note')).toContainText('Your email is no longer shared with this app.');
  await expect(page.locator('#home-app-email-note')).toBeFocused();
  await expect(card.locator('.home-email')).toHaveCount(0);
  await expect(page.locator('#home-app-email-summary')).toHaveText('You aren’t sharing your email address with these apps.');
  expect(stops.slice(emailStops).map((x) => x.path)).toEqual(['/v1/home/email-sharing/revoke']);
  expect(stops.slice(emailStops).map((x) => x.body)).toEqual([{ appId: 'app_sodax1' }]);
  await card.scrollIntoViewIfNeeded();
  await shots(page, 'h9-09b-app-page-email-stopped', browserName);
  await page.getByRole('button', { name: 'Your wallets' }).click();

  // An app with email sharing off and only an open tab's auto-approve.
  await page.locator('.home-row[data-scope="s2"]').click();
  await homeTab(page, 'Security');
  await page.locator('#home-app-devices-show').click();
  await expect(page.locator('#home-app-email-summary')).toHaveText('You aren’t sharing your email address with this app.');
  await expect(page.locator('#home-app-gets')).toHaveAccessibleName('What this app gets from you');
  await expect(page.locator('#home-app-devices')).toContainText('A tab (may be closed) on https://lumenpay.example');
  await page.locator('#home-app-devices').scrollIntoViewIfNeeded();
  await shots(page, 'h9-10-app-page-tab-consent-email-off', browserName);
  await page.getByRole('button', { name: 'Your wallets' }).click();

  // Nothing signed in anywhere (the view again: what it showed stays until "Show again").
  mode = 'empty';
  await page.locator('#home-open-devices').click();
  await page.locator('#home-devices-refresh').click();
  await expect(page.locator('#home-devices-empty')).toContainText('No device is signed in to your apps with Journear right now');
  await shots(page, 'h9-11-front-empty', browserName);
  await page.getByRole('button', { name: 'Your wallets' }).click();
  await page.locator('.home-row[data-scope="s2"]').click();
  await homeTab(page, 'Security');
  await page.locator('#home-app-devices-show').click();
  await expect(page.locator('#home-app-devices-empty')).toContainText('No device is signed in to this wallet right now.');
  await shots(page, 'h9-12-app-page-empty', browserName);
  await page.getByRole('button', { name: 'Your wallets' }).click();

  // A linked account Hana couldn't confirm on NEAR: the devices, no stop, no addresses, and why.
  mode = 'unconfirmed';
  await page.locator('#home-open-devices').click();
  await page.locator('#home-devices-refresh').click();
  await expect(page.locator('#home-devices-unconfirmed-front-s1')).toContainText('couldn’t confirm that this sign-in');
  await expect(page.locator('#home-devices button[id^="home-stop-"]')).toHaveCount(0);
  await shots(page, 'h9-15-account-unconfirmed', browserName);

  // The list can't be read.
  mode = 'error';
  await page.locator('#home-devices-refresh').click();
  await expect(page.locator('#home-devices-problem-front')).toContainText('Passport Home is not reachable right now.');
  await shots(page, 'h9-13-list-error', browserName);

  // The sign-in's end: what is on screen stays, a stop sends nothing.
  mode = 'list';
  await context.clock.fastForward(16 * 60_000);
  await expect(page.locator('#home-ended')).toBeVisible();
  const before = stops.length;
  await page.locator('#home-devices-refresh').click();
  await expect(page.locator('#home-devices-problem-front')).toContainText('Your sign-in to Passport Home has ended.');
  expect(stops.length).toBe(before);
  await shots(page, 'h9-14-signed-out-click', browserName);
});

test('`/home?view=devices` opens the devices view after sign-in, with one read; Back goes to “Your wallets” (D893)', async ({ page, context }) => {
  const reads: string[] = [];
  await routeApps(context, () => ({ status: 200, body: LIST }));
  await routeDevices(context, (_m, url) => {
    reads.push(url.search);
    return { status: 200, body: { scopes: [devicesFixture(Date.now()).s1], nextCursor: null } };
  });
  await page.goto(`${AUTH_ORIGIN}/home?view=devices`);
  await signIn(page);
  await expect(page.locator('#home-devices .home-device')).toHaveCount(3);
  expect(reads).toEqual(['']);
  await expect(page.locator('#home-devices-title')).toBeFocused();
  await expect(page).toHaveTitle('Devices and auto-approve – Passport Home');
  expect(page.url()).toBe(`${AUTH_ORIGIN}/home?view=devices`);
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Your wallets' })).toBeVisible();
  expect(page.url()).toBe(`${AUTH_ORIGIN}/home?view=devices`);
  await page.goForward();
  await expect(page.locator('#home-devices .home-device')).toHaveCount(3);
  expect(reads).toEqual(['']);
});

test('the Security tab (D897): one read when it opens, each section’s line without a press, the devices on “Show devices” with no second read; the device card at 320 to 430 px', async ({ page, context }) => {
  const reads: string[] = [];
  const now = Date.now();
  await routeApps(context, () => ({ status: 200, body: LIST }));
  await routeDevices(context, (_m, url) => {
    reads.push(url.search);
    return { status: 200, body: { scopes: [devicesFixture(now).s1], nextCursor: null } };
  });
  await page.goto(`${AUTH_ORIGIN}/home`);
  await signIn(page);
  await page.locator('.home-row[data-scope="s1"]').click();
  expect(reads).toEqual([]);
  await homeTab(page, 'Security');
  // The one read, by itself; the focus stays on the tab.
  const line = page.locator('#home-app-devices-summary');
  await expect(line).toHaveText('Signed in to this wallet in 3 places. 1 of them may sign without asking.');
  // D901: which app gets the email is said in "What these apps get from you", from the same one read.
  await expect(page.locator('#home-app-email-summary')).toHaveText('Your email is shared with Sodax.');
  await expect(line).toBeVisible();
  expect(reads).toEqual(['?scopeId=s1']);
  await expect(page.getByRole('tab', { name: 'Security' })).toBeFocused();
  await expect(page.locator('#home-sign-ins-summary')).toHaveText('The sign-ins that open this wallet.');
  await expect(page.locator('#home-app-devices .home-device')).toHaveCount(0);
  await page.locator('#home-app-devices-show').click();
  await expect(page.locator('#home-app-devices .home-device')).toHaveCount(3);
  await expect(page.locator('#home-app-devices-title')).toBeFocused();
  expect(reads).toEqual(['?scopeId=s1']);
  // A device: its name and site, short dates with the full ones for a screen reader and a tooltip, one line each.
  const card = page.locator('#home-app-devices .home-device').first();
  await expect(card.locator('.home-device-name')).toHaveText('Chrome on macOS on https://sodax.example');
  await expect(card.locator('.home-device-facts > p')).toHaveCount(3);
  await expect(card.locator('.home-device-facts > p').nth(2)).toContainText(/^Signs out by itself (today|tomorrow) at .+ if it isn’t used, and (today|tomorrow) at .+ at the latest\.$/u);
  const time = card.locator('.home-device-facts time').first();
  const full = await time.getAttribute('title');
  expect(full && full.length > 10).toBe(true);
  await expect(card.locator('.home-device-facts .home-when .sr-only').first()).toHaveText(full ?? '');
  await expect(card.locator('.home-policy-label')).toHaveText('Swaps up to 50 USDC a day on Base, to Sodax’s own contracts');
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}: no sideways scroll`).toBe(true);
    // Each site on one line of its own (the fixtures' fit), each date unbroken, the app's words on their own line.
    const lines = await page.evaluate(() =>
      [...document.querySelectorAll('#home-app-devices .home-device-name > .origin, #home-app-devices .home-when > time')].map((el) => {
        const r = el.getClientRects();
        return { text: el.textContent, lines: new Set([...r].map((x) => Math.round(x.top))).size };
      }),
    );
    expect(lines.filter((l) => l.lines !== 1), `${width}: broken over lines`).toEqual([]);
    const words = await page.evaluate(() => {
      const q = document.querySelector('#home-app-devices .home-policy-label') as HTMLElement;
      const card = q.closest('.home-device') as HTMLElement;
      const a = q.getBoundingClientRect();
      const b = card.getBoundingClientRect();
      return { display: getComputedStyle(q).display, inside: a.left >= b.left && a.right <= b.right };
    });
    expect(words, `${width}: the app’s words`).toEqual({ display: 'block', inside: true });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  // Back and Forward read nothing (D901: Security has no entry of its own, so Back goes to the list); the wallet opened
  // again reads once more when Security opens.
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Your wallets' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('tab', { name: 'Security' })).toHaveAttribute('aria-selected', 'true');
  expect(reads).toEqual(['?scopeId=s1']);
  await page.locator('#home-back').click();
  await page.locator('.home-row[data-scope="s1"]').click();
  await homeTab(page, 'Security');
  await expect(line).toBeVisible();
  expect(reads).toEqual(['?scopeId=s1', '?scopeId=s1']);
});
