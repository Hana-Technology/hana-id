// Passkey linking piece 1 (D1059, the design's gap 3a): after a sign-in with the wallet's own passkey, a banner's
// "Cancel this link" (a waiting backup) and "Remove it" (an active one), proved by that passkey, in real Chromium with
// the browser's own WebAuthn against a virtual authenticator. As in passkey-backup.spec.ts the vault's side is played
// here (the login relay, the notices), and the window's answer is checked by the vault's own code
// (`checkRemovalAnswer`, under the record the sign-in was checked under) against the `link_change` nonce of the action
// the button names. The passkey step hands the vault's last word to /login/email's follow-up mode, which shows it.
//
// Chromium only (the CDP authenticator). With HANA_SHOTS_DIR set, every screen is saved at the desktop size and at
// 320 px wide (`passkey-banner-<screen>-<size>.png`).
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
  linkChangeNonce,
  relayIdFor,
  sessionNonce,
  toHex,
} from '@hana-id/core';
import { passkeyAud, passkeyCred, passkeySessionNonce } from '@hana-id/core/passkey';
import { type PasskeySignIn, checkPasskeyAnswer, checkRemovalAnswer, startSettingsRead } from '../../../packages/web/src/vault/passkey.ts';
import { API_URL, PASSKEY_AUTH_ORIGIN, PASSKEY_ENV, VAULT_ORIGIN } from '../src/stack.ts';
import { expect, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['desktop', { width: 1280, height: 800 }],
  ['320', { width: 320, height: 760 }],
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
    await l.popup.screenshot({ path: join(SHOTS, `passkey-banner-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
  }
  await l.popup.setViewportSize({ width: 480, height: 640 });
}

const heading = (l: Login) => l.popup.locator('h1').first();

const SALT = Array.from({ length: 32 }, (_, i) => (i * 5) % 256);
const G_IK = identityKeyHex(SCOPE, 'google', 'backup-google-sub');
const E_IK = identityKeyHex(SCOPE, 'email', 'e1.backupbackupbackupbackupbackupbackupbackupb');
const DAY = 86_400_000;

/**
 * A passkey made in one window (a sign-up), then a second sign-in with it on the same device: the window the banners
 * are shown in. Returns that window, after the vault checked its ordinary answer (the sign-in, with its record).
 */
async function secondSignIn(context: BrowserContext, page: Page): Promise<Login & { signIn: PasskeySignIn; credentialId: string; rootIk: string }> {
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
  await vaultSays(first, 2, { t: 'leave', banners: [] });
  await first.popup.waitForEvent('close');

  const l = await openWindow(context, page, null as never, '', first.chain);
  const b = await authenticator(l.popup);
  await b.cdp.send('WebAuthn.addCredential', { authenticatorId: b.authenticatorId, credential: cred });
  await l.popup.locator('#continue-passkey').click();
  const second = await vaultReads({ ...l, ...b }, 'first');
  expect(second.outcome?.kind).toBe('ok');
  const signIn = (second.outcome as { signIn: PasskeySignIn }).signIn;
  expect(signIn.form).toBe('ordinary');
  return { ...l, ...b, signIn, credentialId: answer.id, rootIk: identityKeyHex(SCOPE, 'passkey', signUp.sub) };
}

type Signed = Awaited<ReturnType<typeof secondSignIn>>;

/** The vault's last word: a waiting Google backup (Cancel) and an active email one (Remove), each proved by the passkey. */
function doneWith(l: Signed, expiresAtMs: number): FollowNotice {
  const prove = (memberIk: string) => ({ method: 'passkey' as const, purpose: 'link_change' as const, commitment: { rootIk: l.rootIk, memberIk, epoch: 2, salt: SALT }, expiresAtMs, credentialId: l.credentialId });
  return {
    t: 'done',
    banners: [
      { provider: 'google', status: 'pending', effectiveAtMs: Date.now() + 2 * DAY, fresh: false, action: { kind: 'cancel', prove: prove(G_IK) } },
      { provider: 'email', status: 'active', effectiveAtMs: Date.now() - DAY, fresh: false, action: { kind: 'unlink', prove: prove(E_IK) } },
    ],
  };
}

/** The vault's check of the window's answer in `slot`: this sign-in's passkey, under the `link_change` nonce of `action`. */
async function vaultChecksChange(l: Signed, slot: number, action: 'cancel' | 'unlink', memberIk: string, expiresAtMs: number) {
  const id = followSlot(l.followKey, slot).id;
  const payload = await decryptRelayPayload(l.relayKey, id, await l.relay.take(id));
  const views = l.chain.views();
  const nonce = base64UrlDecode(linkChangeNonce(PASSKEY_ENV.signer, SCOPE, action, fromHex(l.rootIk), fromHex(memberIk), 2, Uint8Array.from(SALT)));
  return checkRemovalAnswer((payload as { passkey: RelayPasskeyAnswer }).passkey, l.signIn, nonce, {
    env: PASSKEY_ENV,
    scopeId: SCOPE,
    expiresAtMs,
    nowMs: () => Date.now(),
    settings: () => startSettingsRead(views, SCOPE, () => Date.now()),
  });
}

test.describe('a passkey wallet’s owner cancels or removes a backup from the banner (passkey linking piece 1)', () => {
  test('Cancel: the passkey over the cancel nonce (checked by the vault’s own code), “Link cancelled”', async ({ context, page }) => {
    const l = await secondSignIn(context, page);
    const expiresAtMs = Date.now() + 600_000;
    await vaultSays(l, 2, doneWith(l, expiresAtMs));
    await expect(heading(l)).toHaveText('Signed in');
    await expect(l.popup.locator('#banner-cancel-0')).toHaveText('Cancel this link for the Google account');
    await expect(l.popup.locator('#banner-unlink-1')).toHaveText('Remove it (the email address)');
    await expect(l.popup.locator('.banner-action-lead')).toHaveText(['Don’t recognise it?', 'Don’t recognise it?']);
    await shot(l, 'banners');
    await l.popup.locator('#banner-cancel-0').click();
    const checked = await vaultChecksChange(l, 3, 'cancel', G_IK, expiresAtMs);
    expect(checked.ok).toBe(true);
    await expect(heading(l)).toHaveText('Cancelling the link');
    await shot(l, 'cancelling');
    await vaultSays(l, 4, { t: 'done', banners: [] });
    await expect(heading(l)).toHaveText('Link cancelled');
    await expect(l.popup.locator('#link-change-what')).toHaveText('The Google account is no longer being linked to this wallet, so it won’t open it.');
    await shot(l, 'cancelled');
  });

  test('Remove: D881’s confirm with “Confirm with your passkey first.”, the passkey over the unlink nonce, “The email address was removed”', async ({ context, page }) => {
    const l = await secondSignIn(context, page);
    const expiresAtMs = Date.now() + 600_000;
    await vaultSays(l, 2, doneWith(l, expiresAtMs));
    await l.popup.locator('#banner-unlink-1').click();
    await expect(heading(l)).toHaveText('Remove the email address from this wallet?');
    await expect(l.popup.locator('#banner-remove-check')).toHaveText('Confirm with your passkey first.');
    await expect(l.popup.locator('section button')).toHaveText(['Remove it', 'Go back']);
    await shot(l, 'remove-confirm');
    await l.popup.locator('#banner-remove-confirm').click();
    const checked = await vaultChecksChange(l, 3, 'unlink', E_IK, expiresAtMs);
    expect(checked.ok).toBe(true);
    await vaultSays(l, 4, { t: 'done', banners: [] });
    await expect(heading(l)).toHaveText('The email address was removed');
    await expect(l.popup.locator('#link-change-signin')).toHaveText('Devices signed in to this wallet, this one too, will be asked to sign in again.');
    await shot(l, 'removed');
  });

  test('the answer for one action is no proof of the other; a refusal and “Wrong passkey.” say nothing changed', async ({ context, page }) => {
    const l = await secondSignIn(context, page);
    const expiresAtMs = Date.now() + 600_000;
    await vaultSays(l, 2, doneWith(l, expiresAtMs));
    await l.popup.locator('#banner-cancel-0').click();
    // Checked as an unlink of the same member, or a cancel of the other one: refused, so the vault sends nothing.
    const id = followSlot(l.followKey, 3).id;
    const payload = await decryptRelayPayload(l.relayKey, id, await l.relay.take(id));
    const views = l.chain.views();
    for (const [action, member] of [
      ['unlink', G_IK],
      ['cancel', E_IK],
    ] as const) {
      const nonce = base64UrlDecode(linkChangeNonce(PASSKEY_ENV.signer, SCOPE, action, fromHex(l.rootIk), fromHex(member), 2, Uint8Array.from(SALT)));
      const r = await checkRemovalAnswer((payload as { passkey: RelayPasskeyAnswer }).passkey, l.signIn, nonce, { env: PASSKEY_ENV, scopeId: SCOPE, expiresAtMs, nowMs: () => Date.now(), settings: () => startSettingsRead(views, SCOPE, () => Date.now()) });
      expect(r.ok).toBe(false);
    }
    await vaultSays(l, 4, { t: 'stop', code: 'passkey_mismatch' });
    await expect(heading(l)).toHaveText('The link wasn’t cancelled');
    await expect(l.popup.locator('#link-change-what')).toHaveText('Nothing changed. The link is still waiting. Wrong passkey.');
    await shot(l, 'wrong-passkey');
  });

  test('while the device’s sheet is up: the change’s heading and “Use your passkey.” (W2)', async ({ context, page }) => {
    const l = await secondSignIn(context, page);
    const expiresAtMs = Date.now() + 600_000;
    // The device refuses (no user presence): to the page, a closed sheet.
    await l.cdp.send('WebAuthn.setUserVerified', { authenticatorId: l.authenticatorId, isUserVerified: false });
    await l.cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: l.authenticatorId, enabled: false });
    await vaultSays(l, 2, doneWith(l, expiresAtMs));
    await l.popup.locator('#banner-cancel-0').click();
    await expect(heading(l)).toHaveText('Cancelling the link');
    await expect(l.popup.locator('section p.muted')).toHaveText('Use your passkey.');
    await shot(l, 'sheet-up');
  });
});
