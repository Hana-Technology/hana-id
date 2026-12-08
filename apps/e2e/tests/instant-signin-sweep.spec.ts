// Instant sign-in's "no ordinary surface" sweep (D982 piece 7; the spec's "Tests for B"): during a sign-in whose
// addresses are shown early, before the key has confirmed them, no unconfirmed address is on any ordinary surface.
//
// The wallet's records are made the product's way on one device (instant-signin-steps.ts `writeAndConfirm`), then the
// sign-in under test runs on ANOTHER browser profile that has never held this wallet, so anything of its addresses in
// that profile before the key can only have come from the early path. With /v1/login held (the key not yet derived),
// once the window shows its lines and the opted-in page has had `unconfirmedAddresses`, every channel the recorder
// (surfaces.ts) saw in every frame (the partner page, the vault's frame, the sign-in window) and what the page reads are
// scanned for each address in full and in its shortened form:
//
//   - every MessagePort message (received and posted), window message, BroadcastChannel message;
//   - localStorage and sessionStorage (every write, and what they hold), IndexedDB (every put/add, and every record of
//     every database: the vault's records and its pin store among them), cookies;
//   - every URL (requests, frame navigations, history pushState/replaceState, each frame's URL now);
//   - console output (in-frame and as Playwright sees it);
//   - the page's reads: hana.addresses, status, supportId, persistence, lastLogin, profile, identityToken, error,
//     expiresAtMs, near.accountId and publicKey, eth_accounts through the real vault, wagmi's account, every SDK event
//     the page got and every login()/action result so far.
//
// Allowed, and only there: the two unconfirmed events on the opted-in page's port (posted by the vault, received by the
// page); the shortened form in the sign-in window (its lines). An app that did NOT opt in, its page asking all the
// same, gets nothing at all on any surface of its own (the window still shows its lines). What a browser can't see
// (the React hook, adapters that would start a sign-in) is covered at unit level: packages/react/test/hooks.test.tsx,
// packages/web/test/client/unconfirmed.test.ts.
import type { BrowserContext, Page } from '@playwright/test';
import { AUTH_ORIGIN, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { expect, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';
import { type Wallet, control, earlyEvents, googleStart, holdLogin, newSub, otherDevice, short, writeAndConfirm } from './instant-signin-steps.ts';
import { type Allow, CANARY_SURFACES, type Needle, type Record_, canary, dumpSurfaces, findAddresses, isUnconfirmedEvent, recordSurfaces, watchContext } from './surfaces.ts';

const needles = (w: Wallet): Needle[] => (['stellar', 'evm', 'near'] as const).map((chain) => ({ chain, full: w[chain], short: short(chain, w[chain]) }));

/** What the page can read without starting anything: the client's state, its chain surfaces, its events and results. */
async function pageReads(page: Page): Promise<Record_[]> {
  await runAction(page, 'sweep-wagmi', 'wagmiAccount');
  const wagmi = await okValue(page, 'sweep-wagmi');
  const reads = await page.evaluate(async () => {
    const e2e = (window as any).e2e;
    const h = e2e.hana;
    const out: Record<string, unknown> = {};
    const read = async (k: string, f: () => unknown) => {
      try {
        out[k] = await f();
      } catch (e) {
        out[k] = `threw ${String((e as { code?: unknown }).code ?? e)}`;
      }
    };
    for (const k of ['addresses', 'status', 'supportId', 'persistence', 'lastLogin', 'profile', 'identityToken', 'identityTokenExpiresAtMs', 'error', 'expiresAtMs', 'warning']) await read(k, () => h[k]);
    await read('near.accountId', () => h.near.accountId);
    await read('near.publicKey', () => h.near.publicKey);
    await read('eth_accounts', () => h.ethereum.request({ method: 'eth_accounts' }));
    await read('events', () => e2e.events);
    await read('results', () => e2e.results);
    return JSON.stringify(out);
  });
  return [
    { origin: PARTNER_ORIGIN, surface: 'page reads', text: reads },
    { origin: PARTNER_ORIGIN, surface: 'wagmi account', text: JSON.stringify(wagmi) },
  ];
}

/** The sweep's rule: the opted-in page's two events, and the window's shortened lines; nothing else anywhere. */
const optedIn: Allow = (r, form) => {
  if (r.origin === PARTNER_ORIGIN && r.surface === 'port-in' && isUnconfirmedEvent(r.text)) return true;
  if (r.origin === VAULT_ORIGIN && r.surface === 'port-out' && isUnconfirmedEvent(r.text)) return true;
  return form === 'short' && r.origin === AUTH_ORIGIN && WINDOW_LINES.has(r.surface);
};
/** The surfaces of the sign-in window that carry its lines to it (read in its own frame). */
const WINDOW_LINES = new Set(['window-in', 'port-in']);
/** The recorder caught `token` on every surface `canary` wrote to, in each of the three frames (and history on the page). */
function expectCanaries(records: readonly Record_[], token: string, origins: readonly string[]): void {
  for (const origin of origins) {
    const missing = CANARY_SURFACES.filter((surface) => !records.some((r) => r.origin === origin && r.surface === surface && r.text.includes(token)));
    expect({ origin, missing }).toEqual({ origin, missing: [] });
  }
  expect(records.some((r) => r.origin === PARTNER_ORIGIN && r.surface === 'history' && r.text.includes(token))).toBe(true);
}

/** Writes the canary in the page, its vault frame and the window. */
async function canaries(page: Page, popup: Page, token: string): Promise<void> {
  await canary(page.mainFrame(), token, { history: true });
  const vault = page.frames().find((f) => f.url().startsWith(`${VAULT_ORIGIN}/`));
  if (!vault) throw new Error('no vault frame');
  await canary(vault, token);
  await canary(popup.mainFrame(), token);
}

const notOptedIn: Allow = (r, form) => form === 'short' && r.origin === AUTH_ORIGIN && WINDOW_LINES.has(r.surface);


test.describe('never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('before the key, an unconfirmed address is on no ordinary surface: only the opted-in page’s two events and the window’s shortened lines; an app that didn’t opt in gets nothing', async ({ page, google, context }) => {
    test.setTimeout(150_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'SW', email: `e2e-sw-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    const devices: BrowserContext[] = [];
    try {
      const app = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
      await openPartner(page, app, { unconfirmed: true });
      const wallet = await writeAndConfirm(page, 'mk');

      // An opted-in app on a profile that has never held this wallet.
      const b = await otherDevice(context, google);
      devices.push(b);
      await recordSurfaces(b);
      const seenB = watchContext(b);
      const pageB = await b.newPage();
      await openPartner(pageB, app, { unconfirmed: true });
      const hold = await holdLogin(pageB);
      const popup = await googleStart(pageB, 'b');
      await hold.held;
      await expect(popup.getByRole('heading', { name: 'Loading your wallet' })).toBeVisible({ timeout: 15_000 });
      await expect(popup.locator('#early-lines')).toContainText(short('evm', wallet.evm));
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.name), { timeout: 10_000 }).toEqual(['unconfirmedAddresses']);
      // The window: the shortened lines, never a whole address, in its markup.
      const markup = await popup.content();
      for (const n of needles(wallet)) expect(markup.toLowerCase()).not.toContain(n.full.replace(/^0x/u, '').toLowerCase());
      await canaries(pageB, popup, 'canaryb7k2');
      const recordsB = [...(await dumpSurfaces([pageB, popup])), ...seenB, ...(await pageReads(pageB))];
      expectCanaries(recordsB, 'canaryb7k2', [PARTNER_ORIGIN, VAULT_ORIGIN, AUTH_ORIGIN]);
      if (process.env.HANA_SWEEP_DEBUG) console.log(JSON.stringify(findAddresses(recordsB, needles(wallet)), null, 1));
      expect(findAddresses(recordsB, needles(wallet), optedIn)).toEqual([]);
      // The two events did reach the page (the sweep isn't passing on an empty recording).
      expect(recordsB.some((r) => r.origin === PARTNER_ORIGIN && r.surface === 'port-in' && isUnconfirmedEvent(r.text))).toBe(true);
      expect(recordsB.filter((r) => r.surface === 'idb now').length).toBeGreaterThan(0);
      await hold.release();
      expect(await okValue(pageB, 'b')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.outcome ?? e.name)).toEqual(['unconfirmedAddresses', 'confirmed']);

      // An app that did not opt in, its page asking all the same, on another fresh profile: nothing on any of its
      // surfaces; the window still shows its lines (the env's switch alone, D988).
      const other = await newApp({ loginMethods: 'google,email' });
      const c = await otherDevice(context, google);
      devices.push(c);
      await recordSurfaces(c);
      const seenC = watchContext(c);
      const pageC = await c.newPage();
      await openPartner(pageC, other, { unconfirmed: true });
      const holdC = await holdLogin(pageC);
      const popupC = await googleStart(pageC, 'c');
      await holdC.held;
      await expect(popupC.locator('#early-lines')).toContainText(short('evm', wallet.evm), { timeout: 15_000 });
      await canaries(pageC, popupC, 'canaryc7k2');
      const recordsC = [...(await dumpSurfaces([pageC, popupC])), ...seenC, ...(await pageReads(pageC))];
      expectCanaries(recordsC, 'canaryc7k2', [PARTNER_ORIGIN, VAULT_ORIGIN, AUTH_ORIGIN]);
      if (process.env.HANA_SWEEP_DEBUG) console.log(JSON.stringify(findAddresses(recordsC, needles(wallet)), null, 1));
      expect(findAddresses(recordsC, needles(wallet), notOptedIn)).toEqual([]);
      expect(await earlyEvents(pageC)).toEqual([]);
      // Its page asked, and was told no.
      expect(recordsC.some((r) => r.origin === PARTNER_ORIGIN && r.surface === 'port-in' && r.text.includes('"enabled":false'))).toBe(true);
      await holdC.release();
      expect(await okValue(pageC, 'c')).toMatchObject({ evm: wallet.evm });
      expect(await earlyEvents(pageC)).toEqual([]);
    } finally {
      for (const d of devices) await d.close().catch(() => undefined);
      await control('/__e2e/instant-signin', { on: false });
    }
  });
});
