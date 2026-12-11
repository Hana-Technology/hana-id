// Passkey piece 6-3 (docs/passkey-spec.md 6.9 "End to end", D1028 question 3): a page on SDK 0.7.0 against an app that
// offers a passkey, on a stack whose env has passkeys switched on (src/stack.ts E2E_ENV.passkey, the API's PASSKEYS,
// the scope's passkey client on the mocked chain). Such a page never sees a passkey: the sign-in window is offered
// exactly what it is offered without one, the page is sent nothing that names one (its SDK would refuse an account
// answer with an extra key), and a passkey asked for by name is refused. Everything else works as before.
//
// The contrast, on the same app and stack: a page naming 0.8.0 IS offered the passkey (so the gate, not the stack,
// is what hides it), gets `passkeyRemoval: null` in hana.account(), and `login({method: 'passkey'})` opens the window
// with the passkey named. The window's own passkey screens are piece 6-2's and not looked at here.
//
// The page names its SDK version in its hello (instant-signin-steps.ts nameSdk): the stack's own SDK code, so the
// wire is read where it arrives (the page's end of the vault's port), before the SDK reads it.
import type { BrowserContext, Page } from '@playwright/test';
import { AUTH_ORIGIN } from '../src/stack.ts';
import { type App, clickAction, errorCode, expect, newApp, okValue, openPartner, runAction, test } from './fixtures.ts';
import { nameSdk, namedSdk, newSub, stages } from './instant-signin-steps.ts';

const OLD = '0.7.0';
const NEW = '0.8.0';

/** What the sign-in window was sent in `hana:auth-params`, as it arrived (recorded in every window of `context`). */
async function watchAuthParams(context: BrowserContext): Promise<void> {
  await context.addInitScript((auth) => {
    if (location.origin !== auth) return;
    window.addEventListener(
      'message',
      (e) => {
        const d = e.data as Record<string, unknown> | null;
        if (d === null || typeof d !== 'object' || d.t !== 'hana:auth-params') return;
        (window as unknown as { __authParams?: unknown }).__authParams = {
          keys: Object.keys(d).sort(),
          methods: d.methods ?? null,
          method: d.method ?? null,
          passkeyExpiresAtMs: d.passkeyExpiresAtMs ?? null,
        };
      },
      true,
    );
  }, AUTH_ORIGIN);
}
type AuthParamsSeen = { keys: string[]; methods: string[] | null; method: string | null; passkeyExpiresAtMs: number | null };
async function authParams(popup: Page): Promise<AuthParamsSeen> {
  await expect.poll(() => popup.evaluate(() => (window as unknown as { __authParams?: unknown }).__authParams ?? null), { timeout: 15_000 }).not.toBeNull();
  return popup.evaluate(() => (window as unknown as { __authParams: AuthParamsSeen }).__authParams);
}

/** Every message the vault's port delivered to the partner page, as JSON, before the SDK read it. */
async function watchPort(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const w = window as unknown as { __portIn: string[] };
    w.__portIn = [];
    const d = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage')!;
    Object.defineProperty(MessagePort.prototype, 'onmessage', {
      configurable: true,
      get(this: MessagePort) {
        return d.get!.call(this);
      },
      set(this: MessagePort, fn: ((e: MessageEvent) => unknown) | null) {
        d.set!.call(
          this,
          fn === null
            ? null
            : (e: MessageEvent) => {
                try {
                  w.__portIn.push(JSON.stringify(e.data, (_k, v: unknown) => (v instanceof Uint8Array ? Array.from(v) : v)));
                } catch {
                  w.__portIn.push('"unserialisable"');
                }
                return fn.call(this, e);
              },
        );
      },
    });
  });
}
const portIn = (page: Page): Promise<string[]> => page.evaluate(() => [...(window as unknown as { __portIn: string[] }).__portIn]);
/** The vault's answers to hana_account, as sent. */
const accountAnswers = async (page: Page): Promise<Record<string, unknown>[]> =>
  (await portIn(page)).map((s) => JSON.parse(s) as { result?: unknown }).flatMap((m) => (m.result !== null && typeof m.result === 'object' && 'methods' in (m.result as object) ? [m.result as Record<string, unknown>] : []));

/** An app with Google, email and a passkey, on a scope of its own (its passkey client in force on the mocked chain). */
const passkeyApp = (): Promise<App> => newApp({ scopeId: `pk63${newSub().slice(0, 12)}`, loginMethods: 'google,email,passkey' });

async function partnerOn(page: Page, google: { accounts: unknown[] }, app: App, sdk: string): Promise<void> {
  await nameSdk(page, sdk);
  await watchPort(page);
  await watchAuthParams(page.context());
  const sub = newSub();
  google.accounts = [{ sub, label: 'Passkey gate', email: `e2e-pk63-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  expect(await openPartner(page, app)).toBe('ok');
  expect(await namedSdk(page)).toBe(sdk);
}

/** Signs in with Google from the window's chooser and returns its auth-params. `plain`: the window shows no passkey. */
async function googleSignIn(page: Page, plain = false): Promise<AuthParamsSeen> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  const seen = await authParams(popup);
  await expect(popup.locator('#continue-google')).toBeVisible();
  if (plain) await expect(popup.getByText(/passkey/iu)).toHaveCount(0);
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  await okValue(page, 'login', 60_000);
  return seen;
}

test.describe('passkeys and SDK 0.7.0 pages (D1028: passkeys only for SDK 0.8.0 or later)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the gate is the vault’s, one browser is enough');

  test('a page on SDK 0.7.0 never sees a passkey: the window is offered Google and email only, the page is sent nothing naming one, a passkey by name is refused', async ({ page, google }) => {
    test.setTimeout(90_000);
    const app = await passkeyApp();
    await partnerOn(page, google as never, app, OLD);

    // A passkey asked for by name (the real 0.7.0 SDK refuses it itself): the vault refuses it too.
    const blocked = page.waitForEvent('popup');
    await clickAction(page, 'byName', 'loginWith', { method: 'passkey' });
    const byNameWindow = await blocked;
    expect(await errorCode(page, 'byName')).toBe('login_method_unavailable');
    if (!byNameWindow.isClosed()) await byNameWindow.close();

    const seen = await googleSignIn(page, true);
    // Exactly what an app without a passkey is offered: Google and email, no end time, no passkey named.
    expect(seen.methods).toEqual(['google', 'email']);
    expect(seen.method).toBeNull();
    expect(seen.passkeyExpiresAtMs).toBeNull();
    expect(seen.keys).not.toContain('passkeyExpiresAtMs');

    expect(await stages(page)).not.toContain('passkey');
    await runAction(page, 'acct', 'account');
    // This stack's SDK fills in `passkeyRemoval: null` itself when the answer has none (a real 0.7.0 SDK has no such key).
    expect(await okValue(page, 'acct')).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
    // On the wire: the answer an SDK of 0.7.0 takes, `methods` alone.
    const answers = await accountAnswers(page);
    expect(answers.length).toBeGreaterThan(0);
    for (const a of answers) expect(Object.keys(a)).toEqual(['methods']);
    // Nothing the vault sent this page names a passkey (no stage, no method, no key), but its refusal of the request
    // by name above (which no real 0.7.0 page can send).
    const sent = (await portIn(page)).filter((m) => !m.includes('"login_method_unavailable"'));
    expect(sent.filter((m) => /passkey/iu.test(m))).toEqual([]);
  });

  test('the contrast, on the same kind of app: a page naming 0.8.0 is offered the passkey, gets passkeyRemoval, and can ask for one by name', async ({ page, google }) => {
    test.setTimeout(90_000);
    const app = await passkeyApp();
    await partnerOn(page, google as never, app, NEW);

    // By name: the window is told to open on its passkey step. Closing it cancels, as any sign-in.
    const popupP = page.waitForEvent('popup');
    await clickAction(page, 'byName', 'loginWith', { method: 'passkey' });
    const popup = await popupP;
    const named = await authParams(popup);
    expect(named.methods).toEqual(['google', 'email', 'passkey']);
    expect(named.method).toBe('passkey');
    expect(named.passkeyExpiresAtMs).toEqual(expect.any(Number));
    await popup.close();
    expect(await errorCode(page, 'byName')).toBe('login_cancelled');

    const seen = await googleSignIn(page);
    expect(seen.methods).toEqual(['google', 'email', 'passkey']);
    expect(seen.method).toBeNull();
    expect(seen.passkeyExpiresAtMs).toEqual(expect.any(Number));

    await runAction(page, 'acct', 'account');
    expect(await okValue(page, 'acct')).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
    const answers = await accountAnswers(page);
    expect(answers.length).toBeGreaterThan(0);
    for (const a of answers) expect(a).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }], passkeyRemoval: null });
  });
});
