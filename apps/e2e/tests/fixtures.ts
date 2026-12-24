// Shared fixtures and steps for the Playwright specs.
//
// Every test gets a fresh browser context with the Google stub routed in (src/google-stub.ts), a log of every request
// its pages, frames and popups make (so "zero /v1/derive calls" is counted per test, not across the shared stack), and
// its own app(s) on the mocked API: test apps on the partner's loopback origins, or live apps (`newLiveApp`, opened
// with `{ live: true }`) in the stack's live mode, whose https origins the context routes to the stack (src/stack.ts
// LIVE_UPSTREAMS). The partner test app (partner/app.ts) is driven through `window.e2e`: gesture
// actions are armed and then started by a real click on its #act button, so window.open runs with user activation.
import { type BrowserContext, type Frame, type FrameLocator, type Locator, type Page, test as base, expect } from '@playwright/test';
import { routeStubs } from '../src/browser-routes.ts';
import { routeLogos } from '../src/browser-routes.ts';
import { CLOCK_HEADER, e2eNow, runClockOffsetMs } from '../src/clock-offset.ts';
import { GOOGLE_AUTH_URL, GoogleStub, stackGoogleKey } from '../src/google-stub.ts';
import { hostNetworkNote, isHostNetworkChange } from '../src/host-network.ts';
import type { AppSpec as ServerAppSpec } from '../src/server/api.ts';
import {
  API_URL,
  AUTH_ORIGIN,
  EVM_RPC,
  ISSUER_URL,
  LIVE_API_URL,
  LIVE_AUTH_ORIGIN,
  LIVE_ENV_NAME,
  LIVE_PARTNER_ORIGIN,
  LIVE_VAULT_ORIGIN,
  PARTNER_ORIGIN,
  VAULT_ORIGIN,
} from '../src/stack.ts';

export { expect };
/** The Google stub's routes, the foreign site and live mode's origins: one definition, shared with the hand browser (D880). */
export { routeStubs };

/** An app for POST /__e2e/apps; `origins` defaults to the partner origin. */
export type AppSpec = Partial<ServerAppSpec>;

export interface App {
  appId: string;
  pk: string;
}

export type Result = { state: 'pending' } | { state: 'ok'; value: unknown } | { state: 'error'; code: unknown; message: string; reason: unknown; data: unknown };

/** POST /v1/login exactly (not /v1/login-relay/…). */
export const LOGIN_ENDPOINT = new RegExp(`^${API_URL.replace(/[.]/gu, '\\.')}/v1/login$`, 'u');
/**
 * The login relay's fixed route (D984), `?wait=…` or not: the pages never put a relay id in the URL, so a request to
 * the path route (`/v1/login-relay/<id>`) never matches.
 */
export const RELAY_FIXED_ROUTE = new RegExp(`^${API_URL.replace(/[.]/gu, '\\.')}/v1/login-relay(\\?wait=\\d+)?$`, 'u');

/** Every request the context's pages make (frames and popups included), in order. */
export class RequestLog {
  readonly entries: { method: string; url: string }[] = [];

  constructor(context: BrowserContext) {
    context.on('request', (r) => this.entries.push({ method: r.method(), url: r.url() }));
  }

  /** A position to count from (`since`). */
  mark(): number {
    return this.entries.length;
  }

  /** Requests (not CORS preflights) whose URL starts with `match` (or matches it), after `since`. */
  count(match: string | RegExp, since = 0): number {
    const hit = (url: string) => (typeof match === 'string' ? url.startsWith(match) : match.test(url));
    return this.entries.slice(since).filter((e) => e.method !== 'OPTIONS' && hit(e.url)).length;
  }
}

/**
 * Keeps every hana:approve-request the approval popups receive in `window.__approveRequests` (an init script on each
 * authOrigin's /approve), so a test can forge an answer for the request on show.
 */
export async function recordApproveRequests(context: BrowserContext): Promise<void> {
  await context.addInitScript(
    ([auth]) => {
      if (!auth.includes(location.origin) || location.pathname !== '/approve') return;
      const seen: unknown[] = [];
      (window as any).__approveRequests = seen;
      addEventListener('message', (e) => {
        if (e.data && e.data.t === 'hana:approve-request') seen.push(e.data);
      });
    },
    [[AUTH_ORIGIN, LIVE_AUTH_ORIGIN]] as const,
  );
}

/** The stack's hosts (src/stack.ts: loopback origins only), whose requests carry a pinned test's clock. */
const STACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', 'site-b.localhost']);

/**
 * Pins this test's clock at `atMs` (src/clock-offset.ts), before its first page: the browser (Playwright's clock, every
 * page, frame and popup of the context), the Google stub's tokens, and the stack, which answers every request the
 * context makes to it on the same clock (CLOCK_HEADER; src/server/stack-clock.ts). Time runs on from `atMs`. Other tests
 * keep the run's clock. The stack's CoinGecko is down for a pinned test (google-backend.ts `coingeckoAnswer`), so the
 * mainnet demo values its requests with the fixed table.
 */
export async function pinClock(page: Page, google: GoogleStub, atMs: number): Promise<void> {
  const offset = Math.round(atMs - e2eNow());
  google.clockOffsetMs = offset;
  await page.context().route(
    (url) => STACK_HOSTS.has(url.hostname),
    async (route) => route.fallback({ headers: { ...(await route.request().allHeaders()), [CLOCK_HEADER]: String(offset) } }),
  );
  await page.clock.install({ time: atMs });
}

/** The Hana origins: none of their responses may set a cookie, and none may hold one after a test. */
const HANA_ORIGINS: readonly string[] = [VAULT_ORIGIN, AUTH_ORIGIN, new URL(API_URL).origin, LIVE_VAULT_ORIGIN, LIVE_AUTH_ORIGIN, LIVE_API_URL];

export const test = base.extend<{ logos: boolean; logosPages: void; google: GoogleStub; requests: RequestLog; noCookies: void; hostNetwork: void }>({
  // The coin and network logos (D1244): off, as in every env. `test.use({ logos: true })` gives a test the auth pages with
  // the switch on, and nothing else of it changes. After the stubs' routes (`google`), so its own come first.
  logos: [false, { option: true }],
  logosPages: [
    async ({ context, logos, google: _google }, use) => {
      if (logos) await routeLogos(context);
      await use();
    },
    { auto: true },
  ],
  google: [
    async ({ context }, use) => {
      const google = new GoogleStub({ key: stackGoogleKey(API_URL) });
      await routeStubs(context, google);
      // A run on a fake date (HANA_E2E_FAKE_DATE, src/clock-offset.ts): the browser reads it too.
      if (runClockOffsetMs() !== 0) await context.clock.install({ time: e2eNow() });
      await use(google);
    },
    { auto: true },
  ],
  requests: [async ({ context }, use) => use(new RequestLog(context)), { auto: true }],
  // The machine's network changing mid-test (src/host-network.ts): Chromium fails the context's waiting requests with
  // net::ERR_NETWORK_CHANGED, loopback ones too. A test that failed after one says so beside its own error; a test that
  // passed anyway gets an annotation. Never a retry or a longer wait (D985): the cause is the machine's, and named.
  hostNetwork: [
    async ({ context }, use, testInfo) => {
      const failed: string[] = [];
      context.on('requestfailed', (r) => {
        if (isHostNetworkChange(r.failure()?.errorText)) failed.push(r.url());
      });
      await use();
      const note = hostNetworkNote(failed);
      if (note === null) return;
      testInfo.annotations.push({ type: 'host-network-changed', description: note });
      if (testInfo.status !== testInfo.expectedStatus) throw new Error(note);
    },
    { auto: true },
  ],
  // No Hana page or API response sets a cookie (docs/security.md): checked on every response of every test, and no
  // cookie exists for a Hana origin at the end (a script can't have set one either).
  noCookies: [
    async ({ context }, use) => {
      const seen: Promise<string | null>[] = [];
      context.on('response', (r) => {
        const url = r.url();
        if (!HANA_ORIGINS.some((o) => url.startsWith(`${o}/`) || url === o)) return;
        seen.push(r.headerValue('set-cookie').then((v) => (v === null ? null : `${r.request().method()} ${url.split('?')[0]}`)).catch(() => null));
      });
      await use();
      expect((await Promise.all(seen)).filter((v) => v !== null)).toEqual([]);
      expect(await context.cookies([...HANA_ORIGINS])).toEqual([]);
    },
    { auto: true },
  ],
});

/**
 * One test, twice: the windows as every env has them, then with the logos switched on (`logos` above), for a test about
 * where things are in a window. The second pass is Chromium's only (tests/approval-logos.spec.ts draws the logos in all
 * three), and left out when pictures are being saved, whose file names say nothing of the switch.
 */
export function bothLogos(title: string, body: Parameters<typeof test>[2]): void {
  test(title, body);
  test.describe('with the logos on', () => {
    test.use({ logos: true });
    test.skip(({ browserName }) => browserName !== 'chromium' || Boolean(process.env.HANA_SHOTS_DIR), 'Chromium, and not while saving pictures');
    test(title, body);
  });
}

// ---- the mocked API's control endpoints ----

/**
 * The hosted demo's and the stamps site's apps on the stack (src/site-apps.ts): each created once with its fixed key
 * (the first create wins, so every spec creates it with this spec).
 */
export { DEMO_APP, STAMPS_APP } from '../src/site-apps.ts';

export async function newApp(spec: AppSpec = {}): Promise<App> {
  const res = await fetch(`${API_URL}/__e2e/apps`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ origins: [PARTNER_ORIGIN], ...spec }) });
  if (res.status !== 201) throw new Error(`creating the app failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as App;
}

/**
 * A live (`pk_live_`) app on LIVE_PARTNER_ORIGIN and the live scope (src/stack.ts): open it with
 * `openPartner(page, app, { live: true })`. Only a live app reaches what the vault refuses a test app (raw signing,
 * D39).
 */
export async function newLiveApp(spec: AppSpec = {}): Promise<App> {
  return newApp({ origins: [LIVE_PARTNER_ORIGIN], ...spec, live: true });
}

/** Revokes every share of the app on the API (its next unlock gets 410 share_revoked). */
export async function revokeShares(app: App): Promise<number> {
  const res = await fetch(`${API_URL}/__e2e/apps/${app.pk}/revoke`, { method: 'POST' });
  return ((await res.json()) as { revoked: number }).revoked;
}

/** The app's share rows on the API; the two times are the stored last use (D971), null for a row from before them. */
export interface ShareView {
  counter: number;
  revoked: boolean;
  partnerOrigin: string;
  lastOpenedAtMs: number | null;
  lastApprovedAtMs: number | null;
}

export async function shares(app: App): Promise<ShareView[]> {
  return (await (await fetch(`${API_URL}/__e2e/apps/${app.pk}/shares`)).json()) as ShareView[];
}

/** Moves the API's stored time of the last press back by `ageMs` on the app's shares (D971): how many rows moved. */
export async function ageLastApproved(app: App, ageMs: number): Promise<number> {
  const res = await fetch(`${API_URL}/__e2e/apps/${app.pk}/age-approved`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ageMs }) });
  return ((await res.json()) as { moved: number }).moved;
}

/** A relayed hana-signer transaction that carried ID tokens (src/server/chain.ts RelayedTx): identities and claim names. */
export interface RelayedTx {
  method: string;
  tokens: { provider: string; sub: string; claims: string[] }[];
}

/**
 * What reached the mocked chain through the relayer (GET /__e2e/chain): the transactions that carried a token and the
 * live sessions, of the Google or email `sub` when given (else of every test so far).
 */
export async function chainView(sub?: string): Promise<{ relayed: RelayedTx[]; sessions: number }> {
  const q = sub === undefined ? '' : `?sub=${encodeURIComponent(sub)}`;
  return (await (await fetch(`${API_URL}/__e2e/chain${q}`)).json()) as { relayed: RelayedTx[]; sessions: number };
}

/** One identity's rows in the email issuer's user directory (D269), as `GET {ISSUER}/__e2e/directory` reads them. */
export interface DirectoryView {
  identities: { provider: string; sub: string; email: string; email_verified: number; hosted: number | null }[];
  apps: { provider: string; sub: string; app_id: string; scope_id: string }[];
}

/** The issuer's directory rows of `sub` (written after the issuer's answer, so poll for them). */
export async function directoryView(sub: string): Promise<DirectoryView> {
  const res = await fetch(`${ISSUER_URL}/__e2e/directory?sub=${encodeURIComponent(sub)}`);
  if (!res.ok) throw new Error(`the issuer's directory: ${res.status}`);
  return (await res.json()) as DirectoryView;
}

/** Raw EVM transactions the mocked chain received. */
/** The wallet directory's users listing `address` (`GET /__e2e/wallets`, D310). */
export interface WalletDirectoryUser {
  /** The User ID (`u1_…`, the identity token's `sub`). */
  userId: string;
  /** The Support ID's 8 characters. */
  supportCode: string;
  /** `hu_…`, the ledger's uid. */
  internalId: string;
  scopeId: string;
  wallets: { chain: string; address: string }[];
  identities: { provider: string; sub: string | null; role: string; status: string }[];
  /** D919: the apps of a shared scope the user signed in on, with that app's User ID and Support code. */
  apps: { appId: string; appSub: string; supportCode: string }[];
}

export async function walletDirectory(address: string): Promise<WalletDirectoryUser[]> {
  return (await (await fetch(`${API_URL}/__e2e/wallets?address=${encodeURIComponent(address)}`)).json()) as WalletDirectoryUser[];
}

export async function evmBroadcasts(): Promise<`0x${string}`[]> {
  return (await (await fetch(`${EVM_RPC}/__e2e/txs`)).json()) as `0x${string}`[];
}

// ---- the partner test app ----

export interface PartnerOptions {
  origin?: string;
  /** Live mode (src/stack.ts): LIVE_ENV, on LIVE_PARTNER_ORIGIN unless `origin` says otherwise. */
  live?: boolean;
  /**
   * window.open returns null on the partner page (a popup blocker), so the SDK uses the vault's launcher; 'approve':
   * only for the approval popup (Safari blocking a window.open after an await), so login still opens its popup.
   */
  blockPopups?: boolean | 'approve';
  /** The page notes the SDK's port to the vault, for raw port requests (`portRequest`, partner/app.ts `rawPort=1`). */
  rawPort?: boolean;
  coop?: string;
  /** D982: the page asks for unconfirmed addresses (`createHana({unconfirmedAddresses: 'read-only'})`). */
  unconfirmed?: boolean;
  /** Quiet sign-in piece 4 (D1009): false turns the SDK's screen-reader status off (`createHana({announce: false})`). */
  announce?: boolean;
}

export function partnerUrl(app: App, o: PartnerOptions = {}): string {
  const q = new URLSearchParams({ pk: app.pk });
  if (o.blockPopups) q.set('blockPopups', o.blockPopups === 'approve' ? 'approve' : '1');
  if (o.rawPort) q.set('rawPort', '1');
  if (o.coop) q.set('coop', o.coop);
  if (o.unconfirmed) q.set('unconfirmed', '1');
  if (o.announce === false) q.set('announce', '0');
  if (o.live) q.set('env', LIVE_ENV_NAME);
  return `${o.origin ?? (o.live ? LIVE_PARTNER_ORIGIN : PARTNER_ORIGIN)}/?${q.toString()}`;
}

/** Opens the partner app and waits for the vault handshake (ready or failed). */
export async function openPartner(page: Page, app: App, o: PartnerOptions = {}): Promise<'ok' | 'error'> {
  await page.goto(partnerUrl(app, o));
  return waitReady(page);
}

export async function waitReady(page: Page): Promise<'ok' | 'error'> {
  await page.waitForFunction(() => (window as any).e2e?.ready !== 'pending' && (window as any).e2e?.ready !== undefined, null, { timeout: 15_000 });
  return page.evaluate(() => (window as any).e2e.ready as 'ok' | 'error');
}

/** Arms `action` and clicks #act, so it starts inside a real click (user activation). */
export async function clickAction(page: Page, name: string, action: string, ...args: unknown[]): Promise<void> {
  await page.evaluate(([n, a, rest]) => (window as any).e2e.arm(n, a, ...(rest as unknown[])), [name, action, args] as const);
  await page.click('#act');
}

/** Starts `action` without a user gesture. */
export async function runAction(page: Page, name: string, action: string, ...args: unknown[]): Promise<void> {
  await page.evaluate(([n, a, rest]) => (window as any).e2e.run(n, a, ...(rest as unknown[])), [name, action, args] as const);
}

export async function peek(page: Page, name: string): Promise<Result | undefined> {
  return page.evaluate((n) => (window as any).e2e.results[n] as Result | undefined, name);
}

/** Waits for the action's outcome. */
export async function settled(page: Page, name: string, timeout = 30_000): Promise<Result> {
  await page.waitForFunction((n) => (window as any).e2e.results[n] && (window as any).e2e.results[n].state !== 'pending', name, { timeout });
  return (await peek(page, name)) as Result;
}

export async function okValue<T = unknown>(page: Page, name: string, timeout?: number): Promise<T> {
  const r = await settled(page, name, timeout);
  if (r.state !== 'ok') throw new Error(`${name} failed: ${JSON.stringify(r)}`);
  return r.value as T;
}

export async function errorCode(page: Page, name: string, timeout?: number): Promise<unknown> {
  return (await errorOf(page, name, timeout)).code;
}

/** The action's error: its code and the vault's `data.reason` (null when it has none). */
export async function errorOf(page: Page, name: string, timeout?: number): Promise<{ code: unknown; reason: unknown }> {
  const r = await settled(page, name, timeout);
  if (r.state !== 'error') throw new Error(`${name} did not fail: ${JSON.stringify(r)}`);
  return { code: r.code, reason: r.reason };
}

export const status = (page: Page): Promise<string> => page.evaluate(() => (window as any).e2e.status() as string);
export const addresses = (page: Page): Promise<{ stellar: string; evm: string } | null> => page.evaluate(() => (window as any).e2e.addresses());

// ---- the vault frame and its launcher ----

export const VAULT_FRAME = 'iframe[name^="hana-vault-"]';

export function vaultFrame(page: Page): Frame {
  const f = page.frames().find((x) => x.url().startsWith(`${VAULT_ORIGIN}/vault`) || x.url().startsWith(`${LIVE_VAULT_ORIGIN}/vault`));
  if (!f) throw new Error('no vault frame');
  return f;
}

export const launcher = (page: Page): FrameLocator => page.frameLocator(VAULT_FRAME);

/** Waits for the launcher to show `label`, then clicks it and returns the window it opens. */
export async function clickLauncher(page: Page, label: string | RegExp): Promise<Page> {
  const button = launcher(page).getByRole('button', { name: label });
  await expect(button).toBeVisible();
  const popup = page.waitForEvent('popup');
  await button.click();
  return popup;
}

/**
 * The record keys in the vault frame's IndexedDB (as this top-level site's partition sees them). The root pins
 * beside them (`pin|…`, D263: they outlive a logout on purpose) are listed by vaultPinKeys. The kinds quiet sign-in
 * removed (`own|…`, `ask|…`; D1009) and the owed copy warnings an older vault left (`copy|…`) are left out.
 */
export async function vaultRecordKeys(page: Page): Promise<string[]> {
  return (await vaultStoreKeys(page)).filter((k) => !['pin|', 'near|', 'own|', 'ask|', 'copy|'].some((p) => k.startsWith(p)));
}

/** The NEAR record marks' keys (D756): `near|<record key>`, beside a record whose session's NEAR account the API recorded. */
export async function vaultNearMarkKeys(page: Page): Promise<string[]> {
  return (await vaultStoreKeys(page)).filter((k) => k.startsWith('near|'));
}

/** The root pins' keys in the vault frame's IndexedDB (D263). */
export async function vaultPinKeys(page: Page): Promise<string[]> {
  return (await vaultStoreKeys(page)).filter((k) => k.startsWith('pin|'));
}

/** D997: the copy warnings this browser owes (`copy|<signer>|<app>|<scope>|<id>`; packages/web vault/copy-warning.ts). */
export async function vaultCopyWarningKeys(page: Page): Promise<string[]> {
  return (await vaultStoreKeys(page)).filter((k) => k.startsWith('copy|')).sort();
}

async function vaultStoreKeys(page: Page): Promise<string[]> {
  return vaultFrame(page).evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('hana-vault');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('records')) {
            db.close();
            resolve([]);
            return;
          }
          const req = db.transaction('records', 'readonly').objectStore('records').getAllKeys();
          req.onsuccess = () => {
            db.close();
            resolve(req.result.map(String));
          };
          req.onerror = () => reject(req.error);
        };
      }),
  );
}

// ---- windows that close themselves ----

/**
 * Resolves once `page` has closed, at once if it already has. Call it before the step that closes the window.
 * `page.waitForEvent('close')` alone, on a window that has already closed, waits for its timeout: a Hana popup can
 * close before the test gets to it (WebKit can even report a popup's `popup` and `close` events together).
 */
export function closeOf(page: Page, timeout = 20_000): Promise<void> {
  if (page.isClosed()) return Promise.resolve();
  return page.waitForEvent('close', { timeout }).then(() => undefined);
}

/** How long a click's error waits for the close event that may follow it (closedSoon). */
const CLOSE_AFTER_CLICK_MS = 2_000;

/** Whether `page` is closed, or closes within `ms`. */
async function closedSoon(page: Page, ms = CLOSE_AFTER_CLICK_MS): Promise<boolean> {
  if (page.isClosed()) return true;
  return closeOf(page, ms).then(
    () => true,
    () => page.isClosed(),
  );
}

/**
 * Clicks `selector` in `page`, a control whose click may close the window (the popup closes itself in the click's own
 * handler, or once the click's navigation relays its answer). A window that closes while Playwright still performs
 * the click makes the click reject with "Target page, context or browser has been closed": that rejection is the
 * click working, so it is dropped, but only when the window is in fact closed (its close event can follow the error by
 * a moment). Any other failure, or the same one with the window still open, is rethrown.
 */
export async function clickMayClose(page: Page, selector: string): Promise<void> {
  try {
    await page.click(selector);
  } catch (e) {
    if (!(await closedSoon(page))) throw e;
  }
}

/**
 * A click on a control its own click replaces (the email step's Send code: its submit swaps the form for "Sending a
 * code…" in the same event). Firefox can lose the press of a click sent to a freshly loaded popup: the page gets
 * `mouseup` with no `mousedown`, so no click and no submit, though Playwright's checks (visible, stable, hit target)
 * all pass. Seen under load on a test's second popup, whose page loads fast in a process already running.
 *
 * The condition is the element itself: while that same element is still in the page, the page never took the click, so
 * this clicks again, as a person would. Once it has gone the page took the click, whatever the answer was: a screen
 * re-rendered after a failed send has a new element and is not clicked again, so no request is ever repeated.
 */
export async function clickUntilTaken(page: Page, selector: string): Promise<void> {
  const button = await page.waitForSelector(selector);
  const gone = () => button.evaluate((b) => !b.isConnected).catch(() => true);
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      await button.click();
    } catch (e) {
      if (await gone()) return;
      throw e;
    }
    // The click's handlers have run by now in every run seen; a short look covers one still being delivered.
    const lookUntil = Date.now() + 1_000;
    while (Date.now() < lookUntil) {
      if (await gone()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (Date.now() > deadline) throw new Error(`${selector}: the page never took the click`);
  }
}

/**
 * Clicks a control that closes the window (a banner's Done or Cancel, the email step's Cancel, the stub's account
 * when the callback relays and closes) and waits until it has closed (clickMayClose, closeOf).
 */
export async function clickClosing(page: Page, selector: string, timeout = 20_000): Promise<void> {
  const closed = closeOf(page, timeout);
  // Awaited below: no unhandled rejection while the click runs (or if it throws).
  closed.catch(() => undefined);
  await clickMayClose(page, selector);
  await closed;
}

// ---- login ----

/** In the login popup: waits for the Google stub's chooser, picks `account`, and waits for the callback to close it. */
export async function chooseAccount(popup: Page, account = 0): Promise<void> {
  await popup.waitForURL(`${GOOGLE_AUTH_URL}**`);
  await clickClosing(popup, `#account-${account}`);
}

/**
 * One click on the partner's login button, the stub's chooser, and the result. In 'session' mode the vault replies
 * before it makes the share and record (D79): this then waits for the record too, so a reload right after unlocks.
 */
export async function login(page: Page, opts: { account?: number; name?: string } = {}): Promise<{ stellar: string; evm: string }> {
  const name = opts.name ?? 'login';
  const popup = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  await chooseAccount(await popup, opts.account);
  const result = await okValue<{ stellar: string; evm: string }>(page, name);
  if ((await page.evaluate(() => (window as any).e2e.hana.lastLogin?.persistence)) === 'session') await waitPersisted(page, result.evm);
  return result;
}

/** Waits until the vault's IndexedDB holds a record for the wallet `evm` (the background persist after a login). */
export async function waitPersisted(page: Page, evm: string): Promise<void> {
  const vault = vaultFrame(page);
  await expect
    .poll(
      () =>
        vault.evaluate(
          (want) =>
            new Promise<boolean>((resolve) => {
              const open = indexedDB.open('hana-vault');
              open.onerror = () => resolve(false);
              open.onsuccess = () => {
                const db = open.result;
                if (!db.objectStoreNames.contains('records')) {
                  db.close();
                  resolve(false);
                  return;
                }
                const req = db.transaction('records', 'readonly').objectStore('records').getAll();
                req.onsuccess = () => {
                  db.close();
                  resolve(req.result.some((r: { addresses?: { evm?: string } }) => r?.addresses?.evm === want));
                };
                req.onerror = () => resolve(false);
              };
            }),
          evm,
        ),
      { timeout: 10_000, message: 'the vault record after login' },
    )
    .toBe(true);
}

// ---- approval ----

/**
 * Approve, as a user does: wait past the guard's 1 s marks (render and focus), move the pointer inside the window,
 * then click. `label`: the approving button's words ("Approve anyway" and "Allow anyway" on a red window with "Reject"
 * first switched on, D1049). The guard also requires the click's own pointerdown to come after the arming move.
 */
export async function approve(popup: Page, label: 'Approve' | 'Allow' | 'Approve anyway' | 'Allow anyway' = 'Approve'): Promise<void> {
  const button = popup.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible();
  await popup.waitForTimeout(1_100);
  await popup.mouse.move(5, 5);
  await popup.mouse.move(40, 40, { steps: 3 });
  await expect(button).toBeEnabled();
  await button.click();
}

/**
 * A click on a button behind the guard (approve-guard.ts): the export window's Continue, Show key and Copy key (D430)
 * wait 1 s after their screen and a moving pointer, as Approve does.
 */
export async function guardedClick(page: Page, name: string): Promise<void> {
  const button = page.getByRole('button', { name, exact: true });
  await expect(button).toBeVisible();
  await page.waitForTimeout(1_100);
  await page.mouse.move(5, 5);
  await page.mouse.move(40, 40, { steps: 3 });
  await expect(button).toBeEnabled();
  await button.click();
}

export async function reject(popup: Page): Promise<void> {
  await popup.getByRole('button', { name: 'Reject', exact: true }).click();
}

/** How long an answered approval window stays open by itself (packages/web/src/auth/approve-page.ts KEEP_OPEN_MS). */
export const KEEP_OPEN_MS = 15_000;

/**
 * After an answer: closes the approval window with Close now, as the user may, once its 1 s guard has passed, and waits
 * until it has closed, so the next request opens a window of its own. For specs whose subject is the next window
 * (D942): waiting out the 15 s countdown there tested nothing more (approval.spec.ts checks the countdown, Close now and
 * the window closing by itself; packages/web's approve-page.test.ts the timing). A window that closes without its
 * answered screen (an auto-approved request) is waited for as before.
 */
export async function closeAnswered(popup: Page): Promise<void> {
  if (popup.isClosed()) return;
  const closed = closeOf(popup, KEEP_OPEN_MS + 5_000);
  closed.catch(() => undefined);
  const closeNow = popup.locator('#approve-close');
  const shown = await closeNow.waitFor({ state: 'visible', timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  if (!shown) {
    await closed.catch(() => undefined);
    return;
  }
  // The button's guard: a press within 1 s of the answered screen is the rest of the Approve or Reject click.
  await popup.waitForTimeout(1_100);
  await clickMayClose(popup, '#approve-close');
  await closed;
}


// ---- freezes ----

/** The vault's login limit (packages/web/src/vault/login.ts LOGIN_PENDING_MS) and the banners' (AFTERWORD_MS). */
export const LOGIN_PENDING_MS = 5 * 60_000;
export const AFTERWORD_MS = 5 * 60_000;
/**
 * D398: after a close within 8 s of the popup leaving for Google (taken for a possible COOP switch), how long the vault
 * waits for the popup's answer before ending the login with login_cancelled (login.ts POPUP_WATCH.earlyCloseDeadlineMs).
 */
export const EARLY_CLOSE_DEADLINE_MS = 90_000;

/**
 * Whether `frame`'s main thread runs a script within `ms`. A frame stuck in a loop never does, nor does any page that
 * shares its renderer process: in the suite's three browsers the partner page did, and on sandbox-dev the demo and the
 * vault are one site (`*.tingtc.workers.dev`), so they share one in a desktop browser too.
 */
export async function responsive(frame: Frame, ms = 3_000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([frame.evaluate(() => true).catch(() => false), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the eye reads in `l`: its text without the visually hidden parts (`.sr-only`, D887's button names). */
export function seenText(l: Locator): Promise<string> {
  return l.evaluate((el) => {
    const c = el.cloneNode(true) as Element;
    for (const x of c.querySelectorAll('.sr-only')) x.remove();
    return (c.textContent ?? '').replace(/\s+/gu, ' ').trim();
  });
}

/**
 * D887's layout, measured: the banner's or line's button sits under its sentence (not inline at its end), Done under
 * the button, Done is the one primary button, and the button's hidden words take no room.
 */
export async function actionUnderSentence(page: Page, sentence: Locator, button: Locator): Promise<void> {
  await animationsDone(page);
  const s = (await sentence.boundingBox())!;
  const b = (await button.boundingBox())!;
  const done = (await page.locator('#banner-done').boundingBox())!;
  expect(b.y, 'the button starts below its sentence').toBeGreaterThanOrEqual(s.y + s.height - 0.5);
  expect(done.y, 'Done starts below the button').toBeGreaterThanOrEqual(b.y + b.height - 0.5);
  expect(await page.locator('#app .jp-btn-primary').evaluateAll((els) => els.map((e) => e.id))).toEqual(['banner-done']);
  for (const hidden of await button.locator('.sr-only').all()) expect((await hidden.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
}

/**
 * Before measuring a box or a position: nothing on the page is still moving into place. A popup's card rises as it
 * opens (the brand's `jp-modal-in`: 320 ms, from `translateY(10px) scale(.98)`), which moves every box on it; measured
 * mid-rise a box is a few px off where it stays, and a later measurement then "moves" (PR 400: the consent fold's
 * toggle, "Reject" first's button edges). Every spec that measures boxes or positions calls this first. It waits for
 * the running animations and transitions that change a box's place or size (transform, size, spacing, position), not
 * for colour or opacity ones, nor endless ones (a spinner), and for 2 s at most: a page that draws no new frame (a
 * colour transition after `emulateMedia` in a popup headless Chromium doesn't repaint) never ends its transitions, and
 * a wait for them would hang the test. With nothing moving it returns at once.
 */
export async function animationsDone(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const moves = /^(transform|translate|scale|rotate|width|height|min-|max-|margin|padding|top|left|right|bottom|inset|font-size|line-height|gap|row-gap|column-gap|border-width|flex|grid)/u;
    const property = (k: string) => k.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);
    const moving = document.getAnimations().filter((a) => {
      if (a.playState !== 'running' || !Number.isFinite(a.effect?.getComputedTiming().endTime ?? Number.POSITIVE_INFINITY)) return false;
      const frames = a.effect instanceof KeyframeEffect ? a.effect.getKeyframes() : [];
      return frames.some((f) => Object.keys(f).some((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k) && moves.test(property(k))));
    });
    await Promise.race([Promise.all(moving.map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 2_000))]);
  });
}

/**
 * The Tech Lead's answer A of 2026-12-21: two layout checks that only GitHub's Linux runner fails, because Linux
 * Chromium lays the same text out taller and wider (Playwright hides scrollbars on both systems), are skipped there
 * only: on Linux with CI set. A Linux dev machine and the Macs still run them. Revisit at mainnet prep, with the
 * paused Safari and Firefox checks.
 */
export const LINUX_CI = process.platform === 'linux' && Boolean(process.env.CI);
export const LINUX_TEXT_LAYOUT = 'Linux CI lays the text out taller and wider than macOS (a text-layout difference): revisit at mainnet prep';

/** Runs `check` unless on Linux CI (LINUX_CI), where it is recorded as skipped with LINUX_TEXT_LAYOUT. */
export async function unlessLinuxCi(what: string, check: () => Promise<void>): Promise<void> {
  if (!LINUX_CI) return check();
  test.info().annotations.push({ type: 'skip', description: `${what}: ${LINUX_TEXT_LAYOUT}` });
}

/**
 * Before a screenshot: every font the page uses has loaded, so two runs (a "before" and an "after") draw the same
 * text the same way. A font still loading would show the fallback face in one and not the other.
 */
export async function fontsLoaded(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/**
 * D976, the Tech Lead's decision of 2026-12-09 ("go with option 2"): an approval window's "Your account" and "Network"
 * (the block right under the app's header) wholly on the first screen of the 420×680 popup, scrolled to the top, after
 * the fonts load, and 17 px narrower (a classic scrollbar), whatever the request below them holds. Gives each value's
 * top and bottom (px) per width; leaves the popup at 420×680.
 */
export async function whoWhereOnFirstScreen(popup: Page): Promise<Record<number, Record<string, [number, number]>>> {
  const out: Record<number, Record<string, [number, number]>> = {};
  await fontsLoaded(popup);
  await animationsDone(popup);
  const labels = await popup.locator('div.request > dl.account-facts dt').allTextContents();
  expect(labels[0], 'the account first, in the block under the header').toBe('Your account');
  for (const width of [420, 403]) {
    await popup.setViewportSize({ width, height: 680 });
    await popup.evaluate(() => window.scrollTo(0, 0));
    out[width] = {};
    for (const label of labels) {
      const value = popup.locator('div.request > dl.account-facts dt', { hasText: new RegExp(`^${label}$`, 'u') }).locator('xpath=following-sibling::dd[1]');
      await expect(value, `${label} at ${width} px`).toBeInViewport({ ratio: 1 });
      const box = await value.boundingBox();
      (out[width] as Record<string, [number, number]>)[label] = [Math.round(box?.y ?? -1), Math.round((box?.y ?? -1) + (box?.height ?? 0))];
    }
  }
  await popup.setViewportSize({ width: 420, height: 680 });
  return out;
}
