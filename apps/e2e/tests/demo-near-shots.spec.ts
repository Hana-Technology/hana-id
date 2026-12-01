// Screens of the demo's NEAR card for review, in light and dark, desktop and phone: signed out (no card), signed in,
// each stage of the gasless write (Hana's relayer mocked at the network layer and held at each step), the approval
// window, success with the guestbook list, and an error. Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/demo-near-shots.spec.ts
import { type Page } from '@playwright/test';
import { routeNearRelayer } from '../src/near-relay.ts';
import { DEMO_ORIGIN, E2E_GUESTBOOK, NEAR_RPC } from '../src/stack.ts';
import { DEMO_APP, approve, chooseAccount, expect, newApp, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const VIEWPORTS = { desktop: { width: 1100, height: 1000 }, phone: { width: 390, height: 844 } } as const;

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

async function chain(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(NEAR_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return ((await res.json()) as { result: Record<string, unknown> }).result;
}

/** Each screen in both color schemes and both widths; `full`: the whole page, else the NEAR card (or `target`). */
async function shots(page: Page, name: string, o: { full?: boolean; target?: string } = {}): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [vp, size] of Object.entries(VIEWPORTS)) {
      await page.setViewportSize(size);
      const path = `${SHOTS}/${name}-${scheme}-${vp}.png`;
      if (o.full) await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      else await page.locator(o.target ?? '#near').screenshot({ path, animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize(VIEWPORTS.desktop);
}

/** Approves the request `click` sends: in the approval window still open from the last one, or in a new one. */
async function approveNext(page: Page, open: Page, click: () => Promise<void>): Promise<void> {
  const fresh = page.waitForEvent('popup', { timeout: 10_000 }).catch(() => null);
  await click();
  const w = open.isClosed() ? await fresh : open;
  if (!w) throw new Error('No approval window');
  await approve(w);
}

test('screens of the NEAR card', async ({ page, browserName, google }) => {
  // A fresh Google account, so a NEAR account no other test has activated (the first write shows "Setting up your account…").
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('');
  google.accounts = [{ sub: `1${digits}`, label: 'NEAR demo', email: `e2enearshots${digits.slice(0, 8)}@gmail.com`, emailVerified: true }];
  test.skip(!SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');
  test.setTimeout(120_000);
  const activation = gate();
  const relaying = gate();
  let failNext = false;
  // The shared relay (src/near-relay.ts), held at each stage and refusing the write when asked.
  const relayer = await routeNearRelayer(page, ['demo'], {
    intercept: async (kind) => {
      if (kind === 'activate') {
        await activation.wait;
        return undefined;
      }
      if (failNext) return { status: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'receiver_not_allowed', error: 'receiver not allowed' }) };
      await relaying.wait;
      return undefined;
    },
  });
  // Other writers, one of them hostile.
  await chain('e2e_guestbook_add', { account_id: 'alice.testnet', text: 'First! gm from NEAR testnet 🌸' });
  await chain('e2e_guestbook_add', { account_id: 'mallory.testnet', text: '<img src=x onerror=alert(1)> ‮gnp.exe https://evil.example' });
  await chain('e2e_guestbook_add', { account_id: 'a'.repeat(20) + '.' + 'b'.repeat(20) + '.testnet', text: 'Building on NEAR with Journear Passport: sign in with email, write with zero NEAR, no extension, no seed phrase.' });

  await newApp(DEMO_APP);
  await page.setViewportSize(VIEWPORTS.desktop);
  await page.goto(`${DEMO_ORIGIN}/`);
  await expect(page.locator('#status')).toHaveText('Signed out.');
  await shots(page, '01-signed-out', { full: true });

  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await chooseAccount(await popup);
  await expect(page.locator('#near')).toBeVisible();
  await expect(page.locator('#near-messages li')).toHaveCount(3);
  await shots(page, '02-signed-in', { full: true });
  await shots(page, '02-signed-in-card');

  // A first write with the activation held: "Setting up your account…" (D941).
  await page.locator('#near-text').fill('gm from Journear Passport: my first NEAR transaction, and I hold zero NEAR');
  const approvalP = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Write to the guestbook (no NEAR needed)' }).click();
  await expect(page.locator('#near-stage')).toHaveText('Setting up your account… this takes a few seconds the first time.');
  const approval = await approvalP;
  await page.bringToFront();
  await shots(page, '03-stage-preparing');
  activation.open();
  // D941: the first write right after this page created the account.
  await expect(page.locator('#near-stage')).toHaveText('Setting up your account… this takes a few seconds the first time. Then approve your message in the Journear Passport window.');
  await shots(page, '04-stage-approving');
  // D808: the plain summary leads; the request's kind heading is in the details.
  // D885: the demo guestbook's write is a reviewed call: plain words, the contract named as checked by Journear.
  await expect(approval.locator('h2.summary-headline')).toHaveText(/wants to add a message to the demo guestbook$/u);
  await expect(approval.locator('p.summary-line').last()).toHaveText(`It uses Journear demo guestbook (${E2E_GUESTBOOK}, checked by Journear).`);
  for (const scheme of ['light', 'dark'] as const) {
    await approval.emulateMedia({ colorScheme: scheme });
    await approval.screenshot({ path: `${SHOTS}/04-approval-window-${scheme}.png`, fullPage: true, animations: 'disabled' });
  }
  await approve(approval);
  await expect(page.locator('#near-stage')).toHaveText('Sending it. Journear pays the network fee…');
  await shots(page, '05-stage-relaying');
  relaying.open();
  await expect(page.locator('#near-done')).toBeVisible();
  await expect(page.locator('#near-messages li.mine')).toHaveCount(1);
  await shots(page, '06-success-with-list');

  // A refusal from the relayer, in the card.
  failNext = true;
  await page.locator('#near-text').fill('this one is refused');
  await approveNext(page, approval, () => page.getByRole('button', { name: 'Write to the guestbook (no NEAR needed)' }).click());
  await expect(page.locator('#near-error')).toBeVisible();
  // D889: plain words, before anything was sent.
  await expect(page.locator('#near-error-text')).toHaveText('Journear isn’t set up to pay for this guestbook, so it refused this request. Nothing was sent. Tell the Journear team.');
  await page.bringToFront();
  await shots(page, '07-error');

  // Sign a transaction with zero NEAR: signed, not sent.
  await approveNext(page, approval, () => page.getByRole('button', { name: 'Sign a transaction' }).click());
  await expect(page.locator('#near-results li').first()).toContainText('signed, not sent');
  await page.bringToFront();
  await shots(page, '08-transaction-not-sent');
  expect(relayer.problems).toEqual([]);
});
