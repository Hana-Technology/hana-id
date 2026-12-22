// Instant sign-in's steps on the local stack (D982), shared by instant-signin.spec.ts, instant-signin-wrong-record.spec.ts
// and instant-signin-sweep.spec.ts: the stack's controls (`/__e2e/*`, the Node test stack's own routes, never the
// deployed Worker's), the held POST /v1/login, the Google start of an app with email, and the two sign-ins that make a
// wallet's records the way the product does (the first writes them, a second, different one confirms them).
import type { BrowserContext, Page, Route } from '@playwright/test';
import { QUIET_SIGNIN_SDK_MIN, sdkAtLeast, shortWalletAddress } from '@hana-id/core';
import { VERSION } from '@hana-id/web';
import { routeStubs } from '../src/browser-routes.ts';
import { GoogleStub, stackGoogleKey } from '../src/google-stub.ts';
import { API_URL, VAULT_ORIGIN } from '../src/stack.ts';
import { PIN_READ_TIMEOUT_MS, STANDING_GRACE_MS } from '../../../packages/web/src/vault/login.ts';
import { type App, LOGIN_ENDPOINT, type PartnerOptions, clickAction, closeOf, expect, launcher, okValue, openPartner, runAction, vaultFrame, waitPersisted, walletDirectory } from './fixtures.ts';

export type Chain = 'stellar' | 'evm' | 'near';
export type Wallet = { stellar: string; evm: string; near: string };

/** The confirm's margin after a record went on chain (apps/api fingerprints/confirm.ts OPENED_MARGIN_MS), with room. */
export const CONFIRM_MARGIN_MS = 5_000 + 1_000;

export type Row = { chain: string; state: string; written: boolean; confirmed: boolean; confirmerIsWriter: boolean };
export async function rows(evm: string): Promise<Row[]> {
  const r = await fetch(`${API_URL}/__e2e/fingerprint-rows?address=${encodeURIComponent(evm)}`);
  if (!r.ok) throw new Error(`fingerprint-rows: ${r.status}`);
  return (await r.json()) as Row[];
}
export const statesOf = async (evm: string): Promise<string[]> => (await rows(evm)).map((r) => `${r.chain}:${r.state}`);

/** The security events the Worker wrote for an app, or with `{scopeId}` a scope (kind and detail; never an address). */
export async function securityEvents(appId: string | { scopeId: string }): Promise<{ kind: string; detail: Record<string, unknown> }[]> {
  const q = typeof appId === 'string' ? `appId=${encodeURIComponent(appId)}` : `scopeId=${encodeURIComponent(appId.scopeId)}`;
  const r = await fetch(`${API_URL}/__e2e/security-events?${q}`);
  if (!r.ok) throw new Error(`security-events: ${r.status}`);
  return (await r.json()) as { kind: string; detail: Record<string, unknown> }[];
}

/** Plants another address in the wallet's established record for `chain` (and on chain with `onChain`): the address. */
export async function forge(evm: string, chain: Chain, onChain: boolean): Promise<string> {
  const r = await fetch(`${API_URL}/__e2e/fingerprint-forge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: evm, chain, onChain }) });
  if (!r.ok) throw new Error(`fingerprint-forge: ${r.status} ${await r.text()}`);
  return ((await r.json()) as { address: string }).address;
}

export const newSub = (): string => `1${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => String(b % 10)).join('')}`;
/** The shortened form the window and `display` show (core's own). */
export const short = (chain: Chain, a: string): string => shortWalletAddress(chain, a);

export async function control(path: string, body: unknown): Promise<void> {
  const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
}

/** Holds the vault's next POST /v1/login until `release()`. */
export async function holdLogin(page: Page): Promise<{ held: Promise<void>; release: () => Promise<void> }> {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let seen!: () => void;
  const held = new Promise<void>((r) => (seen = r));
  const handler = async (route: Route) => {
    seen();
    await gate;
    await route.fallback();
  };
  await page.route(LOGIN_ENDPOINT, handler);
  return {
    held,
    release: async () => {
      open();
      await page.unroute(LOGIN_ENDPOINT, handler);
    },
  };
}

/**
 * The Google sign-in of an app with email: the window follows the sign-in until the chain step, then closes itself
 * (D990) unless it has something to show; with something to show, until its last word.
 */
export async function googleStart(page: Page, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  return popup;
}

export type EarlyEvent = { name: string; attempt: string; outcome?: string; chains?: Record<string, { address: string; display: string }> };
export const earlyEvents = (page: Page): Promise<EarlyEvent[]> => page.evaluate(() => (window as any).e2e.early as EarlyEvent[]);
export const stages = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as any).e2e.events.filter((e: { name: string }) => e.name === 'loginProgress').map((e: { data: { stage: string } }) => e.data.stage));

/** Another browser profile ("device") whose Google stub has the same account as `google`. */
export async function otherDevice(context: BrowserContext, google: GoogleStub): Promise<BrowserContext> {
  const browser = context.browser();
  if (!browser) throw new Error('no browser');
  const other = await browser.newContext();
  const stub = new GoogleStub({ key: stackGoogleKey(API_URL) });
  stub.accounts = google.accounts;
  await routeStubs(other, stub);
  return other;
}

/**
 * The product's way to a wallet with confirmed records: a first sign-in (it writes them: `on_chain`, its session the
 * writer), the confirm's margin, a second, different sign-in (it confirms them; the writer never does). Both signed
 * out at the end. On `page`, an app with the env's switch on. Nothing held (D990: the window leaves at the chain step;
 * the records confirm on any order, instant-signin-real-network.spec.ts).
 */
export async function writeAndConfirm(page: Page, prefix: string): Promise<Wallet> {
  const popup1 = await googleStart(page, `${prefix}-1`);
  await closeOf(popup1);
  const w = await okValue<{ stellar: string; evm: string }>(page, `${prefix}-1`);
  await waitPersisted(page, w.evm);
  const dir = await walletDirectory(w.evm);
  const near = dir[0]!.wallets.find((x) => x.chain === 'near')!.address;
  await expect.poll(() => statesOf(w.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
  await runAction(page, `${prefix}-out1`, 'logout');
  await okValue(page, `${prefix}-out1`);
  await page.waitForTimeout(CONFIRM_MARGIN_MS);
  const popup2 = await googleStart(page, `${prefix}-2`);
  await closeOf(popup2);
  expect(await okValue(page, `${prefix}-2`)).toMatchObject({ stellar: w.stellar, evm: w.evm });
  await expect.poll(() => statesOf(w.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
  await waitPersisted(page, w.evm);
  await runAction(page, `${prefix}-out2`, 'logout');
  await okValue(page, `${prefix}-out2`);
  return { stellar: w.stellar, evm: w.evm, near };
}

/** Delays every request to `url` on `page` by `ms`: a fixed time, as a real derivation takes, never waiting on anything. */
export async function delay(page: Page, url: RegExp, ms: number, answer?: { status: number; body: unknown }): Promise<() => Promise<void>> {
  const handler = async (route: Route) => {
    await new Promise<void>((r) => setTimeout(r, ms));
    if (answer) await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
    else await route.fallback().catch(() => undefined);
  };
  await page.route(url, handler);
  return () => page.unroute(url, handler);
}

/** How long a patient vault (below) waits instead: longer than any of these tests lets a sign-in take. */
const PATIENT_MS = 60_000;

/**
 * Before the page loads: its vault frame waits PATIENT_MS where the product stops after PIN_READ_TIMEOUT_MS (this
 * browser's own store) or STANDING_GRACE_MS (the two NEAR providers' answers). When a limit runs out the vault waits for
 * google-match, which is right and safe, so on a starved machine a test that says "this sign-in goes ahead" would be
 * measuring the machine. With this, what decides is what the store and the providers say, however late. Nothing else
 * changes: the order of events is still the product's, and the limits themselves are the unit tests' (packages/web
 * test/vault/member-ahead.test.ts and match-not-awaited.test.ts). A timer is known by its length only, so the vault's
 * other waits of exactly these lengths (retries after a failure, a closed window's grace) are longer here too: not for
 * a test that needs one of those.
 */
export async function patientVault(page: Page): Promise<void> {
  await page.addInitScript(
    ([origin, limits, patient]) => {
      if (location.origin !== origin) return;
      const real = window.setTimeout.bind(window) as (fn: TimerHandler, ms?: number, ...args: unknown[]) => number;
      window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => real(fn, ms !== undefined && limits.includes(ms) ? patient : ms, ...args)) as typeof window.setTimeout;
    },
    [VAULT_ORIGIN, [PIN_READ_TIMEOUT_MS, STANDING_GRACE_MS] as number[], PATIENT_MS] as const,
  );
}

/**
 * Waits until this browser's store remembers a linked sign-in's word. A sign-in writes it after it is done (login()
 * never waits for it), after the wallet's record too, so `waitPersisted` does not say it is there.
 */
export async function waitWordRemembered(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        vaultFrame(page).evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const open = indexedDB.open('hana-vault');
              open.onerror = () => resolve(false);
              open.onsuccess = () => {
                const db = open.result;
                const req = db.transaction('records', 'readonly').objectStore('records').getAll();
                req.onsuccess = () => {
                  db.close();
                  resolve(req.result.some((r: { t?: unknown }) => r?.t === 'member-link'));
                };
                req.onerror = () => {
                  db.close();
                  resolve(false);
                };
              };
            }),
        ),
      { message: 'the linked sign-in’s word was not remembered' },
    )
    .toBe(true);
}

// ---- D990: the card in the vault frame ----

/** One drawing of the vault frame's button: `<card state or "label">|<heading>[|<button>]`, or `hidden` (D1009: the card has no address lines). */
export type CardShot = string;

/**
 * Starts recording every drawing of the vault frame's button, in order (a MutationObserver in the frame): the card's
 * state, its heading and its button's words, and the whole text if anything else were ever drawn in it. `cardShots`
 * reads them.
 */
export async function watchCard(page: Page): Promise<void> {
  await vaultFrame(page).evaluate(() => {
    const w = window as unknown as { __cardShots?: string[] };
    if (w.__cardShots) return;
    const shots: string[] = [];
    w.__cardShots = shots;
    const shot = (): string => {
      const b = document.querySelector<HTMLButtonElement>('button.jp-launcher');
      if (!b || b.style.display === 'none') return 'hidden';
      const state = b.dataset.card;
      if (!state) return `label|${b.textContent ?? ''}`;
      const box = b.firstElementChild;
      const heading = box?.firstElementChild?.textContent ?? '';
      const rest = [...(box?.children ?? [])].slice(1).map((k) => k.textContent ?? '');
      return [state, heading, ...rest].join('|');
    };
    const note = () => {
      const s = shot();
      if (shots.at(-1) !== s) shots.push(s);
    };
    note();
    new MutationObserver(note).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}
export const cardShots = (page: Page): Promise<CardShot[]> => vaultFrame(page).evaluate(() => [...((window as unknown as { __cardShots?: string[] }).__cardShots ?? [])]);
/** The card's drawings as state and heading only, consecutive repeats folded. */
export const cardWords = async (page: Page): Promise<string[]> => (await cardShots(page)).map((s) => s.split('|').slice(0, 2).join('|')).filter((s, i, a) => i === 0 || a[i - 1] !== s);
/** The vault frame's button, as the eye and a click reach it. */
export const card = (page: Page) => launcher(page).locator('button.jp-launcher');

/** The vault's latest mark of each name (its own clock). */
export async function vaultMarks(page: Page, names: readonly string[]): Promise<Record<string, number | null>> {
  return vaultFrame(page).evaluate((ns) => Object.fromEntries(ns.map((n) => [n, performance.getEntriesByName(n, 'mark').at(-1)?.startTime ?? null])), [...names]);
}

// ---- quiet sign-in (D1009): a page that names another SDK version ----

/**
 * The page names `sdk` in its hello to the vault instead of its SDK's own version (before the page loads). Nothing
 * else of the page or its SDK changes.
 */
export async function nameSdk(page: Page, sdk: string): Promise<void> {
  await page.addInitScript((v) => {
    if (window.top !== window) return;
    const real = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!.get!;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get(this: HTMLIFrameElement) {
        const w = real.call(this) as Window | null;
        if (!w) return w;
        return {
          postMessage: (m: { t?: string } | null, origin: string, transfer?: Transferable[]) => {
            const hello = m !== null && typeof m === 'object' && m.t === 'hana:hello';
            if (hello) (window as unknown as { __namedSdk?: string }).__namedSdk = v;
            w.postMessage(hello ? { ...m, sdk: v } : m, origin, transfer);
          },
        };
      },
    });
  }, sdk);
}
export const namedSdk = (page: Page) => page.evaluate(() => (window as unknown as { __namedSdk?: string }).__namedSdk ?? null);

/** The first SDK the card is quiet for (packages/core early-addresses.ts). */
export const QUIET_SDK = QUIET_SIGNIN_SDK_MIN;
/** The last SDK with the one-line card "Loading your wallet…" (it has everything else: the join, the wait, the early addresses). */
export const OLD_SDK = '0.6.0';
/** Whether the SDK this stack builds is itself quiet: true from the 0.7.0 release commit on. */
export const OWN_SDK_QUIET = sdkAtLeast(VERSION, QUIET_SIGNIN_SDK_MIN);
/**
 * What a page that must be quiet names: nothing (its SDK's own version, the real thing) once the packages are quiet
 * themselves; before that, the quiet version in its hello.
 */
export const QUIET_PAGE: string | null = OWN_SDK_QUIET ? null : QUIET_SDK;

/** `openPartner` for a page on the last SDK with the one-line card: it names `OLD_SDK` in its hello. */
export async function openOldSdk(page: Page, app: App, o: PartnerOptions = {}): Promise<'ok' | 'error'> {
  await nameSdk(page, OLD_SDK);
  const ready = await openPartner(page, app, o);
  expect(await namedSdk(page)).toBe(OLD_SDK);
  return ready;
}

export type { App };
