// Passkey piece 6-5b (docs/passkey-spec.md 6.5, F; D1048): a Google or email backup of a wallet made with a passkey
// signs in while that passkey's removal waits. On the whole stack (the partner page, the real vault, the sign-in
// window, the API's gate and the mocked chain): after the member's notice and before the wallet opens, the window says
// the removal's date and who asked, with "Keep this passkey" (a fresh Google sign-in of the same account, relayed as
// `cancel_retire_root`) and "Continue"; then what became of the stop, and Close goes on signing in.
//
// The wallet and its removal are put on the mocked chain (`/__e2e/links/passkey-wallet`, `/__e2e/links/passkey-removal`):
// the chain there makes no passkey sign-in and no `retire_root`. The stop's route is the stack's stand-in
// (src/server/api.ts `retireCancel`: the Worker's own is off below contract layout v7, which this stack's chain is), and
// it checks what the contract checks: the token's own identity, its nonce for this root, member, epoch and salt, the
// epoch, a removal waiting. An email backup's code for the stop needs the email issuer's v7 switch, which this stack
// doesn't have: its screens up to the code are here, its whole flow in packages/web's vault and window tests.
//
// Chromium only. With HANA_SHOTS_DIR set, every screen is saved at the desktop size and the narrow window size
// (`passkey-6-5b-<screen>-<size>.png`).
import type { Page, Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { removalDateText } from '@hana-id/core/removal-text';
import { API_URL, ISSUER_URL, NEAR_RPC, NEAR_RPC_FALLBACK } from '../src/stack.ts';
import { type App, chainView, clickAction, clickUntilTaken, closeOf, expect, fontsLoaded, newApp, okValue, openPartner, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { nameSdk, newSub } from './instant-signin-steps.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the rule is the vault’s, one browser is enough');
// Never retried (D985): what the window says after a stop, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });
test.use({ locale: 'en-GB' });

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['desktop', { width: 1280, height: 800 }],
  ['narrow', { width: 390, height: 760 }],
] as const;
const DAY = 86_400_000;
const STOP = `${API_URL}/v1/link/retire/cancel`;

const hex64 = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
type Ref = { provider: string; sub: string };
type RemovalState = { waiting: boolean; effectiveAtMs: number | null; epoch: number };

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

interface Wallet {
  app: App;
  scopeId: string;
  passkeySub: string;
  path: string;
  /** The removal's time, as the chain has it. */
  at: number;
  removal(change?: Record<string, unknown>): Promise<RemovalState>;
}

/** An app with Google, email and a passkey on a scope of its own; `walletFor` puts the passkey wallet there. */
async function newScope(): Promise<{ app: App; scopeId: string }> {
  const scopeId = `pkbk${newSub().slice(0, 12)}`;
  return { app: await newApp({ scopeId, loginMethods: 'google,email,passkey' }), scopeId };
}

/** A passkey wallet with `member` as its active backup and its removal waiting, asked by `by` (default: the passkey). */
async function walletFor(scope: { app: App; scopeId: string }, member: Ref, o: { by?: Ref; inMs?: number; waitMs?: number } = {}): Promise<Wallet> {
  const { app, scopeId } = scope;
  const passkeySub = hex64();
  await post('/__e2e/links/passkey-wallet', { scopeId, passkeySub, member });
  const removal = (change: Record<string, unknown> = {}) => post<RemovalState>('/__e2e/links/passkey-removal', { scopeId, passkeySub, ...change });
  const set = await removal({ by: o.by ?? { provider: 'passkey', sub: passkeySub }, inMs: o.inMs ?? 3 * DAY, ...(o.waitMs !== undefined ? { waitMs: o.waitMs } : {}) });
  return { app, scopeId, passkeySub, path: `${scopeId}#passkey#${passkeySub}#0`, at: set.effectiveAtMs as number, removal };
}

async function shot(popup: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await fontsLoaded(popup);
  for (const [size, viewport] of SIZES) {
    await popup.setViewportSize(viewport);
    await popup.screenshot({ path: join(SHOTS, `passkey-6-5b-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
  }
  await popup.setViewportSize({ width: 480, height: 640 });
}

/** A Google backup's sign-in on a page naming SDK 0.8.0, up to the removal's notice (the member's notice answered). */
async function googleToNotice(page: Page, w: Wallet): Promise<Page> {
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, w.app)).toBe('ok');
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  await expect(popup.locator('h1')).toHaveText('This Google account and a passkey open the same wallet');
  await popup.click('#member-was-me');
  await expect(popup.locator('#removal-waiting')).toBeVisible();
  // Before the wallet opens: no session yet.
  expect((await chainView(w.passkeySub)).sessions).toBe(0);
  return popup;
}

async function googleBackup(google: { accounts: unknown }, o: Parameters<typeof walletFor>[2] & { self?: boolean } = {}): Promise<{ w: Wallet; sub: string }> {
  const sub = newSub();
  google.accounts = [{ sub, label: 'Backup', email: `e2e-pkbk-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  const me = { provider: 'google', sub };
  const w = await walletFor(await newScope(), me, { ...o, ...(o.self ? { by: me } : {}) });
  return { w, sub };
}

/** The sign-in finished: the window left, and the page holds a session on the passkey's own path. */
async function signedIn(page: Page, popup: Page, w: Wallet, sub: string): Promise<void> {
  const closed = closeOf(popup);
  const wallet = await okValue<{ evm: string }>(page, 'login', 60_000);
  await closed;
  expect((await chainView(w.passkeySub)).sessions).toBe(1);
  expect((await chainView(sub)).sessions).toBe(0);
  await waitPersisted(page, wallet.evm);
}

const stopsOf = async (sub: string): Promise<number> => (await chainView(sub)).relayed.filter((t) => t.method === 'cancel_retire_root').length;
const closeResult = (popup: Page): Promise<void> => popup.click('#removal-result-close');

test('another sign-in asked: the notice before the wallet opens, with Keep this passkey and Continue; Continue signs in and stops nothing', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google);
  const popup = await googleToNotice(page, w);
  await expect(popup.locator('#removal-waiting-what')).toHaveText(`Another sign-in asked to remove the passkey. It stops working on ${removalDateText(w.at, 7 * DAY)}.`);
  await expect(popup.locator('.actions button')).toHaveText(['Keep this passkey', 'Continue']);
  await expect(popup.locator('#removal-waiting-check')).toHaveText('Google will ask you to sign in again to check it’s you.');
  await shot(popup, '01-waiting-other-google');
  await popup.click('#removal-continue');
  await signedIn(page, popup, w, sub);
  expect(await stopsOf(sub)).toBe(0);
  expect((await w.removal()).waiting).toBe(true);
  // The partner's account read shows the removal still waiting.
  await runAction(page, 'acct', 'account');
  expect(await okValue(page, 'acct')).toMatchObject({ passkeyRemoval: { inForce: false } });
});

test('Keep this passkey: Google once more, one cancel_retire_root with that token, “Removal stopped” once both providers show it, then Close signs in', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google);
  const before = (await w.removal()).epoch;
  const sent: Record<string, unknown>[] = [];
  await page.context().route(STOP, async (route: Route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.continue();
  });
  const popup = await googleToNotice(page, w);
  await popup.click('#removal-keep');
  await expect(popup.locator('#removal-result')).toHaveAttribute('data-outcome', 'done', { timeout: 30_000 });
  await expect(popup.locator('h1')).toHaveText('Removal stopped');
  await expect(popup.locator('#removal-result-what')).toHaveText('The passkey still works.');
  await expect(popup.locator('#removal-result-devices')).toHaveText('Devices signed in to this wallet, this one too, will be asked to sign in again.');
  await shot(popup, '02-stopped');
  // One request: the proof, the epoch the vault read and its 32-byte salt; nothing else.
  expect(sent).toHaveLength(1);
  expect(Object.keys(sent[0]!).sort()).toEqual(['epoch', 'jwt', 'salt']);
  expect(sent[0]).toMatchObject({ epoch: before });
  expect(sent[0]!.salt).toHaveLength(32);
  // On the chain: the Google token in one `cancel_retire_root`, the removal gone, the epoch moved; no wallet open yet.
  expect((await chainView(sub)).relayed).toEqual([{ method: 'cancel_retire_root', tokens: [expect.objectContaining({ provider: 'google', sub })] }]);
  expect(await w.removal()).toMatchObject({ waiting: false, effectiveAtMs: null, epoch: before + 1 });
  expect((await chainView(w.passkeySub)).sessions).toBe(0);
  await closeResult(popup);
  await signedIn(page, popup, w, sub);
  expect(await stopsOf(sub)).toBe(1);
  await runAction(page, 'acct', 'account');
  expect(await okValue(page, 'acct')).toMatchObject({ passkeyRemoval: null });
});

test('this sign-in asked (F); too late: the removal took force while the notice was open, said with the chain’s date, and the backup still signs in', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google, { self: true });
  const popup = await googleToNotice(page, w);
  await expect(popup.locator('#removal-waiting')).toHaveAttribute('data-asked', 'self');
  await expect(popup.locator('#removal-waiting-what')).toHaveText(`You asked to remove this passkey. It stops working on ${removalDateText(w.at, 7 * DAY)}.`);
  await shot(popup, '03-waiting-self');
  // The removal takes force now (the epoch stays: a removal's taking force bumps nothing).
  const gone = (await w.removal({ by: { provider: 'google', sub }, inMs: -1_000 })).effectiveAtMs as number;
  await popup.click('#removal-keep');
  await expect(popup.locator('#removal-result')).toHaveAttribute('data-outcome', 'late', { timeout: 30_000 });
  await expect(popup.locator('h1')).toHaveText('Removal not stopped');
  await expect(popup.locator('#removal-result-what')).toHaveText(`Too late. Passkey removed on ${removalDateText(gone, 7 * DAY)}`);
  await shot(popup, '04-too-late');
  expect(await stopsOf(sub)).toBe(1);
  await closeResult(popup);
  await signedIn(page, popup, w, sub);
});

test('the providers disagree after the stop: “We couldn’t check the removal”, never “Removal stopped”', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google);
  const popup = await googleToNotice(page, w);
  // From now on the second provider goes on showing the removal after it is stopped.
  await w.removal({ staleFallback: true });
  await popup.click('#removal-keep');
  await expect(popup.locator('#removal-result')).toHaveAttribute('data-outcome', 'unknown', { timeout: 30_000 });
  await expect(popup.locator('h1')).toHaveText('We couldn’t check the removal');
  await expect(popup.locator('#removal-result-what')).toHaveText('Something went wrong, so we can’t tell whether the removal stopped. Sign in again to check.');
  await expect(popup.getByText('Removal stopped', { exact: true })).toHaveCount(0);
  await shot(popup, '05-cant-check');
  // It did land on the chain; the window still claims nothing.
  expect(await stopsOf(sub)).toBe(1);
  if (!popup.isClosed()) await popup.close();
});

// The API refuses, or lies: each answer is said as the chain shows it, and nothing is claimed.
const refusal = (status: number, code: string, extra: Record<string, unknown> = {}) => ({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: code, code, requestId: 'e2e', ...extra }) });
for (const [name, answer, outcome, title, what, advice] of [
  ['06-not-stopped-busy', refusal(429, 'rate_limited'), 'refused', 'Removal not stopped', 'Journear couldn’t do this just now.', 'again later to try again.'],
  ['07-not-stopped-not-you', refusal(401, 'token_invalid'), 'refused', 'Removal not stopped', 'We couldn’t check it was you.', 'again to try again.'],
  ['08-not-stopped-changed', refusal(422, 'link_refused', { reason: 'stale_epoch' }), 'refused', 'Removal not stopped', 'Nothing was changed. The ways to sign in to this wallet may have changed after this window opened.', 'again to see them as they are now.'],
  // The API says it worked and nothing landed: the chain still shows the removal.
  ['09-cant-check-lie', { ...refusal(200, 'x'), body: JSON.stringify({ result: null, nearTx: 'x', requestId: 'e2e' }) }, 'unknown', 'We couldn’t check the removal', 'Something went wrong, so we can’t tell whether the removal stopped. Sign in again to check.', null],
] as const) {
  test(`the API answers ${answer.status} (${name}): said as the chain shows it, nothing claimed, and Close signs in`, async ({ page, google }) => {
    test.setTimeout(120_000);
    const { w, sub } = await googleBackup(google);
    await page.context().route(STOP, (route: Route) => (route.request().method() === 'POST' ? route.fulfill(answer) : route.continue()));
    const popup = await googleToNotice(page, w);
    await popup.click('#removal-keep');
    await expect(popup.locator('#removal-result')).toHaveAttribute('data-outcome', outcome, { timeout: 30_000 });
    await expect(popup.locator('h1')).toHaveText(title);
    await expect(popup.locator('#removal-result-what')).toHaveText(what);
    if (outcome === 'refused') await expect(popup.locator('#removal-result-date')).toHaveText(`The passkey still stops working on ${removalDateText(w.at, 7 * DAY)}.`);
    if (advice) await expect(popup.locator('#removal-result-advice')).toContainText(advice);
    await expect(popup.getByText('Removal stopped', { exact: true })).toHaveCount(0);
    await shot(popup, name);
    // Nothing reached the chain, and the removal still waits.
    expect(await stopsOf(sub)).toBe(0);
    expect((await w.removal()).waiting).toBe(true);
    await closeResult(popup);
    await signedIn(page, popup, w, sub);
  });
}

test('someone else stopped it first: “Nothing to stop. The passkey still works.”', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google);
  const popup = await googleToNotice(page, w);
  await w.removal({ by: null });
  await popup.click('#removal-keep');
  await expect(popup.locator('#removal-result')).toHaveAttribute('data-outcome', 'none', { timeout: 30_000 });
  await expect(popup.locator('h1')).toHaveText('Removal not stopped');
  await expect(popup.locator('#removal-result-what')).toHaveText('Nothing to stop. The passkey still works.');
  await shot(popup, '10-nothing-to-stop');
  await closeResult(popup);
  await signedIn(page, popup, w, sub);
});

test('the second provider can’t confirm the account: the notice shows with Continue only, and Continue signs in', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google);
  // `get_account` on the env's second provider never answers: the vault can't offer a stop it could not check.
  expect(new URL(NEAR_RPC_FALLBACK).origin).not.toBe(new URL(NEAR_RPC).origin);
  await page.context().route(`${NEAR_RPC_FALLBACK}**`, (route: Route) => {
    const params = (route.request().postDataJSON() as { params?: { method_name?: string } } | null)?.params;
    return params?.method_name === 'get_account' ? route.abort() : route.continue();
  });
  const popup = await googleToNotice(page, w);
  await expect(popup.locator('#removal-waiting-what')).toContainText('Another sign-in asked to remove the passkey.');
  await expect(popup.locator('.actions button')).toHaveText(['Continue']);
  await expect(popup.locator('#removal-keep')).toHaveCount(0);
  await expect(popup.locator('#removal-waiting-check')).toHaveCount(0);
  await shot(popup, '11-waiting-continue-only');
  await popup.click('#removal-continue');
  await signedIn(page, popup, w, sub);
  expect(await stopsOf(sub)).toBe(0);
});

test('no removal in this sign-in’s view and the second provider can’t confirm the account: “We couldn’t check the removal”, Continue signs in', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google);
  await w.removal({ by: null });
  await page.context().route(`${NEAR_RPC_FALLBACK}**`, (route: Route) => {
    const params = (route.request().postDataJSON() as { params?: { method_name?: string } } | null)?.params;
    return params?.method_name === 'get_account' ? route.abort() : route.continue();
  });
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, w.app)).toBe('ok');
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  await popup.click('#member-was-me');
  await expect(popup.locator('#removal-unchecked')).toBeVisible();
  await expect(popup.locator('h1')).toHaveText('We couldn’t check the removal');
  await expect(popup.locator('.actions button')).toHaveText(['Continue']);
  await shot(popup, '13-unchecked');
  await popup.click('#removal-continue');
  await signedIn(page, popup, w, sub);
  expect(await stopsOf(sub)).toBe(0);
});

test('the passkey’s removal is in force: the member’s notice says “A passkey was removed” with its date, no removal notice follows, and the backup signs in', async ({ page, google }) => {
  test.setTimeout(120_000);
  const { w, sub } = await googleBackup(google, { inMs: -2 * DAY });
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, w.app)).toBe('ok');
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'login', 'login');
  const popup = await popupP;
  await popup.click('#continue-google');
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click('#account-0');
  await expect(popup.locator('#member-link')).toHaveAttribute('data-root', 'removed');
  await expect(popup.locator('h1')).toHaveText('A passkey was removed');
  await expect(popup.locator('#member-link-what')).toHaveText(`On ${removalDateText(w.at, 7 * DAY)}. Whoever had it may still be able to use this wallet’s money.`);
  await expect(popup.getByText('open the same wallet')).toHaveCount(0);
  await expect(popup.locator('.actions button')).toHaveText(['That was me', 'I didn’t do this']);
  await shot(popup, '14-member-passkey-removed');
  await popup.click('#member-was-me');
  await signedIn(page, popup, w, sub);
  expect(await stopsOf(sub)).toBe(0);
});

test('an email backup: the same notice, with one more code as Keep’s check (a wait under a day gives the time, in UTC)', async ({ page }, info) => {
  test.setTimeout(180_000);
  const to = `e2e-pkbk-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  const mails = async (): Promise<{ text: string; kind: string }[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { text: string; kind: string }[];
  const codes = async (): Promise<string[]> => (await mails()).filter((m) => m.kind === 'code').map((m) => /\b(\d{6})\b/u.exec(m.text)?.[1] ?? '');
  async function emailTo(name: string): Promise<Page> {
    const popupP = page.waitForEvent('popup');
    await clickAction(page, name, 'loginWith', { method: 'email' });
    const popup = await popupP;
    await popup.fill('#email-address', to);
    const before = (await codes()).length;
    await clickUntilTaken(popup, '#email-send');
    await expect.poll(async () => (await codes()).length, { timeout: 10_000 }).toBeGreaterThan(before);
    await popup.fill('#email-code', (await codes()).at(-1)!);
    return popup;
  }
  // The address's own identity, as the issuer names it: one sign-in on a scope of its own tells the test its `sub`.
  const scope = await newScope();
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, scope.app)).toBe('ok');
  const first = await emailTo('first');
  const closed = closeOf(first);
  await first.click('#email-verify');
  await closed;
  const own = await okValue<{ evm: string }>(page, 'first', 60_000);
  await waitPersisted(page, own.evm);
  let sub = '';
  await expect.poll(async () => (sub = (await walletDirectory(own.evm)).flatMap((u) => u.identities).find((i) => i.provider === 'email')?.sub ?? ''), { timeout: 15_000 }).not.toBe('');
  await runAction(page, 'out', 'logout');
  await okValue(page, 'out');

  // That address as the backup of a passkey wallet in the same scope, its removal asked by the address itself, 10 minutes' wait.
  const me = { provider: 'email', sub };
  const w = await walletFor(scope, me, { by: me, inMs: 9 * 60_000, waitMs: 10 * 60_000 });
  const popup = await emailTo('backup');
  await popup.click('#email-verify');
  await expect(popup.locator('h1')).toHaveText('This email address and a passkey open the same wallet');
  await popup.click('#member-was-me');
  await expect(popup.locator('#removal-waiting')).toBeVisible();
  const date = removalDateText(w.at, 10 * 60_000);
  expect(date).toMatch(/ UTC$/u);
  await expect(popup.locator('#removal-waiting-what')).toHaveText(`You asked to remove this passkey. It stops working on ${date}.`);
  await expect(popup.locator('#removal-waiting-check')).toHaveText('We’ll send one more code to your email address to check it’s you.');
  await shot(popup, '12-waiting-self-email');
  // Continue: the same wallet, on the passkey's path.
  const left = closeOf(popup);
  await popup.click('#removal-continue');
  await okValue(page, 'backup', 60_000);
  await left;
  expect((await chainView(w.passkeySub)).sessions).toBe(1);
  expect((await w.removal()).waiting).toBe(true);
});
