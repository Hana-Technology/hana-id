// Passport Home's Addresses tab (D967): an address that comes only from Journear's records (the wallet directory, the
// API's list) is shown in short form, can't be selected, and has no Copy and no explorer link, until the wallet is
// opened on the page with the move flow's sign-in again, which works the addresses out in the browser from the wallet's
// own key. Then each is shown in full, with Copy and the link; where the record differs, the wallet's own is shown and
// the page says so.
//
// - "a wallet made by a partner login…": the real API's list and the real `POST /v1/home/login` (the derive), as in
//   home-export.spec.ts.
// - "a planted address…": the listing is routed (so its addresses can be wrong on purpose, as a compromised API or D1
//   could make them), with several wallets and a wallet with no address on record; the derive is the API's own.
//
// With HANA_SHOTS_DIR set (Chromium only) the screens are saved there as `home-addr-…`, at desktop and phone width,
// light and dark.
//
// SECURITY: no key is shown or read here: the flow stops at "Your wallet is open", before a chain is chosen.
import type { Locator, Page } from '@playwright/test';
import type { GoogleStub } from '../src/google-stub.ts';
import { AUTH_ORIGIN, GOOGLE_CLIENT_ID } from '../src/stack.ts';
import { chooseAccount, expect, login, newApp, openPartner, test, walletDirectory } from './fixtures.ts';
import { homeRow, homeTab, routeApps, shortAddress, shots, signIn } from './home-steps.ts';

const G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const NEAR = 'ab'.repeat(32);
const CLOSED_LINE = 'Only the start and end of each address are shown. Open your wallet to see the full address and copy it. This makes sure the address you copy is really yours.';
const MISMATCH = 'Journear’s record shows a different address for this wallet. The addresses below come from the wallet itself, worked out on this page.';

const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const newScope = (browserName: string): string => `ha${browserName}${rand()}`;

function freshAccount(google: GoogleStub): void {
  google.accounts = [{ sub: newSub(), label: 'Addresses user', email: `e2eaddr${rand()}@gmail.com`, emailVerified: true }];
}

const listedApp = (appId: string, name: string) => ({ appId, name, status: 'active', environment: 'live', origins: [`https://${name.toLowerCase().replace(/[^a-z]+/gu, '')}.example`], logoUrl: null });

/** Records what the page writes to the clipboard (the page's one Clipboard API call), in place of the real one. */
async function stubClipboard(home: Page): Promise<void> {
  await home.evaluate(() => {
    const w = window as unknown as { __copied: string[] };
    w.__copied = [];
    const writeText = (t: string): Promise<void> => {
      w.__copied.push(t);
      return Promise.resolve();
    };
    if (navigator.clipboard) Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: writeText });
    else Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  });
}
const copied = (home: Page): Promise<string[]> => home.evaluate(() => (window as unknown as { __copied: string[] }).__copied);

/** Everything the page holds, as markup: text, ids, labels, titles, data attributes, links. */
const markup = (home: Page): Promise<string> => home.evaluate(() => document.documentElement.outerHTML);

/** An address shown short: its text, not selectable (computed style), and a triple click selects none of it. */
async function expectShort(home: Page, chain: 'stellar' | 'evm' | 'near', full: string): Promise<void> {
  const el = home.locator(`#home-address-short-${chain}`);
  await expect(el).toHaveText(shortAddress(full));
  expect(await el.evaluate((e) => getComputedStyle(e).userSelect || (getComputedStyle(e) as unknown as Record<string, string>).webkitUserSelect)).toBe('none');
  await el.click({ clickCount: 3 });
  expect(await home.evaluate(() => window.getSelection()?.toString() ?? '')).not.toContain(shortAddress(full));
  await home.evaluate(() => window.getSelection()?.removeAllRanges());
}

/** The Addresses panel's Copy buttons, by id (the Support ID's included). */
const copyButtons = (home: Page): Locator => home.locator('#home-panel-addresses button', { hasText: /^Copy$/u });

/** "Open your wallet", then the move flow's sign-in again with the stub's chooser, up to "Your wallet is open". */
async function openWallet(home: Page, shot?: { browserName: string }): Promise<void> {
  await home.getByRole('button', { name: 'Open your wallet' }).click();
  await expect(home.getByRole('tab', { name: 'Move wallet', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(home.locator('#home-export-title')).toBeFocused();
  await expect(home.locator('#home-export-start')).toBeVisible();
  if (shot) await shots(home, 'home-addr-02-open-your-wallet', shot.browserName);
  const childP = home.waitForEvent('popup');
  await home.locator('#home-export-start').click();
  await chooseAccount(await childP);
  await expect(home.locator('#home-export-title')).toHaveText('Your wallet is open', { timeout: 20_000 });
  await expect(home.locator('#home-export-copy-hint')).toHaveText('To copy an address, go back to “Addresses”.');
  if (shot) await shots(home, 'home-addr-03-wallet-open', shot.browserName);
}

test('a wallet made by a partner login: short until opened, then in full with Copy and the explorer link, from the real API', async ({ page, context, google, browserName }) => {
  test.setTimeout(150_000);
  freshAccount(google);
  const scopeId = newScope(browserName);
  const app = await newApp({ name: 'Addresses E2E App', scopeId });
  await openPartner(page, app);
  const wallet = (await login(page)) as { stellar: string; evm: string; near?: string };
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);

  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await home.locator(`.home-row[data-scope="${scopeId}"]`).click();
  await expect(home.getByRole('heading', { level: 1, name: 'Wallet details' })).toBeFocused();

  // Before: the directory's addresses, short, not selectable; no Copy but the Support ID's, no link; nowhere in full.
  await expect(home.locator('#home-addresses-closed-line')).toHaveText(CLOSED_LINE);
  await expectShort(home, 'stellar', wallet.stellar);
  await expectShort(home, 'evm', wallet.evm);
  await expect(copyButtons(home)).toHaveCount(1);
  await expect(home.locator('#home-copy-support')).toBeVisible();
  await expect(home.locator('#home-panel-addresses a')).toHaveCount(0);
  const before = await markup(home);
  for (const full of [wallet.stellar, wallet.evm, wallet.evm.toLowerCase(), ...(wallet.near ? [wallet.near] : [])]) expect(before.includes(full), 'a full address in the page before opening').toBe(false);
  await home.evaluate(() => window.scrollTo(0, 0));
  await shots(home, 'home-addr-01-before-opening', browserName);

  // Open it: "Open your wallet" is the move flow's own first screen, then its sign-in again.
  await openWallet(home, { browserName });

  // After: back on Addresses (the wallet locks as "Move wallet" is left), each address in full, Copy, the link.
  await homeTab(home, 'Addresses');
  await expect(home.locator('#home-address-stellar')).toHaveText(wallet.stellar);
  await expect(home.locator('#home-address-evm')).toHaveText(wallet.evm);
  await expect(home.locator('#home-addresses-closed')).toHaveCount(0);
  await expect(home.locator('#home-address-mismatch')).toHaveCount(0);
  await expect(home.locator('.home-address-short')).toHaveCount(0);
  await expect(home.getByRole('link', { name: 'View on StellarExpert (test network)' })).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/account/${wallet.stellar}`);
  await shots(home, 'home-addr-04-after-opening', browserName);
  await stubClipboard(home);
  await home.locator('#home-copy-stellar').click();
  await expect(home.locator('.home-toasts .jp-toast').last()).toHaveText('Copied the Stellar address.');
  await home.locator('#home-copy-evm').click();
  await expect.poll(() => copied(home)).toEqual([wallet.stellar, wallet.evm]);
});

test('a planted address on record is never shown in full or copied; several wallets and one with no address on record', async ({ page, context, google, browserName }) => {
  test.setTimeout(150_000);
  freshAccount(google);
  const scopeId = newScope(browserName);
  const app = await newApp({ name: 'Sodax', scopeId });
  await openPartner(page, app);
  const wallet = (await login(page)) as { stellar: string; evm: string; near?: string };
  await page.goto('about:blank');

  // The listing as a compromised API or D1 could make it: a planted Stellar address and NEAR account on the user's real
  // wallet; another wallet of theirs; and a wallet with no address on record.
  const OTHER = { stellar: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H', evm: '0x52908400098527886E0F7030069857D2E4169EE7' };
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
            { chain: 'stellar', address: G },
            { chain: 'evm', address: wallet.evm },
            { chain: 'near', address: NEAR },
          ],
          apps: [listedApp(app.appId, 'Sodax')],
        },
        { scopeId: `${scopeId}b`, mine: true, coverage: 'shared', googleClientId: GOOGLE_CLIENT_ID, supportId: 'HANA-3F8T-W1NB', addresses: [{ chain: 'stellar', address: OTHER.stellar }, { chain: 'evm', address: OTHER.evm }], apps: [listedApp('app_lumen01', 'Lumen Pay')] },
        { scopeId: `${scopeId}c`, mine: true, coverage: 'shared', googleClientId: GOOGLE_CLIENT_ID, supportId: 'HANA-9Q2W-E4RT', addresses: [], apps: [listedApp('app_orbit01', 'Orbit Swap')] },
      ],
      nextCursor: null,
    },
  }));
  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);

  // The wallet with no address on record: says so; nothing short, nothing to open for addresses.
  await homeRow(home, 'Orbit Swap').click();
  await expect(home.locator('#home-no-address')).toHaveText('Journear has no address on record for this wallet yet.');
  await expect(home.locator('#home-addresses-closed')).toHaveCount(0);
  await expect(home.locator('#home-open-wallet')).toHaveCount(0);
  await home.getByRole('button', { name: 'Your wallets' }).click();

  // The planted wallet, before: three chains, all short, none in full anywhere.
  await homeRow(home, 'Sodax').click();
  await expectShort(home, 'stellar', G);
  await expectShort(home, 'evm', wallet.evm);
  await expectShort(home, 'near', NEAR);
  await expect(home.locator('#home-panel-addresses a')).toHaveCount(0);
  for (const full of [G, NEAR, wallet.evm]) expect((await markup(home)).includes(full)).toBe(false);

  await openWallet(home);
  await expect(home.locator('#home-export-mismatch')).toHaveText(MISMATCH);
  await homeTab(home, 'Addresses');
  // After: the wallet's own addresses, never the record's (not in full, not short, not in a link), and the page says so.
  await expect(home.locator('#home-address-mismatch')).toHaveText(MISMATCH);
  // The note sits inside the addresses' card, at a phone's width too.
  for (const width of [1280, 390]) {
    await home.setViewportSize({ width, height: 844 });
    const [note, card] = await Promise.all([home.locator('#home-address-mismatch').boundingBox(), home.locator('#home-panel-addresses .home-addresses').boundingBox()]);
    expect(note && card && note.x >= card.x && note.x + note.width <= card.x + card.width, `the note inside the card at ${width} px`).toBe(true);
  }
  await home.setViewportSize({ width: 1280, height: 800 });
  await expect(home.locator('#home-address-stellar')).toHaveText(wallet.stellar);
  await expect(home.locator('#home-address-evm')).toHaveText(wallet.evm);
  // NEAR: the wallet's own implicit account, never the planted one.
  await expect(home.locator('#home-address-near')).toHaveText(/^[0-9a-f]{64}$/u);
  await expect(home.locator('#home-address-near')).not.toHaveText(NEAR);
  if (wallet.near) {
    await expect(home.locator('#home-address-near')).toHaveText(wallet.near);
    await expect(home.getByRole('link', { name: 'View on NearBlocks (test network)' })).toHaveAttribute('href', `https://testnet.nearblocks.io/address/${wallet.near}`);
  }
  await expect(home.getByRole('link', { name: 'View on StellarExpert (test network)' })).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/account/${wallet.stellar}`);
  const after = await markup(home);
  for (const bad of [G, NEAR, shortAddress(G), shortAddress(NEAR)]) expect(after.includes(bad), 'the planted address in the page').toBe(false);
  await shots(home, 'home-addr-05-after-opening-planted-address', browserName);
  await stubClipboard(home);
  await home.locator('#home-copy-stellar').click();
  await expect.poll(() => copied(home)).toEqual([wallet.stellar]);

  // Another wallet of the same person stays short: opening one wallet says nothing about another.
  await home.getByRole('button', { name: 'Your wallets' }).click();
  await homeRow(home, 'Lumen Pay').click();
  await expectShort(home, 'stellar', OTHER.stellar);
  await expectShort(home, 'evm', OTHER.evm);
  await expect(home.locator('#home-open-wallet')).toBeVisible();
  for (const full of Object.values(OTHER)) expect((await markup(home)).includes(full)).toBe(false);
});
