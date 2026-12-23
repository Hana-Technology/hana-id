// `hana.linkAccount()` on a wallet made with a passkey (D1065, after D1059): the partner page's button adds a backup,
// confirmed by the wallet's passkey. On the whole stack: the partner page on SDK 0.8.0, the real vault, the sign-in
// window (its "Add a backup?" screen, Google's chooser or the email code, "Now confirm with your passkey.", "Backup
// added." or why not), the API's gate and the mocked chain, which holds the passkey's record and judges the proof in
// `link_identity` as the contract does (src/server/api.ts `passkeyAccount`). Google added as a second backup waits its
// 24 hours in `hana.account()`; after the stack's stand-in for the wait it opens the same wallet. Another passkey's
// answer: "Wrong passkey.", and the page is answered once the window has gone.
//
// The wallet is put on the mocked chain with a first backup (`/__e2e/links/passkey-wallet`), and the page signs in
// with that backup. WebAuthn refuses this stack's IP-address domain, so the browser's credential call is played in
// the window (an init script): it signs what the window asks for with the test passkey's key, in WebAuthn's own form
// (authenticator data, client data, a DER signature). Everything after it is the product's.
//
// Chromium only. With HANA_SHOTS_DIR set, each screen is saved at 420 and 320 px wide
// (`passkey-link-account-<screen>-<width>.png`).
import type { BrowserContext, Page } from '@playwright/test';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { removalDateText } from '@hana-id/core/removal-text';
import { toHex } from '@hana-id/core';
import { PASSKEY_ALG_ES256, passkeyCred, passkeyKeyFromSpki, passkeyKeyId } from '@hana-id/core/passkey';
import { API_URL, AUTH_ORIGIN, E2E_ENV, ISSUER_URL } from '../src/stack.ts';
import { type App, addresses, chainView, clickAction, clickMayClose, clickUntilTaken, closeOf, errorOf, expect, fontsLoaded, newApp, okValue, openPartner, peek, runAction, test, waitPersisted, walletDirectory } from './fixtures.ts';
import { nameSdk, newSub } from './instant-signin-steps.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium: the rule is the vault’s, one browser is enough');
// Never retried (D985): an add to a wallet, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });
test.use({ locale: 'en-GB', timezoneId: 'Asia/Kuala_Lumpur' });

const SHOTS = process.env.HANA_SHOTS_DIR;
const WIDTHS = [
  [420, { width: 420, height: 760 }],
  [320, { width: 320, height: 640 }],
] as const;
const DAY = 86_400_000;

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

/** A test passkey: its credential id, its private key (JWK, for the window's stand-in) and its `sub`. */
interface Passkey {
  id: Uint8Array;
  jwk: JsonWebKey;
  key: Uint8Array;
  sub: string;
}

function newPasskey(): Passkey {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { alg, key } = passkeyKeyFromSpki(Uint8Array.from(publicKey.export({ type: 'spki', format: 'der' })));
  return { id: Uint8Array.from(randomBytes(16)), jwk: privateKey.export({ format: 'jwk' }) as JsonWebKey, key, sub: toHex(passkeyKeyId(alg, key)) };
}

/** The passkey's record on the mocked chain, as `register_passkey` leaves it. */
const record = (p: Passkey): Promise<unknown> => post('/__e2e/passkeys/record', { cred: toHex(passkeyCred(p.id)), keyId: p.sub, alg: PASSKEY_ALG_ES256, key: toHex(p.key) });

/**
 * The browser's `navigator.credentials.get` in the sign-in window, played with `p`: the assertion a synced passkey
 * makes (user present and verified, backup eligible and backed up), over the challenge and passkey domain asked for.
 */
async function devicePasskey(context: BrowserContext, p: Passkey): Promise<void> {
  await context.addInitScript(
    ({ origin, jwk, id }) => {
      if (location.origin !== origin) return;
      const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
      const view = (v: BufferSource): Uint8Array => (v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      const der = (raw: Uint8Array): Uint8Array => {
        const int = (x: Uint8Array): number[] => {
          let i = 0;
          while (i < x.length - 1 && x[i] === 0) i++;
          const v = [...x.subarray(i)];
          return v[0]! & 0x80 ? [0, ...v] : v;
        };
        const r = int(raw.subarray(0, 32));
        const s = int(raw.subarray(32));
        return Uint8Array.from([0x30, r.length + s.length + 4, 0x02, r.length, ...r, 0x02, s.length, ...s]);
      };
      const keyP = crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      const rawId = Uint8Array.from(id);
      Object.defineProperty(navigator.credentials, 'get', {
        configurable: true,
        value: async (o: CredentialRequestOptions) => {
          const pk = o.publicKey as PublicKeyCredentialRequestOptions;
          if (pk.allowCredentials && !pk.allowCredentials.some((c) => b64url(view(c.id)) === b64url(rawId))) throw new DOMException('no passkey', 'NotAllowedError');
          const clientData = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: b64url(view(pk.challenge)), origin: location.origin, crossOrigin: false }));
          const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pk.rpId ?? location.hostname)));
          const authData = Uint8Array.from([...rpIdHash, 0x1d, 0, 0, 0, 0]);
          const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientData));
          const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await keyP, Uint8Array.from([...authData, ...clientHash])));
          return {
            type: 'public-key',
            id: b64url(rawId),
            rawId: rawId.slice().buffer,
            response: { authenticatorData: authData.buffer, clientDataJSON: clientData.buffer, signature: der(raw).buffer.slice(0) },
          };
        },
      });
    },
    { origin: new URL(AUTH_ORIGIN).origin, jwk: p.jwk, id: [...p.id] },
  );
}

async function shot(popup: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await fontsLoaded(popup);
  for (const [width, viewport] of WIDTHS) {
    await popup.setViewportSize(viewport);
    await popup.screenshot({ path: join(SHOTS, `passkey-link-account-${name}-${width}.png`), fullPage: true, animations: 'disabled' });
  }
  await popup.setViewportSize({ width: 480, height: 640 });
}

interface Wallet {
  app: App;
  scopeId: string;
  passkey: Passkey;
}

/** An app with Google, email and a passkey on a scope of its own, and a test passkey whose record is on the chain. */
async function passkeyScope(context: BrowserContext, o: { device?: Passkey; oneWallet?: 'complete' } = {}): Promise<Wallet> {
  const scopeId = `pkla${newSub().slice(0, 12)}`;
  const app = await newApp({ scopeId, loginMethods: 'google,email,passkey', ...(o.oneWallet ? { oneWallet: o.oneWallet } : {}) });
  const passkey = newPasskey();
  await record(passkey);
  await devicePasskey(context, o.device ?? passkey);
  return { app, scopeId, passkey };
}

/** The passkey's wallet on the chain, with `member` as its first backup. */
const passkeyWallet = (w: Wallet, member: { provider: string; sub: string }): Promise<unknown> => post('/__e2e/links/passkey-wallet', { scopeId: w.scopeId, passkeySub: w.passkey.sub, member });

/** The member's own notice answered ("That was me"); the page holds the passkey wallet. */
async function wasMe(page: Page, popup: Page, name: string, words: string): Promise<{ stellar: string; evm: string }> {
  await expect(popup.locator('h1')).toHaveText(`${words} and a passkey open the same wallet`);
  await popup.click('#member-was-me');
  const wallet = await okValue<{ stellar: string; evm: string }>(page, name, 60_000);
  await waitPersisted(page, wallet.evm);
  return wallet;
}

/** The page signs in with Google account `account`. */
async function googleIn(page: Page, account: number, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method: 'google' });
  const popup = await popupP;
  await popup.waitForURL(/accounts\.google\.com/u);
  await popup.click(`#account-${account}`);
  return popup;
}

const codes = async (to: string): Promise<string[]> =>
  ((await (await fetch(`${ISSUER_URL}/__e2e/outbox?to=${encodeURIComponent(to)}`)).json()) as { text: string; kind: string }[]).filter((m) => m.kind === 'code').map((m) => /\b(\d{6})\b/u.exec(m.text)?.[1] ?? '');

/** The email step in a window: the address, Send code, the code from the stack's outbox, Continue. */
async function emailCode(popup: Page, to: string): Promise<void> {
  await popup.waitForURL(/\/login\/email#/u);
  await popup.fill('#email-address', to);
  const before = (await codes(to)).length;
  await clickUntilTaken(popup, '#email-send');
  await expect.poll(async () => (await codes(to)).length, { timeout: 10_000 }).toBeGreaterThan(before);
  await popup.fill('#email-code', (await codes(to)).at(-1)!);
  await popup.click('#email-verify');
}

async function emailIn(page: Page, to: string, name: string): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, name, 'loginWith', { method: 'email' });
  const popup = await popupP;
  await emailCode(popup, to);
  return popup;
}

/** hana.linkAccount(method) from the page: the window's first screen, then its sign-in, up to "Now confirm with your passkey.". */
async function toConfirm(page: Page, method: 'google' | 'email', o: { shots?: boolean; to?: string } = {}): Promise<Page> {
  const popupP = page.waitForEvent('popup');
  await clickAction(page, 'link', 'linkAccount', method);
  const popup = await popupP;
  await expect(popup.locator('h1')).toHaveText('Add a backup?');
  await expect(popup.locator('#backup-why')).toHaveText('If you lose this passkey, you lose this wallet. Nobody can get it back.');
  await expect(popup.locator('section button')).toHaveText([method === 'google' ? 'Add Google as backup' : 'Add email as backup', 'Cancel']);
  if (o.shots) await shot(popup, `01-add-a-backup-${method}`);
  await popup.click(`#backup-${method}`);
  if (method === 'google') {
    await popup.waitForURL(/accounts\.google\.com/u);
    await popup.click('#account-0');
  } else {
    await expect(popup.locator('h1')).toHaveText('Add a backup');
    await emailCode(popup, o.to as string);
  }
  await expect(popup.locator('#backup-confirm')).toHaveText('Now confirm with your passkey.');
  await expect(popup.locator('h1')).toHaveText('Add a backup');
  await expect(popup.locator('section button')).toHaveText(['Continue']);
  if (o.shots) await shot(popup, '02-confirm');
  return popup;
}

const linksOf = async (sub: string): Promise<number> => (await chainView(sub)).relayed.filter((t) => t.method === 'link_identity').length;

test('the demo’s button adds Google as a second backup: Add a backup?, Google, the passkey, Backup added; it waits in hana.account(), then opens the wallet', async ({ page, context, google }, info) => {
  test.setTimeout(240_000);
  expect(E2E_ENV.passkey?.rpId).toBe(new URL(AUTH_ORIGIN).hostname);
  const w = await passkeyScope(context);
  const sub = newSub();
  google.accounts = [{ sub, label: 'Second backup', email: `e2e-pkla-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  const to = `e2e-pkla-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, w.app)).toBe('ok');

  // The address's own identity, as the issuer names it: one sign-in on this scope tells the test its `sub`; then the
  // address is the passkey wallet's first backup, and its sign-in opens that wallet.
  const own = await emailIn(page, to, 'own');
  await closeOf(own);
  const ownWallet = await okValue<{ evm: string }>(page, 'own', 60_000);
  await waitPersisted(page, ownWallet.evm);
  let emailSub = '';
  await expect.poll(async () => (emailSub = (await walletDirectory(ownWallet.evm)).flatMap((u) => u.identities).find((i) => i.provider === 'email')?.sub ?? ''), { timeout: 15_000 }).not.toBe('');
  await runAction(page, 'out0', 'logout');
  await okValue(page, 'out0');
  await passkeyWallet(w, { provider: 'email', sub: emailSub });
  const wallet = await wasMe(page, await emailIn(page, to, 'login'), 'login', 'This email address');

  const popup = await toConfirm(page, 'google', { shots: true });
  const closed = closeOf(popup, 60_000);
  await popup.click('#backup-passkey-continue');
  await expect(popup.locator('h1')).toHaveText('Backup added.');
  const added = await okValue<{ provider: string; status: string; effectiveAtMs: number }>(page, 'link', 60_000);
  expect(added).toEqual({ provider: 'google', status: 'pending', effectiveAtMs: expect.any(Number) });
  // The window's own date: the day, and the time when the wait left is under a day (as after a sign-in's backup).
  await expect(popup.locator('#backup-works')).toHaveText(new RegExp(`^It works from ${removalDateText(added.effectiveAtMs, DAY)}(, \\d{2}:\\d{2} UTC)?\\.$`, 'u'));
  await expect(popup.locator('section button')).toHaveText(['Close']);
  await shot(popup, '03-backup-added');
  // Close shuts the window in its own click, sometimes before Playwright's click returns (under load).
  await clickMayClose(popup, '#backup-close');
  await closed;

  // One link_identity, the passkey's proof beside the new Google token, and it waits its 24 hours.
  expect((await chainView(sub)).relayed).toEqual([{ method: 'link_identity', tokens: [expect.objectContaining({ provider: 'passkey', sub: w.passkey.sub }), expect.objectContaining({ provider: 'google', sub })] }]);
  await runAction(page, 'acct', 'account');
  expect(await okValue(page, 'acct')).toMatchObject({
    methods: [
      { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
      { provider: 'email', status: 'active', root: false },
      { provider: 'google', status: 'pending', effectiveAtMs: added.effectiveAtMs, root: false },
    ],
    passkeyRemoval: null,
  });

  // The wait, by the stack's stand-in; the new backup opens the same wallet on the passkey's path.
  expect(await post('/__e2e/links/expire', { rootSub: w.passkey.sub })).toEqual({ moved: 1 });
  await runAction(page, 'out', 'logout');
  await okValue(page, 'out');
  const again = await wasMe(page, await googleIn(page, 0, 'login2'), 'login2', 'This Google account');
  expect({ stellar: again.stellar, evm: again.evm }).toEqual({ stellar: wallet.stellar, evm: wallet.evm });
  expect(await addresses(page)).toMatchObject({ evm: wallet.evm });
  expect((await chainView(sub)).sessions).toBe(0);
  expect((await chainView(w.passkey.sub)).sessions).toBeGreaterThanOrEqual(2);
});

test('email as the backup, and another passkey answers: “Wrong passkey.”, the link refused, nothing reaches the chain', async ({ page, context, google }, info) => {
  test.setTimeout(180_000);
  const other = newPasskey();
  await record(other);
  const w = await passkeyScope(context, { device: other });
  const sub = newSub();
  google.accounts = [{ sub, label: 'First backup', email: `e2e-pkla-${sub.slice(0, 8)}@mail-e2e.example.com`, emailVerified: true }];
  await passkeyWallet(w, { provider: 'google', sub });
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, w.app)).toBe('ok');
  await wasMe(page, await googleIn(page, 0, 'login'), 'login', 'This Google account');

  const to = `e2e-pkla-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  const popup = await toConfirm(page, 'email', { shots: true, to });
  await popup.click('#backup-passkey-continue');
  await expect(popup.locator('#backup-what')).toHaveText('Wrong passkey.');
  await expect(popup.locator('h1')).toHaveText('Add a backup');
  await expect(popup.locator('section button')).toHaveText(['Close']);
  await shot(popup, '04-wrong-passkey');
  // The page is answered once the window has gone (it shows why first; the SDK closes the window on a refusal).
  await page.waitForTimeout(1_000);
  expect(await peek(page, 'link')).toEqual({ state: 'pending' });
  const closed = closeOf(popup);
  // Close shuts the window in its own click, sometimes before Playwright's click returns (under load).
  await clickMayClose(popup, '#backup-close');
  await closed;
  expect(await errorOf(page, 'link', 30_000)).toEqual({ code: 'link_refused', reason: 'wrong_account' });
  expect((await chainView(w.passkey.sub)).relayed.filter((t) => t.method === 'link_identity')).toEqual([]);
  expect(await linksOf(other.sub)).toBe(0);
  await runAction(page, 'acct', 'account');
  expect(((await okValue(page, 'acct')) as { methods: unknown[] }).methods).toHaveLength(2);
});

test('each address one wallet: a backup whose email has a wallet here is refused in the window, the page hears a cancel; a free one is added', async ({ page, context, google }, info) => {
  test.setTimeout(240_000);
  const w = await passkeyScope(context, { oneWallet: 'complete' });
  const theirs = `e2epkla${newSub().slice(0, 12)}@gmail.com`;
  const [taken, free] = [
    { sub: newSub(), label: 'Taken', email: theirs, emailVerified: true },
    { sub: newSub(), label: 'Free', email: `e2epkla${newSub().slice(0, 12)}@gmail.com`, emailVerified: true },
  ];
  const signIn = async (to: string, name: string): Promise<string> => {
    await closeOf(await emailIn(page, to, name));
    const { evm } = await okValue<{ evm: string }>(page, name, 60_000);
    await waitPersisted(page, evm);
    let sub = '';
    await expect.poll(async () => (sub = (await walletDirectory(evm)).flatMap((u) => u.identities).find((i) => i.provider === 'email')?.sub ?? ''), { timeout: 15_000 }).not.toBe('');
    await runAction(page, `${name}-out`, 'logout');
    await okValue(page, `${name}-out`);
    return sub;
  };
  await nameSdk(page, '0.8.0');
  expect(await openPartner(page, w.app)).toBe('ok');
  await signIn(theirs, 'theirs');
  const to = `e2e-pkla-${info.project.name}-${newSub().slice(0, 10)}@mail-e2e.example.com`;
  await passkeyWallet(w, { provider: 'email', sub: await signIn(to, 'own') });
  await wasMe(page, await emailIn(page, to, 'login'), 'login', 'This email address');

  google.accounts = [taken];
  const popup = await toConfirm(page, 'google');
  await popup.click('#backup-passkey-continue');
  await expect(popup.locator('#backup-what')).toHaveText('This Google account already has a wallet here. Use another one.');
  await shot(popup, '05-has-wallet');
  expect(await peek(page, 'link')).toEqual({ state: 'pending' });
  await clickMayClose(popup, '#backup-close');
  expect(await errorOf(page, 'link', 30_000)).toEqual({ code: 'login_cancelled', reason: null });
  expect(await linksOf(taken.sub)).toBe(0);

  google.accounts = [free];
  const again = await toConfirm(page, 'google');
  await again.click('#backup-passkey-continue');
  await expect(again.locator('h1')).toHaveText('Backup added.');
  expect(await okValue(page, 'link', 60_000)).toMatchObject({ provider: 'google', status: 'pending' });
  expect(await linksOf(free.sub)).toBe(1);
});
