// Instant sign-in's sign-in window (D982 piece 4b), saved for the Tech Lead's review of its words and lines: the plain
// wait, "Loading your wallet" with shortened addresses marked "Still loading", the same once confirmed, back to the
// plain wait after a discard, "Creating your wallet", "Loading your wallet" with no line, one chain only, and the stop
// after a wallet check, and (D990) the words of a window that can't close itself once the vault let it go. The real
// /login/email page of the local stack in follow-up mode; the vault's notices are
// written to the stack's real relay from here (the vault's early check, piece 4a, is not needed to show them). Each
// screen at a phone's width (390 × 760), at the sign-in window's own size (480 × 640) and on a desktop (1280 × 800),
// in light and dark. Runs only with HANA_SHOTS_DIR set, in Chromium:
//
//   HANA_SHOTS_DIR=<dir> corepack pnpm exec playwright test --project=chromium tests/early-window-shots.spec.ts
//
// What each screen says and that no whole address reaches it is checked in the unit tests
// (packages/web/test/auth/email-follow.test.ts); this spec only saves them, and checks the lines aren't selectable.
import type { Page } from '@playwright/test';
import { type FollowNotice, RELAY_ID_HEADER, base64UrlEncode, encryptRelayValue, followSlot, relayIdFor } from '@hana-id/core';
import { API_URL, AUTH_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import { expect, fontsLoaded, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['phone', { width: 390, height: 760 }],
  ['window', { width: 480, height: 640 }],
  ['desktop', { width: 1280, height: 800 }],
] as const;
const SCHEMES = ['light', 'dark'] as const;

test.use({ locale: 'en-GB', timezoneId: 'Asia/Kuala_Lumpur' });
test.skip(({ browserName }) => !SHOTS || browserName !== 'chromium', 'HANA_SHOTS_DIR, Chromium only');

const LINES = [
  { chain: 'stellar', short: 'GDQP2…7XKA' },
  { chain: 'evm', short: '0x3623…fE72' },
  { chain: 'near', short: '3f2a…9c01' },
] as const;
const lines = () => LINES.map((l) => ({ ...l }));

interface Login {
  relayId: string;
  relayKey: Uint8Array;
  followKey: Uint8Array;
}

/** A login of an app with email, as /login/callback leaves it for the vault's next notice (slot 2). */
async function openFollowing(page: Page): Promise<Login> {
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const relayId = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  const context = {
    pk: 'pk_test_1111111111111111111111',
    appName: 'Partner App',
    parentOrigin: 'https://partner.example',
    scopeId: 's1',
    sessionPublicKey: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))),
    expiresAtMs: now + 3_600_000,
    salt: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))),
    keyIndex: 0,
    maxUses: 1,
    nonce: base64UrlEncode(crypto.getRandomValues(new Uint8Array(32))),
    clientId: 'shared.apps.googleusercontent.com',
    methods: ['google', 'email'],
    emailHint: null,
    opener: 'partner',
    vaultFrame: `hana-vault-${'cd'.repeat(16)}`,
    challengeId: null,
  };
  const items: Record<string, string> = {
    [`hana.email.${relayId}`]: JSON.stringify({ v: 1, createdAt: now, c: context }),
    [`hana.login.${relayId}`]: JSON.stringify({ v: 1, createdAt: now, relayKey: base64UrlEncode(relayKey), f: base64UrlEncode(followKey), home: relayId, next: 2 }),
  };
  await page.addInitScript(
    ({ origin, items }) => {
      if (location.origin !== origin) return;
      for (const [k, v] of Object.entries(items)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
    },
    { origin: AUTH_ORIGIN, items },
  );
  await page.goto(`${AUTH_ORIGIN}/login/email#${relayId}`);
  await expect(page.locator('h1')).toHaveText('Signing in');
  return { relayId, relayKey, followKey };
}

/** The vault's notice in `slot`, written to the stack's relay as the vault writes it (from the vault's origin). */
async function vaultSays(l: Login, slot: number, notice: FollowNotice): Promise<void> {
  const { id } = followSlot(l.followKey, slot);
  const value = await encryptRelayValue(l.relayKey, id, notice);
  const res = await fetch(`${API_URL}/v1/login-relay`, { method: 'POST', headers: { 'content-type': 'application/json', origin: VAULT_ORIGIN, [RELAY_ID_HEADER]: id }, body: JSON.stringify({ iv: value.iv, ct: value.ct }) });
  expect(res.status).toBe(204);
}

/** The screen on show: `<n>-<name>-<size>-<scheme>.png`, whole page. */
async function save(page: Page, n: string, name: string): Promise<void> {
  await fontsLoaded(page);
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const [size, viewport] of SIZES) {
      await page.setViewportSize(viewport);
      await page.screenshot({ path: `${SHOTS}/${n}-${name}-${size}-${scheme}.png`, fullPage: true, animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

test.describe('never retried (D985)', () => {
  // The lines' no-selection check is a security check of the window: a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });

  test('found: the plain wait, the shortened lines still loading, confirmed, and back to the plain wait', async ({ page }) => {
    const l = await openFollowing(page);
    await save(page, '01', 'plain-wait');
    await vaultSays(l, 2, { t: 'early_found', lines: lines() });
    await expect(page.locator('#early-lines li')).toHaveCount(3);
    await expect(page.locator('h1')).toHaveText('Loading your wallet');
    // Nothing to select: a triple click selects no text of the lines.
    await page.locator('#early-lines .early-short').first().click({ clickCount: 3 });
    expect(await page.evaluate(() => String(window.getSelection() ?? ''))).not.toContain('…');
    expect(await page.locator('#early-lines').evaluate((el) => getComputedStyle(el).userSelect)).toBe('none');
    await save(page, '02', 'found-still-loading');
    await vaultSays(l, 4, { t: 'early_confirmed', lines: lines() });
    await expect(page.locator('#early-lines')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('.early-mark')).toHaveCount(0);
    await save(page, '03', 'found-confirmed');
    await vaultSays(l, 6, { t: 'early_discard' });
    await expect(page.locator('#early-lines')).toHaveCount(0);
    await expect(page.locator('h1')).toHaveText('Signing in');
    await save(page, '04', 'discarded-plain-wait');
  });
});

test('a first sign-in: “Creating your wallet”', async ({ page }) => {
  const l = await openFollowing(page);
  await vaultSays(l, 2, { t: 'early_new' });
  await expect(page.locator('h1')).toHaveText('Creating your wallet');
  await save(page, '05', 'new-creating');
});

test('found with no line to show, and one chain only', async ({ page }) => {
  const l = await openFollowing(page);
  await vaultSays(l, 2, { t: 'early_found', lines: [] });
  await expect(page.locator('h1')).toHaveText('Loading your wallet');
  await save(page, '06', 'found-no-lines');
  // A window of its own (the same page would only change its fragment).
  const other = await page.context().newPage();
  const m = await openFollowing(other);
  await vaultSays(m, 2, { t: 'early_found', lines: [{ chain: 'evm', short: '0x3623…fE72' }] });
  await expect(other.locator('#early-lines li')).toHaveCount(1);
  await save(other, '07', 'found-one-chain');
});

test('the stop after a wallet check', async ({ page }) => {
  const l = await openFollowing(page);
  await vaultSays(l, 2, { t: 'early_found', lines: lines() });
  await expect(page.locator('#early-lines li')).toHaveCount(3);
  await vaultSays(l, 4, { t: 'stop', code: 'wallet_check_failed' });
  await expect(page.locator('h1')).toHaveText('Sign-in stopped');
  await save(page, '08', 'stop-wallet-check');
});

test('D990: the window that can’t close itself after the vault let it go: “Almost done”, “You can close this window…”', async ({ page }) => {
  const l = await openFollowing(page);
  await vaultSays(l, 2, { t: 'leave', banners: [] });
  // A window the page opened itself (page.goto, not window.open) is one a browser won't let close: the words stay.
  await expect(page.locator('#signin-left')).toBeVisible();
  await expect(page.locator('#signin-left h1')).toHaveText('Almost done');
  await expect(page.locator('#signin-left')).toContainText('You can close this window. Your wallet is loading in the app.');
  await save(page, '09', 'leave-cant-close-v2');
});
