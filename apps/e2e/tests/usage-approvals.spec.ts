// The browser-counted approvals end to end (D1144, the usage report's phase 3), on the local stack: one sign-in and two
// approvals on an app of a shared scope reach the Worker's own POST /v1/vault/activity, signed by the session, and are
// added to that app's rows of `app_activity_days` (migration 0057: its day's and its month's) only; the scope's other app has none. The report
// itself (GET /v1/platform/usage, `approvals`, `reportedByBrowser`) reads those rows: apps/api/test/platform-usage.test.ts.
import { API_URL, VAULT_ORIGIN } from '../src/stack.ts';
import { approve, clickLauncher, expect, login, newApp, okValue, openPartner, runAction, test, vaultFrame } from './fixtures.ts';

interface ActivityRow {
  period: string;
  approvals: { chain: string; kind: string; shown: number; approved: number; rejected: number; auto: number }[];
}

async function activity(appId: string): Promise<ActivityRow[]> {
  return (await (await fetch(`${API_URL}/__e2e/activity?appId=${encodeURIComponent(appId)}`)).json()) as ActivityRow[];
}

test('one sign-in and two approvals on a shared-scope app: counted for that app only, by chain and kind, once the tab is hidden', async ({ page, context }) => {
  const posted: { origin: string | undefined; body: string | null }[] = [];
  context.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/vault/activity')) posted.push({ origin: r.headers().origin, body: r.postData() });
  });
  const scopeId = `ua${Math.random().toString(36).slice(2, 12)}`;
  const app = await newApp({ scopeId, sharedScope: true, name: 'Counted' });
  const sibling = await newApp({ scopeId, sharedScope: true, name: 'Sibling' });
  await openPartner(page, app);
  await login(page);

  await runAction(page, 'one', 'personalSign', 'one');
  const popup = await clickLauncher(page, 'Review in Journear Passport');
  await approve(popup);
  expect(await okValue(page, 'one')).toMatchObject({ valid: true });
  // The window waits for a follow-up: the second request is shown there.
  await runAction(page, 'two', 'personalSign', 'two');
  await approve(popup);
  expect(await okValue(page, 'two')).toMatchObject({ valid: true });

  // Nothing was sent with the requests themselves.
  expect(await activity(app.appId)).toEqual([]);
  // The tab hidden (as the browser tells a frame: its document's visibilityState and a visibilitychange event): the
  // counts waiting go now.
  await vaultFrame(page).evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // One row for the day and one for its month, the same counts in each.
  const counts = [{ chain: 'evm', kind: 'personal_sign', shown: 2, approved: 2, rejected: 0, auto: 0 }];
  await expect.poll(() => activity(app.appId), { timeout: 15_000 }).toEqual([
    { period: expect.stringMatching(/^\d{4}-\d{2}$/u), approvals: counts },
    { period: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u), approvals: counts },
  ]);
  expect(await activity(sibling.appId)).toEqual([]);

  // The report went from the vault page, once, and held no address or message.
  expect(posted).toHaveLength(1);
  expect(posted[0]!.origin).toBe(VAULT_ORIGIN);
  const body = posted[0]!.body ?? '';
  expect(Object.keys(JSON.parse(body) as object).sort()).toEqual(['entries', 'issuedAtMs', 'nonce', 'sessionPublicKey', 'signature']);
  expect(body).not.toMatch(/0x[0-9a-f]{40}/iu);
  expect(body).not.toContain('"one"');
});
