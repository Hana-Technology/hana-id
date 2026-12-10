// A disconnect signs the device out before the API is told (D949, local first): wagmi waits only 100 ms for
// wallet_revokePermissions, and a page may reload or navigate right after `await disconnect(config)`. The stored session
// must already be gone then, whatever the API does: slow, failing, or never reached. The server revoke follows,
// detached and best effort.
// When the browser's storage is slower than wagmi's 100 ms the delete is still queued at the reload and is lost with the
// page: the vault's sign-out mark (D1019) makes the next load finish the sign-out.
import { type BrowserContext, type Page, type Route } from '@playwright/test';
import { API_URL, VAULT_ORIGIN } from '../src/stack.ts';
import { chooseAccount, clickAction, clickLauncher, closeOf, errorCode, expect, login, newApp, okValue, openPartner, runAction, shares, status, test, vaultFrame, vaultRecordKeys, waitPersisted, waitReady } from './fixtures.ts';

const REVOKE = `${API_URL}/v1/vault/revoke`;

async function disconnectThenReload(page: Page): Promise<void> {
  // As a page doing `await disconnect(config); location.reload()`.
  await Promise.all([
    page.waitForEvent('load'),
    page
      .evaluate(async () => {
        const e2e = (window as any).e2e;
        e2e.run('off', 'wagmiDisconnect');
        while (e2e.results.off.state === 'pending') await new Promise((r) => setTimeout(r, 0));
        location.reload();
      })
      .catch(() => {}), // the reload ends the evaluate's context
  ]);
  await waitReady(page);
}

/** Holds every revoke request on `target` until `release()` (then sends it on), counting them. */
async function holdRevokes(target: Page | BrowserContext): Promise<{ readonly hits: number; release: () => void }> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = { hits: 0, release: () => release() };
  await target.route(REVOKE, async (route: Route) => {
    held.hits++;
    await released;
    await route.continue().catch(() => {});
  });
  return held;
}

/** wagmi connected through a real sign-in, with the session stored (so a reload would unlock it). */
async function wagmiSignedIn(page: Page): Promise<string> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'connect', 'wagmiConnect');
  await chooseAccount(await popupP);
  const { accounts } = await okValue<{ accounts: string[] }>(page, 'connect');
  await waitPersisted(page, accounts[0]!);
  return accounts[0]!;
}

async function nextConnectOpensSignIn(page: Page): Promise<void> {
  const popups: Page[] = [];
  page.on('popup', (p) => popups.push(p));
  await clickAction(page, 'again', 'wagmiConnect');
  await expect.poll(() => popups.length, { timeout: 10_000 }).toBe(1);
  await chooseAccount(popups[0]!);
  await okValue(page, 'again');
}

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  for (const held of [false, true]) {
    test(`wagmi disconnect, then an immediate reload${held ? ', with the API revoke held back' : ''}: logged out, and the next connect opens the sign-in window`, async ({ page, browserName }) => {
      const app = await newApp();
      await openPartner(page, app);
      await wagmiSignedIn(page);
      const revokes = held ? await holdRevokes(page) : null;
      await disconnectThenReload(page);
      expect(await status(page)).toBe('logged_out');
      expect(await vaultRecordKeys(page)).toEqual([]);
      if (revokes) {
        // The device signed out without waiting for the API, which still hasn't answered.
        expect(revokes.hits).toBeLessThanOrEqual(1);
        expect((await shares(app)).some((x) => !x.revoked)).toBe(true);
        revokes.release();
        // The revoke is sent with keepalive, so once sent it outlives the reload. (On a slow machine the reload can come
        // before it is sent at all: then it is lost, as when the frame goes.) WebKit drops it (at least under Playwright's
        // interception): there the share is left to its idle limit, which opens nothing without the stored session.
        if (revokes.hits === 1 && browserName !== 'webkit') await expect.poll(async () => (await shares(app)).every((x) => x.revoked), { timeout: 10_000 }).toBe(true);
      }
      await nextConnectOpensSignIn(page);
    });
  }
});

/**
 * The browser's storage is busy from now on: a write transaction on the vault's store that stays open (until the vault
 * frame goes away), so the vault's delete of the stored session queues behind it. As a disk under load.
 */
async function keepStorageBusy(page: Page): Promise<void> {
  await vaultFrame(page).evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('hana-vault');
        open.onerror = () => reject(open.error ?? new Error('open failed'));
        open.onsuccess = () => {
          const store = open.result.transaction('records', 'readwrite').objectStore('records');
          // Each answered read asks the next, which keeps the transaction open.
          const again = (): void => {
            store.get('busy').onsuccess = again;
          };
          again();
          resolve();
        };
      }),
  );
}

/** The sign-out marks in the vault origin's localStorage (D1019). */
const signOutMarks = (page: Page): Promise<string[]> => vaultFrame(page).evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hana.signed-out.')));

test.describe('never retried (D985)', () => {
  // A sign-out safety check with fixed timing (the storage is held, not raced): a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });
  test("wagmi disconnect while the browser's storage is busy, then an immediate reload: the next load finishes the sign-out (D1019)", async ({ page }) => {
    const app = await newApp();
    await openPartner(page, app);
    await wagmiSignedIn(page);
    await keepStorageBusy(page);
    // As `await disconnect(config); location.reload()`, noting what the SDK said when wagmi's disconnect returned.
    await Promise.all([
      page.waitForEvent('load'),
      page
        .evaluate(async () => {
          const e2e = (window as any).e2e;
          const started = performance.now();
          e2e.run('off', 'wagmiDisconnect');
          while (e2e.results.off.state === 'pending') await new Promise((r) => setTimeout(r, 0));
          sessionStorage.setItem('e2e-disconnect', JSON.stringify({ ms: Math.round(performance.now() - started), status: e2e.hana.status }));
          location.reload();
        })
        .catch(() => {}), // the reload ends the evaluate's context
    ]);
    await waitReady(page);
    // wagmi gave up after its 100 ms with the sign-out still waiting on storage: the very case.
    const atReturn = JSON.parse((await page.evaluate(() => sessionStorage.getItem('e2e-disconnect')))!) as { ms: number; status: string };
    expect(atReturn.status).toBe('logged_in');
    expect(atReturn.ms).toBeGreaterThanOrEqual(90);
    expect(await status(page)).toBe('logged_out');
    expect(await vaultRecordKeys(page)).toEqual([]);
    expect(await signOutMarks(page)).toEqual([]);
    // The load that finished the sign-out revoked the share (the first load never got as far as sending a revoke).
    await expect.poll(async () => (await shares(app)).every((x) => x.revoked), { timeout: 10_000 }).toBe(true);
    await nextConnectOpensSignIn(page);
  });
});

/** The SDK's sign-out marks in the partner page's own localStorage (D1020). */
const pageSignOutMarks = (page: Page): Promise<string[]> => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hana.signed-out.')));

/** In the page: runs `action` as `off`, waits for it to settle, notes how long it took and the SDK's status, and reloads at once. */
async function runThenReload(page: Page, action: string, before: 'nothing' | 'remove the vault frame' = 'nothing'): Promise<{ ms: number; status: string }> {
  await Promise.all([
    page.waitForEvent('load'),
    page
      .evaluate(
        async ([name, first]) => {
          const e2e = (window as any).e2e;
          if (first === 'remove the vault frame') document.querySelector('iframe[name^="hana-vault-"]')!.remove();
          const started = performance.now();
          e2e.run('off', name);
          while (e2e.results.off.state === 'pending') await new Promise((r) => setTimeout(r, 0));
          sessionStorage.setItem('e2e-disconnect', JSON.stringify({ ms: Math.round(performance.now() - started), status: e2e.hana.status }));
          location.reload();
        },
        [action, before] as const,
      )
      .catch(() => {}), // the reload ends the evaluate's context
  ]);
  await waitReady(page);
  return JSON.parse((await page.evaluate(() => sessionStorage.getItem('e2e-disconnect')))!) as { ms: number; status: string };
}

test.describe('never retried (D985)', () => {
  // Sign-out safety checks with fixed timing (nothing is raced): a pass on a second try is a regression.
  test.describe.configure({ retries: 0 });

  test('wagmi disconnect when the vault frame never runs the sign-out, then an immediate reload: the next load signs out first (D1020)', async ({ page }) => {
    const app = await newApp();
    await openPartner(page, app);
    await wagmiSignedIn(page);
    // The vault frame goes before the sign-out's message can reach it: as a frame that got no time inside wagmi's 100 ms.
    const atReturn = await runThenReload(page, 'wagmiDisconnect', 'remove the vault frame');
    expect(atReturn.status).toBe('logged_in');
    expect(atReturn.ms).toBeGreaterThanOrEqual(90);
    expect(await status(page)).toBe('logged_out');
    await expect.poll(() => vaultRecordKeys(page)).toEqual([]);
    await expect.poll(() => pageSignOutMarks(page)).toEqual([]);
    expect(await signOutMarks(page)).toEqual([]);
    await expect.poll(async () => (await shares(app)).every((x) => x.revoked), { timeout: 10_000 }).toBe(true);
    // A reload now is an ordinary signed-out load, and the next connect a real sign-in.
    await page.reload();
    await waitReady(page);
    expect(await status(page)).toBe('logged_out');
    await nextConnectOpensSignIn(page);
    expect(await pageSignOutMarks(page)).toEqual([]);
  });

  test('Disconnect pressed while the vault is still starting (its storage is busy), then an immediate reload: signed out (D1020)', async ({ page }) => {
    const app = await newApp();
    await openPartner(page, app);
    await wagmiSignedIn(page);
    // The next vault frame (once) finds its storage busy before its own script runs: a write transaction that stays
    // open, so its start waits at the stored session's read and never says `ready`. (Not a held API call: the browser
    // ends a fetch when the page goes, which would let that vault finish its start in the page's last moments.)
    await page.addInitScript((vaultOrigin) => {
      if (location.origin !== vaultOrigin || location.pathname !== '/vault' || sessionStorage.getItem('e2e-busy-start')) return;
      sessionStorage.setItem('e2e-busy-start', '1');
      const open = indexedDB.open('hana-vault');
      open.onsuccess = () => {
        const store = open.result.transaction('records', 'readwrite').objectStore('records');
        const again = (): void => {
          store.get('busy').onsuccess = again;
        };
        again();
      };
    }, VAULT_ORIGIN);
    await page.reload();
    // The vault took the hello (the SDK's own approval windows know its frame) and is starting; the page has no answer.
    await expect.poll(() => vaultFrame(page).evaluate(() => sessionStorage.getItem('e2e-busy-start'))).toBe('1');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as any).e2e.ready)).toBe('pending');
    const atReturn = await runThenReload(page, 'wagmiConnectorDisconnect');
    // The page had no answer from the vault when it reloaded.
    expect(atReturn.status).toBe('unlocking');
    expect(atReturn.ms).toBeGreaterThanOrEqual(90);
    expect(await status(page)).toBe('logged_out');
    await expect.poll(() => vaultRecordKeys(page)).toEqual([]);
    await expect.poll(() => pageSignOutMarks(page)).toEqual([]);
    expect(await signOutMarks(page)).toEqual([]);
    await expect.poll(async () => (await shares(app)).every((x) => x.revoked), { timeout: 10_000 }).toBe(true);
    await nextConnectOpensSignIn(page);
  });
});

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test('wagmi disconnect while an approval window is open in another tab: the window closes before the API answers', async ({ context }) => {
    const app = await newApp();
    const a = await context.newPage();
    await openPartner(a, app);
    const { evm } = await login(a);
    await expect
      .poll(async () => {
        await runAction(a, 'shown', 'wagmiAccount');
        return okValue(a, 'shown');
      })
      .toEqual({ status: 'connected', address: evm });
    const b = await context.newPage();
    await openPartner(b, app);
    expect(await status(b)).toBe('logged_in');
    await runAction(b, 'msg', 'viemSignMessage', 'never signed');
    const popup = await clickLauncher(b, 'Review in Journear Passport');
    await expect(popup.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
    const closed = closeOf(popup);

    const revokes = await holdRevokes(context);
    await runAction(a, 'off', 'wagmiDisconnect');
    await okValue(a, 'off');
    await closed;
    expect(await errorCode(b, 'msg')).toBe(4900);
    expect(await status(b)).toBe('logged_out');
    // All of that while the API's revoke is still held back.
    await expect.poll(() => revokes.hits).toBeGreaterThanOrEqual(1);
    expect((await shares(app)).some((x) => !x.revoked)).toBe(true);
    revokes.release();
    await expect.poll(async () => (await shares(app)).every((x) => x.revoked)).toBe(true);
  });
});

test('wagmi disconnect when the API revoke fails: the device is still signed out, and nothing sensitive is logged', async ({ page }) => {
  const app = await newApp();
  const said: string[] = [];
  page.on('console', (m) => said.push(m.text()));
  await openPartner(page, app);
  await wagmiSignedIn(page);
  let failed = 0;
  await page.route(REVOKE, async (route) => {
    failed++;
    await route.abort('failed');
  });
  said.length = 0;
  await runAction(page, 'off', 'wagmiDisconnect');
  await okValue(page, 'off');
  await expect.poll(() => status(page)).toBe('logged_out');
  await expect.poll(() => failed).toBeGreaterThanOrEqual(1);
  expect(await vaultRecordKeys(page)).toEqual([]);
  // The share is left to its idle limit; without the stored session nothing opens it.
  expect((await shares(app)).some((x) => !x.revoked)).toBe(true);
  await page.reload();
  await waitReady(page);
  expect(await status(page)).toBe('logged_out');
  // The browser may report the failed request itself; nothing the page or the vault prints carries a key, a token,
  // a share id or a signature (long hex or base64url runs, a JWT's start).
  for (const line of said) {
    expect(line).not.toMatch(/[0-9a-f]{32}|[A-Za-z0-9_-]{43}|eyJ/u);
    expect(line).not.toContain('[Journear Passport vault]');
  }
  await nextConnectOpensSignIn(page);
});
