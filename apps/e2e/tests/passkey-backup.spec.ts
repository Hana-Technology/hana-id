// Piece 6-4 (docs/passkey-spec.md "Piece 6", 6.3 E; D1028 question 6): a passkey wallet's backup added later, in the
// sign-in window, in real Chromium with the browser's own WebAuthn against a virtual authenticator. As in
// passkey-window.spec.ts the vault's side is played here (the login relay, the notices); the window's answers are
// checked by the vault's own code (checkPasskeyAnswer), the backup's passkey answer under the link_account nonce of the
// vault's commitment. /login/email is served with the auth host's real headers: its Permissions-Policy lets it ask
// for a passkey (get) and never make one. Google is played by a page that sends the window to /login/callback with a
// token (the window relays it without reading it; the vault judges it).
//
// Chromium only (the CDP authenticator). With HANA_SHOTS_DIR set, every screen is saved at the desktop size and the
// narrow window size (`passkey-backup-<screen>-<size>.png`).
import type { BrowserContext, CDPSession, Page, Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type FollowNotice,
  LOGIN_RELAY_PATH,
  RELAY_ID_HEADER,
  type RelayCiphertext,
  type RelayPasskeyAnswer,
  type RelayPayload,
  base64UrlDecode,
  decryptRelayPayload,
  encryptRelayValue,
  followSlot,
  fromHex,
  identityKeyHex,
  linkAccountNonce,
  relayIdFor,
  sessionNonce,
  toHex,
} from '@hana-id/core';
import { passkeyAud, passkeyCred, passkeySessionNonce } from '@hana-id/core/passkey';
import { checkPasskeyAnswer, startSettingsRead } from '../../../packages/web/src/vault/passkey.ts';
import type { GoogleStub } from '../src/google-stub.ts';
import { API_URL, ISSUER_URL, PASSKEY_AUTH_ORIGIN, PASSKEY_ENV, VAULT_ORIGIN } from '../src/stack.ts';
import { clickClosing, closeOf, expect, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['desktop', { width: 1280, height: 800 }],
  ['narrow', { width: 390, height: 760 }],
] as const;
const HARNESS = `${VAULT_ORIGIN}/__passkey-harness`;
const SCOPE = 'e2e';
const RP_ID = 'localhost';

test.skip(({ browserName }) => browserName !== 'chromium', 'The virtual authenticator is CDP’s: Chromium only');
test.use({ locale: 'en-GB', timezoneId: 'Asia/Kuala_Lumpur' });

// ---- the vault's side: the login relay and the chain the vault reads ----

class Relay {
  readonly slots = new Map<string, RelayCiphertext>();
  readonly written: string[] = [];

  async route(route: Route): Promise<void> {
    const req = route.request();
    const cors = {
      'access-control-allow-origin': PASSKEY_AUTH_ORIGIN,
      'access-control-allow-headers': `content-type, ${RELAY_ID_HEADER}, x-hana-relay-key`,
      'access-control-allow-methods': 'GET, POST',
      vary: 'origin',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const id = req.headers()[RELAY_ID_HEADER] as string;
    if (req.method() === 'POST') {
      if (this.slots.has(id) || this.written.includes(id)) return route.fulfill({ status: 409, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'relay_used', message: 'used' } }) });
      this.slots.set(id, JSON.parse(req.postData() as string) as RelayCiphertext);
      this.written.push(id);
      return route.fulfill({ status: 204, headers: cors });
    }
    // A read: the value once, or (after a short wait, so the window's long-poll doesn't spin) nothing yet.
    for (let i = 0; i < 20 && !this.slots.has(id); i++) await new Promise((r) => setTimeout(r, 50));
    const v = this.slots.get(id);
    if (!v) return route.fulfill({ status: 204, headers: cors });
    this.slots.delete(id);
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ ...v, serverTimeMs: Date.now() }) });
  }

  /** The value written to `id`, once it is there (the vault's read). */
  async take(id: string): Promise<RelayCiphertext> {
    await expect.poll(() => this.slots.has(id), { timeout: 15_000 }).toBe(true);
    const v = this.slots.get(id) as RelayCiphertext;
    this.slots.delete(id);
    return v;
  }
}

/** The chain as the vault reads it (both providers agree): passkey settings, records, identities. */
class Chain {
  readonly records = new Map<string, { alg: number; key: string }>();

  views() {
    const one = async (method: string, raw: unknown): Promise<unknown> => {
      const args = raw as Record<string, unknown>;
      switch (method) {
        case 'get_passkey_config':
          return { origins: [[RP_ID, PASSKEY_AUTH_ORIGIN]], pending_origins: [] };
        case 'get_passkey':
          return this.records.get(`${args.cred}|${args.key_id}`) ?? null;
        case 'get_rsa_passkeys':
          return [];
        case 'scope_for_client':
          return args.provider === 'passkey' && args.aud === passkeyAud(SCOPE) ? SCOPE : null;
        case 'get_identity':
          return { key: identityKeyHex(SCOPE, String(args.provider), String(args.sub)), status: 'own', opened: false, account_epoch: 0 };
        default:
          throw new Error(`unexpected view ${method}`);
      }
    };
    return { primary: one, second: one };
  }
}

interface Login {
  page: Page;
  popup: Page;
  relay: Relay;
  chain: Chain;
  relayId: string;
  relayKey: Uint8Array;
  followKey: Uint8Array;
  session: { sessionPublicKey: Uint8Array; salt: Uint8Array; expiresAtMs: number; passkeyExpiresAtMs: number };
  cdp: CDPSession;
  authenticatorId: string;
}

/** A vault page on the vault's origin: opens /login?from=vault and answers its hello with a passkey sign-in's params. */
async function openWindow(context: BrowserContext, page: Page, cdp: CDPSession, authenticatorId: string, chain = new Chain(), over: Record<string, unknown> = {}): Promise<Login> {
  const relay = new Relay();
  await context.route(`${API_URL}${LOGIN_RELAY_PATH}*`, (r) => relay.route(r));
  await context.route(HARNESS, (r) => r.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><title>vault</title><body>vault</body>' }));
  await page.goto(HARNESS);
  const relayKey = crypto.getRandomValues(new Uint8Array(32));
  const followKey = crypto.getRandomValues(new Uint8Array(32));
  const relayId = relayIdFor(crypto.getRandomValues(new Uint8Array(32)));
  const sessionPublicKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const expiresAtMs = Date.now() + 3_600_000;
  const passkeyExpiresAtMs = Date.now() + 600_000;
  const base = { signer: PASSKEY_ENV.signer, scopeId: SCOPE, sessionPublicKey, expiresAtMs, keyIndex: 0, maxUses: 1, salt };
  const params = {
    v: 1,
    t: 'hana:auth-params',
    pk: 'pk_test_passkeyE2ePasskeyE2e',
    appName: 'Passkey Demo',
    parentOrigin: 'http://localhost:4410',
    scopeId: SCOPE,
    signer: PASSKEY_ENV.signer,
    clientId: 'e2e-shared.apps.googleusercontent.com',
    mode: 'shared',
    sessionPublicKey: Array.from(sessionPublicKey),
    expiresAtMs,
    salt: Array.from(salt),
    keyIndex: 0,
    maxUses: 1,
    nonce: sessionNonce(base),
    relayId,
    relayKey: Array.from(relayKey),
    methods: ['google', 'passkey'],
    passkeyExpiresAtMs,
    followKey: Array.from(followKey),
    ...over,
  };
  const popupPromise = page.waitForEvent('popup');
  await page.evaluate(
    ({ authOrigin, params }) => {
      const bytes = (a: number[]) => Uint8Array.from(a);
      const w = window.open(`${authOrigin}/login?from=vault`, 'hana-login', 'popup,width=480,height=640');
      (window as unknown as { stages: string[] }).stages = [];
      window.addEventListener('message', (e) => {
        if (e.origin !== authOrigin || e.source !== w) return;
        const m = e.data as { t?: string; stage?: string };
        if (m.t === 'hana:auth-hello') {
          w?.postMessage({ ...params, sessionPublicKey: bytes(params.sessionPublicKey), salt: bytes(params.salt), relayKey: bytes(params.relayKey), followKey: bytes(params.followKey) }, authOrigin);
        } else if (m.t === 'hana:auth-progress') {
          (window as unknown as { stages: string[] }).stages.push(m.stage as string);
          w?.postMessage({ v: 1, t: 'hana:auth-progress-ack', stage: m.stage }, authOrigin);
        }
      });
    },
    { authOrigin: PASSKEY_AUTH_ORIGIN, params },
  );
  const popup = await popupPromise;
  await popup.waitForLoadState();
  return { page, popup, relay, chain, relayId, relayKey, followKey, session: { sessionPublicKey, salt, expiresAtMs, passkeyExpiresAtMs }, cdp, authenticatorId };
}

/** The vault's read of an answer: decrypted, then checked by the vault's own code against the in-test chain. */
async function vaultReads(l: Login, slot: number | 'first') {
  const id = slot === 'first' ? l.relayId : followSlot(l.followKey, slot).id;
  const payload: RelayPayload = await decryptRelayPayload(l.relayKey, id, await l.relay.take(id));
  if (!('passkey' in payload)) return { payload, outcome: null };
  const nonce = passkeySessionNonce({ signer: PASSKEY_ENV.signer, scopeId: SCOPE, sessionPublicKey: l.session.sessionPublicKey, expiresAtMs: l.session.expiresAtMs, keyIndex: 0, maxUses: 1, salt: l.session.salt });
  const views = l.chain.views();
  const outcome = await checkPasskeyAnswer(payload.passkey as RelayPasskeyAnswer, {
    env: PASSKEY_ENV,
    views,
    scopeId: SCOPE,
    expiresAtMs: l.session.passkeyExpiresAtMs,
    nonce,
    nowMs: () => Date.now(),
    settings: () => startSettingsRead(views, SCOPE, () => Date.now()),
  });
  return { payload, outcome };
}

/** The vault's notice in follow-up slot `n`. */
async function vaultSays(l: Login, n: number, notice: FollowNotice): Promise<void> {
  const { id } = followSlot(l.followKey, n);
  l.relay.slots.set(id, await encryptRelayValue(l.relayKey, id, notice));
}

async function authenticator(page: Page): Promise<{ cdp: CDPSession; authenticatorId: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { cdp, authenticatorId };
}

async function shot(l: Login, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [size, viewport] of SIZES) {
    await l.popup.setViewportSize(viewport);
    await l.popup.screenshot({ path: join(SHOTS, `passkey-backup-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
  }
  await l.popup.setViewportSize({ width: 480, height: 640 });
}

const heading = (l: Login) => l.popup.locator('h1').first();

const VIRTUAL = { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } as const;
const SALT = Array.from({ length: 32 }, (_, i) => (i * 7) % 256);
const NEW_IK = identityKeyHex(SCOPE, 'google', 'backup-google-sub');
const G_NONCE = 'N'.repeat(43);

/**
 * A passkey made in one window (a sign-up), then a second sign-in with it on the same device: the window the backup is
 * offered in. Returns that window, after the vault read its ordinary answer, with the passkey's sub and credential.
 */
async function secondSignIn(context: BrowserContext, page: Page): Promise<Login & { sub: string; credentialId: string }> {
  const first = await openWindow(context, page, null as never, '');
  const a = await authenticator(first.popup);
  await first.popup.locator('#continue-passkey').click();
  await first.popup.locator('#passkey-create').click();
  await first.popup.locator('#passkey-continue').click();
  const made = await vaultReads({ ...first, ...a }, 'first');
  const signUp = (made.outcome as { signIn: { sub: string } }).signIn;
  const answer = (made.payload as { passkey: RelayPasskeyAnswer }).passkey;
  first.chain.records.set(`${toHex(passkeyCred(Buffer.from(answer.id, 'base64url')))}|${signUp.sub}`, { alg: answer.key!.alg, key: toHex(Buffer.from(answer.key!.key, 'base64url')) });
  const cred = (await a.cdp.send('WebAuthn.getCredentials', { authenticatorId: a.authenticatorId })).credentials[0]!;
  // The sign-up's own run: never an offer. The close is waited for from before the notice that brings it.
  const firstClosed = closeOf(first.popup);
  await vaultSays(first, 2, { t: 'leave', banners: [] });
  await firstClosed;

  const l = await openWindow(context, page, null as never, '', first.chain);
  const b = await authenticator(l.popup);
  await b.cdp.send('WebAuthn.addCredential', { authenticatorId: b.authenticatorId, credential: cred });
  await l.popup.locator('#continue-passkey').click();
  const second = await vaultReads({ ...l, ...b }, 'first');
  expect(second.outcome?.kind).toBe('ok');
  return { ...l, ...b, sub: signUp.sub, credentialId: answer.id };
}

/**
 * Google, from the fixtures' stub (every context routes Google there, src/browser-routes.ts): the backup's request is
 * a plain sign-in with Google's own chooser (`prompt=select_account`, no hint), so the stub shows its chooser; the
 * first account is picked and Google sends the window back to /login/callback with that account's ID token.
 */
async function chooseGoogle(l: Login, google: GoogleStub): Promise<void> {
  await l.popup.locator('#account-0').click();
  const asked = google.requests.at(-1);
  expect(asked?.ok && asked.request.kind).toBe('login');
}

/** The vault's check of the backup's passkey answer: the wallet's own passkey, under the commitment's link_account nonce. */
async function vaultChecksLink(l: Login, slot: number, expiresAtMs: number, rootIk: string) {
  const id = followSlot(l.followKey, slot).id;
  const payload = await decryptRelayPayload(l.relayKey, id, await l.relay.take(id));
  const views = l.chain.views();
  const nonce = base64UrlDecode(linkAccountNonce(PASSKEY_ENV.signer, SCOPE, fromHex(rootIk), fromHex(NEW_IK), 0, Uint8Array.from(SALT)));
  const outcome = await checkPasskeyAnswer((payload as { passkey: RelayPasskeyAnswer }).passkey, {
    env: PASSKEY_ENV,
    views,
    scopeId: SCOPE,
    expiresAtMs,
    nonce,
    nowMs: () => Date.now(),
    settings: () => startSettingsRead(views, SCOPE, () => Date.now()),
  });
  return { payload, outcome };
}

const backupDone = (deviceBound: boolean, rootIk: string): FollowNotice => ({
  t: 'done',
  banners: [],
  backup: { deviceBound, google: { method: 'google', nonce: G_NONCE, loginHint: null }, email: { method: 'email', purpose: 'link_new', commitment: { scopeId: SCOPE, rootIk, epoch: 0, salt: SALT } } },
});

test.describe('a passkey wallet’s backup added later (piece 6-4)', () => {
  test('the offer, Google, the wallet’s passkey (checked by the vault’s own code), Backup added', async ({ context, page, google }) => {
    const l = await secondSignIn(context, page);
    const rootIk = identityKeyHex(SCOPE, 'passkey', l.sub);
    await vaultSays(l, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    // The passkey step hands over to the email step's follow-up mode, which shows the offer (D1084's words: the
    // question, "Your wallet in" (not "Signed in to": at `leave` the chain step may not have finished), the button that
    // says what it adds).
    await expect(heading(l)).toHaveText('Add a backup?');
    await expect(l.popup.locator('#backup-offer .asker')).toHaveText('Your wallet in Passkey Demo at http://localhost:4410');
    await expect(l.popup.locator('#backup-why')).toHaveText('This passkey is only on this device. Lose the device, lose the wallet.');
    await expect(l.popup.locator('section button')).toHaveText(['Add Google as backup', 'Not now']);
    await shot(l, 'offer-device-bound');
    // The polite status line is in the page from the start, empty and taking no room, but rendered (not display:none
    // or visibility:hidden), so it is in the accessibility tree before its words come (D1090).
    const wait = l.popup.locator('#backup-wait');
    await expect(wait).toHaveAttribute('role', 'status');
    await expect(wait).toBeAttached();
    await expect(wait).toHaveText('');
    expect(await wait.evaluate((el) => [getComputedStyle(el).display, getComputedStyle(el).visibility])).toEqual(['block', 'visible']);
    const opacity = (sel: string) => l.popup.locator(sel).evaluate((el) => getComputedStyle(el).opacity);
    expect(await opacity('#backup-google')).toBe('1');
    await l.popup.locator('#backup-google').click();
    // Until the vault's `done` (seconds away): the offer stays, its buttons off, with "Adding your backup…".
    await expect(wait).toHaveText('Adding your backup…');
    await expect(wait).toBeVisible();
    await expect(heading(l)).toHaveText('Add a backup?');
    await expect(l.popup.locator('section button')).toHaveText(['Add Google as backup', 'Not now']);
    for (const b of await l.popup.locator('section button').all()) await expect(b).toBeDisabled();
    // The tapped provider button looks off too, as Not now does (the system's disabled fade).
    // (Polled: the provider button's own transition fades it in a few ms.)
    await expect.poll(() => opacity('#backup-google')).toBe('0.45');
    await expect.poll(() => opacity('#backup-not-now')).toBe('0.45');
    await shot(l, 'adding');
    await vaultSays(l, 4, backupDone(true, rootIk));
    await chooseGoogle(l, google);
    // Google (played) sends the window back to /login/callback, which relays the token to slot 5 and comes back here.
    const token = await decryptRelayPayload(l.relayKey, followSlot(l.followKey, 5).id, await l.relay.take(followSlot(l.followKey, 5).id));
    expect(token).toMatchObject({ as: 'proof' });
    expect((token as { idToken: string }).idToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/u);
    const expiresAtMs = Date.now() + 600_000;
    await vaultSays(l, 6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { method: 'passkey', purpose: 'link_account', commitment: { rootIk, newIk: NEW_IK, epoch: 0, salt: SALT }, expiresAtMs, credentialId: l.credentialId } });
    await expect(l.popup.locator('#backup-confirm')).toHaveText('Now confirm with your passkey.');
    await expect(heading(l)).toHaveText('Add a backup');
    await expect(l.popup.locator('section button')).toHaveText(['Continue']);
    await shot(l, 'confirm-passkey');
    await l.popup.locator('#backup-passkey-continue').click();
    const checked = await vaultChecksLink(l, 7, expiresAtMs, rootIk);
    expect(checked.outcome?.kind).toBe('ok');
    expect((checked.outcome as { signIn: { sub: string; form: string } }).signIn).toMatchObject({ sub: l.sub, form: 'ordinary' });
    // The contract's link delay (a day or more: the date alone), from now: the line must not depend on the day it runs.
    const effectiveAtMs = Date.now() + 2 * 86_400_000;
    await vaultSays(l, 8, { t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs, fresh: true }] });
    await expect(heading(l)).toHaveText('Backup added.');
    await expect(l.popup.locator('#backup-works')).toHaveText(`It works from ${new Date(effectiveAtMs).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })}.`);
    await shot(l, 'added');
  });

  test('a passkey that syncs (W13); a week on, Don’t ask again; a backup that already has a wallet (W19); a refusal', async ({ context, page, google }) => {
    const l = await secondSignIn(context, page);
    const rootIk = identityKeyHex(SCOPE, 'passkey', l.sub);
    // Shown once in this browser more than a week ago.
    await l.popup.evaluate(() => localStorage.setItem('hana.bk', JSON.stringify({ at: Date.now() - 8 * 86_400_000, n: 1, never: false })));
    await vaultSays(l, 2, { t: 'leave', banners: [], backup: { deviceBound: false } });
    await expect(heading(l)).toHaveText('Add a backup?');
    await expect(l.popup.locator('#backup-why')).toHaveText('If you lose this passkey, you lose this wallet. Nobody can get it back.');
    await expect(l.popup.locator('section button')).toHaveText(['Add Google as backup', 'Not now', 'Don’t ask again']);
    await shot(l, 'offer-synced-second');
    await l.popup.locator('#backup-google').click();
    await vaultSays(l, 4, backupDone(false, rootIk));
    await chooseGoogle(l, google);
    await l.relay.take(followSlot(l.followKey, 5).id);
    await vaultSays(l, 6, { t: 'stop', code: 'has_wallet' });
    await expect(l.popup.locator('#backup-what')).toHaveText('This Google account already has a wallet here. Use another one.');
    await expect(heading(l)).toHaveText('Add a backup');
    await shot(l, 'taken');
    await clickClosing(l.popup, '#backup-close');

    // Another window, the vault refuses the link (the ways to sign in changed): D881's reused line, with the code.
    const m = await secondSignIn(context, page);
    const mRoot = identityKeyHex(SCOPE, 'passkey', m.sub);
    await m.popup.evaluate(() => localStorage.removeItem('hana.bk'));
    await vaultSays(m, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    await m.popup.locator('#backup-google').click();
    await vaultSays(m, 4, backupDone(true, mRoot));
    await chooseGoogle(m, google);
    await m.relay.take(followSlot(m.followKey, 5).id);
    const expiresAtMs = Date.now() + 600_000;
    await vaultSays(m, 6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { method: 'passkey', purpose: 'link_account', commitment: { rootIk: mRoot, newIk: NEW_IK, epoch: 0, salt: SALT }, expiresAtMs, credentialId: m.credentialId } });
    await m.popup.locator('#backup-passkey-continue').click();
    await vaultChecksLink(m, 7, expiresAtMs, mRoot);
    await vaultSays(m, 8, { t: 'stop', code: 'link_refused' });
    await expect(m.popup.locator('#backup-what')).toHaveText('Nothing was changed. The ways to sign in to this wallet may have changed after this window opened.');
    await shot(m, 'refused');
    await m.popup.close();

    // The vault couldn't tell from the chain whether the link landed: the Tech Lead's line (D1038).
    const u = await secondSignIn(context, page);
    const uRoot = identityKeyHex(SCOPE, 'passkey', u.sub);
    await u.popup.evaluate(() => localStorage.removeItem('hana.bk'));
    await vaultSays(u, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    await u.popup.locator('#backup-google').click();
    await vaultSays(u, 4, backupDone(true, uRoot));
    await chooseGoogle(u, google);
    await u.relay.take(followSlot(u.followKey, 5).id);
    const uExpires = Date.now() + 600_000;
    await vaultSays(u, 6, { t: 'prove', why: 'link_account', provider: 'passkey', prove: { method: 'passkey', purpose: 'link_account', commitment: { rootIk: uRoot, newIk: NEW_IK, epoch: 0, salt: SALT }, expiresAtMs: uExpires, credentialId: u.credentialId } });
    await u.popup.locator('#backup-passkey-continue').click();
    await vaultChecksLink(u, 7, uExpires, uRoot);
    await vaultSays(u, 8, { t: 'stop', code: 'link_unknown' });
    await expect(u.popup.locator('#backup-what')).toHaveText('We couldn’t tell if the backup was added.');
    await shot(u, 'unknown');
  });

  test('Not now: the window leaves as before (no “Adding your backup…”); a stop while it adds; a member’s notice names a passkey (W34)', async ({ context, page }) => {
    const l = await secondSignIn(context, page);
    await vaultSays(l, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    await expect(heading(l)).toHaveText('Add a backup?');
    await expect(l.popup.locator('#backup-wait')).toBeAttached();
    await expect(l.popup.locator('#backup-wait')).toHaveText('');
    // Not now closes the window about 10 ms after the click returns (the vault's ack of `left`), sooner under load
    // than Playwright hands the click back: the close is waited for from before the click (clickClosing).
    await clickClosing(l.popup, '#backup-not-now');
    expect(await page.evaluate(() => (window as unknown as { stages: string[] }).stages)).toContain('left');

    // The vault stops the sign-in while the backup's first step is on its way: the error replaces the line (D1090).
    const s = await secondSignIn(context, page);
    await s.popup.evaluate(() => localStorage.removeItem('hana.bk'));
    await vaultSays(s, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    await s.popup.locator('#backup-google').click();
    await expect(s.popup.locator('#backup-wait')).toHaveText('Adding your backup…');
    await vaultSays(s, 4, { t: 'stop', code: 'login_timeout' });
    await expect(heading(s)).toHaveText('Sign-in stopped');
    await expect(s.popup.locator('#backup-wait')).toHaveCount(0);
    await s.popup.close();

    // D1090: the vault's plain word with nothing added while the wallet may have no backup (`noBackup`): the line,
    // the window stays for it, and the offer is not counted as shown (it comes back at the next sign-in).
    const n = await secondSignIn(context, page);
    await n.popup.evaluate(() => localStorage.removeItem('hana.bk'));
    await vaultSays(n, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    await n.popup.locator('#backup-google').click();
    await vaultSays(n, 4, { t: 'done', banners: [], noBackup: true });
    await expect(n.popup.locator('#backup-not-added-what')).toHaveText('Backup not added. Try again next time you sign in.');
    await expect(heading(n)).toHaveText('Signed in');
    await expect(n.popup.locator('section button')).toHaveText(['Close']);
    expect(await n.popup.evaluate(() => localStorage.getItem('hana.bk'))).toBeNull();
    await shot(n, 'not-added');
    await clickClosing(n.popup, '#backup-close');

    // A backup that came some other way meanwhile (a plain `done`): the plain finish, the window closes itself.
    const p = await secondSignIn(context, page);
    await p.popup.evaluate(() => localStorage.removeItem('hana.bk'));
    await vaultSays(p, 2, { t: 'leave', banners: [], backup: { deviceBound: true } });
    const pClosed = closeOf(p.popup);
    await p.popup.locator('#backup-google').click();
    await vaultSays(p, 4, { t: 'done', banners: [] });
    await pClosed;

    const m = await secondSignIn(context, page);
    await vaultSays(m, 2, { t: 'member_link', method: 'google', rootProvider: 'passkey', sinceMs: Date.UTC(2026, 11, 10, 9), linkId: 'f'.repeat(64), how: 'chosen' });
    await expect(heading(m)).toHaveText('This Google account and a passkey open the same wallet');
    await shot(m, 'member-notice');
  });
});

// Piece 6-4 (D1038; spec 6.3 D, email only: the Tech Lead, 2026-12-11): the backup chosen at sign-up, between Create
// and Continue, where the vault offered it (`signupBackup`: it read the contract's v7 mark on both providers). The
// email issuer is played (start and verify); the vault's side checks the sign-up's answer with its own code and reads
// the backup's token beside it.
test.describe('the backup chosen at sign-up (piece 6-4, D1038)', () => {
  test('offer (W12, W14), the email code for signup_backup, Backup added, Continue carries it; a refusal (W19); Not now', async ({ context, page }) => {
    const tokens = [`{"payload":"${'e'.repeat(40)}","signatures":[]}`];
    const sent = tokens[0];
    const starts: Record<string, unknown>[] = [];
    await context.route(`${ISSUER_URL}/v1/email/*`, (r) => {
      const req = r.request();
      const cors = { 'access-control-allow-origin': PASSKEY_AUTH_ORIGIN, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST', vary: 'origin' };
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const json = (body: unknown) => r.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (req.url().endsWith('/start')) {
        starts.push(JSON.parse(req.postData() as string) as Record<string, unknown>);
        return json({ challengeId: 'C'.repeat(43), expiresAtMs: Date.now() + 600_000, resendAfterMs: Date.now() + 30_000 });
      }
      if (req.url().endsWith('/verify')) return json({ idToken: tokens.shift(), googleWallet: false });
      return r.fulfill({ status: 404, headers: cors });
    });
    const l0 = await openWindow(context, page, null as never, '', new Chain(), { methods: ['google', 'email', 'passkey'], signupBackup: true });
    const a = await authenticator(l0.popup);
    const l = { ...l0, ...a };
    await l.popup.locator('#continue-passkey').click();
    await l.popup.locator('#passkey-create').click();
    // Between Create and Continue: "Add a backup?" (D1084), W14 (the virtual authenticator's passkey stays on it), the
    // two buttons.
    await expect(heading(l)).toHaveText('Add a backup?');
    await expect(l.popup.locator('#signup-backup-body')).toHaveText('This passkey is only on this device. Lose the device, lose the wallet.');
    await expect(l.popup.locator('.passkey-step button')).toHaveText(['Add email as backup', 'Not now']);
    await shot(l, 'signup-offer');
    await l.popup.locator('#signup-backup-email').click();
    // The email step, under W12, for the signup_backup purpose: nothing relayed yet.
    await l.popup.waitForURL(/\/login\/email#/u);
    await expect(heading(l)).toHaveText('Add a backup');
    await shot(l, 'signup-email');
    expect(l.relay.written).toEqual([]);
    await l.popup.locator('#email-address').fill('ada@example.com');
    await l.popup.locator('#email-send').click();
    await l.popup.locator('#email-code').fill('123456');
    await l.popup.locator('#email-verify').click();
    await expect(heading(l)).toHaveText('Backup added.');
    await expect(l.popup.locator('#passkey-created')).toHaveText('Confirm once more to finish.');
    await shot(l, 'signup-added');
    await l.popup.locator('#passkey-continue').click();
    // The vault's read: the sign-up's registering answer, checked by its own code, and the backup's token beside it.
    const first = await vaultReads(l, 'first');
    expect(first.outcome?.kind).toBe('ok');
    const signUp = (first.outcome as { signIn: { sub: string; form: string } }).signIn;
    expect(signUp.form).toBe('registering');
    expect((first.payload as { backup?: string }).backup).toBe(sent);
    // The code was asked for this sign-up's backup: its session and this passkey's identity key (the issuer's nonce).
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      email: 'ada@example.com',
      purpose: 'signup_backup',
      commitment: { scopeId: SCOPE, sessionPublicKey: Array.from(l.session.sessionPublicKey), expiresAtMs: l.session.expiresAtMs, keyIndex: 0, maxUses: 1, salt: Array.from(l.session.salt), passkeyIk: identityKeyHex(SCOPE, 'passkey', signUp.sub) },
    });
    // Refused (the address has a wallet): W19 with the offer again.
    await vaultSays(l, 2, { t: 'passkey_check', result: 'backup_refused', code: 'has_wallet' });
    await expect(l.popup.locator('#signup-backup-taken')).toHaveText('This email already has a wallet here. Use another one.');
    await expect(heading(l)).toHaveText('Add a backup?');
    await shot(l, 'signup-refused');
    // Not now: the sign-up alone, answered to that notice; then the vault lets the window go.
    await l.popup.locator('#signup-backup-not-now').click();
    await expect(heading(l)).toHaveText('Passkey created');
    await l.popup.locator('#passkey-continue').click();
    const again = await vaultReads(l, 3);
    expect(again.outcome?.kind).toBe('ok');
    expect((again.payload as { backup?: string }).backup).toBeUndefined();
    const closed = l.popup.waitForEvent('close');
    await vaultSays(l, 4, { t: 'leave', banners: [] });
    await closed;
  });
});
