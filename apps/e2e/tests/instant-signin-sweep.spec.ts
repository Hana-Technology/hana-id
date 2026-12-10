// Instant sign-in's "no ordinary surface" sweep (D982 piece 7; the spec's "Tests for B"): during a sign-in whose
// addresses are shown early, before the key has confirmed them, no unconfirmed address is on any ordinary surface.
//
// The wallet's records are made the product's way on one device (instant-signin-steps.ts `writeAndConfirm`), then the
// sign-in under test runs on ANOTHER browser profile that has never held this wallet, so anything of its addresses in
// that profile before the key can only have come from the early path. With /v1/login held (the key not yet derived:
// the sweep scans that moment, so here the hold is the point, not an order forced on the check), once the vault's early
// check has ended (D990: the window closed itself at the chain step) and the opted-in page has had
// `unconfirmedAddresses`, every channel the recorder (surfaces.ts) saw in every frame (the partner page, the vault's
// frame, the sign-in window while it was open) and what the page reads are
// scanned for each address in every form (`needlesFor`: in full, as bytes, base64, shortened, 12-character fragments):
//
//   - every MessagePort message (received and posted), window message, BroadcastChannel message;
//   - each frame's DOM, title and window name;
//   - localStorage and sessionStorage (every write, and what they hold), IndexedDB (every put/add, and every record of
//     every database: the vault's records and its pin store among them), cookies;
//   - every URL (requests, frame navigations, history, each frame's URL now), every request body and every request's
//     headers, none exempt;
//   - console output (in-frame and as Playwright sees it);
//   - the page's reads: hana.addresses, status, supportId, persistence, lastLogin, profile, identityToken, error,
//     expiresAtMs, near.accountId and publicKey, eth_accounts through the real vault, wagmi's account, every SDK event
//     the page got and every login()/action result so far.
//
// Allowed, and only there: in the `unconfirmedAddresses` event on the opted-in page's port (received by the page,
// posted by the vault), the field `data.addresses` when it is exactly the wallet's three addresses (the rest of the
// event is scanned). Since quiet sign-in piece 3 (D1009) Journear's card shows no address, so the vault frame's markup
// has no allowance either: no form of an address, the shortened one included, may be in it. An app that did NOT opt
// in, its page asking all the same, gets nothing at all (no allowance on any port); nor does the opted-in app's page
// that doesn't ask. After the user cancels (the page's `discard`), the same sweep runs twice with no window allowance. A canary on each recorded channel
// in each frame proves the recorder caught it. What a browser can't see (the React hooks, adapters that would start a
// sign-in) is covered at unit level: packages/react/test/hooks.test.tsx, packages/web/test/client/unconfirmed.test.ts.
//
// Every partner page here names SDK 0.6.0 (`openOldSdk`): the last SDK with the one-line card "Loading your wallet…".
// From SDK 0.7.0 the card shows nothing in a normal sign-in (quiet-signin-card.spec.ts covers that, with the stack's own SDK).
import type { BrowserContext, Page } from '@playwright/test';
import { API_URL, AUTH_ORIGIN, PARTNER_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { closeOf, expect, newApp, okValue, runAction, test } from './fixtures.ts';
import type { GoogleStub } from '../src/google-stub.ts';
import { card, control, earlyEvents, googleStart, holdLogin, newSub, openOldSdk, otherDevice, vaultMarks, type Wallet, writeAndConfirm } from './instant-signin-steps.ts';
import { CANARY_SURFACES, type Needle, type Record_, type Watched, allowEvents, canary, dumpSurfaces, findAddresses, needlesFor, recordSurfaces, watchContext } from './surfaces.ts';

const needles = (w: Wallet): Needle[] => (['stellar', 'evm', 'near'] as const).map((chain) => needlesFor(chain, w[chain]));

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

/** The vault's early check of the sign-in on `page` has ended (its mark): from here anything it would show or send is out. */
const checked = (page: Page) => expect.poll(async () => (await vaultMarks(page, ['hana-early:checked']))['hana-early:checked'], { timeout: 15_000 }).not.toBeNull();

/** The recorder caught `token` on every surface `canary` wrote to, in each of the three frames. */
function expectCanaries(records: readonly Record_[], token: string, origins: readonly string[]): void {
  for (const origin of origins) {
    // The vault's frame is a third-party frame: the browser keeps no cookie for it (the write is recorded, the jar
    // stays empty), so 'cookie now' there can't hold the canary, nor anything else.
    const unkept = origin === VAULT_ORIGIN ? ['cookie now'] : [];
    const missing = CANARY_SURFACES.filter((surface) => !unkept.includes(surface) && !records.some((r) => r.origin === origin && r.surface === surface && r.text.includes(token)));
    for (const surface of unkept) expect(records.filter((r) => r.origin === origin && r.surface === surface).every((r) => r.text === '')).toBe(true);
    // Both ports: the one read with onmessage and the one with addEventListener + start().
    for (const port of [`${token}-on`, `${token}-listener`]) if (!records.some((r) => r.origin === origin && r.surface === 'port-in' && r.text.includes(port))) missing.push(`port-in ${port}` as never);
    expect({ origin, missing }).toEqual({ origin, missing: [] });
  }
}

/** Writes the canary in the page, its vault frame and the window. */
async function canaries(page: Page, popup: Page, token: string): Promise<void> {
  await canariesNoWindow(page, token);
  await canary(popup.mainFrame(), token, API_URL);
}

/** Writes the canary in the page and its vault frame (the window has closed). */
async function canariesNoWindow(page: Page, token: string): Promise<void> {
  await canary(page.mainFrame(), token, API_URL);
  const vault = page.frames().find((f) => f.url().startsWith(`${VAULT_ORIGIN}/`));
  if (!vault) throw new Error('no vault frame');
  await canary(vault, token, API_URL);
}

/**
 * Everything recorded for `page` (and `popup`, if still open): their frames' dump, the context's Node-side records once
 * every pending header read has landed, and the page's reads (made first, so their requests are in the records).
 */
async function sweepRecords(seen: Watched, page: Page, popup: Page | null): Promise<Record_[]> {
  const reads = await pageReads(page);
  const dump = await dumpSurfaces(popup && !popup.isClosed() ? [page, popup] : [page]);
  await seen.settled();
  return [...dump, ...seen, ...reads];
}

/** A held sign-in on a fresh profile ("device"), recorded from its start; the window gone, the early check ended. */
async function heldSignin(context: BrowserContext, google: GoogleStub, devices: BrowserContext[], app: Parameters<typeof openOldSdk>[1], o: { ask: boolean; name: string; wallet: Wallet }) {
  const d = await otherDevice(context, google);
  devices.push(d);
  await recordSurfaces(d);
  const seen = watchContext(d);
  const page = await d.newPage();
  await openOldSdk(page, app, o.ask ? { unconfirmed: true } : {});
  const hold = await holdLogin(page);
  const popup = await googleStart(page, o.name);
  await hold.held;
  await closeOf(popup);
  await checked(page);
  await expect(card(page)).toHaveText('Loading your wallet…');
  return { page, popup, hold, seen };
}

test.describe('never retried (D985)', () => {
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('before the key, an unconfirmed address is on no ordinary surface: only the opted-in page’s two events (the card shows no address, D1009); an app that didn’t opt in gets nothing', async ({ page, google, context }) => {
    test.setTimeout(240_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'SW', email: `e2e-sw-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    const devices: BrowserContext[] = [];
    try {
      const app = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
      await openOldSdk(page, app, { unconfirmed: true });
      const wallet = await writeAndConfirm(page, 'mk');

      // An opted-in app on a profile that has never held this wallet.
      const b = await otherDevice(context, google);
      devices.push(b);
      await recordSurfaces(b);
      const seenB = watchContext(b);
      const pageB = await b.newPage();
      await openOldSdk(pageB, app, { unconfirmed: true });
      const hold = await holdLogin(pageB);
      const popup = await googleStart(pageB, 'b');
      await hold.held;
      await closeOf(popup);
      await expect(card(pageB)).toHaveText('Loading your wallet…', { timeout: 15_000 });
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.name), { timeout: 15_000 }).toEqual(['unconfirmedAddresses']);
      // The card: its one line of words and nothing else, no address in any form in its markup.
      const markup = (await card(pageB).innerHTML()).toLowerCase();
      for (const n of needles(wallet)) for (const f of n.forms) expect(markup, `${n.chain} ${f.form}`).not.toContain(f.value.toLowerCase());
      await canariesNoWindow(pageB, 'canaryb7k2');
      const recordsB = await sweepRecords(seenB, pageB, null);
      expectCanaries(recordsB, 'canaryb7k2', [PARTNER_ORIGIN, VAULT_ORIGIN]);
      const allowedB = allowEvents(recordsB, { pageOrigin: PARTNER_ORIGIN, vaultOrigin: VAULT_ORIGIN, expected: [{ stellar: wallet.stellar, evm: wallet.evm, near: wallet.near }] });
      if (process.env.HANA_SWEEP_DEBUG) console.log('SWEEP-B', JSON.stringify(findAddresses(allowedB, needles(wallet)).map((h) => [h.origin, h.surface, h.chain, h.form]), null, 0));
      expect(findAddresses(allowedB, needles(wallet))).toEqual([]);
      // The event did reach the page with exactly those addresses, and the vault posted it (not an empty recording).
      expect(allowedB.filter((r) => r.surface.endsWith('(allowed event, its addresses taken out)')).map((r) => r.origin).sort()).toEqual([PARTNER_ORIGIN, VAULT_ORIGIN].sort());
      // The card's markup was in that scan (the vault frame's DOM, with the card on show).
      expect(recordsB.some((r) => r.origin === VAULT_ORIGIN && r.surface === 'dom' && r.text.includes('Loading your wallet…'))).toBe(true);
      expect(recordsB.filter((r) => r.surface === 'idb now').length).toBeGreaterThan(0);
      await hold.release();
      expect(await okValue(pageB, 'b')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await expect.poll(async () => (await earlyEvents(pageB)).map((e) => e.outcome ?? e.name)).toEqual(['unconfirmedAddresses', 'confirmed']);

      // An app that did not opt in, its page asking all the same, on another fresh profile: nothing on any of its
      // surfaces.
      const other = await newApp({ loginMethods: 'google,email' });
      const c = await otherDevice(context, google);
      devices.push(c);
      await recordSurfaces(c);
      const seenC = watchContext(c);
      const pageC = await c.newPage();
      await openOldSdk(pageC, other, { unconfirmed: true });
      const holdC = await holdLogin(pageC);
      const popupC = await googleStart(pageC, 'c');
      await holdC.held;
      await closeOf(popupC);
      await checked(pageC);
      await canariesNoWindow(pageC, 'canaryc7k2');
      const recordsC = await sweepRecords(seenC, pageC, null);
      expectCanaries(recordsC, 'canaryc7k2', [PARTNER_ORIGIN, VAULT_ORIGIN]);
      if (process.env.HANA_SWEEP_DEBUG) console.log('SWEEP-C', JSON.stringify(findAddresses(recordsC, needles(wallet)).map((h) => [h.origin, h.surface, h.chain, h.form]), null, 0));
      // Nothing allowed on a port at all: no event may carry them to this page.
      expect(findAddresses(allowEvents(recordsC, { pageOrigin: PARTNER_ORIGIN, vaultOrigin: VAULT_ORIGIN, expected: [] }), needles(wallet))).toEqual([]);
      expect(await earlyEvents(pageC)).toEqual([]);
      // Its page asked, and was told no.
      expect(recordsC.some((r) => r.origin === PARTNER_ORIGIN && r.surface === 'port-in' && r.text.includes('"enabled":false'))).toBe(true);
      await holdC.release();
      expect(await okValue(pageC, 'c')).toMatchObject({ evm: wallet.evm });
      expect(await earlyEvents(pageC)).toEqual([]);

      // The opted-in app, its page NOT asking (no `unconfirmed`): nothing on any surface, no event.
      const dv = await heldSignin(context, google, devices, app, { ask: false, name: 'd', wallet });
      await canariesNoWindow(dv.page, 'canaryd7k2');
      const recordsD = await sweepRecords(dv.seen, dv.page, null);
      expectCanaries(recordsD, 'canaryd7k2', [PARTNER_ORIGIN, VAULT_ORIGIN]);
      if (process.env.HANA_SWEEP_DEBUG) console.log('SWEEP-D', JSON.stringify(findAddresses(recordsD, needles(wallet)).map((h) => [h.origin, h.surface, h.chain, h.form]), null, 0));
      expect(findAddresses(allowEvents(recordsD, { pageOrigin: PARTNER_ORIGIN, vaultOrigin: VAULT_ORIGIN, expected: [] }), needles(wallet))).toEqual([]);
      expect(await earlyEvents(dv.page)).toEqual([]);
      await dv.hold.release();
      expect(await okValue(dv.page, 'd')).toMatchObject({ evm: wallet.evm });
      expect(await earlyEvents(dv.page)).toEqual([]);

      // The opted-in page had the addresses, then the user cancelled (the page's cancel): `discard`, and after it the
      // same sweep, with the sign-in's request then let go. Its End carries no address; nothing else does either.
      const ev = await heldSignin(context, google, devices, app, { ask: true, name: 'e', wallet });
      await expect.poll(async () => (await earlyEvents(ev.page)).map((e) => e.name), { timeout: 10_000 }).toEqual(['unconfirmedAddresses']);
      await runAction(ev.page, 'e-cancel', 'cancelLogin');
      await expect.poll(async () => (await earlyEvents(ev.page)).map((e) => e.outcome ?? e.name), { timeout: 10_000 }).toEqual(['unconfirmedAddresses', 'discard']);
      await ev.hold.release();
      await expect.poll(() => ev.page.evaluate(() => (window as any).e2e.status())).toBe('logged_out');
      // The recorder proven after the discard too: in the page, its vault frame and the window if it is still open.
      const windowOpen = !ev.popup.isClosed();
      if (windowOpen) await canaries(ev.page, ev.popup, 'canarye7k2');
      else await canariesNoWindow(ev.page, 'canarye7k2');
      const sweepE = async () => {
        const records = await sweepRecords(ev.seen, ev.page, ev.popup);
        expectCanaries(records, 'canarye7k2', windowOpen ? [PARTNER_ORIGIN, VAULT_ORIGIN, AUTH_ORIGIN] : [PARTNER_ORIGIN, VAULT_ORIGIN]);
        const allowed = allowEvents(records, { pageOrigin: PARTNER_ORIGIN, vaultOrigin: VAULT_ORIGIN, expected: [{ stellar: wallet.stellar, evm: wallet.evm, near: wallet.near }] });
        if (process.env.HANA_SWEEP_DEBUG) console.log('SWEEP-E', JSON.stringify(findAddresses(allowed, needles(wallet)).map((h) => [h.origin, h.surface, h.chain, h.form]), null, 0));
        // No allowance here either (the window, if still open, shows no line after the discard).
        expect(findAddresses(allowed, needles(wallet))).toEqual([]);
        expect(records.some((r) => r.origin === PARTNER_ORIGIN && r.surface === 'port-in' && r.text.includes('"unconfirmedAddressesEnd"'))).toBe(true);
      };
      await sweepE();
      // Again a moment later: nothing arrives late (the withheld /v1/login answered, the window's last word).
      await ev.page.waitForTimeout(1500);
      await sweepE();
      expect((await earlyEvents(ev.page)).map((e) => e.outcome ?? e.name)).toEqual(['unconfirmedAddresses', 'discard']);
    } finally {
      for (const d of devices) await d.close().catch(() => undefined);
      await control('/__e2e/instant-signin', { on: false });
    }
  });
});
