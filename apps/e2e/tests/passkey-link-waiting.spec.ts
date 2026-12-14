// Passkey linking piece 2 (D1059 answer 7, D1063; the design's gap 3b): an email added later as a backup of a wallet
// made with a passkey signs in during its 24-hour wait, and cancels the link from its own sign-in. On the whole stack:
// the partner page, the real vault, the sign-in window, the email issuer's Worker (its `outbox` stub), the API and the
// mocked chain.
//
// The later backup is put on the mocked chain as link_identity leaves it (`POST /__e2e/links/passkey-wallet` with
// `pendingMs`): the chain there makes no passkey sign-in, and adding the backup in the sign-in window (the passkey's
// own proof) has its own spec (passkey-backup.spec.ts). Everything after that is the product's: the email sign-in ends
// `link_pending`, the window names "a passkey" and offers "Cancel this link", one more code to the address proves the
// `link_change` cancel nonce, the vault relays /v1/link/cancel, and the chain shows the wallet with no backup.
//
// Too late: the wait ends while the code is typed, so nothing is cancelled and D865's "Remove this email address"
// follows. The contrast: a page on SDK 0.7.0 gets the plain "Sign-in stopped" as before, and nothing is offered or sent.
//
// Chromium only. With HANA_SHOTS_DIR set, every new or changed screen is saved at 420 and 320 px wide
// (`passkey-link-waiting-<screen>-<size>.png`).
import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { API_URL, ISSUER_URL } from '../src/stack.ts';
import { type App, chainView, clickAction, clickClosing, clickUntilTaken, closeOf, errorOf, expect, fontsLoaded, newApp, okValue, openPartner, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { control, nameSdk, newSub } from './instant-signin-steps.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the rule is the vault’s, one browser is enough');
// Never retried (D985): who may change a wallet's sign-ins, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });
test.use({ locale: 'en-GB' });

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['420', { width: 420, height: 760 }],
  ['320', { width: 320, height: 760 }],
] as const;
const DAY = 86_400_000;
const CANCEL = `${API_URL}/v1/link/cancel`;

const hex64 = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

async function shot(popup: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await fontsLoaded(popup);
  for (const [size, viewport] of SIZES) {
    await popup.setViewportSize(viewport);
    await popup.screenshot({ path: join(SHOTS, `passkey-link-waiting-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
  }
  await popup.setViewportSize({ width: 480, height: 640 });
}

type Mail = { subject: string; text: string; kind: string };

/** One address's mail and codes, and its email sign-in up to the code typed in (not yet sent). */
function mailbox(page: Page, to: string) {
  const mails = async (): Promise<Mail[]> => (await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as Mail[];
  const codes = async (): Promise<string[]> => (await mails()).filter((m) => m.kind === 'code').map((m) => /\b(\d{6})\b/u.exec(m.text)?.[1] ?? '');
  /** The newest code after `before` codes, typed in. */
  async function typeCode(popup: Page, before: number): Promise<void> {
    await expect.poll(async () => (await codes()).length, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(popup.locator('#email-code')).toBeVisible();
    await popup.fill('#email-code', (await codes()).at(-1)!);
  }
  async function signIn(name: string): Promise<Page> {
    const popupP = page.waitForEvent('popup');
    await clickAction(page, name, 'loginWith', { method: 'email' });
    const popup = await popupP;
    await popup.fill('#email-address', to);
    const before = (await codes()).length;
    await clickUntilTaken(popup, '#email-send');
    await typeCode(popup, before);
    return popup;
  }
  return { mails, codes, typeCode, signIn };
}

/** An app with Google, email and a passkey on a scope of its own. */
async function newScope(tag: string): Promise<{ app: App; scopeId: string }> {
  const scopeId = `${tag}${newSub().slice(0, 12)}`;
  return { app: await newApp({ scopeId, loginMethods: 'google,email,passkey' }), scopeId };
}

/**
 * The address's own identity, as the issuer names it: one sign-in on a scope of its own (not the passkey wallet's, so
 * the address has no wallet there, as link_identity requires) tells the test its `sub`.
 */
async function emailSubOf(page: Page, to: string): Promise<string> {
  const own = await newScope('pklo');
  expect(await openPartner(page, own.app)).toBe('ok');
  const popup = await mailbox(page, to).signIn('own');
  const closed = closeOf(popup);
  await popup.click('#email-verify');
  await closed;
  const w = await okValue<{ evm: string }>(page, 'own', 60_000);
  await waitPersisted(page, w.evm);
  let sub = '';
  await expect.poll(async () => (sub = (await walletDirectory(w.evm)).flatMap((u) => u.identities).find((i) => i.provider === 'email')?.sub ?? ''), { timeout: 15_000 }).not.toBe('');
  await runAction(page, 'out', 'logout');
  await okValue(page, 'out');
  return sub;
}

/** A passkey wallet in a new scope whose later email backup `sub` waits to start working in a day. */
async function waitingBackup(sub: string): Promise<{ app: App; passkeySub: string }> {
  const { app, scopeId } = await newScope('pklw');
  const passkeySub = hex64();
  await control('/__e2e/links/passkey-wallet', { scopeId, passkeySub, member: { provider: 'email', sub }, pendingMs: DAY });
  return { app, passkeySub };
}

test('a later email backup signs in during the wait: “A passkey is being linked to this email”, Cancel this link, one more code, the link is gone', async ({ page, requests }, info) => {
  test.setTimeout(180_000);
  const to = `e2e-pklw-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  await nameSdk(page, '0.8.0');
  const sub = await emailSubOf(page, to);
  const { app, passkeySub } = await waitingBackup(sub);
  const box = mailbox(page, to);

  expect(await openPartner(page, app)).toBe('ok');
  const popup = await box.signIn('pending');
  await popup.click('#email-verify');
  // The partner sees exactly what it saw before: the login ends link_pending.
  expect((await errorOf(page, 'pending', 60_000)).code).toBe('link_pending');
  await expect(popup.locator('#link-waiting')).toBeVisible();
  await expect(popup.locator('h1')).toHaveText('A passkey is being linked to this email');
  await expect(popup.locator('#link-waiting-what')).toContainText('This email is being linked with a passkey, so both will open the same Journear wallet. The link starts working on');
  await expect(popup.locator('.actions button')).toHaveText(['Cancel this link', 'Keep the link']);
  expect(requests.count(CANCEL)).toBe(0);
  await shot(popup, '01-waiting');

  const before = (await box.codes()).length;
  await popup.click('#link-cancel');
  await box.typeCode(popup, before);
  expect((await box.mails()).filter((m) => m.kind === 'code').at(-1)?.subject).toMatch(/^Your code to remove a sign-in method/u);
  await popup.click('#email-verify');
  await expect(popup.locator('#link-cancel-result')).toHaveAttribute('data-outcome', 'cancelled', { timeout: 30_000 });
  await expect(popup.locator('h1')).toHaveText('Link cancelled');
  await expect(popup.locator('#link-cancel-what')).toHaveText('This email is no longer being linked with that passkey. Anyone signed in to that wallet will be asked to sign in again.');
  await shot(popup, '02-cancelled');
  // One cancel, from the vault, by the waiting email itself.
  expect(requests.count(CANCEL)).toBe(1);
  expect((await chainView(sub)).relayed.filter((t) => t.method === 'cancel_link')).toHaveLength(1);
  await clickClosing(popup, '#link-cancel-close');

  // The passkey wallet has no backup left, and nothing waits to start working: the email's next sign-in opens a new,
  // empty wallet of its own, never the passkey's.
  expect((await chainView(passkeySub)).sessions).toBe(0);
  const ownSessions = (await chainView(sub)).sessions;
  const after = await box.signIn('after');
  const closed = closeOf(after);
  await after.click('#email-verify');
  await closed;
  const own = await okValue<{ evm: string }>(page, 'after', 60_000);
  expect((await chainView(passkeySub)).sessions).toBe(0);
  expect((await chainView(sub)).sessions).toBe(ownSessions + 1);
  await runAction(page, 'acct', 'account');
  expect(await okValue(page, 'acct')).toMatchObject({ methods: [{ provider: 'email', status: 'active', effectiveAtMs: null, root: true }] });
  await waitPersisted(page, own.evm);
});

test('the wait ends while the code is typed: “can’t be cancelled any more”, nothing cancelled; Remove this email address leaves the passkey wallet', async ({ page, requests }, info) => {
  test.setTimeout(180_000);
  const to = `e2e-pkla-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  await nameSdk(page, '0.8.0');
  const sub = await emailSubOf(page, to);
  const { app, passkeySub } = await waitingBackup(sub);
  const box = mailbox(page, to);

  expect(await openPartner(page, app)).toBe('ok');
  const popup = await box.signIn('pending');
  await popup.click('#email-verify');
  expect((await errorOf(page, 'pending', 60_000)).code).toBe('link_pending');
  await expect(popup.locator('h1')).toHaveText('A passkey is being linked to this email');
  const before = (await box.codes()).length;
  await popup.click('#link-cancel');
  await expect(popup.locator('#email-code')).toBeVisible();
  // The waiting period ends now, before the code is typed.
  expect((await (await fetch(`${API_URL}/__e2e/links/expire`, { method: 'POST', body: JSON.stringify({ rootSub: passkeySub }) })).json()) as unknown).toEqual({ moved: 1 });
  await box.typeCode(popup, before);
  await popup.click('#email-verify');
  await expect(popup.locator('#link-cancel-result')).toHaveAttribute('data-outcome', 'now_active', { timeout: 30_000 });
  await expect(popup.locator('h1')).toHaveText('This link can’t be cancelled any more');
  await expect(popup.locator('#link-cancel-what')).toHaveText('The waiting period has ended: this email address and that passkey now open the same wallet.');
  await shot(popup, '03-now-active');
  expect(requests.count(CANCEL)).toBe(0);

  await popup.click('#link-active-remove');
  await expect(popup.locator('h1')).toHaveText('Remove this email address from this wallet?');
  await expect(popup.locator('#member-confirm-what')).toHaveText('This email address will stop opening this wallet. Next time you sign in with it, you’ll get a new, empty wallet. This wallet and its money stay with whoever can sign in with that passkey. Your email account itself is not affected.');
  await shot(popup, '04-remove-confirm');
  const again = (await box.codes()).length;
  await popup.click('#member-remove-confirm');
  await box.typeCode(popup, again);
  await popup.click('#email-verify');
  await expect(popup.locator('#member-removed')).toHaveAttribute('data-outcome', 'removed', { timeout: 30_000 });
  await expect(popup.locator('#member-removed-what')).toHaveText('This email address no longer opens that wallet. Anything in it stays there, with whoever can sign in with that passkey. Anyone signed in to that wallet will be asked to sign in again.');
  await shot(popup, '05-removed');
  expect(requests.count(`${API_URL}/v1/link/unlink`)).toBe(1);
  expect((await chainView(sub)).relayed.filter((t) => t.method === 'unlink_identity')).toHaveLength(1);
  expect((await chainView(passkeySub)).sessions).toBe(0);
});

test('a page on SDK 0.7.0: the same waiting backup gets the plain “Sign-in stopped”, and no cancel is offered or sent', async ({ page, requests }, info) => {
  test.setTimeout(180_000);
  const to = `e2e-pklo-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  await nameSdk(page, '0.7.0');
  const sub = await emailSubOf(page, to);
  const { app } = await waitingBackup(sub);

  expect(await openPartner(page, app)).toBe('ok');
  const popup = await mailbox(page, to).signIn('pending');
  await popup.click('#email-verify');
  expect((await errorOf(page, 'pending', 60_000)).code).toBe('link_pending');
  await expect(popup.locator('h1')).toHaveText('Sign-in stopped');
  await expect(popup.getByText('This sign-in method was added to a wallet recently. It can open the wallet from')).toBeVisible();
  await expect(popup.locator('#link-waiting')).toHaveCount(0);
  await expect(popup.locator('#link-cancel')).toHaveCount(0);
  expect(requests.count(CANCEL)).toBe(0);
  expect((await chainView(sub)).relayed.filter((t) => t.method === 'cancel_link')).toEqual([]);
});
