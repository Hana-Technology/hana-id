// Key persistence across reloads and tabs (docs/batch-b-spec.md "Key persistence"): a reload unlocks with one API call
// and no derive, login or chain call; records are per app and per top-level site; logout ends every tab of the app; a
// 410 means a full login; blocked storage falls back to 'none'.
import { API_URL, NEAR_RPC, PARTNER_ORIGIN, SITE_B_ORIGIN, VAULT_ORIGIN } from '../src/stack.ts';
import {
  LOGIN_ENDPOINT,
  addresses,
  expect,
  login,
  newApp,
  okValue,
  openPartner,
  revokeShares,
  runAction,
  settled,
  shares,
  status,
  test,
  vaultPinKeys,
  vaultNearMarkKeys,
  vaultRecordKeys,
  waitReady,
} from './fixtures.ts';

test('a reload restores the wallet with one unlock: no /v1/derive, no login, no chain RPC, no Google', async ({ page, google, requests }) => {
  const app = await newApp();
  await openPartner(page, app);
  const before = await login(page);
  const googleBefore = google.requests.length;

  const since = requests.mark();
  await page.reload();
  expect(await waitReady(page)).toBe('ok');
  expect(await status(page)).toBe('logged_in');
  expect(await addresses(page)).toEqual(before);
  expect(requests.count(`${API_URL}/v1/vault/unlock`, since)).toBe(1);
  expect(requests.count(`${API_URL}/v1/derive`, since)).toBe(0);
  expect(requests.count(LOGIN_ENDPOINT, since)).toBe(0);
  expect(requests.count(`${API_URL}/v1/login-relay`, since)).toBe(0);
  expect(requests.count(NEAR_RPC, since)).toBe(0);
  expect(google.requests.length).toBe(googleBefore);
  // The unlock used the share's next counter, and counts as opening the app, not as a person's press (D971): the
  // press the API holds is still the sign-in's.
  const [row, ...others] = await shares(app);
  expect(others).toEqual([]);
  expect(row).toEqual({ counter: 1, revoked: false, partnerOrigin: PARTNER_ORIGIN, lastOpenedAtMs: expect.any(Number), lastApprovedAtMs: expect.any(Number) });
  expect(row!.lastOpenedAtMs).toBeGreaterThan(row!.lastApprovedAtMs!);
});

test('a second tab unlocks', async ({ context, requests }) => {
  const app = await newApp();
  const a = await context.newPage();
  await openPartner(a, app);
  const first = await login(a);
  const since = requests.mark();
  const b = await context.newPage();
  await openPartner(b, app);
  expect(await status(b)).toBe('logged_in');
  expect(await addresses(b)).toEqual(first);
  expect(requests.count(`${API_URL}/v1/derive`, since)).toBe(0);
  expect(requests.count(LOGIN_ENDPOINT, since)).toBe(0);
});

test('another top-level site sees no record (partitioned storage)', async ({ context, browserName }) => {
  const app = await newApp({ origins: [PARTNER_ORIGIN, SITE_B_ORIGIN] });
  const a = await context.newPage();
  expect(await openPartner(a, app)).toBe('ok');
  await login(a);
  const keys = await vaultRecordKeys(a);
  expect(keys).toHaveLength(1);
  expect(keys[0]).toContain(app.appId);

  // Site B is a second partner site, cross-site to the vault as the first one is: its vault frame is third-party too.
  const b = await context.newPage();
  expect(await openPartner(b, app, { origin: SITE_B_ORIGIN })).toBe('ok');
  expect(await status(b)).toBe('logged_out');
  if (browserName === 'chromium') {
    // Playwright launches Chromium with ThirdPartyStoragePartitioning disabled (microsoft/playwright#32230), unlike
    // Chrome as shipped, so here both sites share one store. The vault still never uses a record pinned to another
    // parent (logged out above, and the record is left alone).
    test.info().annotations.push({ type: 'chromium', description: 'storage partitioning is off in Playwright Chromium; checked the vault refuses the other parent’s record' });
    expect(await vaultRecordKeys(b)).toEqual(keys);
  } else {
    // Not just unused: the vault under the other top-level site can't see the record at all.
    expect(await vaultRecordKeys(b)).toEqual([]);
  }
  // The first site's wallet is untouched.
  await a.reload();
  await waitReady(a);
  expect(await status(a)).toBe('logged_in');
});

test('another app on the same site and scope sees no record', async ({ context }) => {
  const appA = await newApp({ scopeId: 'shared' });
  const appB = await newApp({ scopeId: 'shared' });
  const a = await context.newPage();
  expect(await openPartner(a, appA)).toBe('ok');
  await login(a);

  const b = await context.newPage();
  expect(await openPartner(b, appB)).toBe('ok');
  expect(await status(b)).toBe('logged_out');
  // Same partition, so B's vault frame sees A's entry in the store, keyed by A's app id: it reads only its own key.
  const keys = await vaultRecordKeys(b);
  expect(keys.some((k) => k.includes(appB.appId))).toBe(false);
  expect(keys.some((k) => k.includes(appA.appId))).toBe(true);

  // A logout in B touches nothing of A's.
  await runAction(b, 'logout', 'logout');
  await okValue(b, 'logout');
  await a.reload();
  await waitReady(a);
  expect(await status(a)).toBe('logged_in');
});

test.describe('never retried (D985)', () => {
  // A timing-dependent security check: a pass on a second try is a regression, not flakiness.
  test.describe.configure({ retries: 0 });
  test("logout wipes every tab of that app, and the record and share", async ({ context }) => {
    const app = await newApp();
    const a = await context.newPage();
    await openPartner(a, app);
    await login(a);
    const b = await context.newPage();
    await openPartner(b, app);
    expect(await status(b)).toBe('logged_in');

    await runAction(a, 'logout', 'logout');
    await okValue(a, 'logout');
    await expect.poll(() => status(b)).toBe('logged_out');
    expect(await b.evaluate(() => (window as any).e2e.events.some((e: { name: string }) => e.name === 'disconnect'))).toBe(true);
    // Another tab's logout is no sign-out by Hana (D695): no reason.
    expect(await b.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'disconnect').map((e: { data: unknown }) => e.data))).toEqual([{ code: 4900 }]);
    expect(await vaultRecordKeys(a)).toEqual([]);
    // The NEAR record mark goes with the record (D756).
    expect(await vaultNearMarkKeys(a)).toEqual([]);
    // The login's root pin stays (D263): keyed by the identity key, a hash, never the Google sub.
    const pins = await vaultPinKeys(a);
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatch(/^pin\|[^|]+\|[^|]+\|[^|]+\|[0-9a-f]{64}$/u);
    // The share's revoke is signed and sent before the logout replies, but not awaited (docs/architecture.md "Revoke and
    // logout", D949): it lands on the API soon after. Seen under load on 2026-12-09: read at once, it was still live.
    await expect.poll(async () => (await shares(app)).every((s) => s.revoked)).toBe(true);

    await b.reload();
    await waitReady(b);
    expect(await status(b)).toBe('logged_out');
  });
});

test('a 410 from unlock leads to a full login, never a derive', async ({ page, requests }) => {
  const app = await newApp();
  await openPartner(page, app);
  const first = await login(page);
  expect(await revokeShares(app)).toBe(1);

  const since = requests.mark();
  await page.reload();
  await waitReady(page);
  expect(await status(page)).toBe('logged_out');
  expect(requests.count(`${API_URL}/v1/vault/unlock`, since)).toBe(1);
  expect(await vaultRecordKeys(page)).toEqual([]);
  expect(await vaultNearMarkKeys(page)).toEqual([]);

  expect(await login(page, { name: 'again' })).toEqual(first);
  expect(requests.count(LOGIN_ENDPOINT, since)).toBe(1);
  expect(requests.count(`${API_URL}/v1/derive`, since)).toBe(0);
});

test('D405: a refusal of the real API reaches the partner with that answer’s request ID; a check in the vault carries none', async ({ page }) => {
  const app = await newApp();
  await openPartner(page, app);
  await login(page);
  // A share the API no longer honours: revoke-other-devices is refused there (410 share_revoked), not in the vault.
  expect(await revokeShares(app)).toBe(1);
  const answered = page.waitForResponse((r) => r.url() === `${API_URL}/v1/vault/revoke-all`);
  await runAction(page, 'rod', 'revokeOtherDevices');
  const res = await answered;
  expect(res.status()).toBe(410);
  const header = await res.headerValue('x-request-id');
  expect(header).toMatch(/^[A-Za-z0-9-]{8,64}$/u);
  expect(await settled(page, 'rod')).toMatchObject({ state: 'error', code: 4900, data: { requestId: header } });
  // Logged out now: the vault refuses before any API call, so there is no request to name.
  await runAction(page, 'rod2', 'revokeOtherDevices');
  const r = await settled(page, 'rod2');
  expect(r).toMatchObject({ state: 'error', code: 4100 });
  expect(JSON.stringify(r)).not.toContain('requestId');
});

test("blocked storage falls back to 'none' (storage_unavailable), and a reload needs a new login", async ({ page, context, requests }) => {
  await context.addInitScript(
    ([vault]) => {
      if (location.origin !== vault) return;
      Object.defineProperty(IDBFactory.prototype, 'open', {
        configurable: true,
        value: () => {
          throw new DOMException('The user denied permission to access the database.', 'SecurityError');
        },
      });
    },
    [VAULT_ORIGIN] as const,
  );
  const app = await newApp();
  await openPartner(page, app);
  expect(await page.evaluate(() => (window as any).e2e.warning())).toBe('storage_unavailable');
  expect(await page.evaluate(() => (window as any).e2e.persistence())).toBe('none');

  await login(page);
  expect(await page.evaluate(() => (window as any).e2e.hana.lastLogin.persistence)).toBe('none');
  expect(requests.count(`${API_URL}/v1/vault/shares`)).toBe(0);

  await page.reload();
  await waitReady(page);
  expect(await status(page)).toBe('logged_out');
  expect(requests.count(`${API_URL}/v1/vault/unlock`)).toBe(0);
});
