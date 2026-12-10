// Instant sign-in end to end with a WRONG record (D982 piece 7): the stop, then a normal sign-in; and Passport Home's
// withdrawal.
//
// The wallet's records are made the product's way (instant-signin-steps.ts `writeAndConfirm`: a first sign-in writes
// them, a second, different one confirms them). Then the stack's test-only control `/__e2e/fingerprint-forge` (a route
// of the Node test stack, apps/e2e/src/server/api.ts, which the deployed Worker doesn't have) plants another address
// in two of them, as a bad restore, a compromised API or someone writing to D1 could:
//
//   - EVM, in D1 AND on chain (the entry recomputed from the planted address and the row's own salt): the worst case,
//     a record both NEAR providers verify, so the opted-in page is sent it;
//   - Stellar, in D1 only: the record doesn't recompute to what both providers hold, so it is never shown, and the
//     vault reports it (`fingerprint_record_unverified`).
//
// The sign-in under test runs on another browser profile that never held the wallet (all of it recorded: surfaces.ts):
// the page gets `unconfirmedAddresses` with the planted EVM address (D990: the window closed itself at the chain step;
// D1009: Journear's card shows one line of words and no address); once the key derives the real address the sign-in
// stops (`wallet_check_failed`, the card's "Sign-in stopped." and "Sign in again"), the page gets `unconfirmedAddressesEnd` with `discard`, no
// session is left (on the chain, in the page, after a reload), the EVM record is withdrawn and staff get
// `fingerprint_mismatch`; the planted addresses are on no surface but the page's two events. The next sign-in shows no
// address for EVM or Stellar to the page (NEAR's only) and signs in with the wallet's own addresses.
//
// Every partner page here names SDK 0.6.0 (`openOldSdk`): the last SDK with the one-line card "Loading your wallet…".
// From SDK 0.7.0 the card shows nothing in a normal sign-in (quiet-signin-card.spec.ts covers that, with the stack's own SDK).
import type { BrowserContext, Page, Request } from '@playwright/test';
import { API_URL, AUTH_ORIGIN, GOOGLE_CLIENT_ID, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { LOGIN_ENDPOINT, chooseAccount, closeOf, expect, newApp, okValue, settled, test } from './fixtures.ts';
import { routeApps } from './home-steps.ts';
import { card, control, delay, earlyEvents, forge, googleStart, newSub, openOldSdk, otherDevice, securityEvents, short, statesOf, writeAndConfirm } from './instant-signin-steps.ts';
import { type Needle, type Record_, allowEvents, dumpSurfaces, findAddresses, needlesFor, recordSurfaces, watchContext } from './surfaces.ts';

/** login()'s error (the card shows its heading and button only). */
const STOP_TEXT = 'Sign-in stopped. We stopped it to keep your wallet safe. No money was moved.';
/** A real derivation's time, as a fixed delay (never a hold until the early check ended). */
const DERIVE_MS = 6_000;

/**
 * The planted addresses may be in `data.addresses` of an `unconfirmedAddresses` event on the page's port when it is
 * exactly one of `expected`, and nowhere else at all, in no form: not in the rest of that event, not in its End, not in
 * the window's markup (its lines are gone after the stop), not on any other surface.
 */
const onlyTheEvents = (records: readonly Record_[], expected: Record<string, string>[]): Record_[] => allowEvents(records, { pageOrigin: PARTNER_ORIGIN, vaultOrigin: VAULT_ORIGIN, expected });

async function chainSessions(sub: string): Promise<number> {
  const r = await fetch(`${API_URL}/__e2e/chain?sub=${encodeURIComponent(sub)}`);
  return ((await r.json()) as { sessions: number }).sessions;
}

test.describe('never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('a wrong record: the page’s event, then the stop (wallet_check_failed, discard, no session), the record withdrawn and staff alerted; the next sign-in sends the page no address for it and signs in normally', async ({ page, google, context }) => {
    test.setTimeout(150_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'WR', email: `e2e-wr-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    let device: BrowserContext | null = null;
    try {
      // Its own scope: on a reused stack the shared scope's withdrawals in the hour would reach D986's hold, and the
      // row would be `disputed` instead.
      const scopeId = `wr${Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => 'hjkmnpqrstuvwxyz'[x % 16]).join('')}`;
      const app = await newApp({ scopeId, loginMethods: 'google,email', earlyAddresses: true });
      await openOldSdk(page, app, { unconfirmed: true });
      const wallet = await writeAndConfirm(page, 'mk');
      const planted = { evm: await forge(wallet.evm, 'evm', true), stellar: await forge(wallet.evm, 'stellar', false) };
      expect(planted.evm.toLowerCase()).not.toBe(wallet.evm.toLowerCase());
      const needles: Needle[] = [needlesFor('evm', planted.evm), needlesFor('stellar', planted.stellar)];
      const sessionsBefore = await chainSessions(sub);

      device = await otherDevice(context, google);
      await recordSurfaces(device);
      const seen = watchContext(device);
      const pageB = await device.newPage();
      await openOldSdk(pageB, app, { unconfirmed: true });

      // The stopped sign-in: the planted address in the page's event; Journear's card (D990: the window has closed
      // itself at the chain step) shows its one line and no address. /v1/login is delayed by a fixed time, as a
      // derivation takes.
      let undelay = await delay(pageB, LOGIN_ENDPOINT, DERIVE_MS);
      let popup = await googleStart(pageB, 'stopped');
      await closeOf(popup);
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
      await expect(card(pageB)).toHaveText('Loading your wallet…');
      const [start] = await earlyEvents(pageB);
      expect(start!.chains).toEqual({ evm: { address: planted.evm, display: short('evm', planted.evm) }, near: { address: wallet.near, display: short('near', wallet.near) } });
      // The stop: the card's heading and button (the frame can't grow), login()'s error the full words.
      await expect(card(pageB)).toHaveAttribute('data-card', 'stopped', { timeout: 20_000 });
      await expect(card(pageB)).toHaveText('Sign-in stopped.Sign in again');
      const failed = await settled(pageB, 'stopped');
      expect(failed).toMatchObject({ state: 'error', code: 'wallet_check_failed', message: STOP_TEXT });
      await undelay();
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.outcome ?? e.name)).toEqual(['unconfirmedAddresses', 'discard']);
      expect((await earlyEvents(pageB))[1]!.attempt).toBe(start!.attempt);
      // No key, no session: not on the page, not on chain, not after a reload.
      expect(await pageB.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
      expect(await pageB.evaluate(() => (window as any).e2e.status())).toBe('logged_out');
      await expect.poll(() => chainSessions(sub), { timeout: 15_000 }).toBe(sessionsBefore);
      // The record: EVM withdrawn (its own scope, so no D986 hold); staff alerted for both chains.
      await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:withdrawn', 'near:confirmed']);
      await expect
        .poll(async () => (await securityEvents(app.appId)).map((e) => `${e.kind}:${String(e.detail.chain)}`).sort(), { timeout: 15_000 })
        .toEqual(expect.arrayContaining(['fingerprint_mismatch:evm', 'fingerprint_record_unverified:stellar']));
      const mismatch = (await securityEvents(app.appId)).find((e) => e.kind === 'fingerprint_mismatch')!;
      // `shownInWindow` is the sign-in window's alone now (D1009): the card showed no address. Here the window
      // closes itself at the chain step, and whether its early notice landed before that is not fixed in a real
      // browser, so only the type is checked. Both values are pinned where the order is forced:
      // packages/web/test/vault/early-display.test.ts, "`shownInWindow` is the window’s alone" (the window stayed
      // and got the lines: true on every report; it had left before the check answered: false on every report),
      // and early-signin.test.ts "D1009: `earlyStop` stops a sign-in only for a refusing mismatch" (true with the
      // window shown and nothing sent to the page).
      expect(mismatch.detail).toMatchObject({ chain: 'evm', sentToPage: true });
      expect(typeof mismatch.detail.shownInWindow).toBe('boolean');
      // The planted addresses: on the page's two events and nowhere else (the failed login(), the page's reads, every
      // message, storage, IndexedDB, URL and console line of the page and the vault's frame, its card's markup among them).
      const reads = await pageB.evaluate(() => JSON.stringify({ addresses: (window as any).e2e.hana.addresses, events: (window as any).e2e.events, results: (window as any).e2e.results, lastLogin: (window as any).e2e.hana.lastLogin }));
      const stoppedDump = await dumpSurfaces([pageB]);
      await seen.settled();
      const stopped = [...stoppedDump, ...seen, { origin: PARTNER_ORIGIN, surface: 'page reads', text: reads }];
      const stoppedEvent = { evm: planted.evm, near: wallet.near };
      expect(findAddresses(onlyTheEvents(stopped, [stoppedEvent]), needles)).toEqual([]);
      // The stop's End and the page's DOM were in that scan; the card's markup too (the vault frame), with no allowance.
      expect(stopped.some((r) => r.origin === VAULT_ORIGIN && r.surface === 'dom' && r.text.includes('Sign-in stopped'))).toBe(true);

      // A reload: still signed out (nothing stored).
      await openOldSdk(pageB, app, { unconfirmed: true });
      expect(await pageB.evaluate(() => (window as any).e2e.status())).toBe('logged_out');

      // The next sign-in: no address for EVM (withdrawn) or Stellar (unverified) to the page, NEAR's alone; then the wallet's own.
      undelay = await delay(pageB, LOGIN_ENDPOINT, DERIVE_MS);
      popup = await googleStart(pageB, 'next');
      await closeOf(popup);
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
      await expect(card(pageB)).toHaveText('Loading your wallet…');
      expect(Object.keys((await earlyEvents(pageB))[0]!.chains!)).toEqual(['near']);
      expect(await okValue(pageB, 'next')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await undelay();
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.outcome ?? e.name)).toEqual(['unconfirmedAddresses', 'confirmed']);
      // Its record answer still names the planted Stellar address on a confirmed row: the vault reports it (piece 4c,
      // the key's own address, sent to no page), so it is withdrawn too.
      await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:withdrawn', 'evm:withdrawn', 'near:confirmed']);
      const lastDump = await dumpSurfaces([pageB]);
      await seen.settled();
      expect(findAddresses(onlyTheEvents([...lastDump, ...seen], [stoppedEvent, { near: wallet.near }]), needles)).toEqual([]);
    } finally {
      await device?.close().catch(() => undefined);
      await control('/__e2e/instant-signin', { on: false });
    }
  });

  test('Passport Home: a wallet whose record and listing name another address withdraws that record, naming the wallet’s own', async ({ page, google, context, browserName }) => {
    test.setTimeout(150_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'HW', email: `e2e-hw-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    try {
      const scopeId = `hw${browserName}${Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => 'hjkmnpqrstuvwxyz'[b % 16]).join('')}`;
      const app = await newApp({ name: 'Sodax', scopeId, loginMethods: 'google,email', earlyAddresses: true });
      await openOldSdk(page, app, { unconfirmed: true });
      const wallet = await writeAndConfirm(page, 'mk');
      // The EVM record (in D1 only) and the listing both name the planted address, as a bad restore of the database
      // would leave them; Home's own derive finds the wallet's.
      const planted = await forge(wallet.evm, 'evm', false);
      await page.goto('about:blank');
      await routeApps(context, () => ({
        status: 200,
        body: {
          scopes: [
            {
              scopeId,
              mine: true,
              coverage: 'shared',
              googleClientId: GOOGLE_CLIENT_ID,
              supportId: 'HANA-7K2M-Q9XD',
              addresses: [
                { chain: 'stellar', address: wallet.stellar },
                { chain: 'evm', address: planted },
                { chain: 'near', address: wallet.near },
              ],
              apps: [{ appId: app.appId, name: 'Sodax', status: 'active', environment: 'live', origins: ['https://sodax.example'], logoUrl: null }],
            },
          ],
          nextCursor: null,
        },
      }));
      const home: Page = await context.newPage();
      const withdrawals: Request[] = [];
      home.on('request', (r) => {
        if (r.method() === 'POST' && r.url() === `${API_URL}/v1/home/fingerprint-withdraw`) withdrawals.push(r);
      });
      await home.goto(`${AUTH_ORIGIN}/home`);
      const childP = home.waitForEvent('popup');
      await home.getByRole('button', { name: 'Continue with Google' }).click();
      await chooseAccount(await childP);
      await home.locator(`.home-row[data-scope="${scopeId}"]`).click();
      await home.getByRole('button', { name: 'Show my addresses' }).click();
      const again = home.waitForEvent('popup');
      await home.locator('#home-export-start').click();
      await chooseAccount(await again);
      await expect(home.locator('#home-address-evm')).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => withdrawals.length, { timeout: 15_000 }).toBe(1);
      expect(JSON.parse(withdrawals[0]!.postData() ?? 'null')).toEqual({ scopeId, chain: 'evm', address: wallet.evm });
      await expect.poll(() => statesOf(wallet.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:withdrawn', 'near:confirmed']);
      // Staff's alert: Home's carries the scope and `source: 'home'` (Home is no app).
      await expect.poll(async () => (await securityEvents({ scopeId })).map((e) => `${e.kind}:${String(e.detail.chain)}:${String(e.detail.source)}`), { timeout: 15_000 }).toContain('fingerprint_mismatch:evm:home');
    } finally {
      await control('/__e2e/instant-signin', { on: false });
    }
  });
});
