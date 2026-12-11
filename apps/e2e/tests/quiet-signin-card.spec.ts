// Quiet sign-in piece 3 (D1009, docs/quiet-signin-spec.md section 5), in a real browser with the real vault, sign-in
// window, SDK and API Worker: Journear's card (the vault frame's button, 320 × 72 px) after the sign-in window closed.
//
// - A page whose SDK is older than the quiet one (0.7.0): the one line "Loading your wallet…", then hidden. Checked for
//   a page that names 0.6.0, 0.0.0, 0.3.1 and 0.5.3.
// - A page whose SDK is 0.7.0 or later: nothing in a normal sign-in; "Almost ready…" when the page asks again; "Taking a bit
//   longer…" 12 s after the window left; "Sign-in didn’t finish." with "Try again"; "Sign-in stopped." with "Sign in
//   again". No address, shortened or whole, in any of them.
// - A copy warning an older vault left owed (D997) is still shown at the next start, until tapped; the saved copies of
//   addresses (D992) and the "ask again" entries (D996) a browser still holds are deleted at a vault start.
//
// The quiet page is the SDK this stack builds, unchanged, once the packages are 0.7.0 (`QUIET_PAGE`, `OWN_SDK_QUIET`
// in instant-signin-steps.ts); in a build from before the release commit it is a page that NAMES 0.7.0 in its hello
// (`nameSdk`). The older SDKs are always pages that name their version: exactly what a page lying about its version
// would do, which is why the version may change only the card. One case keeps a page naming a version newer than its
// code.
//
// With HANA_SHOTS_DIR=<dir> each state is saved there as `quiet-<state>.png`: the vault frame as the partner page shows
// it, for the Tech Lead's wording table. POST /v1/login is delayed by a fixed time, as a real derivation takes, or
// answered with an error after that time; never held on the test's own steps.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { type App, LOGIN_ENDPOINT, VAULT_FRAME, clickAction, closeOf, expect, newApp, okValue, openPartner, peek, runAction, settled, test, vaultFrame, waitPersisted } from './fixtures.ts';
import { OLD_SDK, OWN_SDK_QUIET, QUIET_PAGE, QUIET_SDK, card, cardShots, control, delay, earlyEvents, forge, googleStart, nameSdk, namedSdk, newSub, otherDevice, securityEvents, short, stages, statesOf, vaultMarks, watchCard, writeAndConfirm } from './instant-signin-steps.ts';

const DERIVE_MS = 5_000;
/** What the quiet page names: nothing (the stack's own SDK) once the packages are quiet, else the quiet version. */
const QUIET = QUIET_PAGE;
/** A version later than any package here: a page that names it is quiet too. */
const NEWER = '0.8.0';
/** How the titles call it. */
const QUIET_NAME = OWN_SDK_QUIET ? `this stack’s own SDK (${QUIET_SDK} or later)` : `a page naming SDK ${QUIET_SDK}`;
const STOP_TEXT = 'Sign-in stopped. We stopped it to keep your wallet safe. No money was moved.';
const NOTICE = 'If you copied an address just now, don’t use it.';
const SHOTS = process.env.HANA_SHOTS_DIR;

type Wallet = { stellar: string; evm: string; near?: string };


/** The vault frame as the partner page shows it; for a state with nothing on show, the page's corner where it would be. */
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const path = join(SHOTS, `quiet-${name}.png`);
  const frame = page.locator(VAULT_FRAME);
  if (await frame.isVisible()) await frame.screenshot({ path, animations: 'disabled' });
  else await page.screenshot({ path, animations: 'disabled' });
}

/** The card on show fits its frame unclipped: 320 × 72 px, each part wholly inside it, one under the other. */
async function expectCardFits(page: Page): Promise<void> {
  const m = await vaultFrame(page).evaluate(() => {
    const b = document.querySelector<HTMLButtonElement>('button.jp-launcher')!;
    const parts = [...(b.firstElementChild?.children ?? [])].map((k) => {
      const r = k.getBoundingClientRect();
      return { text: (k.textContent ?? '').slice(0, 40), top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    return { frame: { w: window.innerWidth, h: window.innerHeight }, button: { scrollH: b.scrollHeight, clientH: b.clientHeight, scrollW: b.scrollWidth, clientW: b.clientWidth }, parts };
  });
  expect(m.frame).toEqual({ w: 320, h: 72 });
  expect(m.parts.length).toBeGreaterThan(0);
  expect(m.button.scrollH, JSON.stringify(m)).toBeLessThanOrEqual(m.button.clientH);
  expect(m.button.scrollW, JSON.stringify(m)).toBeLessThanOrEqual(m.button.clientW);
  for (const part of m.parts) {
    expect(part.top, part.text).toBeGreaterThanOrEqual(0);
    expect(part.bottom, part.text).toBeLessThanOrEqual(72);
    expect(part.left, part.text).toBeGreaterThanOrEqual(0);
    expect(part.right, part.text).toBeLessThanOrEqual(320);
  }
  for (let k = 1; k < m.parts.length; k++) expect(m.parts[k]!.top, m.parts[k]!.text).toBeGreaterThanOrEqual(m.parts[k - 1]!.bottom - 0.5);
}

/** What the page was told about the frame's button (the SDK's `launcher` events), as text. */
const launcherTold = (page: Page): Promise<string[]> =>
  page.evaluate(() => ((window as any).e2e.events as { name: string; data: unknown }[]).filter((e) => e.name === 'launcher').map((e) => JSON.stringify(e.data)));

/** Every key of the vault frame's record store. */
const storeKeys = (page: Page): Promise<string[]> =>
  vaultFrame(page).evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('hana-vault');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('records')) {
            db.close();
            resolve([]);
            return;
          }
          const all = db.transaction('records', 'readonly').objectStore('records').getAllKeys();
          all.onsuccess = () => {
            db.close();
            resolve((all.result as string[]).map(String).sort());
          };
          all.onerror = () => reject(all.error);
        };
      }),
  );
const storePut = (page: Page, entries: [string, unknown][]): Promise<void> =>
  vaultFrame(page).evaluate(
    (list) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('hana-vault');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('records', 'readwrite');
          for (const [k, v] of list) tx.objectStore('records').put(v, k);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    entries,
  );

test.describe('the quiet card; never retried (D985)', () => {
  // What the card shows and when is an ordering guard: a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  let app: App;
  let sub: string;
  test.beforeEach(async ({ google }) => {
    sub = newSub();
    google.accounts = [{ sub, label: 'QC', email: `e2e-qc-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    app = await newApp({ loginMethods: 'google,email' });
  });

  /** A page of `app` naming `sdk` (or its SDK's own version), its card watched from the start. */
  async function open(context: BrowserContext, sdk: string | null, a: App = app, unconfirmed = false): Promise<Page> {
    const page = await context.newPage();
    if (sdk !== null) await nameSdk(page, sdk);
    expect(await openPartner(page, a, unconfirmed ? { unconfirmed: true } : {})).toBe('ok');
    expect(await namedSdk(page)).toBe(sdk);
    await watchCard(page);
    return page;
  }

  test('older SDKs (pages naming 0.6.0, 0.0.0, 0.3.1 and 0.5.3): the one line “Loading your wallet…”, then hidden', async ({ context }) => {
    test.setTimeout(180_000);
    for (const sdk of [OLD_SDK, '0.0.0', '0.3.1', '0.5.3']) {
      const page = await open(context, sdk);
      const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
      const popup = await googleStart(page, 'in');
      await closeOf(popup);
      expect((await peek(page, 'in'))?.state).toBe('pending');
      await expect(card(page)).toHaveAttribute('data-card', 'loading');
      await expect(card(page)).toHaveText('Loading your wallet…');
      await expectCardFits(page);
      await shot(page, `old-sdk-${sdk}-loading`);
      const w = await okValue<Wallet>(page, 'in');
      await undelay();
      await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'loading|Loading your wallet…', 'hidden']);
      // The page was told the same fixed words, then that the button is gone; no address in either.
      const told = (await launcherTold(page)).join('\n');
      expect(told).toContain('Loading your wallet…');
      expect(told.toLowerCase()).not.toContain(w.evm.slice(2, 10).toLowerCase());
      await waitPersisted(page, w.evm);
      await runAction(page, 'out', 'logout');
      await okValue(page, 'out');
      await page.close();
    }
  });

  test(`${QUIET_NAME}, a normal sign-in: nothing is drawn and the page is told nothing, from the window closing to the wallet`, async ({ context }) => {
    const page = await open(context, QUIET);
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const popup = await googleStart(page, 'in');
    await closeOf(popup);
    expect((await peek(page, 'in'))?.state).toBe('pending');
    expect(await stages(page)).toContain('chain');
    // Half the wait gone, the wallet still loading: no card.
    await page.waitForTimeout(2_000);
    expect((await peek(page, 'in'))?.state).toBe('pending');
    await expect(page.locator(VAULT_FRAME)).toBeHidden();
    await shot(page, 'new-sdk-normal-nothing');
    const w = await okValue<Wallet>(page, 'in');
    await undelay();
    expect(w.evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);
    await page.waitForTimeout(500);
    expect(await cardShots(page)).toEqual(['hidden']);
    expect(await launcherTold(page)).toEqual([]);
    // The two marks the measurement reads (the vault's clock): the window leaving, then the wallet.
    const marks = await vaultMarks(page, ['hana-early:window-left', 'hana-early:wallet-ready']);
    expect(marks['hana-early:window-left']).not.toBeNull();
    expect(marks['hana-early:wallet-ready']!).toBeGreaterThan(marks['hana-early:window-left']!);
  });

  test(`${QUIET_NAME}, the page asks again while the wallet loads: “Almost ready…”, then hidden`, async ({ context }) => {
    const page = await open(context, QUIET);
    const undelay = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const popup = await googleStart(page, 'first');
    await closeOf(popup);
    await page.waitForTimeout(500);
    expect(await cardShots(page)).toEqual(['hidden']);
    await clickAction(page, 'second', 'login');
    await expect(card(page)).toHaveAttribute('data-card', 'almost-ready');
    await expect(card(page)).toHaveText('Almost ready…');
    await expectCardFits(page);
    await shot(page, 'new-sdk-almost-ready');
    const first = await okValue<Wallet>(page, 'first');
    expect(await okValue<Wallet>(page, 'second')).toEqual(first);
    await undelay();
    await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'almost-ready|Almost ready…', 'hidden']);
  });

  test(`${QUIET_NAME}, still loading 12 s after the window left: “Taking a bit longer…”, not before; then hidden`, async ({ context }) => {
    test.setTimeout(90_000);
    const page = await open(context, QUIET);
    const undelay = await delay(page, LOGIN_ENDPOINT, 17_000);
    const popup = await googleStart(page, 'slow');
    await closeOf(popup);
    const leftAt = Date.now();
    // Well inside the 12 s: nothing.
    await page.waitForTimeout(8_000);
    expect(await cardShots(page)).toEqual(['hidden']);
    await expect(card(page)).toHaveAttribute('data-card', 'slow', { timeout: 15_000 });
    expect(Date.now() - leftAt).toBeGreaterThan(11_000);
    await expect(card(page)).toHaveText('Taking a bit longer…');
    await expectCardFits(page);
    await shot(page, 'new-sdk-slow');
    await okValue(page, 'slow', 40_000);
    await undelay();
    await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'slow|Taking a bit longer…', 'hidden']);
  });

  test(`${QUIET_NAME}, a failure after the window left: “Sign-in didn’t finish.” with “Try again”, the first thing the card shows; the tap opens a fresh sign-in window that signs in`, async ({ context }) => {
    test.setTimeout(90_000);
    const page = await open(context, QUIET);
    const undelay = await delay(page, LOGIN_ENDPOINT, 3_000, { status: 503, body: { error: 'unavailable', message: 'unavailable' } });
    let windows = 0;
    page.on('popup', () => void (windows += 1));
    const popup = await googleStart(page, 'fails');
    await closeOf(popup);
    expect((await settled(page, 'fails', 60_000)).state).toBe('error');
    await undelay();
    await expect(card(page)).toHaveAttribute('data-card', 'failed', { timeout: 15_000 });
    await expect(card(page)).toHaveText('Sign-in didn’t finish.Try again');
    // The page is told the label's fixed words.
    expect((await launcherTold(page)).join('\n')).toContain('Try signing in again');
    await expectCardFits(page);
    await shot(page, 'new-sdk-failed');
    expect(await cardShots(page)).toEqual(['hidden', 'failed|Sign-in didn’t finish.|Try again']);
    await page.waitForTimeout(1_500);
    expect(windows).toBe(1);
    const undelay2 = await delay(page, LOGIN_ENDPOINT, DERIVE_MS);
    const again = page.waitForEvent('popup');
    await card(page).click();
    const popup2 = await again;
    expect(popup2.url()).toMatch(/\/login\?from=vault/u);
    await popup2.click('#continue-google');
    await popup2.waitForURL(/accounts\.google\.com/u);
    await popup2.click('#account-0');
    await closeOf(popup2);
    await expect.poll(() => page.evaluate(() => (window as any).e2e.status()), { timeout: 20_000 }).toBe('logged_in');
    await undelay2();
    await expect.poll(() => cardShots(page), { timeout: 10_000 }).toEqual(['hidden', 'failed|Sign-in didn’t finish.|Try again', 'hidden']);
  });

  // Passkey piece 6-5b (docs/passkey-spec.md "A removed passkey's open sessions"; D1017 line 9, without D1027's P: D1044): the API
  // answers the sign-in's relay `409 session_cut_off` (the contract's refusal of a session opened before a sign-in of
  // its wallet was removed: a passkey's removal taking force, or any unlink, so a Google or email sign-in can meet it). The real API code is the stack's; only its answer is replaced, after the window left.
  for (const [who, sdk] of [
    [QUIET_NAME, QUIET],
    [`a page naming SDK ${OLD_SDK}`, OLD_SDK],
  ] as const) {
    test(`${who}, a session cut off by a removal after the window left: “A sign-in was removed.” with “Sign in again”; the tap opens a fresh sign-in window that signs in`, async ({ context }) => {
      test.setTimeout(90_000);
      const page = await open(context, sdk);
      const undelay = await delay(page, LOGIN_ENDPOINT, 3_000, { status: 409, body: { error: 'This session was opened before a sign-in was removed, sign in again', code: 'session_cut_off' } });
      let windows = 0;
      page.on('popup', () => void (windows += 1));
      const popup = await googleStart(page, 'cut');
      await closeOf(popup);
      const result = await settled(page, 'cut', 60_000);
      expect(result.state).toBe('error');
      // No new error code for the page: the code this answer had before, with D1017's words.
      expect(JSON.stringify(result)).toContain('"message":"A sign-in was removed."');
      expect(JSON.stringify(result)).not.toMatch(/was moved/iu);
      expect(JSON.stringify(result)).toContain('"reason":"session_cut_off"');
      await undelay();
      await expect(card(page)).toHaveAttribute('data-card', 'removed', { timeout: 15_000 });
      await expect(card(page)).toHaveText('A sign-in was removed.Sign in again');
      // The page is told fixed words.
      expect((await launcherTold(page)).join('\n')).toContain('Sign in again');
      await expectCardFits(page);
      if (sdk === QUIET) {
        await shot(page, 'removed-card');
        if (SHOTS) {
          await page.screenshot({ path: join(SHOTS, 'quiet-removed-desktop.png'), animations: 'disabled' });
          const was = page.viewportSize()!;
          await page.setViewportSize({ width: 360, height: 740 });
          await expectCardFits(page);
          await page.screenshot({ path: join(SHOTS, 'quiet-removed-narrow.png'), animations: 'disabled' });
          await page.setViewportSize(was);
        }
      }
      expect((await cardShots(page)).at(-1)).toBe('removed|A sign-in was removed.|Sign in again');
      await page.waitForTimeout(1_500);
      expect(windows).toBe(1);
      const again = page.waitForEvent('popup');
      await card(page).click();
      const popup2 = await again;
      expect(popup2.url()).toMatch(/\/login\?from=vault/u);
      await popup2.click('#continue-google');
      await popup2.waitForURL(/accounts\.google\.com/u);
      await popup2.click('#account-0');
      await closeOf(popup2);
      await expect.poll(() => page.evaluate(() => (window as any).e2e.status()), { timeout: 20_000 }).toBe('logged_in');
      await expect.poll(async () => (await cardShots(page)).at(-1), { timeout: 10_000 }).toBe('hidden');
    });
  }

  test('a copy warning an older vault left owed is shown at the next start until tapped, for either SDK; saved copies and “ask again” entries are deleted at the start', async ({ context }) => {
    test.setTimeout(120_000);
    // A sign-in first, so the vault's store exists and names this app's keys.
    const first = await open(context, null);
    const popup = await googleStart(first, 'in');
    await closeOf(popup);
    const w = await okValue<Wallet>(first, 'in');
    await waitPersisted(first, w.evm);
    const record = (await storeKeys(first)).find((k) => /\|0$/u.test(k) && !/^(copy|own|ask)\|/u.test(k));
    expect(record, 'the session’s record').toBeTruthy();
    // A sign-in wrote none of the three kinds.
    expect((await storeKeys(first)).filter((k) => /^(copy|own|ask)\|/u.test(k))).toEqual([]);
    await runAction(first, 'out', 'logout');
    await okValue(first, 'out');
    const scopeKey = record!.replace(/\|0$/u, '');
    for (const sdk of [OLD_SDK, QUIET]) {
      const owed = `copy|${scopeKey}|${'a1'.repeat(16)}`;
      await storePut(first, [
        [owed, { v: 1, t: 'copy-warning', sinceMs: Date.now() - 3_600_000 }],
        [`own|${scopeKey}|${'b2'.repeat(32)}`, { v: 1, t: 'saved-lines', savedAtMs: Date.now() }],
        [`ask|${record}`, { v: 1, t: 'ask-again', sinceMs: Date.now() }],
      ]);
      const page = await open(context, sdk);
      await expect(card(page)).toHaveAttribute('data-card', 'copy-warning', { timeout: 15_000 });
      await expect(card(page)).toHaveText(NOTICE);
      await expectCardFits(page);
      await shot(page, `owed-copy-notice-${sdk === null ? 'old-sdk' : 'new-sdk'}`);
      expect((await launcherTold(page)).join('\n')).toContain(NOTICE);
      // Still there a moment later; the entries of the removed kinds are gone already.
      await page.waitForTimeout(1_000);
      await expect(card(page)).toHaveText(NOTICE);
      await expect.poll(() => storeKeys(page).then((ks) => ks.filter((k) => /^(own|ask)\|/u.test(k)))).toEqual([]);
      expect(await storeKeys(page)).toContain(owed);
      await card(page).click();
      await expect(page.locator(VAULT_FRAME)).toBeHidden();
      await expect.poll(() => storeKeys(page).then((ks) => ks.filter((k) => /^(copy|own|ask)\|/u.test(k)))).toEqual([]);
      await page.close();
    }
  });
});

test.describe('the quiet card and a wrong record; never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  // A wallet whose EVM record names another address, in D1 and on chain (instant-signin-wrong-record.spec.ts has the
  // whole case); the sign-in under test runs on another browser profile, its page naming SDK 0.7.0.
  for (const asks of [true, false]) {
    test(
      asks
        ? 'the page was sent the address: the sign-in stops, “Sign-in stopped.” with “Sign in again”, the first thing the card shows'
        : 'the page was sent nothing: the sign-in finishes, the card shows nothing, and staff still get the mismatch',
      async ({ page, google, context }) => {
        test.setTimeout(180_000);
        const sub = newSub();
        google.accounts = [{ sub, label: 'QW', email: `e2e-qw-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
        await control('/__e2e/instant-signin', { on: true });
        let device: BrowserContext | null = null;
        try {
          const scopeId = `qc${Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => 'hjkmnpqrstuvwxyz'[x % 16]).join('')}`;
          const app = await newApp({ scopeId, loginMethods: 'google,email', earlyAddresses: true });
          await openPartner(page, app, { unconfirmed: true });
          const wallet = await writeAndConfirm(page, 'mk');
          const planted = await forge(wallet.evm, 'evm', true);
          expect(planted.toLowerCase()).not.toBe(wallet.evm.toLowerCase());

          device = await otherDevice(context, google);
          const pageB = await device.newPage();
          // A page naming a version newer than its code: the version changes only the card.
          await nameSdk(pageB, NEWER);
          expect(await openPartner(pageB, app, asks ? { unconfirmed: true } : {})).toBe('ok');
          expect(await namedSdk(pageB)).toBe(NEWER);
          await watchCard(pageB);
          const undelay = await delay(pageB, LOGIN_ENDPOINT, 6_000);
          const popup = await googleStart(pageB, 'in');
          await closeOf(popup);
          if (asks) {
            await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
            expect((await earlyEvents(pageB))[0]!.chains!.evm).toEqual({ address: planted, display: short('evm', planted) });
            // Nothing in the card while the wallet loads, the planted address least of all.
            expect(await cardShots(pageB)).toEqual(['hidden']);
            const failed = await settled(pageB, 'in');
            expect(failed).toMatchObject({ state: 'error', code: 'wallet_check_failed', message: STOP_TEXT });
            await undelay();
            await expect(card(pageB)).toHaveAttribute('data-card', 'stopped', { timeout: 15_000 });
            await expect(card(pageB)).toHaveText('Sign-in stopped.Sign in again');
            expect((await launcherTold(pageB)).join('\n')).toContain('Sign-in stopped');
            await expectCardFits(pageB);
            await shot(pageB, 'new-sdk-stopped');
            expect(await cardShots(pageB)).toEqual(['hidden', 'stopped|Sign-in stopped.|Sign in again']);
            expect(await pageB.evaluate(() => (window as any).e2e.status())).toBe('logged_out');
            await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.outcome ?? e.name)).toEqual(['unconfirmedAddresses', 'discard']);
            const mismatch = async () => (await securityEvents(app.appId)).find((e) => e.kind === 'fingerprint_mismatch')?.detail;
            await expect.poll(mismatch, { timeout: 15_000 }).toMatchObject({ chain: 'evm', sentToPage: true });
          } else {
            const got = await okValue<Wallet>(pageB, 'in', 40_000);
            await undelay();
            // The key's own address, never the planted one; nothing shown, nothing told.
            expect(got.evm).toBe(wallet.evm);
            expect(await earlyEvents(pageB)).toEqual([]);
            await pageB.waitForTimeout(500);
            expect(await cardShots(pageB)).toEqual(['hidden']);
            expect(await pageB.evaluate(() => (window as any).e2e.status())).toBe('logged_in');
            // The record is still withdrawn and staff still told, though no page was stopped.
            await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:withdrawn', 'near:confirmed']);
            const mismatch = async () => (await securityEvents(app.appId)).find((e) => e.kind === 'fingerprint_mismatch')?.detail;
            await expect.poll(mismatch, { timeout: 15_000 }).toMatchObject({ chain: 'evm', sentToPage: false });
            expect((await securityEvents(app.appId)).filter((e) => e.kind === 'early_addresses_discarded')).toEqual([]);
          }
          // No form of either address was ever in the card.
          const drawn = (await cardShots(pageB)).join('\n').toLowerCase();
          for (const a of [planted, wallet.evm]) for (const f of [a.toLowerCase(), short('evm', a).toLowerCase(), a.slice(2, 10).toLowerCase()]) expect(drawn).not.toContain(f);
        } finally {
          await device?.close().catch(() => undefined);
          await control('/__e2e/instant-signin', { on: false });
        }
      },
    );
  }
});
