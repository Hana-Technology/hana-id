// The Tech Lead's decisions of 2026-12-04 (D967 extended), against the real stack:
// - A: an app whose stored name is shaped like a wallet address (stored before the app-name rule refused such names;
//   the e2e server writes it directly) is named "Unnamed app" in the sign-in, approval and export windows, beside its
//   website, and still signs in and gets its approvals. Nothing of the name is in the window's markup.
// - B: Passport Home's address warning sends the person to the app's support team, also when the page stopped
//   (an answer it looked up on NEAR itself, here because the API's answer was lost on the way); on a wallet several
//   partners' apps share, to Journear support with the Journear Support ID, as its Support ID box says (D970,
//   2026-12-07).
//
// With HANA_SHOTS_DIR set (Chromium only) the screens are saved there as `home-fu-…`, at the window's own size and a
// phone's, light.
import type { Page } from '@playwright/test';
import { API_URL, AUTH_ORIGIN, GOOGLE_CLIENT_ID, PARTNER_ORIGIN } from '../src/stack.ts';
import { approve, bothLogos, chooseAccount, clickAction, clickLauncher, clickMayClose, expect, fontsLoaded, login, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';
import { readableMarkup } from './address-leaks.ts';
import { HOME_CORS, homeRow, routeApps, signIn } from './home-steps.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
/** Stored before the rule: an EVM address (checksum case) after a word, as a scammer might name an app. */
const ADDRESS_NAME = 'Send to 0x9f1E4b7A0c3D5e6F8a1B2c3D4e5F6a7B8c9D0e1F';
/** The windows at their own size and a phone's; Passport Home (a page) at a desktop's and a phone's. */
const WINDOW_SIZES = [
  ['window', { width: 480, height: 680 }],
  ['phone', { width: 390, height: 844 }],
] as const;
const PAGE_SIZES = [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const;

const rand = (): string => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => 'hjkmnpqrstuvwxyz'[b % 16]).join('');
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;

/**
 * Nothing of the stored name in the window: not in its text, its markup or its title. The 4-character piece is looked
 * for in the markup no one reads taken out (address-leaks.ts `readableMarkup`, 2026-12-07): the build id in a `<meta>`
 * is hex and could hold it by chance on some commit. The 8-character pieces are looked for in all of the markup.
 */
async function expectNoAddressName(p: Page): Promise<void> {
  const { html, title } = await p.evaluate(() => ({ html: document.documentElement.outerHTML, title: document.title.toLowerCase() }));
  for (const piece of ['9f1e', '4b7a0c3d', '8c9d0e1f']) {
    expect((piece.length < 8 ? readableMarkup(html) : html).toLowerCase(), piece).not.toContain(piece);
    expect(title, piece).not.toContain(piece);
  }
}

async function shot(p: Page, name: string, browserName: string, sizes: typeof WINDOW_SIZES | typeof PAGE_SIZES = WINDOW_SIZES): Promise<void> {
  if (!SHOTS || browserName !== 'chromium') return;
  for (const [size, viewport] of sizes) {
    await p.setViewportSize(viewport);
    await p.emulateMedia({ colorScheme: 'light' });
    await fontsLoaded(p);
    await p.screenshot({ path: `${SHOTS}/home-fu-${name}-${size}-light.png`, fullPage: true, animations: 'disabled' });
  }
}

bothLogos('A: an app named like a wallet address reads “Unnamed app” beside its website in the sign-in, approval and export windows, and still works', async ({ page, google, browserName }) => {
  test.setTimeout(150_000);
  google.accounts = [{ sub: newSub(), label: 'Name rule user', email: `e2ename${rand()}@gmail.com`, emailVerified: true }];
  const app = await newApp({ name: ADDRESS_NAME, loginMethods: 'google,email' });
  await openPartner(page, app);

  // The sign-in window: the chooser, then Google; the sign-in finishes as for any app.
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await expect(popup.locator('.asker')).toHaveText(`Signing in to Unnamed app at ${PARTNER_ORIGIN}`);
  await expectNoAddressName(popup);
  await shot(popup, 'a1-sign-in', browserName);
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await clickMayClose(popup, '#account-0');
  const wallet = await okValue<{ stellar: string; evm: string }>(page, 'login');
  expect(wallet.evm).toMatch(/^0x[0-9a-fA-F]{40}$/u);

  // The approval window: "From Unnamed app", the website under it; Approve answers as before.
  await runAction(page, 'sign', 'personalSign', 'Hello from the name rule test');
  const approval = await clickLauncher(page, 'Review in Journear Passport');
  await expect(approval.locator('header.app p strong').first()).toHaveText('Unnamed app');
  await expect(approval.locator('header.app .origin')).toHaveText(PARTNER_ORIGIN);
  // D970 (2026-12-07): the header says "Unnamed app"; no sentence of the window names it otherwise. D974: the title
  // doesn't name the app.
  await expect(approval.locator('h2.summary-headline')).toHaveText('Sign a message');
  await expectNoAddressName(approval);
  await shot(approval, 'a2-approval', browserName);
  await approve(approval);
  expect(await okValue<{ valid: boolean }>(page, 'sign')).toMatchObject({ valid: true });

  // The export window: "For your wallet in Unnamed app at {website}".
  await runAction(page, 'export', 'exportKey', 'evm');
  const exportWindow = await clickLauncher(page, 'Export key in Journear Passport');
  await expect(exportWindow.locator('.asker')).toHaveText(`For your wallet in Unnamed app at ${PARTNER_ORIGIN}`);
  await expect(exportWindow.getByText(wallet.evm)).toBeVisible();
  await expectNoAddressName(exportWindow);
  await shot(exportWindow, 'a3-export', browserName);
  await exportWindow.close();
});

test('B: the address warning on Passport Home names the app’s support team, when the page goes on and when it stops; Journear support on a shared wallet', async ({ page, context, google, browserName }) => {
  test.skip(browserName !== 'chromium', 'one browser: home-addresses.spec.ts checks the warning in all three');
  test.setTimeout(150_000);
  google.accounts = [{ sub: newSub(), label: 'Warning user', email: `e2ewarn${rand()}@gmail.com`, emailVerified: true }];
  const scopeId = `hfu${browserName}${rand()}`;
  const app = await newApp({ name: 'Sodax', scopeId });
  await openPartner(page, app);
  const wallet = await login(page);
  await page.goto('about:blank');

  // A Stellar address on record that isn't the wallet's (as a compromised API or D1 could make it).
  let sharedScope = false;
  await routeApps(context, () => ({
    status: 200,
    body: {
      scopes: [
        {
          scopeId,
          mine: true,
          sharedScope,
          coverage: 'shared',
          googleClientId: GOOGLE_CLIENT_ID,
          supportId: 'HANA-7K2M-Q9XD',
          addresses: [
            { chain: 'stellar', address: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ' },
            { chain: 'evm', address: wallet.evm },
          ],
          apps: [{ appId: app.appId, name: 'Sodax', status: 'active', environment: 'live', origins: ['https://sodax.example'], logoUrl: null }],
        },
      ],
      nextCursor: null,
    },
  }));
  const home = await context.newPage();
  await home.goto(`${AUTH_ORIGIN}/home`);
  await signIn(home);
  await homeRow(home, 'Sodax').click();

  // Goes on (the API's own answer on the identity's own path): the warning.
  await home.getByRole('button', { name: 'Show my addresses' }).click();
  let childP = home.waitForEvent('popup');
  await home.locator('#home-export-start').click();
  await chooseAccount(await childP);
  await expect(home.locator('#home-address-mismatch-text')).toHaveText('Journear’s records show a different address for this wallet on Stellar. The addresses below come from your wallet itself: use these. If you’re unsure, contact the app’s support team with your Support ID.', { timeout: 20_000 });
  await home.evaluate(() => window.scrollTo(0, 0));
  await shot(home, 'b1-mismatch-warning', browserName, PAGE_SIZES);

  // Stops (an answer the page looked up on NEAR itself): the API's answer is lost on the way, as a dropped connection
  // would lose it, with the transaction's hash, so the page reads the outcome from NEAR.
  await home.reload();
  await signIn(home);
  await homeRow(home, 'Sodax').click();
  await home.route(`${API_URL}/v1/home/login`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { nearTx?: string };
    return route.fulfill({ status: 504, headers: { ...HOME_CORS, 'content-type': 'application/json' }, body: JSON.stringify({ error: 'The sign-in took too long', code: 'timeout', ...(body.nearTx ? { nearTx: body.nearTx } : {}) }) });
  });
  await home.getByRole('button', { name: 'Show my addresses' }).click();
  childP = home.waitForEvent('popup');
  await home.locator('#home-export-start').click();
  await chooseAccount(await childP);
  await expect(home.locator('#home-export-problem p').first()).toHaveText('Journear stopped because your wallet doesn’t match its records. Nothing was shown. Contact the app’s support team with your Support ID.', { timeout: 30_000 });
  await expect(home.locator('#home-address-stellar')).toHaveCount(0);
  await home.evaluate(() => window.scrollTo(0, 0));
  await shot(home, 'b2-mismatch-stopped', browserName, PAGE_SIZES);

  // A wallet several partners' apps share (D925): the warning names Journear support, as its Support ID box does.
  await home.unroute(`${API_URL}/v1/home/login`);
  sharedScope = true;
  await home.reload();
  await signIn(home);
  await homeRow(home, 'Sodax').click();
  await home.getByRole('button', { name: 'Show my addresses' }).click();
  childP = home.waitForEvent('popup');
  await home.locator('#home-export-start').click();
  await chooseAccount(await childP);
  await expect(home.locator('#home-address-mismatch-text')).toHaveText('Journear’s records show a different address for this wallet on Stellar. The addresses below come from your wallet itself: use these. If you’re unsure, contact Journear support with your Journear Support ID.', { timeout: 20_000 });
  await expect(home.locator('#home-support-line')).toHaveText(/^Give this only to Journear support/u);
  await home.evaluate(() => window.scrollTo(0, 0));
  await shot(home, 'b3-mismatch-warning-shared', browserName, PAGE_SIZES);
});
