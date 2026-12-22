// Piece 6-2 (docs/passkey-spec.md "Piece 6", 6.3 and 6.4): the sign-in window's passkey step in real Chromium, with
// the browser's own WebAuthn against a virtual authenticator (CDP WebAuthn: CTAP2, internal, discoverable passkeys,
// user verification). The window is the stack's real /login of PASSKEY_ENV (src/stack.ts: E2E_ENV with a passkey
// domain, served at localhost with the auth host's real headers: its CSP and its Permissions-Policy). The vault's side
// is played here (D1033's protocol): a page on the vault's origin opens the window and sends `hana:auth-params`; the
// login relay is answered from this file, and every answer the window relays is checked as the vault checks it, by
// the vault's own code (checkPasskeyAnswer) over an in-test chain (the passkey settings, the record a registering
// proof writes, the identity), so a sign-up's proof and a later sign-in's must both pass.
//
// Piece 6-5: a waiting removal's Keep this passkey and Remove that sign-in, every result screen; each change's answer
// is checked by the vault's own code too (checkRemovalAnswer, under the action's link_change nonce).
//
// Chromium only (the CDP authenticator). With HANA_SHOTS_DIR set, every screen is saved at the desktop size and the
// narrow window size (`passkey-<screen>-<size>.png`).
import type { BrowserContext, CDPSession, Page, Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type FollowNotice,
  type PasskeyRemovalChange,
  base64UrlDecode,
  passkeySwitchLeg,
  LOGIN_RELAY_PATH,
  RELAY_ID_HEADER,
  type RelayCiphertext,
  type RelayPasskeyAnswer,
  type RelayPayload,
  decryptRelayPayload,
  encryptRelayValue,
  followSlot,
  base64UrlEncode,
  identityKeyHex,
  relayIdFor,
  sessionNonce,
  toHex,
} from '@hana-id/core';
import { passkeyAud, passkeyCred, passkeyKeyId, passkeySessionNonce } from '@hana-id/core/passkey';
import { type PasskeySignIn, checkPasskeyAnswer, checkRemovalAnswer, removalNonce, startSettingsRead } from '../../../packages/web/src/vault/passkey.ts';
import { API_URL, PASSKEY_AUTH_ORIGIN, PASSKEY_ENV, VAULT_ORIGIN } from '../src/stack.ts';
import { clickClosing, expect, test } from './fixtures.ts';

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
  /** The login's own session nonce (Google's `nonce`). */
  nonce: string;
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
  return { page, popup, relay, chain, relayId, relayKey, followKey, nonce: params.nonce, session: { sessionPublicKey, salt, expiresAtMs, passkeyExpiresAtMs }, cdp, authenticatorId };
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
    await l.popup.screenshot({ path: join(SHOTS, `passkey-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
  }
  await l.popup.setViewportSize({ width: 480, height: 640 });
}

const heading = (l: Login) => l.popup.locator('h1').first();

test.describe('the sign-in window’s passkey step (piece 6-2)', () => {
  test('sign up, then sign in on the same device: the vault’s own check passes both proofs', async ({ context, page }) => {
    // The window's page carries the authenticator (the popup's own target).
    const harness = await openWindow(context, page, null as never, '');
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    const l = { ...harness, cdp, authenticatorId };
    // D1083: two passkey buttons from the start, W7 under them.
    await expect(l.popup.locator('#continue-passkey')).toHaveText('Sign in with a passkey');
    await expect(l.popup.locator('#create-passkey')).toHaveText('Create a passkey');
    await expect(l.popup.locator('#create-passkey-note')).toHaveText('This makes a new, empty wallet.');
    await expect(l.popup.locator('#continue-google')).toBeVisible();
    // The auth host's headers allow WebAuthn on /login only (6-1's Permissions-Policy), and its CSP lets it reach the API.
    await shot(l, 'chooser');
    // Create, from the chooser: the device's create sheet in the same click.
    await l.popup.locator('#create-passkey').click();
    await expect(heading(l)).toHaveText('Passkey created');
    await shot(l, 'created');
    const creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
    expect(creds).toHaveLength(1);
    expect(creds[0]?.rpId).toBe(RP_ID);
    expect(creds[0]?.isResidentCredential).toBe(true);
    await l.popup.locator('#passkey-continue').click();
    const first = await vaultReads(l, 'first');
    expect(first.outcome?.kind).toBe('ok');
    const signIn = (first.outcome as { signIn: { sub: string; form: string } }).signIn;
    // The contract records the passkey (the registering proof's key): a later ordinary proof finds it.
    const answer = (first.payload as { passkey: RelayPasskeyAnswer }).passkey;
    expect(answer.form).toBe('registering');
    l.chain.records.set(`${toHex(passkeyCred(Buffer.from(answer.id, 'base64url')))}|${signIn.sub}`, { alg: answer.key!.alg, key: toHex(Buffer.from(answer.key!.key, 'base64url')) });
    await vaultSays(l, 2, { t: 'leave', banners: [] });
    await l.popup.waitForEvent('close');
    expect(await page.evaluate(() => (window as unknown as { stages: string[] }).stages)).toEqual(['passkey', 'left']);

    // A second sign-in on the same device: one click, one prompt, an ordinary proof the vault finds on chain.
    const again = await openWindow(context, page, cdp, authenticatorId, l.chain);
    const cdp2 = await again.popup.context().newCDPSession(again.popup);
    await cdp2.send('WebAuthn.enable');
    const { authenticatorId: id2 } = await cdp2.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await cdp2.send('WebAuthn.addCredential', { authenticatorId: id2, credential: creds[0]! });
    await again.popup.locator('#continue-passkey').click();
    const second = await vaultReads(again, 'first');
    expect((second.payload as { passkey: RelayPasskeyAnswer }).passkey.form).toBe('ordinary');
    expect(second.outcome?.kind).toBe('ok');
    expect((second.outcome as { signIn: { sub: string } }).signIn.sub).toBe(signIn.sub);
    // A key id is the sub (the identity rule).
    expect(signIn.sub).toBe(toHex(passkeyKeyId(answer.key!.alg as 1, Buffer.from(answer.key!.key, 'base64url'))));
    await vaultSays(again, 2, { t: 'leave', banners: [] });
    await again.popup.waitForEvent('close');
  });

  test('the device already made one here: excludeCredentials, W8; not ready yet with and without the saved key', async ({ context, page }) => {
    const harness = await openWindow(context, page, null as never, '');
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    const l = { ...harness, cdp, authenticatorId };
    // No passkey yet: Sign in finds none, and "No passkey here?" (W3, W4) offers Try again, Create (W6 with W7) and
    // Use another way, exactly as before D1083.
    await l.popup.locator('#continue-passkey').click();
    await expect(heading(l)).toHaveText('No passkey here?');
    await expect(l.popup.locator('#passkey-create-note')).toHaveText('This makes a new, empty wallet.');
    await expect(l.popup.locator('.passkey-step button')).toHaveText(['Try again', 'Create a passkey', 'Use another way']);
    await shot(l, 'no-passkey-here');
    // Make one, and let the vault say the record isn't there yet: Continue (the saved key) finishes it.
    await l.popup.locator('#passkey-create').click();
    await l.popup.locator('#passkey-continue').click();
    await vaultReads(l, 'first');
    await vaultSays(l, 2, { t: 'passkey_check', result: 'not_ready' });
    await expect(heading(l)).toHaveText('This passkey isn’t ready yet.');
    await expect(l.popup.locator('#passkey-continue')).toHaveText('Continue');
    await shot(l, 'not-ready-saved');
    await l.popup.locator('#passkey-continue').click();
    const retry = await vaultReads(l, 3);
    expect((retry.payload as { passkey: RelayPasskeyAnswer }).passkey.form).toBe('registering');
    // Unchecked (two providers disagree): W22 with Try again.
    await vaultSays(l, 4, { t: 'passkey_check', result: 'unchecked', code: 'rpc_disagree' });
    await expect(l.popup.locator('#passkey-unchecked')).toHaveText('Journear couldn’t check your passkey. Try again.');
    await shot(l, 'unchecked');
    await l.popup.locator('#passkey-again').click();
    await vaultReads(l, 5);
    // A removal waiting: the D1017 line, Continue answers keep.
    await vaultSays(l, 6, { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: Date.UTC(2026, 11, 17, 9), waitMs: 7 * 86_400_000 });
    await expect(l.popup.locator('#passkey-removal-waiting')).toHaveText('Another sign-in asked to remove the passkey. It stops working on 17 December.');
    await shot(l, 'removal-waiting');
    await l.popup.locator('#passkey-continue').click();
    expect((await vaultReads(l, 7)).payload).toEqual({ choice: 'keep' });
    const made = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials[0]!;
    await vaultSays(l, 8, { t: 'leave', banners: [] });
    await l.popup.waitForEvent('close');

    // The same browser asks to make another, from the chooser's Create (D1083): the device refuses
    // (excludeCredentials), the window says W8 with "Sign in with a passkey" and "Use another way".
    const next = await openWindow(context, page, cdp, authenticatorId, l.chain);
    const cdp2 = await next.popup.context().newCDPSession(next.popup);
    await cdp2.send('WebAuthn.enable');
    const { authenticatorId: id2 } = await cdp2.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await cdp2.send('WebAuthn.addCredential', { authenticatorId: id2, credential: made });
    await next.popup.locator('#create-passkey').click();
    await expect(next.popup.locator('#passkey-exists')).toHaveText('This device already has a passkey here. Use it to sign in.');
    await expect(next.popup.locator('.passkey-step button')).toHaveText(['Sign in with a passkey', 'Use another way']);
    await shot({ ...next, cdp: cdp2, authenticatorId: id2 }, 'exists');
    // Use another way: the chooser again, nothing relayed; then Create once more, and this time sign in from W8.
    await next.popup.locator('#passkey-other').click();
    await expect(next.popup.locator('#continue-google')).toBeVisible();
    expect(next.relay.written).toEqual([]);
    await next.popup.locator('#create-passkey').click();
    await expect(next.popup.locator('#passkey-exists')).toBeVisible();
    await next.popup.locator('#passkey-again').click();
    const found = await vaultReads(next, 'first');
    // CDP's id is standard base64; the relay's is base64url.
    expect((found.payload as { passkey: RelayPasskeyAnswer }).passkey.id).toBe(Buffer.from(made.credentialId, 'base64').toString('base64url'));
    // Not ready, and this browser forgot the key (another device made it): W20, W21, Try again.
    await next.popup.evaluate(() => localStorage.removeItem('hana.passkeys'));
    await vaultSays(next, 2, { t: 'passkey_check', result: 'not_ready' });
    await expect(next.popup.locator('#passkey-not-ready')).toHaveText('Try again in a minute. Just made it on another device? Finish there first.');
    await shot({ ...next, cdp: cdp2, authenticatorId: id2 }, 'not-ready-elsewhere');
    // Removed: the window ends the sign-in itself.
    await next.popup.locator('#passkey-again').click();
    await vaultReads(next, 3);
    await vaultSays(next, 4, { t: 'passkey_check', result: 'removed', effectiveAtMs: Date.UTC(2026, 11, 10, 9), waitMs: 7 * 86_400_000, recorded: true });
    await expect(next.popup.locator('h1').first()).toHaveText('Passkey removed on 10 December');
    await shot({ ...next, cdp: cdp2, authenticatorId: id2 }, 'removed');
    expect((await vaultReads(next, 5)).payload).toEqual({ error: 'passkey_removed' });
  });

  test('a device that can’t make one (W25), and a set-up fault (SecurityError): Use another way goes back to the chooser', async ({ context, page }) => {
    const harness = await openWindow(context, page, null as never, '');
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    const l = { ...harness, cdp, authenticatorId };
    // The device refuses to make one (as a security key without room for a discoverable passkey does).
    await l.popup.evaluate(() => {
      navigator.credentials.create = async () => {
        throw new DOMException('', 'NotSupportedError');
      };
    });
    await l.popup.locator('#continue-passkey').click();
    await expect(heading(l)).toHaveText('No passkey here?');
    await l.popup.locator('#passkey-create').click();
    await expect(l.popup.locator('#passkey-cant-make')).toHaveText('This device can’t make a passkey. Use another way.');
    await shot(l, 'cant-make');
    await l.popup.locator('#passkey-other').click();
    await expect(l.popup.locator('#continue-google')).toBeVisible();
    // The domain isn't allowed here (a set-up fault): "Sign-in stopped", the code only as the report.
    await l.popup.evaluate(() => {
      navigator.credentials.get = async () => {
        throw new DOMException('', 'SecurityError');
      };
    });
    await l.popup.locator('#continue-passkey').click();
    await expect(heading(l)).toHaveText('Sign-in stopped');
    await expect(l.popup.locator('#passkey-security')).toHaveText('Use another way.');
    await expect(l.popup.getByText('webauthn_security')).toBeVisible();
    await shot(l, 'security');
    // Nothing was ever relayed.
    expect(l.relay.written).toEqual([]);
  });

  test('a browser without WebAuthn: no button, the W23 line; and the sheet’s prompt line (W2)', async ({ context, page }) => {
    // The first window: the sheet waits (no presence), so the prompt line shows.
    const harness = await openWindow(context, page, null as never, '');
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: false });
    await harness.popup.locator('#continue-passkey').click();
    await expect(harness.popup.locator('#passkey-prompt')).toHaveText('Use your passkey.');
    await shot({ ...harness, cdp, authenticatorId }, 'prompt');
    await harness.popup.close();

    // A browser with no PublicKeyCredential (many in-app browsers).
    await context.addInitScript(() => {
      if (location.origin.startsWith('http://localhost')) delete (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
    });
    const l = await openWindow(context, page, null as never, '');
    await expect(l.popup.locator('#continue-google')).toBeVisible();
    await expect(l.popup.locator('#continue-passkey')).toHaveCount(0);
    await expect(l.popup.locator('#create-passkey')).toHaveCount(0);
    await expect(l.popup.locator('#create-passkey-note')).toHaveCount(0);
    await expect(l.popup.locator('#no-passkeys')).toHaveText('Passkeys don’t work in this browser.');
    await shot(l, 'no-webauthn');
  });

  test('“Use another way” after a check (D1035): not ready, then Google on the switch leg, signed in', async ({ context, page, google }) => {
    const harness = await openWindow(context, page, null as never, '');
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    const l = { ...harness, cdp, authenticatorId };
    // A passkey made on another device: this one signs in, and the vault says it isn't ready yet.
    await l.popup.locator('#continue-passkey').click();
    await l.popup.locator('#passkey-create').click();
    await l.popup.locator('#passkey-continue').click();
    expect((await vaultReads(l, 'first')).outcome?.kind).toBe('ok');
    await l.popup.evaluate(() => localStorage.removeItem('hana.passkeys'));
    await vaultSays(l, 2, { t: 'passkey_check', result: 'not_ready' });
    await expect(l.popup.locator('#passkey-not-ready')).toBeVisible();
    await expect(l.popup.locator('#passkey-other')).toHaveText('Use another way');
    await shot(l, 'not-ready-other-way');
    await l.popup.locator('#passkey-other').click();
    // The vault is told; the chooser comes back with Google only (this app has no email), no passkey.
    expect((await vaultReads(l, 3)).payload).toEqual({ choice: 'other' });
    await expect(l.popup.locator('#continue-google')).toBeVisible();
    await expect(l.popup.locator('#continue-passkey')).toHaveCount(0);
    await expect(l.popup.locator('#create-passkey')).toHaveCount(0);
    await expect(heading(l)).toHaveText('Sign in');
    await shot(l, 'other-way-chooser');
    // Google (the stub), as a first Google sign-in of this login: its state is the leg's slot, its nonce the login's.
    const leg = passkeySwitchLeg(l.followKey, 2);
    await l.popup.locator('#continue-google').click();
    await l.popup.locator('#account-0').click();
    const payload = await decryptRelayPayload(l.relayKey, leg.id, await l.relay.take(leg.id));
    if (!('idToken' in payload)) throw new Error('no ID token on the leg');
    const [h, c, sig] = payload.idToken.split('.') as [string, string, string];
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString()) as Record<string, unknown>;
    expect(claims.nonce).toBe(l.nonce);
    expect(claims.aud).toBe('e2e-shared.apps.googleusercontent.com');
    const jwk = (await google.jwks()).keys[0]!;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64UrlDecode(sig), new TextEncoder().encode(`${h}.${c}`))).toBe(true);
    // Nothing went to the login's spent slot or a follow-up slot after the answer; the window is done.
    expect(l.relay.written.filter((id) => id === l.relayId)).toHaveLength(1);
    expect(l.relay.written).not.toContain(followSlot(l.followKey, 5).id);
    // Back from Google, the callback says it relayed and the window closes, as after any first Google answer.
    await expect.poll(() => page.evaluate(() => (window as unknown as { stages: string[] }).stages)).toEqual(['passkey', 'google', 'back', 'relayed']);
    if (!l.popup.isClosed()) await l.popup.waitForEvent('close');
  });

  test('a passkey asked for by name (`login({method: passkey})`): the passkey step first; the click opens the sheet', async ({ context, page }) => {
    const harness = await openWindow(context, page, null as never, '', new Chain(), { method: 'passkey' });
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    const l = { ...harness, cdp, authenticatorId };
    // D1083: "Sign in" with the chooser's two passkey buttons and W7, Use another way; no other method.
    await expect(heading(l)).toHaveText('Sign in');
    await expect(l.popup.locator('#passkey-first')).toBeVisible();
    await expect(l.popup.locator('#continue-passkey')).toHaveText('Sign in with a passkey');
    await expect(l.popup.locator('#create-passkey')).toHaveText('Create a passkey');
    await expect(l.popup.locator('#create-passkey-note')).toHaveText('This makes a new, empty wallet.');
    await expect(l.popup.locator('#passkey-other')).toHaveText('Use another way');
    await expect(l.popup.locator('#continue-google')).toHaveCount(0);
    await shot(l, 'by-name');
    // Use another way: the chooser; the passkey is still there.
    await l.popup.locator('#passkey-other').click();
    await expect(l.popup.locator('#continue-google')).toBeVisible();
    await l.popup.locator('#continue-passkey').click();
    await expect(heading(l)).toHaveText('No passkey here?');
    await l.popup.close();

    // Asked for by name and made on the first screen's Create (D1083): the create sheet, then the answer relayed.
    const again = await openWindow(context, page, null as never, '', new Chain(), { method: 'passkey' });
    const a = await authenticator(again.popup);
    const m = { ...again, ...a };
    await m.popup.locator('#create-passkey').click();
    await m.popup.locator('#passkey-continue').click();
    expect((await vaultReads(m, 'first')).outcome?.kind).toBe('ok');
    await vaultSays(m, 2, { t: 'leave', banners: [] });
    await m.popup.waitForEvent('close');

    // No WebAuthn in this browser (W23): the chooser, with its line.
    await context.addInitScript(() => {
      if (location.origin.startsWith('http://localhost')) delete (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
    });
    const none = await openWindow(context, page, null as never, '', new Chain(), { method: 'passkey' });
    await expect(none.popup.locator('#continue-google')).toBeVisible();
    await expect(none.popup.locator('#passkey-first')).toHaveCount(0);
    await expect(none.popup.locator('#no-passkeys')).toHaveText('Passkeys don’t work in this browser.');
  });
});

// ---- piece 6-5: a waiting removal's changes ----

/** A sign-in's window on a fresh page, with this device's passkey (`cred`, from CDP) on a new virtual authenticator. */
async function signInWith(context: BrowserContext, chain: Chain, cred: object): Promise<Login & { signIn: PasskeySignIn }> {
  const page = await context.newPage();
  const harness = await openWindow(context, page, null as never, '', chain);
  const { cdp, authenticatorId } = await authenticator(harness.popup);
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: cred as never });
  const l = { ...harness, cdp, authenticatorId };
  await l.popup.locator('#continue-passkey').click();
  const first = await vaultReads(l, 'first');
  expect(first.outcome?.kind).toBe('ok');
  return { ...l, signIn: (first.outcome as { signIn: PasskeySignIn }).signIn };
}

const BY = 'b'.repeat(64);
const WAITING_AT = Date.UTC(2026, 11, 17, 9);

/** The vault's offer of a change, and its notice. */
function offerOf(l: { signIn: PasskeySignIn }, by: boolean) {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const rootIk = l.signIn.view.key;
  const change: PasskeyRemovalChange = { rootIk, epoch: 3, salt: base64UrlEncode(salt), ...(by ? { by: { ik: BY, provider: 'google' as const } } : {}) };
  return { change, rootIk, epoch: 3, salt, by: by ? { ik: BY, provider: 'google' as const } : null, requestedAtMs: WAITING_AT - 7 * 86_400_000 };
}

async function waiting(l: Login, slot: number, offer: ReturnType<typeof offerOf>, self = false): Promise<void> {
  await vaultSays(l, slot, { t: 'passkey_check', result: 'removal_waiting', effectiveAtMs: WAITING_AT, waitMs: 7 * 86_400_000, change: offer.change, ...(self ? { self: true as const } : {}) });
  await expect(l.popup.locator('#passkey-removal-waiting')).toBeVisible();
}

/** The vault reads the change in `slot` and checks it with its own code (the action's nonce, this sign-in's record). */
async function vaultChecksChange(l: Login & { signIn: PasskeySignIn }, slot: number, action: 'keep' | 'unlink', offer: ReturnType<typeof offerOf>): Promise<void> {
  const id = followSlot(l.followKey, slot).id;
  const payload = await decryptRelayPayload(l.relayKey, id, await l.relay.take(id));
  expect(Object.keys(payload)).toEqual(['removal']);
  const removal = (payload as { removal: { action: string; passkey: RelayPasskeyAnswer } }).removal;
  expect(removal.action).toBe(action);
  const views = l.chain.views();
  const nonce = removalNonce(PASSKEY_ENV.signer, SCOPE, action, offer) as Uint8Array;
  const checked = await checkRemovalAnswer(removal.passkey, l.signIn, nonce, {
    env: PASSKEY_ENV,
    scopeId: SCOPE,
    expiresAtMs: l.session.passkeyExpiresAtMs,
    nowMs: () => Date.now(),
    settings: () => startSettingsRead(views, SCOPE, () => Date.now()),
  });
  expect(checked.ok).toBe(true);
  // The other action's nonce never passes: the click names the action.
  const other = removalNonce(PASSKEY_ENV.signer, SCOPE, action === 'keep' ? 'unlink' : 'keep', offer);
  if (other) expect((await checkRemovalAnswer(removal.passkey, l.signIn, other, { env: PASSKEY_ENV, scopeId: SCOPE, expiresAtMs: l.session.passkeyExpiresAtMs, nowMs: () => Date.now(), settings: () => startSettingsRead(views, SCOPE, () => Date.now()) })).ok).toBe(false);
}

async function result(l: Login, slot: number, notice: Extract<FollowNotice, { t: 'passkey_removal' }>, title: string, name: string): Promise<void> {
  await vaultSays(l, slot, notice);
  await expect(l.popup.locator('#passkey-change-result')).toBeVisible();
  await expect(heading(l)).toHaveText(title);
  await shot(l, name);
}

async function closeAndGoOn(l: Login, slot: number): Promise<void> {
  await l.popup.locator('#passkey-change-close').click();
  expect((await vaultReads(l, slot)).payload).toEqual({ choice: 'keep' });
}

test.describe('a waiting removal: Keep this passkey, Remove that sign-in (piece 6-5)', () => {
  // D985: never retried. It checks that one click moves exactly one named change (the other action's nonce fails the
  // vault's check) and the screens of busy and late refusals: a pass on a second try would hide a regression.
  test.describe.configure({ retries: 0 });
  test('every screen, each change checked by the vault’s own code', async ({ context, page }) => {
    // Make the passkey (a sign-up), and record it as the contract would.
    const harness = await openWindow(context, page, null as never, '');
    const { cdp, authenticatorId } = await authenticator(harness.popup);
    const made = { ...harness, cdp, authenticatorId };
    await made.popup.locator('#continue-passkey').click();
    await made.popup.locator('#passkey-create').click();
    await made.popup.locator('#passkey-continue').click();
    const first = await vaultReads(made, 'first');
    const answer = (first.payload as { passkey: RelayPasskeyAnswer }).passkey;
    const sub = (first.outcome as { signIn: { sub: string } }).signIn.sub;
    made.chain.records.set(`${toHex(passkeyCred(Buffer.from(answer.id, 'base64url')))}|${sub}`, { alg: answer.key!.alg, key: toHex(Buffer.from(answer.key!.key, 'base64url')) });
    const cred = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials[0]!;
    await vaultSays(made, 2, { t: 'leave', banners: [] });
    await made.popup.waitForEvent('close');

    // A: Keep (E), the passkey itself asked (F) and a stop that failed (G, N), Remove that sign-in (W28).
    const a = await signInWith(context, made.chain, cred);
    const o1 = offerOf(a, true);
    await waiting(a, 2, o1);
    await expect(a.popup.locator('#passkey-removal-waiting')).toHaveText('Another sign-in asked to remove the passkey. It stops working on 17 December.');
    await expect(a.popup.locator('#passkey-keep')).toHaveText('Keep this passkey');
    await expect(a.popup.locator('#passkey-remove-asker')).toHaveText('Remove that sign-in');
    await expect(a.popup.locator('#passkey-continue')).toHaveText('Continue');
    await shot(a, 'removal-offer');
    await a.popup.locator('#passkey-keep').click();
    await vaultChecksChange(a, 3, 'keep', o1);
    await expect(heading(a)).toHaveText('Stopping the removal');
    await shot(a, 'removal-stopping');
    await result(a, 4, { t: 'passkey_removal', action: 'keep', outcome: 'done' }, 'Removal stopped', 'removal-stopped');
    await expect(a.popup.locator('#passkey-change-what')).toHaveText('The passkey still works.');
    await closeAndGoOn(a, 5);
    const o2 = offerOf(a, false);
    await waiting(a, 6, o2, true);
    await expect(a.popup.locator('#passkey-removal-waiting')).toHaveText('You asked to remove this passkey. It stops working on 17 December.');
    await expect(a.popup.locator('#passkey-remove-asker')).toHaveCount(0);
    await shot(a, 'removal-asked-self');
    await a.popup.locator('#passkey-keep').click();
    await vaultChecksChange(a, 7, 'keep', o2);
    await result(a, 8, { t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'near_unavailable', effectiveAtMs: WAITING_AT, waitMs: 7 * 86_400_000 }, 'Removal not stopped', 'removal-not-stopped-busy');
    await expect(a.popup.locator('#passkey-change-date')).toHaveText('The passkey still stops working on 17 December.');
    await expect(a.popup.locator('#passkey-change-what')).toHaveText('Journear couldn’t do this just now.');
    await closeAndGoOn(a, 9);
    const o3 = offerOf(a, true);
    await waiting(a, 10, o3);
    await a.popup.locator('#passkey-remove-asker').click();
    await expect(heading(a)).toHaveText('Remove the Google account from this wallet?');
    await expect(a.popup.locator('#passkey-remove-confirm')).toHaveText('Remove it');
    await shot(a, 'removal-remove-confirm');
    await a.popup.locator('#passkey-remove-confirm').click();
    await vaultChecksChange(a, 11, 'unlink', o3);
    await expect(heading(a)).toHaveText('Removing the Google account');
    await shot(a, 'removal-removing');
    await result(a, 12, { t: 'passkey_removal', action: 'unlink', outcome: 'done' }, 'Sign-in removed.', 'removal-sign-in-removed');
    await a.popup.close();

    // B: nothing to stop (J), then too late (L): the window ends the sign-in itself.
    const b = await signInWith(context, made.chain, cred);
    await waiting(b, 2, offerOf(b, true));
    await b.popup.locator('#passkey-keep').click();
    await b.relay.take(followSlot(b.followKey, 3).id);
    await result(b, 4, { t: 'passkey_removal', action: 'keep', outcome: 'none', code: 'no_removal' }, 'Removal not stopped', 'removal-nothing-to-stop');
    await expect(b.popup.locator('#passkey-change-what')).toHaveText('Nothing to stop. The passkey still works.');
    await closeAndGoOn(b, 5);
    await waiting(b, 6, offerOf(b, true));
    await b.popup.locator('#passkey-keep').click();
    await b.relay.take(followSlot(b.followKey, 7).id);
    await result(b, 8, { t: 'passkey_removal', action: 'keep', outcome: 'late', code: 'sign_in_removed', effectiveAtMs: Date.UTC(2026, 11, 10, 9), waitMs: 7 * 86_400_000 }, 'Removal not stopped', 'removal-too-late');
    await expect(b.popup.locator('#passkey-change-what')).toHaveText('Too late. Passkey removed on 10 December');
    expect((await vaultReads(b, 9)).payload).toEqual({ error: 'passkey_removed' });
    // Close ends the sign-in and closes the window in its own click handler: the shared helper (the click can reject
    // as the window goes, which is the click working; GitHub CI, 2026-12-21).
    await clickClosing(b.popup, '#passkey-change-close');

    // C: can't tell (O), not you (H), and a removal of the sign-in refused as changed (D881's M).
    const c = await signInWith(context, made.chain, cred);
    await waiting(c, 2, offerOf(c, true));
    await c.popup.locator('#passkey-keep').click();
    await c.relay.take(followSlot(c.followKey, 3).id);
    await result(c, 4, { t: 'passkey_removal', action: 'keep', outcome: 'unknown', code: 'link_in_flight', effectiveAtMs: WAITING_AT }, 'We couldn’t check the removal', 'removal-unknown');
    await closeAndGoOn(c, 5);
    await waiting(c, 6, offerOf(c, true));
    await c.popup.locator('#passkey-keep').click();
    await c.relay.take(followSlot(c.followKey, 7).id);
    await result(c, 8, { t: 'passkey_removal', action: 'keep', outcome: 'refused', code: 'token_invalid', effectiveAtMs: WAITING_AT }, 'Removal not stopped', 'removal-not-you');
    await expect(c.popup.locator('#passkey-change-what')).toHaveText('We couldn’t check it was you.');
    await closeAndGoOn(c, 9);
    await waiting(c, 10, offerOf(c, true));
    await c.popup.locator('#passkey-remove-asker').click();
    await c.popup.locator('#passkey-remove-confirm').click();
    await c.relay.take(followSlot(c.followKey, 11).id);
    await result(c, 12, { t: 'passkey_removal', action: 'unlink', outcome: 'refused', code: 'stale_epoch' }, 'The Google account wasn’t removed', 'removal-unlink-changed');
    await expect(c.popup.locator('#passkey-change-advice')).toHaveText('Close this window, then sign in to Passkey Demo again to see them as they are now.');
  });
});
