// Instant sign-in's steps on the local stack (D982), shared by instant-signin.spec.ts, instant-signin-wrong-record.spec.ts
// and instant-signin-sweep.spec.ts: the stack's controls (`/__e2e/*`, the Node test stack's own routes, never the
// deployed Worker's), the held POST /v1/login, the Google start of an app with email, and the two sign-ins that make a
// wallet's records the way the product does (the first writes them, a second, different one confirms them).
import type { BrowserContext, Page, Route } from '@playwright/test';
import { routeStubs } from '../src/browser-routes.ts';
import { GoogleStub, stackGoogleKey } from '../src/google-stub.ts';
import { API_URL } from '../src/stack.ts';
import { type App, LOGIN_ENDPOINT, clickAction, closeOf, expect, okValue, runAction, waitPersisted, walletDirectory } from './fixtures.ts';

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
/** The shortened form the window and `display` show (core early-addresses.ts). */
export const short = (chain: Chain, a: string): string => (chain === 'evm' ? `${a.slice(0, 6)}…${a.slice(-4)}` : chain === 'stellar' ? `${a.slice(0, 5)}…${a.slice(-4)}` : `${a.slice(0, 4)}…${a.slice(-4)}`);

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

/** The Google sign-in of an app with email: the window stays open, following the sign-in, until its last word. */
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
 * out at the end. On `page`, an app with the env's switch on.
 */
export async function writeAndConfirm(page: Page, prefix: string): Promise<Wallet> {
  // Each held until the window says what the early check found, as a real derivation's seconds would let it.
  let hold = await holdLogin(page);
  const popup1 = await googleStart(page, `${prefix}-1`);
  await hold.held;
  await expect(popup1.getByRole('heading', { name: 'Creating your wallet' })).toBeVisible({ timeout: 15_000 });
  await hold.release();
  await closeOf(popup1);
  const w = await okValue<{ stellar: string; evm: string }>(page, `${prefix}-1`);
  await waitPersisted(page, w.evm);
  const dir = await walletDirectory(w.evm);
  const near = dir[0]!.wallets.find((x) => x.chain === 'near')!.address;
  await expect.poll(() => statesOf(w.evm), { timeout: 15_000 }).toEqual(['stellar:on_chain', 'evm:on_chain', 'near:on_chain']);
  await runAction(page, `${prefix}-out1`, 'logout');
  await okValue(page, `${prefix}-out1`);
  await page.waitForTimeout(CONFIRM_MARGIN_MS);
  hold = await holdLogin(page);
  const popup2 = await googleStart(page, `${prefix}-2`);
  await hold.held;
  await expect(popup2.getByRole('heading', { name: 'Loading your wallet' })).toBeVisible({ timeout: 15_000 });
  await hold.release();
  await closeOf(popup2);
  expect(await okValue(page, `${prefix}-2`)).toMatchObject({ stellar: w.stellar, evm: w.evm });
  await expect.poll(() => statesOf(w.evm), { timeout: 15_000 }).toEqual(['stellar:confirmed', 'evm:confirmed', 'near:confirmed']);
  await waitPersisted(page, w.evm);
  await runAction(page, `${prefix}-out2`, 'logout');
  await okValue(page, `${prefix}-out2`);
  return { stellar: w.stellar, evm: w.evm, near };
}

export type { App };
