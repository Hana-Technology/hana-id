// Instant sign-in's step 0 (D982's line of 2026-12-09) on the local stack: the orders a real network gives, with
// POST /v1/login never held until the early check has ended. On sandbox-dev the first sign-in wrote the records and the
// next six each found the wallet but none confirmed it (the lookup was cut at 1 s, the whole check at 2.5 s, and the
// confirm went only when the check had passed before the key), so no early address was ever shown. The other instant
// sign-in specs hold /v1/login until the window has shown what the check found (`holdLogin`), which forces the one
// order in which the old code worked: that hid the race (since D990 those specs delay it by a fixed time instead; the
// sweep and the wrong-record spec still hold it, to scan or stop the sign-in before the key). Here:
//   1. the lookup answers only after the sign-in is done (and after the old 1 s limit): the records still reach
//      `confirmed`, by a session that is not the writer;
//   2. one of the second provider's reads fails once: it is made again, the check passes (`wallet_found`), and the
//      records reach `confirmed`;
//   3. the lookup answers after the old 2.5 s limit but before the key: the page's unconfirmed
//      addresses still come, then `confirmed`.
// In 2 and 3, /v1/login is delayed by a fixed time (a real derivation takes about 5.6 s on sandbox-dev), never held
// until something of the early check happened. Every sign-in that makes the records here is unheld too.
//
// Every partner page here names SDK 0.6.0 (`openOldSdk`): the last SDK with the one-line card "Loading your wallet…".
// From SDK 0.7.0 the card shows nothing in a normal sign-in (quiet-signin-card.spec.ts covers that, with the stack's own SDK).
import type { Page, Route } from '@playwright/test';
import { API_URL, NEAR_RPC_FALLBACK } from '../src/stack.ts';
import { type App, LOGIN_ENDPOINT, closeOf, expect, newApp, okValue, runAction, test, waitPersisted } from './fixtures.ts';
import { card, CONFIRM_MARGIN_MS, control, earlyEvents, googleStart, newSub, openOldSdk, rows, statesOf } from './instant-signin-steps.ts';

const LOOKUP_ENDPOINT = new RegExp(`^${API_URL.replace(/[.]/gu, '\\.')}/v1/wallets/lookup$`, 'u');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Delays every request to `url` on `page` by `ms` (a fixed time, never waiting on anything of the sign-in). */
async function delay(page: Page, url: RegExp, ms: number): Promise<() => Promise<void>> {
  const handler = async (route: Route) => {
    await sleep(ms);
    await route.fallback();
  };
  await page.route(url, handler);
  return () => page.unroute(url, handler);
}

/** One full sign-in with nothing held: the window, the sign-in's answer, the wallet persisted. */
async function signIn(page: Page, name: string): Promise<{ stellar: string; evm: string }> {
  const popup = await googleStart(page, name);
  await closeOf(popup);
  const w = await okValue<{ stellar: string; evm: string }>(page, name);
  await waitPersisted(page, w.evm);
  return w;
}

async function signOut(page: Page, name: string): Promise<void> {
  await runAction(page, name, 'logout');
  await okValue(page, name);
}

/** The first sign-in writes the records (unheld); signed out, and the confirm's margin waited. */
async function written(page: Page, prefix: string): Promise<{ stellar: string; evm: string }> {
  const w = await signIn(page, `${prefix}-1`);
  await expect.poll(() => statesOf(w.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
  await signOut(page, `${prefix}-out1`);
  await page.waitForTimeout(CONFIRM_MARGIN_MS);
  return w;
}

test.describe('step 0: records confirm, and show, on a real network’s order (never retried, D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  let app: App;
  test.beforeEach(async ({ page, google }) => {
    const sub = newSub();
    google.accounts = [{ sub, label: 'S0', email: `e2e-s0-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    app = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
    await openOldSdk(page, app, { unconfirmed: true });
  });
  test.afterEach(async () => {
    await control('/__e2e/instant-signin', { on: false });
  });

  test('1. the lookup answers only after the sign-in is done (past the old 1 s): the records still reach `confirmed`', async ({ page }) => {
    test.setTimeout(120_000);
    const w = await written(page, 'late');
    // The second sign-in: its lookup reaches the API only once the sign-in has answered, and never before 1.5 s.
    let signedIn!: () => void;
    const done = new Promise<void>((r) => (signedIn = r));
    const at: { sent?: number; forwarded?: number; answered?: number } = {};
    const handler = async (route: Route) => {
      at.sent = Date.now();
      // 1.6 s held for a 1.5 s floor: a Node timer may fire a millisecond early by `Date.now()` (seen 2026-12-09: 1499).
      await Promise.all([done, sleep(1_600)]);
      at.forwarded = Date.now();
      await route.fallback();
    };
    await page.route(LOOKUP_ENDPOINT, handler);
    const again = await signIn(page, 'late-2');
    at.answered = Date.now();
    signedIn();
    expect(again).toMatchObject({ stellar: w.stellar, evm: w.evm });
    await expect.poll(() => statesOf(w.evm), { timeout: 20_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
    expect((await rows(w.evm)).every((r) => r.confirmed && !r.confirmerIsWriter)).toBe(true);
    // The order this test is about: the lookup went to the API after the sign-in had answered.
    expect(at.forwarded! >= at.answered!).toBe(true);
    expect(at.forwarded! - at.sent!).toBeGreaterThanOrEqual(1_500);
    // Nothing was shown early in that sign-in (its check had no lookup answer before the key).
    expect(await earlyEvents(page)).toEqual([]);
    await page.unroute(LOOKUP_ENDPOINT, handler);
  });

  test('2. one of the second provider’s reads fails once: made again, and the records reach `confirmed`', async ({ page }) => {
    test.setTimeout(120_000);
    const w = await written(page, 'flaky');
    let fingerprintReads = 0;
    let failed = 0;
    const rpc = async (route: Route) => {
      const body = route.request().postDataJSON() as { method?: string; params?: { method_name?: string } } | null;
      if (body?.method === 'query' && body.params?.method_name === 'get_wallet_fingerprints') {
        fingerprintReads += 1;
        if (failed === 0) {
          failed += 1;
          await route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' });
          return;
        }
      }
      await route.fallback();
    };
    const rpcUrl = new RegExp(`^${NEAR_RPC_FALLBACK.replace(/[.]/gu, '\\.')}/?$`, 'u');
    await page.route(rpcUrl, rpc);
    // A fixed time for the derivation, as on a real network; nothing waits for the check.
    const undelay = await delay(page, LOGIN_ENDPOINT, 5_000);
    const again = await signIn(page, 'flaky-2');
    await undelay();
    await page.unroute(rpcUrl, rpc);
    expect(again).toMatchObject({ evm: w.evm });
    expect(failed).toBe(1);
    // The failed read was made again (no timing asserted: whether the check also ended before the key depends on the
    // machine's load, so `wallet_found` is not asserted here; the unit tests pin the retry's result).
    expect(fingerprintReads).toBeGreaterThanOrEqual(2);
    await expect.poll(() => statesOf(w.evm), { timeout: 20_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
  });

  test('3. the lookup answers after the old 2.5 s limit, before the key: the page’s addresses still come, then `confirmed`', async ({ page }) => {
    test.setTimeout(150_000);
    const w = await written(page, 'slow');
    // The second sign-in confirms (unheld), as the product does.
    await signIn(page, 'slow-2');
    await expect.poll(() => statesOf(w.evm), { timeout: 20_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
    await signOut(page, 'slow-out2');
    // The third: the lookup 3 s, the derivation a fixed 9 s (both from their own request; neither waits on the other).
    const unLookup = await delay(page, LOOKUP_ENDPOINT, 3_000);
    const unLogin = await delay(page, LOGIN_ENDPOINT, 9_000);
    const from = (await earlyEvents(page)).length;
    const popup = await googleStart(page, 'slow-3');
    // D990: the window closes itself at the chain step; Journear's card shows its one line (D1009: no address).
    await closeOf(popup);
    await expect(card(page)).toHaveText('Loading your wallet…', { timeout: 15_000 });
    // Before the key: the sign-in has not answered yet.
    expect(await page.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
    await expect.poll(async () => (await earlyEvents(page)).slice(from).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
    expect(await okValue(page, 'slow-3')).toMatchObject({ stellar: w.stellar, evm: w.evm });
    await unLookup();
    await unLogin();
    await expect.poll(async () => (await earlyEvents(page)).slice(from).map((e) => e.name)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
    expect((await earlyEvents(page)).slice(from)[1]).toMatchObject({ outcome: 'confirmed' });
  });
});
