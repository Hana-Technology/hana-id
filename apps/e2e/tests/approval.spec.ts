// Signing through the approval popup (docs/batch-b-spec.md "Approval flow"): the launcher only opens the popup, the
// popup renders what it decoded itself, Approve is guarded against window-timing tricks, and the vault signs only an
// answer from its own popup whose digest matches the whole request.
import { type BrowserContext, type Page } from '@playwright/test';
import { approvalDigest, from0xHex } from '@hana-id/core';
import { verifyStellarSignature } from '@hana-id/core/signers/stellar';
import { AUTH_ORIGIN, LIVE_AUTH_ORIGIN, LIVE_PARTNER_ORIGIN, LIVE_VAULT_ORIGIN, SITE_B_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import {
  animationsDone,
  type App,
  VAULT_FRAME,
  approve,
  vaultFrame,
  KEEP_OPEN_MS,
  clickClosing,
  clickAction,
  clickLauncher,
  clickMayClose,
  closeOf,
  errorCode,
  errorOf,
  launcher,
  expect,
  login,
  newApp,
  newLiveApp,
  okValue,
  openPartner,
  peek,
  recordApproveRequests,
  reject,
  runAction,
  test,
} from './fixtures.ts';

// Never retried (D985): timing-dependent security checks (the Approve guard, the double-click, the reused popup), where
// a pass on a second try is a regression, not flakiness. `pnpm verify` gives every other spec one retry.
test.describe.configure({ retries: 0 });

async function loggedIn(page: Page, app?: App): Promise<{ stellar: string; evm: string }> {
  await openPartner(page, app ?? (await newApp()));
  return login(page);
}

/** Logged in to a live (pk_live_) app in the stack's live mode: the only kind of app that can sign raw (D39). */
async function loggedInLive(page: Page, app: App): Promise<{ stellar: string; evm: string }> {
  expect(await openPartner(page, app, { live: true })).toBe('ok');
  return login(page);
}

/** Starts hana.signRaw over `len` bytes of `fill` (Stellar `bytes`, EVM `digest`), built in the page as a Uint8Array. */
async function runSignRaw(page: Page, name: string, chain: 'stellar' | 'evm', len: number, fill: number): Promise<Uint8Array> {
  await page.evaluate(
    ([n, c, l, f]) => {
      const b = new Uint8Array(l).fill(f);
      (window as any).e2e.run(n, 'signRaw', c === 'evm' ? { chain: c, digest: b } : { chain: c, bytes: b });
    },
    [name, chain, len, fill] as const,
  );
  return new Uint8Array(len).fill(fill);
}

/** With HANA_SHOTS_DIR set (Chromium only), saves the popup's screen there for review. */
async function shot(popup: Page, name: string, browserName: string): Promise<void> {
  const dir = process.env.HANA_SHOTS_DIR;
  if (dir && browserName === 'chromium') await popup.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' });
}

/** The guard holds: nothing was signed `ms` after the attempt. */
async function stillPending(page: Page, name: string, ms = 1_500): Promise<void> {
  await page.waitForTimeout(ms);
  expect(await peek(page, name)).toEqual({ state: 'pending' });
}

/** Clicks at the centre of `selector` with the raw mouse, whether or not the element is enabled. */
async function rawClick(page: Page, selector: string, clickCount = 1): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} has no box`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount });
}

test('a Stellar payment is shown decoded and signed after a guarded Approve', async ({ page }) => {
  const { stellar } = await loggedIn(page);
  await runAction(page, 'sig', 'stellarSignTx');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.locator('header.app p strong').first()).toHaveText('E2E Partner');
  // A test app: the test-app badge after its name (2026-12-08; tests/test-app-badge.spec.ts).
  await expect(popup.locator('header.app .app-line > .test-app-badge')).toBeVisible();
  await expect(popup.getByText(stellar).first()).toBeVisible();
  await expect(popup.getByText('E2E Partner').first()).toBeVisible();
  await approve(popup);
  expect(await okValue(page, 'sig')).toEqual({ signerAddress: stellar, valid: true });
});

test('Reject returns 4001, and so does closing the popup', async ({ page }) => {
  await loggedIn(page);
  await runAction(page, 'rejected', 'personalSign', 'hello');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await reject(popup);
  expect(await errorCode(page, 'rejected')).toBe(4001);
  await expect(popup.getByRole('heading', { name: 'Rejected', exact: true })).toBeVisible();

  // The popup now waits for a follow-up; a new request is shown there, and closing the window rejects it.
  await runAction(page, 'closed', 'stellarSignMessage', 'bye');
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await popup.close();
  expect(await errorCode(page, 'closed')).toBe(4001);
});

test('after an answer the popup says what happened, counts down, and Close now ends it (D471)', async ({ page, browserName }) => {
  await loggedIn(page);
  await runAction(page, 'first', 'personalSign', 'one');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await popup.setViewportSize({ width: 420, height: 680 }); // APPROVE_FEATURES
  await animationsDone(popup);
  const approveBox = await popup.getByRole('button', { name: 'Approve', exact: true }).boundingBox();
  const rejectBox = await popup.getByRole('button', { name: 'Reject', exact: true }).boundingBox();
  await approve(popup);
  expect(await okValue(page, 'first')).toMatchObject({ valid: true });
  await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
  await expect(popup.getByText('Go back to E2E Partner.')).toBeVisible();
  await expect(popup.getByText('If it needs another approval, it’ll appear here.')).toBeVisible();
  await expect(popup.locator('p.countdown')).toHaveText(/^Closing in \d+ s$/u);
  // At the popup's size, Close now isn't where Approve and Reject were.
  const closeBox = await popup.locator('#approve-close').boundingBox();
  expect(closeBox!.y + closeBox!.height).toBeLessThan(Math.min(approveBox!.y, rejectBox!.y));
  await shot(popup, 'approved-light', browserName);
  await popup.emulateMedia({ colorScheme: 'dark' });
  await shot(popup, 'approved-dark', browserName);
  await popup.emulateMedia({ colorScheme: 'light' });

  // The countdown really moves.
  const before = await popup.locator('p.countdown').textContent();
  await expect(popup.locator('p.countdown')).not.toHaveText(before as string);

  // A double-click on Reject: the second click lands on the new screen and must not close the window.
  await runAction(page, 'second', 'personalSign', 'two');
  await expect(popup.getByText('Request 2 of 2', { exact: true })).toBeVisible();
  await rawClick(popup, 'button.secondary', 2);
  expect(await errorCode(page, 'second')).toBe(4001);
  await expect(popup.getByRole('heading', { name: 'Rejected', exact: true })).toBeVisible();
  await expect(popup.getByText('Nothing was sent or approved.')).toBeVisible();
  expect(popup.isClosed()).toBe(false);
  await shot(popup, 'declined-light', browserName);
  await popup.emulateMedia({ colorScheme: 'dark' });
  await shot(popup, 'declined-dark', browserName);
  await popup.emulateMedia({ colorScheme: 'light' });

  // Close now: past the 1 s, it closes the window and the vault stops reusing it.
  await popup.waitForTimeout(1_100);
  await clickClosing(popup, '#approve-close');
  await runAction(page, 'third', 'personalSign', 'three');
  const next = await clickLauncher(page, 'Review in Journear Passport');
  await expect(next.locator('header.app p strong').first()).toHaveText('E2E Partner');
  // A test app: the test-app badge after its name (2026-12-08; tests/test-app-badge.spec.ts).
  await expect(next.locator('header.app .app-line > .test-app-badge')).toBeVisible();
  await reject(next);
  expect(await errorCode(page, 'third')).toBe(4001);
});

// The specs whose subject is the next window close each answered one with Close now (fixtures.ts closeAnswered, D942);
// this is where the window's own close is checked in the browsers.
test('an answered popup closes by itself when its countdown ends, and the next request opens a new one (D471)', async ({ page }) => {
  await loggedIn(page);
  await runAction(page, 'first', 'personalSign', 'one');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await approve(popup);
  expect(await okValue(page, 'first')).toMatchObject({ valid: true });
  await expect(popup.locator('p.countdown')).toHaveText(/^Closing in \d+ s$/u);
  const answeredAt = Date.now();
  await closeOf(popup, KEEP_OPEN_MS + 10_000);
  // By itself, at the end of the countdown: not at once, and not by the test (it touches nothing in the window).
  expect(Date.now() - answeredAt).toBeGreaterThan(KEEP_OPEN_MS - 3_000);
  await runAction(page, 'second', 'personalSign', 'two');
  const next = await clickLauncher(page, 'Review in Journear Passport');
  expect(next).not.toBe(popup);
  await reject(next);
  expect(await errorCode(page, 'second')).toBe(4001);
});

test('a follow-up request appears in the same open popup and needs its own guarded Approve', async ({ page }) => {
  const { evm } = await loggedIn(page);
  await runAction(page, 'first', 'personalSign', 'one');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await approve(popup);
  expect(await okValue(page, 'first')).toMatchObject({ valid: true });
  await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();

  // Injected into the reused popup, then clicked within 1 s of rendering: no signature.
  let opened = false;
  page.on('popup', () => {
    opened = true;
  });
  await runAction(page, 'second', 'personalSign', 'two');
  await expect(popup.getByText('Request 2 of 2', { exact: true })).toBeVisible();
  await popup.mouse.move(10, 10);
  await rawClick(popup, 'button.primary');
  await stillPending(page, 'second', 600);
  expect(opened).toBe(false);

  await approve(popup);
  expect(await okValue(page, 'second')).toMatchObject({ valid: true });
  expect(evm).toMatch(/^0x/u);
});

// Simpler approvals piece 7's follow-up: a screen reader hears the request that replaces another, in the screen's own
// words (the title, who is asking, "Request 2 of 2"), from one polite live region outside #app; focus is never moved.
test('a follow-up request in the same popup is announced to screen readers; focus never moves to Approve', async ({ page }) => {
  await loggedIn(page);
  await runAction(page, 'first', 'personalSign', 'one');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  const announcer = popup.locator('#approve-announce');
  // There, empty, before and on the first request (the window is read as it opens).
  await expect(announcer).toHaveAttribute('role', 'status');
  await expect(announcer).toHaveAttribute('aria-live', 'polite');
  await expect(announcer).toHaveText('');
  // Screen readers only: out of the layout, so nothing on screen moves.
  expect(await announcer.evaluate((el) => [getComputedStyle(el).position, el.getBoundingClientRect().width <= 1, el.getBoundingClientRect().height <= 1])).toEqual(['absolute', true, true]);
  await approve(popup);
  expect(await okValue(page, 'first')).toMatchObject({ valid: true });
  await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
  await expect(announcer).toHaveText('');

  await runAction(page, 'second', 'personalSign', 'two');
  await expect(popup.getByText('Request 2 of 2', { exact: true })).toBeVisible();
  const title = ((await popup.locator('#app .summary-headline').textContent()) ?? '').replace(/\s+/gu, ' ').trim();
  expect(title).not.toBe('');
  await expect(announcer).toHaveText(`${title}. From E2E Partner. Request 2 of 2`);
  // What the browser's accessibility tree exposes: a status holding those words.
  await expect(popup.locator('body')).toMatchAriaSnapshot(`
    - status: "${title}. From E2E Partner. Request 2 of 2"
  `);
  // Focus is on no control (the answered screen's button went with it), never on Approve, which is still held off.
  const approveButton = popup.getByRole('button', { name: 'Approve', exact: true });
  await expect(approveButton).not.toBeFocused();
  await expect(approveButton).toBeDisabled();
  expect(await popup.evaluate(() => document.activeElement === document.body || document.activeElement === null)).toBe(true);
  await reject(popup);
  expect(await errorCode(page, 'second')).toBe(4001);
});

test('a scripted double-click across the launcher→popup opening produces no signature', async ({ page }) => {
  await loggedIn(page);
  await runAction(page, 'sig', 'stellarSignMessage', 'double');
  const button = page.frameLocator(VAULT_FRAME).getByRole('button', { name: 'Review in Journear Passport' });
  await expect(button).toBeVisible();
  const box = await page.locator(VAULT_FRAME).boundingBox();
  if (!box) throw new Error('no launcher box');
  const popupP = page.waitForEvent('popup');
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const popup = await popupP;
  // The second click lands where Approve renders, as soon as it is there.
  await popup.locator('button.primary').waitFor();
  await rawClick(popup, 'button.primary', 2);
  await stillPending(page, 'sig');
  await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
  await reject(popup);
  expect(await errorCode(page, 'sig')).toBe(4001);
});

test('an opacity-0 launcher: the click only opens the popup, and an immediate click there signs nothing', async ({ page }) => {
  await loggedIn(page);
  await page.evaluate(() => (window as any).e2e.hideLauncher());
  await runAction(page, 'sig', 'stellarSignMessage', 'invisible');
  await expect(page.frameLocator(VAULT_FRAME).getByRole('button', { name: 'Review in Journear Passport' })).toBeAttached();
  const box = await page.locator(VAULT_FRAME).boundingBox();
  if (!box) throw new Error('no launcher box');
  const popupP = page.waitForEvent('popup');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const popup = await popupP;
  await popup.locator('button.primary').waitFor();
  await rawClick(popup, 'button.primary');
  await stillPending(page, 'sig');
  await popup.close();
  expect(await errorCode(page, 'sig')).toBe(4001);
});

test('an opacity-0 overlay over the launcher takes the click: no popup, no signature', async ({ page }) => {
  await loggedIn(page);
  await page.evaluate(() => (window as any).e2e.coverLauncher());
  await runAction(page, 'sig', 'stellarSignMessage', 'covered');
  await expect(page.frameLocator(VAULT_FRAME).getByRole('button', { name: 'Review in Journear Passport' })).toBeVisible();
  const box = await page.locator(VAULT_FRAME).boundingBox();
  if (!box) throw new Error('no launcher box');
  let opened = false;
  page.on('popup', () => {
    opened = true;
  });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await stillPending(page, 'sig');
  expect(opened).toBe(false);
});

test.describe('the digest binds the answer to the whole request', () => {
  test.beforeEach(async ({ context }) => recordApproveRequests(context));

  /** Posts a forged hana:approve-result from inside the real popup (right window, right origin) for the request on show. */
  async function forgeFromPopup(popup: Page, mutate: (input: Parameters<typeof approvalDigest>[0]) => Parameters<typeof approvalDigest>[0]): Promise<void> {
    const req = await popup.waitForFunction(() => (window as any).__approveRequests?.at(-1)).then((h) =>
      h.evaluate((m: any) => ({ id: m.id, kind: m.kind, chain: m.chain, address: m.address, parentOrigin: m.parentOrigin, context: m.context, bytes: Array.from(m.bytes as Uint8Array) })),
    );
    const input = mutate({ ...req, bytes: Uint8Array.from(req.bytes) } as Parameters<typeof approvalDigest>[0]);
    const digest = Array.from(approvalDigest(input));
    await popup.evaluate(
      ([id, d, vault]) => window.opener.postMessage({ v: 1, t: 'hana:approve-result', id, approved: true, digest: Uint8Array.from(d as number[]) }, vault as string),
      // The vault that opened this popup: live mode's when the popup is on live mode's authOrigin.
      [req.id, digest, new URL(popup.url()).origin === LIVE_AUTH_ORIGIN ? LIVE_VAULT_ORIGIN : VAULT_ORIGIN] as const,
    );
  }

  test('a digest over a different context is refused (4001, no signature)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'stellarSignTx');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await forgeFromPopup(popup, (i) => ({ ...i, context: { networkPassphrase: 'Public Global Stellar Network ; September 2015' } }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('a digest over other bytes is refused (4001, no signature)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'personalSign', 'what you see');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await forgeFromPopup(popup, (i) => ({ ...i, bytes: new TextEncoder().encode('what you sign') }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('a digest over another kind is refused (4001, no signature)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'personalSign', 'a message');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    // Same chain, same (empty) context and bytes: only the kind differs.
    await forgeFromPopup(popup, (i) => ({ ...i, kind: i.kind === 'personal_sign' ? 'eip712' : 'personal_sign' }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('a digest over another chain is refused (4001, no signature)', async ({ page }) => {
    // Raw requests are a live app's (D39). One of 32 bytes fits both chains, so only the chain differs.
    await loggedInLive(page, await newLiveApp({ settings: { rawSign: 'approval' } }));
    await runSignRaw(page, 'sig', 'stellar', 32, 3);
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await forgeFromPopup(popup, (i) => ({ ...i, chain: i.chain === 'stellar' ? 'evm' : 'stellar' }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('a digest over another address is refused (4001, no signature)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'personalSign', 'whose key');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await forgeFromPopup(popup, (i) => ({ ...i, address: '0x000000000000000000000000000000000000dEaD' }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('a digest over another parent origin is refused (4001, no signature)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'stellarSignMessage', 'for which site');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await forgeFromPopup(popup, (i) => ({ ...i, parentOrigin: SITE_B_ORIGIN }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('a digest for another request id is refused (4001, no signature)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'personalSign', 'which request');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    // The result names the request on show; only the id inside the digest differs.
    await forgeFromPopup(popup, (i) => ({ ...i, id: `${i.id}-other` }));
    expect(await errorCode(page, 'sig')).toBe(4001);
  });

  test('the right digest, posted the same way, is accepted (the control for the cases above)', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'sig', 'personalSign', 'exact');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await forgeFromPopup(popup, (i) => i);
    expect(await okValue(page, 'sig')).toMatchObject({ valid: true });
  });
});

test.describe('raw signing', () => {
  // Only a live app signs raw (test apps never do, D39): these run as a pk_live_ app in the stack's live mode
  // (src/stack.ts), except the test-app refusal itself.
  test('a live app needs a guarded Approve under the raw warning when raw_sign is approval', async ({ page }) => {
    const { stellar } = await loggedInLive(page, await newLiveApp({ settings: { rawSign: 'approval' } }));
    const bytes = await runSignRaw(page, 'raw', 'stellar', 64, 2);
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await expect(popup.getByText('Signing this could hand over your whole account and everything in it.', { exact: false })).toBeVisible();
    await expect(popup.getByText('Your signature counts on every network, real-money ones included.', { exact: true })).toBeVisible();
    await expect(popup.getByText(stellar).first()).toBeVisible();
    await expect(popup.getByText(LIVE_PARTNER_ORIGIN, { exact: true })).toBeVisible();
    // A live app's popup has no test-network notice.
    await expect(popup.getByText('test money', { exact: false })).toHaveCount(0);
    // A click within 1 s of rendering signs nothing.
    await rawClick(popup, 'button.primary');
    await stillPending(page, 'raw', 600);
    await approve(popup);
    const { signature } = await okValue<{ signature: `0x${string}` }>(page, 'raw');
    expect(signature).toMatch(/^0x[0-9a-f]{128}$/u);
    expect(verifyStellarSignature(stellar, bytes, from0xHex(signature))).toBe(true);
  });

  test("is refused with 4100 when a live app's raw_sign is off, with no popup", async ({ page }) => {
    await loggedInLive(page, await newLiveApp());
    await runSignRaw(page, 'raw', 'evm', 32, 1);
    expect(await errorOf(page, 'raw')).toEqual({ code: 4100, reason: 'raw_sign_off' });
    await expect(launcher(page).getByRole('button', { name: 'Review in Journear Passport' })).toHaveCount(0);
  });

  test('is refused with 4100 for a test app even when raw_sign is approval, with no popup', async ({ page }) => {
    await loggedIn(page, await newApp({ settings: { rawSign: 'approval' } }));
    await runSignRaw(page, 'raw', 'stellar', 64, 2);
    expect(await errorOf(page, 'raw')).toEqual({ code: 4100, reason: 'raw_not_allowed_for_test_apps' });
    await expect(launcher(page).getByRole('button', { name: 'Review in Journear Passport' })).toHaveCount(0);
  });
});

test.describe('a message that is a blind hash (personal_sign)', () => {
  // 32 bytes, or text that is only a 32-byte hash in hex: the raw-signing rule. A test app is refused before any
  // window; a live app only with raw_sign on, and then under raw signing's red window.
  const HASH = `0x${'5a'.repeat(32)}` as const;
  const hexOf = (text: string) => `0x${Buffer.from(text, 'utf8').toString('hex')}` as const;

  test('a test app: 32 bytes and a hash’s hex as text are refused with 4100 and no window, even with raw_sign approval', async ({ page }) => {
    await loggedIn(page, await newApp({ settings: { rawSign: 'approval' } }));
    for (const [name, hex] of [['bytes', HASH], ['text', hexOf(`0x${'5a'.repeat(32)}`)]] as const) {
      await runAction(page, name, 'personalSignHex', hex);
      expect(await errorOf(page, name)).toEqual({ code: 4100, reason: 'hash_message_not_allowed_for_test_apps' });
    }
    await expect(launcher(page).getByRole('button', { name: 'Review in Journear Passport' })).toHaveCount(0);
  });

  test('a test app: other bytes that aren’t text (48) still get the amber window', async ({ page }) => {
    await loggedIn(page);
    await runAction(page, 'amber', 'personalSignHex', `0x${'ff'.repeat(48)}`);
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await expect(popup.getByText('Journear can’t read this message, so it’s shown below in its raw form.', { exact: false })).toBeVisible();
    await expect(popup.getByText('Signing this could hand over your whole account', { exact: false })).toHaveCount(0);
    await reject(popup);
    expect(await errorCode(page, 'amber')).toBe(4001);
  });

  test("a live app with raw_sign off: 4100 hash_message_off, with no window", async ({ page }) => {
    await loggedInLive(page, await newLiveApp());
    await runAction(page, 'h', 'personalSignHex', HASH);
    expect(await errorOf(page, 'h')).toEqual({ code: 4100, reason: 'hash_message_off' });
    await expect(launcher(page).getByRole('button', { name: 'Review in Journear Passport' })).toHaveCount(0);
  });

  test('a live app with raw_sign approval: raw signing’s red window, the bytes only in the details; the signature is personal_sign’s', async ({ page, browserName }) => {
    await loggedInLive(page, await newLiveApp({ settings: { rawSign: 'approval' } }));
    await runAction(page, 'h', 'personalSignHex', HASH);
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await expect(popup.locator('.summary-headline')).toHaveText('Sign something Journear can’t read');
    await expect(popup.getByText('Signing this could hand over your whole account and everything in it.', { exact: false })).toBeVisible();
    await expect(popup.getByText('Your signature counts on every network, real-money ones included.', { exact: true })).toBeVisible();
    await expect(popup.getByText('Journear can’t read this message', { exact: false })).toHaveCount(0);
    await expect(popup.getByText('Read all of this', { exact: false })).toHaveCount(0);
    await expect(popup.locator('.request > code.mono', { hasText: HASH })).toHaveCount(0);
    await expect(popup.locator('.request details code.mono', { hasText: HASH })).toHaveCount(1);
    await animationsDone(popup);
    await shot(popup, 'blind-hash-personal-sign-red', browserName);
    await approve(popup);
    expect(await okValue(page, 'h')).toMatchObject({ valid: true });
  });
});

test('the approval popup is on authOrigin and was opened by the vault', async ({ page }) => {
  await loggedIn(page);
  await runAction(page, 'sig', 'stellarSignMessage', 'where');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  expect(new URL(popup.url()).origin).toBe(AUTH_ORIGIN);
  expect(new URL(popup.url()).pathname).toBe('/approve');
  await reject(popup);
  expect(await errorCode(page, 'sig')).toBe(4001);
});

// A request that ends while its window shows it. Its 5 min passing (the partner gets 4001) closes the window, and an
// answer with the partner page gone closes it too: the window never says "Approved" for an answer that went nowhere.
test.describe('a request that ends while its window shows it', () => {
  /** Every heading each /approve window draws, reported through its console (an init script). */
  async function recordHeadings(context: BrowserContext): Promise<string[]> {
    const seen: string[] = [];
    context.on('console', (m) => {
      const t = m.text();
      if (t.startsWith('hana-e2e-approve-h1:')) seen.push(t.slice('hana-e2e-approve-h1:'.length));
    });
    await context.addInitScript(
      ([auth]) => {
        if (location.origin !== auth || location.pathname !== '/approve') return;
        new MutationObserver((records) => {
          for (const r of records)
            for (const n of r.addedNodes) {
              if (!(n instanceof Element)) continue;
              for (const h of [...(n.matches('h1') ? [n] : []), ...n.querySelectorAll('h1')]) console.log(`hana-e2e-approve-h1:${h.textContent ?? ''}`);
            }
        }).observe(document, { subtree: true, childList: true });
      },
      [AUTH_ORIGIN] as const,
    );
    return seen;
  }

  for (const [name, action, args] of [
    ['an EVM message', 'personalSign', ['hello']],
    ['a Stellar transaction', 'stellarSignTx', []],
  ] as const) {
    test(`${name} reaching its 5 min on show: 4001, and the window closes without saying "Approved"`, async ({ page, context }) => {
      const headings = await recordHeadings(context);
      await page.clock.install();
      await loggedIn(page);
      await runAction(page, 'x', action, ...args);
      const popup = await clickLauncher(page, 'Review in Journear Passport');
      await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      const closed = closeOf(popup);
      closed.catch(() => undefined);
      // 5 minutes pass on every window's clock (the vault's included).
      await page.clock.fastForward(5 * 60_000 + 1_000);
      expect((await errorOf(page, 'x')).code).toBe(4001);
      await closed;
      expect(headings).not.toContain('Approved');
      expect(await peek(page, 'x')).toMatchObject({ state: 'error', code: 4001 });
    });
  }

  /** Saves the window as it is now, at the desktop popup's size, a desktop page and 320 px wide (HANA_SHOTS_DIR). */
  async function shots(popup: Page, name: string, browserName: string): Promise<void> {
    const dir = process.env.HANA_SHOTS_DIR;
    if (!dir) return;
    for (const [label, size] of [
      ['desktop-popup-420', { width: 420, height: 680 }],
      ['desktop-1280', { width: 1280, height: 720 }],
      ['mobile-320', { width: 320, height: 640 }],
    ] as const) {
      await popup.setViewportSize(size);
      await popup.screenshot({ path: `${dir}/${browserName}-${name}-${label}.png` });
    }
  }

  /** Approve, as `approve` presses it, but its press may close the window. */
  async function pressApprove(popup: Page): Promise<void> {
    const button = popup.getByRole('button', { name: 'Approve', exact: true });
    await expect(button).toBeVisible();
    await popup.waitForTimeout(1_100);
    await popup.mouse.move(5, 5);
    await popup.mouse.move(40, 40, { steps: 3 });
    await expect(button).toBeEnabled();
    await clickMayClose(popup, 'button.primary');
  }

  for (const opened of ['the launcher', 'the partner’s click'] as const) {
    test(`the partner page closed, then Approve (window opened from ${opened}): "Not approved", never "Approved" (D1054)`, async ({ page, context, browserName }) => {
      const headings = await recordHeadings(context);
      await loggedIn(page);
      let popup: Page;
      if (opened === 'the launcher') {
        await runAction(page, 'x', 'personalSign', 'hello');
        popup = await clickLauncher(page, 'Review in Journear Passport');
      } else {
        const popupP = page.waitForEvent('popup');
        await clickAction(page, 'x', 'personalSign', 'hello');
        popup = await popupP;
      }
      await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      await page.close();
      expect(popup.isClosed()).toBe(false);
      await pressApprove(popup);
      await expect(popup.getByRole('heading', { name: 'Not approved', exact: true })).toBeVisible();
      await expect(popup.getByText('This request took too long. Nothing was sent or approved.', { exact: true })).toBeVisible();
      if (opened === 'the launcher') await shots(popup, 'not-approved-partner-closed', browserName);
      expect(headings).not.toContain('Approved');
      // It closes itself after its countdown, as after any answer.
      await closeOf(popup, KEEP_OPEN_MS + 5_000);
    });
  }

  test('a late vault timer (the clock jumped past 5 min, no timer fired), then Approve: 4001, "Not approved", never "Approved" even for an instant (D1054)', async ({ page, context, browserName }) => {
    const headings = await recordHeadings(context);
    await page.clock.install();
    await loggedIn(page);
    await runAction(page, 'x', 'personalSign', 'hello');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
    // Every window's Date moves on 5 min; no timer fires (the vault's 5-minute timer runs late).
    await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + 5 * 60_000 + 1_000);
    await pressApprove(popup);
    await expect(popup.getByRole('heading', { name: 'Not approved', exact: true })).toBeVisible();
    expect((await errorOf(page, 'x')).code).toBe(4001);
    await shots(popup, 'not-approved-late', browserName);
    expect(headings).not.toContain('Approved');
  });

  test('the vault silent past 3 s (its results held, as in a suspended tab), then it signs: "Still checking. See {App}.", then "Approved"; never "Nothing was sent" (D1055)', async ({ page, context, browserName }) => {
    // Firefox refuses a cross-origin window as a synthetic MessageEvent's source, so the held result can't be let
    // through there; the behaviour is the page's own (unit and joined tests), the hold is only this harness's.
    test.skip(browserName === 'firefox', 'a synthetic MessageEvent cannot carry a cross-origin source in Firefox');
    const headings = await recordHeadings(context);
    // Test-only: the vault frame holds the approval window's results until the test lets them through.
    await context.addInitScript(
      ([vaultOrigin]) => {
        if (location.origin !== vaultOrigin) return;
        const held: MessageEvent[] = [];
        let holding = true;
        window.addEventListener(
          'message',
          (e) => {
            const t = (e.data as { t?: unknown } | null)?.t;
            if (holding && (t === 'hana:approve-result' || t === 'hana:consent-result') && e.isTrusted) {
              e.stopImmediatePropagation();
              held.push(e);
            }
          },
          true,
        );
        (window as any).__e2eRelease = () => {
          holding = false;
          for (const e of held.splice(0)) window.dispatchEvent(new MessageEvent('message', { data: e.data, origin: e.origin, source: e.source }));
        };
      },
      [VAULT_ORIGIN] as const,
    );
    await loggedIn(page);
    await runAction(page, 'x', 'personalSign', 'hello');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await approve(popup);
    await expect(popup.getByRole('heading', { name: 'Still checking', exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(popup.getByText('See E2E Partner.', { exact: true })).toBeVisible();
    expect(await peek(page, 'x')).toMatchObject({ state: 'pending' });
    await shots(popup, 'still-checking', browserName);
    await vaultFrame(page).evaluate(() => (window as any).__e2eRelease());
    await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
    await okValue(page, 'x');
    expect(headings).not.toContain('Not approved');
  });

  test('Approve with the vault there: "Approved" once the vault confirms it (D1054)', async ({ page, context }) => {
    const headings = await recordHeadings(context);
    await loggedIn(page);
    await runAction(page, 'x', 'personalSign', 'hello');
    const popup = await clickLauncher(page, 'Review in Journear Passport');
    await approve(popup);
    await expect(popup.getByRole('heading', { name: 'Approved', exact: true })).toBeVisible();
    await okValue(page, 'x');
    expect(headings).not.toContain('Not approved');
  });
});
