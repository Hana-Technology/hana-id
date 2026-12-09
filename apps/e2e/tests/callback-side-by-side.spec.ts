// D994 (cut 10) in real browsers: the callback page writes the access token to follow-up slot 1 beside Google's
// tokeninfo. The sign-in is what it was (token-first.spec.ts runs every case); what is new, and checked here, is the
// one write that is then never read: when tokeninfo can't check the token, slot 1 holds an encrypted value that no
// page ever asks the relay for, and nothing of it reaches the issuer or the chain. No request is held or reordered.
import type { BrowserContext, Page } from '@playwright/test';
import { GOOGLE_AUTH_URL } from '../src/google-stub.ts';
import { ISSUER_URL } from '../src/stack.ts';
import { LOGIN_ENDPOINT, RELAY_FIXED_ROUTE, chainView, clickAction, clickClosing, clickMayClose, closeOf, directoryView, expect, newApp, okValue, openPartner, settled, test } from './fixtures.ts';

// A slot that was read on one try and not on the next is a regression, never flakiness (D985).
test.describe.configure({ retries: 0 });

const MATCH = `${ISSUER_URL}/v1/email/google-match`;
const RECORD = `${ISSUER_URL}/v1/email/google-record`;
const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
const rand = (): string => crypto.randomUUID().replace(/-/gu, '').slice(0, 10);

/** Every request to the login relay, in order: its method and the slot it names (the id rides in a header, D984). */
function relayRequests(context: BrowserContext): { method: string; slot: string }[] {
  const seen: { method: string; slot: string }[] = [];
  context.on('request', (r) => {
    if (r.method() !== 'OPTIONS' && RELAY_FIXED_ROUTE.test(r.url())) seen.push({ method: r.method(), slot: r.headers()['x-hana-relay-id'] ?? '' });
  });
  return seen;
}

async function googleLogin(page: Page, emailApp: boolean): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  if (emailApp) await popup.click('#continue-google');
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  await clickMayClose(popup, '#account-0');
  return popup;
}

test('a sign-in that works: slot 1 is written once, read once by the vault, and the address reaches google-match as before', async ({ page, google, requests }) => {
  const sub = newSub();
  google.accounts = [{ sub, label: 'Side', email: `e2e-side-${rand()}@mail-e2e.example.com`, emailVerified: true }];
  const relay = relayRequests(page.context());
  const app = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  const popup = await googleLogin(page, true);
  await closeOf(popup);
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);
  expect(google.kinds).toEqual(['token_first', 'id']);
  expect(google.tokeninfoCalls.map((c) => c.sub)).toEqual([sub]);
  // The first write to the relay is slot 1's (the access token), before the login's own slot gets the ID token.
  const posts = relay.filter((r) => r.method === 'POST').map((r) => r.slot);
  const slot1 = posts[0]!;
  expect(slot1).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(posts.filter((s) => s === slot1)).toHaveLength(1);
  expect(relay.some((r) => r.method === 'GET' && r.slot === slot1)).toBe(true);
  expect(requests.count(MATCH)).toBe(1);
  await expect.poll(async () => (await directoryView(sub)).identities.length, { timeout: 10_000 }).toBe(1);
});

test('tokeninfo unreadable, an app with email login: the sign-in ends as before, and slot 1’s encrypted value is never asked for', async ({ page, google, requests }) => {
  const sub = newSub();
  google.accounts = [{ sub, label: 'SideStop', email: `e2e-side-stop-${rand()}@gmail.com`, emailVerified: true }];
  google.tokeninfoCors = false;
  const relay = relayRequests(page.context());
  const app = await newApp({ loginMethods: 'google,email' });
  await openPartner(page, app);
  const popup = await googleLogin(page, true);
  await expect(popup.locator('body')).toContainText('Error code (for support): tokeninfo_unavailable');
  expect(await settled(page, 'login')).toMatchObject({ state: 'error', code: 'google_error', data: { error: 'tokeninfo_unavailable' } });
  // The window's two writes: slot 1's (left beside tokeninfo), then the stop to the login's own slot, which the vault
  // was reading (the vault's own last word to the window follows, in a slot of its own).
  const posts = relay.filter((r) => r.method === 'POST').map((r) => r.slot);
  expect(posts.length).toBeGreaterThanOrEqual(2);
  expect(new Set(posts).size).toBe(posts.length);
  const read = new Set(relay.filter((r) => r.method === 'GET').map((r) => r.slot));
  expect(read.has(posts[1]!)).toBe(true);
  expect(read.has(posts[0]!)).toBe(false);
  // Never a request without the hint; nothing to the issuer, nothing on chain, nothing in the directory.
  expect(google.kinds).toEqual(['token_first']);
  expect(requests.count(LOGIN_ENDPOINT)).toBe(0);
  expect(requests.count(MATCH)).toBe(0);
  expect(requests.count(RECORD)).toBe(0);
  expect(await chainView(sub)).toEqual({ relayed: [], sessions: 0 });
  expect((await directoryView(sub)).identities).toEqual([]);
  // The window is still open on its error; the relay was not asked for slot 1 while it stood there either.
  expect(new Set(relay.filter((r) => r.method === 'GET').map((r) => r.slot)).has(posts[0]!)).toBe(false);
});

test('tokeninfo unreadable, a Google-only app: batch B’s sign-in opens the wallet, slot 1’s value is never asked for and nothing is recorded', async ({ page, google, requests }) => {
  const sub = newSub();
  google.accounts = [{ sub, label: 'SideRec', email: `e2e-side-rec-${rand()}@gmail.com`, emailVerified: true }];
  google.tokeninfoCors = false;
  const relay = relayRequests(page.context());
  const app = await newApp();
  await openPartner(page, app);
  const popup = await googleLogin(page, false);
  await popup.waitForURL(/response_type=id_token/u);
  await clickClosing(popup, '#account-0');
  expect((await okValue<{ evm: string }>(page, 'login')).evm).toMatch(/^0x/u);
  expect(google.kinds).toEqual(['token_first', 'login']);
  const slot1 = relay.filter((r) => r.method === 'POST').map((r) => r.slot)[0]!;
  expect(requests.count(LOGIN_ENDPOINT)).toBe(1);
  // The wallet is open and its record made: by now a record would have been sent. None was, and slot 1 was never read.
  await expect.poll(() => page.evaluate(() => (window as any).e2e.status() as string)).toBe('logged_in');
  expect(relay.some((r) => r.method === 'GET' && r.slot === slot1)).toBe(false);
  expect(requests.count(RECORD)).toBe(0);
  expect(requests.count(MATCH)).toBe(0);
  expect((await directoryView(sub)).identities).toEqual([]);
});
