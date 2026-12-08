// Instant sign-in end to end (D982 pieces 4a + 4b joined) on the local stack: the real vault, sign-in window, SDK and
// API Worker, the mocked chain as contract v5 (`get_wallet_fingerprints` on both providers, `/__e2e/fingerprints`) and
// the env's switch on (`/__e2e/instant-signin`). /v1/login is held until what must come before the key has come, as a
// real derivation's seconds would; then released. A first sign-in shows "Creating your wallet"; a returning one shows
// the shortened lines before the key, the opted-in page gets the unconfirmed addresses then `confirmed`, and an app
// without the setting gets nothing on its page while the window still shows its lines.
import type { Page, Route } from '@playwright/test';
import { API_URL } from '../src/stack.ts';
import { type App, LOGIN_ENDPOINT, clickAction, closeOf, expect, newApp, okValue, openPartner, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';

const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const short = (chain: 'stellar' | 'evm' | 'near', a: string): string => (chain === 'evm' ? `${a.slice(0, 6)}…${a.slice(-4)}` : chain === 'stellar' ? `${a.slice(0, 5)}…${a.slice(-4)}` : `${a.slice(0, 4)}…${a.slice(-4)}`);

async function control(path: string, body: unknown): Promise<void> {
  const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
}

/** Holds the vault's next POST /v1/login until `release()`. */
async function holdLogin(page: Page): Promise<{ held: Promise<void>; release: () => Promise<void> }> {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let seen!: () => void;
  const held = new Promise<void>((r) => (seen = r));
  const handler = async (route: Route) => {
    seen();
    await gate;
    await route.fallback();
  };
  await page.route(LOGIN_ENDPOINT, handler);
  return {
    held,
    release: async () => {
      open();
      await page.unroute(LOGIN_ENDPOINT, handler);
    },
  };
}

/** The Google sign-in of an app with email: the window stays open, following the sign-in, until its last word. */
async function googleStart(page: Page, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  return popup;
}

type EarlyEvent = { name: string; attempt: string; outcome?: string; chains?: Record<string, { address: string; display: string }> };
const earlyEvents = (page: Page): Promise<EarlyEvent[]> => page.evaluate(() => (window as any).e2e.early as EarlyEvent[]);
const stages = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'loginProgress').map((e: { data: { stage: string } }) => e.data.stage));

test.describe('never retried (D985)', () => {
  // What reaches the window and the page before the key is a timing guard: a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: one browser is enough for the stack’s wiring');

  test('the env’s switch on: “Creating your wallet”, then a returning wallet’s lines before the key; the opted-in page gets them then confirmed; another app’s page nothing', async ({ page, google, context }) => {
    test.setTimeout(90_000);
    const sub = newSub();
    google.accounts = [{ sub, label: 'IS', email: `e2e-is-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
    await control('/__e2e/instant-signin', { on: true });
    try {
      const app: App = await newApp({ loginMethods: 'google,email', earlyAddresses: true });
      await openPartner(page, app, { unconfirmed: true });

      // 1. A first sign-in: "Creating your wallet" in the window while the key is on its way; nothing to the page.
      let hold = await holdLogin(page);
      let popup = await googleStart(page, 'first');
      await hold.held;
      await expect(popup.getByRole('heading', { name: 'Creating your wallet' })).toBeVisible({ timeout: 15_000 });
      await hold.release();
      await closeOf(popup);
      const wallet = await okValue<{ stellar: string; evm: string; near?: string }>(page, 'first');
      await waitPersisted(page, wallet.evm);
      expect(await earlyEvents(page)).toEqual([]);
      expect(await stages(page)).toContain('wallet_new');
      const dir = await walletDirectory(wallet.evm);
      const near = dir[0]!.wallets.find((w) => w.chain === 'near')!.address;
      const addresses = { stellar: wallet.stellar, evm: wallet.evm, near };
      await control('/__e2e/fingerprints', { path: `e2e#google#${sub}#0`, addresses });
      await runAction(page, 'out', 'logout');
      await okValue(page, 'out');

      // 2. The same wallet again: the window's lines and the page's unconfirmed addresses before the key.
      hold = await holdLogin(page);
      popup = await googleStart(page, 'again');
      await hold.held;
      await expect(popup.getByRole('heading', { name: 'Loading your wallet' })).toBeVisible({ timeout: 15_000 });
      const lines = popup.locator('#early-lines');
      await expect(lines).toContainText(short('evm', wallet.evm));
      await expect(lines).toContainText('Still loading');
      // Never a whole address in the window.
      expect(await popup.content()).not.toContain(wallet.evm);
      await expect.poll(async () => (await earlyEvents(page)).map((e) => e.name), { timeout: 10_000 }).toEqual(['unconfirmedAddresses']);
      const [start] = await earlyEvents(page);
      expect(start!.chains).toEqual({
        stellar: { address: wallet.stellar, display: short('stellar', wallet.stellar) },
        evm: { address: wallet.evm, display: short('evm', wallet.evm) },
        near: { address: near, display: short('near', near) },
      });
      expect(await page.evaluate(() => (window as any).e2e.hana.addresses)).toBeNull();
      await hold.release();
      await closeOf(popup);
      expect(await okValue(page, 'again')).toMatchObject({ stellar: wallet.stellar, evm: wallet.evm });
      await expect.poll(async () => (await earlyEvents(page)).map((e) => e.name)).toEqual(['unconfirmedAddresses', 'unconfirmedAddressesEnd']);
      const end = (await earlyEvents(page))[1]!;
      expect(end).toMatchObject({ attempt: start!.attempt, outcome: 'confirmed' });
      expect(await stages(page)).toContain('wallet_found');

      // 3. An app without the setting (same scope, same wallet), its page asking too: nothing on the page, the window's
      //    lines all the same.
      const other = await newApp({ loginMethods: 'google,email' });
      const page2 = await context.newPage();
      await openPartner(page2, other, { unconfirmed: true });
      await waitPersisted(page, wallet.evm);
      hold = await holdLogin(page2);
      popup = await googleStart(page2, 'other');
      await hold.held;
      await expect(popup.getByRole('heading', { name: 'Loading your wallet' })).toBeVisible({ timeout: 15_000 });
      await expect(popup.locator('#early-lines')).toContainText(short('evm', wallet.evm));
      await hold.release();
      await closeOf(popup);
      expect(await okValue(page2, 'other')).toMatchObject({ evm: wallet.evm });
      expect(await earlyEvents(page2)).toEqual([]);
      expect(await page2.evaluate(() => (window as any).e2e.hana.unconfirmedAddresses ?? null)).toBeNull();
    } finally {
      await control('/__e2e/instant-signin', { on: false });
    }
  });
});
