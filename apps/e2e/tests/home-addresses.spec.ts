// Passport Home's Addresses tab (D967): nothing of an address that comes only from Journear's records (the wallet
// directory, the API's list) is in the page until the wallet is opened on it. Each chain on record is named, "hidden
// until you open your wallet". "Show my addresses" opens the wallet for its addresses alone, on the Addresses tab: a
// fresh sign-in, one derive, the three addresses worked out in the browser from the wallet's own key, and the key
// zeroed at once (no key screen, no key word, no timer). Then each is shown in full, with Copy and the explorer link;
// where the record differs, the wallet's own is shown, the page says so, and Journear's staff get one report.
//
// - "a wallet made by a partner login…": the real API's list and the real `POST /v1/home/login` (the derive), as in
//   home-export.spec.ts.
// - "a planted address…": the listing is routed (so its addresses can be wrong on purpose, as a compromised API or D1
//   could make them), with several wallets and a wallet with no address on record; the derive and the report are the
//   API's own.
//
// With HANA_SHOTS_DIR set (Chromium only) the screens are saved there as `home-addr-v3-…`, at desktop and phone width,
// light and dark.
//
// SECURITY: no key is shown or read here: the addresses-only path never makes one visible, and "Move wallet" is only
// looked at, never opened.
import type { Page, Request } from '@playwright/test';
import type { GoogleStub } from '../src/google-stub.ts';
import { API_URL, AUTH_ORIGIN, GOOGLE_CLIENT_ID } from '../src/stack.ts';
import { chooseAccount, expect, login, newApp, openPartner, test, walletDirectory } from './fixtures.ts';
import { homeRow, homeTab, routeApps, shots, signIn } from './home-steps.ts';

const G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const NEAR = 'ab'.repeat(32);
const HIDDEN_LINE = 'Your addresses stay hidden until you press “Show my addresses”. You’ll sign in again so Journear can check they’re really yours.';
const INTRO = 'To show your addresses, sign in again. This checks that they really are yours.';
const MISMATCH_TITLE = 'Check before you send';
const MISMATCH = 'Journear’s records show a different address for this wallet on Stellar and NEAR. The addresses below come from your wallet itself: use these. If you’re unsure, contact the app’s support team with your Support ID.';

/** Random letters that are never hex or base32 digits, so nothing random in the page can look like part of an address. */
const rand = (): string => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => 'hjkmnpqrstuvwxyz'[b % 16]).join('');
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

/**
 * Nothing of `addresses` in the page: no run of 4 of their characters in the markup (text, ids, labels, titles, data
 * attributes, links) or in any element's accessible name. The markup is split into words at every character that is
 * not a letter or digit; a piece of an address would be a word made only of that address's characters (`GA7Q`, `0x2a3f`,
 * `9b1c`), so only those words are searched. A real wallet's hex address otherwise "leaks" through ordinary words of the
 * page (its run `defa` in `default`): a run of it inside a word with any other character is not a piece of it.
 */
async function expectNothingOf(home: Page, ...addresses: string[]): Promise<void> {
  const { html, names } = await home.evaluate(() => ({
    html: document.documentElement.outerHTML,
    names: [...document.querySelectorAll('*')].map((e) => [e.getAttribute('aria-label'), e.getAttribute('title'), e.getAttribute('alt')].filter(Boolean).join(' ')).join('\n'),
  }));
  // All-digit words are left out of this pass: the stack's own ports (`localhost:5240` with HANA_E2E_PORT_BASE 5210)
  // and other numbers in the page share runs with an address's digits by chance (a run "5240" of a random address made
  // this flake). What that misses: a piece of an address made only of 4 to 7 digits, shown as a word of its own (an
  // EVM address's `0x5290…` cut to `5290`, or a 7-digit run of a NEAR account). Any 8 or more characters of an address,
  // digits only or not, are still caught by the raw pass below.
  const words = `${html}\n${names}`.split(/[^0-9A-Za-z]+/u).filter((w) => w.length >= 4 && !/^[0-9]+$/u.test(w));
  for (const a of addresses) {
    const own = new Set(a);
    const candidates = words.filter((w) => [...w].every((c) => own.has(c)));
    for (let i = 0; i + 4 <= a.length; i++) {
      const run = a.slice(i, i + 4);
      expect(
        candidates.find((w) => w.includes(run)),
        `“${run}” of an address on record is in the page`,
      ).toBeUndefined();
    }
  }
  // A second pass over the raw markup and names, words or not (PR 201's second review): no run of 8 or more characters
  // of an address anywhere, so one glued to other letters (`id="near${a}"`, `title="${a}wallet"`) is caught too. A hex
  // address is compared without letter case (an EVM address's checksum case is not part of it).
  const raw = `${html}\n${names}`;
  for (const a of addresses) {
    const hex = /^(0x)?[0-9a-f]+$/iu.test(a);
    const hay = hex ? raw.toLowerCase() : raw;
    const needle = hex ? a.toLowerCase() : a;
    for (let i = 0; i + 8 <= needle.length; i++) {
      const run = needle.slice(i, i + 8);
      expect(hay.includes(run), `“${run}” of an address on record is in the page's markup`).toBe(false);
    }
  }
}

/** The address mismatch reports the page sent. */
function watchReports(home: Page): { sent: Request[] } {
  const sent: Request[] = [];
  home.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === `${API_URL}/v1/home/address-mismatch`) sent.push(r);
  });
  return { sent };
}

/** "Show my addresses", then its sign-in again with the stub's chooser, up to the addresses shown. */
async function showAddresses(home: Page, shot?: { browserName: string }): Promise<void> {
  await home.getByRole('button', { name: 'Show my addresses' }).click();
  // Still on Addresses: the first screen is there, in plain words, with no key named.
  await expect(home.getByRole('tab', { name: 'Addresses', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(home.locator('#home-panel-addresses #home-export-title')).toBeFocused();
  await expect(home.locator('#home-export-intro')).toHaveText(INTRO);
  await expect(home.locator('#home-export-start')).toHaveText('Sign in again');
  expect(await home.locator('#home-panel-addresses').innerText()).not.toMatch(/\bkey|export|move/iu);
  if (shot) {
    await home.evaluate(() => window.scrollTo(0, 0));
    await shots(home, 'home-addr-v3-02-sign-in-again', shot.browserName);
  }
  const childP = home.waitForEvent('popup');
  await home.locator('#home-export-start').click();
  await chooseAccount(await childP);
  await expect(home.locator('#home-address-stellar')).toBeVisible({ timeout: 20_000 });
  await expect(home.getByRole('heading', { level: 2, name: 'Your addresses' })).toBeFocused();
}

test('a wallet made by a partner login: hidden until “Show my addresses”, then in full with Copy and the explorer link, from the real API; no key, and “Move wallet” still needs its own sign-in', async ({ page, context, google, browserName }) => {
  test.setTimeout(150_000);
  freshAccount(google);
  const scopeId = newScope(browserName);
  const app = await newApp({ name: 'Addresses E2E App', scopeId });
  await openPartner(page, app);
  const wallet = (await login(page)) as { stellar: string; evm: string; near?: string };
  await expect.poll(async () => (await walletDirectory(wallet.stellar)).length, { timeout: 15_000 }).toBe(1);

  const home = await context.newPage();
  const reports = watchReports(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await home.locator(`.home-row[data-scope="${scopeId}"]`).click();
  await expect(home.getByRole('heading', { level: 1, name: 'Wallet details' })).toBeFocused();

  // Before: each chain named and hidden; no Copy but the Support ID's, no link; nothing of any address in the page.
  await expect(home.locator('#home-addresses-closed-line')).toHaveText(HIDDEN_LINE);
  await expect(home.locator('#home-address-hidden-stellar')).toHaveText('Stellar: hidden');
  await expect(home.locator('#home-address-hidden-evm')).toHaveText('Ethereum-style (Ethereum and similar networks): hidden');
  await expect(home.locator('#home-panel-addresses button', { hasText: /^Copy$/u })).toHaveCount(1);
  await expect(home.locator('#home-copy-support')).toBeVisible();
  await expect(home.locator('#home-panel-addresses a')).toHaveCount(0);
  await expectNothingOf(home, wallet.stellar, wallet.evm, wallet.evm.toLowerCase(), ...(wallet.near ? [wallet.near] : []));
  await home.evaluate(() => window.scrollTo(0, 0));
  await shots(home, 'home-addr-v3-01-before-opening', browserName);

  await showAddresses(home, { browserName });

  // After: each address in full, Copy, the links; no key screen, no key button, nothing left of the opening.
  await expect(home.locator('#home-address-stellar')).toHaveText(wallet.stellar);
  await expect(home.locator('#home-address-evm')).toHaveText(wallet.evm);
  await expect(home.locator('#home-address-near')).toHaveText(/^[0-9a-f]{64}$/u);
  if (wallet.near) await expect(home.locator('#home-address-near')).toHaveText(wallet.near);
  await expect(home.locator('#home-addresses-closed')).toHaveCount(0);
  await expect(home.locator('#home-address-mismatch')).toHaveCount(0);
  await expect(home.locator('.home-address-hidden')).toHaveCount(0);
  await expect(home.getByRole('button', { name: /key/iu })).toHaveCount(0);
  await expect(home.getByRole('link', { name: 'View on StellarExpert (test network)' })).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/account/${wallet.stellar}`);
  await home.evaluate(() => window.scrollTo(0, 0));
  await shots(home, 'home-addr-v3-03-after-opening', browserName);
  await stubClipboard(home);
  await home.locator('#home-copy-stellar').click();
  await expect(home.locator('.home-toasts .jp-toast').last()).toHaveText('Copied the Stellar address.');
  await home.locator('#home-copy-evm').click();
  await expect.poll(() => copied(home)).toEqual([wallet.stellar, wallet.evm]);
  expect(reports.sent).toHaveLength(0);

  // "Move wallet": collapsed, its own first step; nothing of a key is open (it takes a new sign-in).
  await homeTab(home, 'Move wallet');
  await expect(home.locator('#home-export-open')).toBeVisible();
  await expect(home.locator('#home-export-stellar')).toHaveCount(0);
  await home.goBack();
  await home.goForward();
  await expect(home.locator('#home-export-stellar')).toHaveCount(0);
});

test('a planted address on record is never shown or copied: the wallet’s own is, with the warning, and staff get one report; several wallets and one with no address on record', async ({ page, context, google, browserName }) => {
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
        { scopeId: `${scopeId}d`, mine: true, coverage: 'unknown', googleClientId: GOOGLE_CLIENT_ID, supportId: 'HANA-5R7T-Y2UP', addresses: [{ chain: 'stellar', address: OTHER.stellar }], apps: [listedApp('app_nova01', 'Nova Lend')] },
      ],
      nextCursor: null,
    },
  }));
  const home = await context.newPage();
  const reports = watchReports(home);
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);

  // The wallet with no address on record: says so; nothing hidden, nothing to open for addresses.
  await homeRow(home, 'Orbit Swap').click();
  await expect(home.locator('#home-no-address')).toHaveText('Journear has no address on record for this wallet yet.');
  await expect(home.locator('#home-addresses-closed')).toHaveCount(0);
  await expect(home.locator('#home-show-addresses')).toHaveCount(0);
  await home.getByRole('button', { name: 'Your wallets' }).click();

  // A wallet whose coverage Journear hasn't read yet: the line points at “Check now” (above, on the same page), no button.
  await homeRow(home, 'Nova Lend').click();
  await expect(home.locator('#home-check')).toBeVisible({ timeout: 15_000 });
  await expect(home.locator('#home-addresses-closed-line')).toHaveText('Your addresses stay hidden until Journear checks whether it can open this wallet here. Press “Check now” above first.');
  await expect(home.locator('#home-show-addresses')).toHaveCount(0);
  await expectNothingOf(home, OTHER.stellar);
  await home.evaluate(() => window.scrollTo(0, 0));
  await shots(home, 'home-addr-v3-05-coverage-not-checked', browserName);
  await home.getByRole('button', { name: 'Your wallets' }).click();

  // The planted wallet, before: three chains, all hidden, nothing of any address anywhere.
  await homeRow(home, 'Sodax').click();
  await expect(home.locator('.home-address-hidden')).toHaveCount(3);
  await expect(home.locator('#home-panel-addresses a')).toHaveCount(0);
  await expectNothingOf(home, G, NEAR, wallet.evm, wallet.evm.toLowerCase());

  const answered = home.waitForResponse((r) => r.url() === `${API_URL}/v1/home/address-mismatch` && r.request().method() === 'POST');
  await showAddresses(home);
  // After: the wallet's own addresses, never the record's, and the page says so.
  await expect(home.locator('#home-address-mismatch-title')).toHaveText(MISMATCH_TITLE);
  await expect(home.locator('#home-address-mismatch-text')).toHaveText(MISMATCH);
  await expect(home.getByRole('alert').filter({ hasText: MISMATCH_TITLE })).toBeVisible();
  await expect(home.locator('#home-address-stellar')).toHaveText(wallet.stellar);
  await expect(home.locator('#home-address-evm')).toHaveText(wallet.evm);
  await expect(home.locator('#home-address-near')).toHaveText(/^[0-9a-f]{64}$/u);
  await expect(home.locator('#home-address-near')).not.toHaveText(NEAR);
  if (wallet.near) await expect(home.getByRole('link', { name: 'View on NearBlocks (test network)' })).toHaveAttribute('href', `https://testnet.nearblocks.io/address/${wallet.near}`);
  await expect(home.getByRole('link', { name: 'View on StellarExpert (test network)' })).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/account/${wallet.stellar}`);
  await expectNothingOf(home, G, NEAR);
  // One report, accepted by the API: which chains, how it went; no address.
  expect((await answered).status()).toBe(200);
  await expect.poll(() => reports.sent.length).toBe(1);
  const body = JSON.parse(reports.sent[0]!.postData() ?? '{}') as Record<string, unknown>;
  expect(body).toEqual({ scopeId, chains: ['stellar', 'near'], outcome: 'shown', path: 'own', source: 'api' });
  for (const a of [G, NEAR, wallet.stellar, wallet.evm]) expect(reports.sent[0]!.postData()).not.toContain(a);
  // The note sits inside the addresses' card, at a phone's width too.
  for (const width of [1280, 390]) {
    await home.setViewportSize({ width, height: 844 });
    const [note, card] = await Promise.all([home.locator('#home-address-mismatch').boundingBox(), home.locator('#home-panel-addresses .home-addresses').boundingBox()]);
    expect(note && card && note.x >= card.x && note.x + note.width <= card.x + card.width, `the note inside the card at ${width} px`).toBe(true);
  }
  await home.setViewportSize({ width: 1280, height: 800 });
  await home.evaluate(() => window.scrollTo(0, 0));
  await shots(home, 'home-addr-v3-04-mismatch', browserName);
  await stubClipboard(home);
  await home.locator('#home-copy-stellar').click();
  await expect.poll(() => copied(home)).toEqual([wallet.stellar]);

  // Another wallet of the same person stays hidden: opening one wallet says nothing about another.
  await home.getByRole('button', { name: 'Your wallets' }).click();
  await homeRow(home, 'Lumen Pay').click();
  await expect(home.locator('.home-address-hidden')).toHaveCount(2);
  await expect(home.locator('#home-show-addresses')).toBeVisible();
  await expectNothingOf(home, OTHER.stellar, OTHER.evm);
  expect(reports.sent).toHaveLength(1);
});
