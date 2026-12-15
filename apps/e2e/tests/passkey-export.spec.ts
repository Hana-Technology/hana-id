// The export window's passkey step (docs/passkey-spec.md piece 6 "Key export"; D1041) in real Chromium, with the
// browser's own WebAuthn against a virtual authenticator (CDP WebAuthn: CTAP2, internal, discoverable passkeys, user
// verification). The window is the stack's real /export of PASSKEY_ENV (src/stack.ts: served at localhost with the auth
// host's real headers: its CSP and its Permissions-Policy). As in tests/passkey-window.spec.ts the rest is played
// here, because the whole stack with a passkey needs SDK 0.8.0 (piece 6-3): a page on the vault's origin opens the
// window and sends `hana:export-context` naming the passkey; GET /v1/app, the two NEAR providers and POST /v1/login
// are answered from this file. The login's body is judged as the contract judges it: the proof by the core verifier
// against the in-test chain (this session's nonce, the scope's passkey audience, the recorded key), and the session
// key's signature over the passkey CKD payload; only then does the test MPC answer for the passkey's own path.
//
// Chromium only (the CDP authenticator). With HANA_SHOTS_DIR set, every new screen is saved at the desktop size and
// the narrow size (`passkey-export-<screen>-<size>.png`).
import type { BrowserContext, CDPSession, Page, Route } from '@playwright/test';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type LoginBody, addressOfExport, chainAddress, ckdAppId, decryptCkd, extractPrk, identityKeyHex, newAppKey, sessionMessage, toHex, verifyEd25519 } from '@hana-id/core';
import { PASSKEY_ALG_ES256, type PasskeyKey, passkeyAud, passkeyCkdPayload, passkeyCred, passkeyKeyFromSpki, passkeyKeyId, passkeySessionNonce, verifyPasskeyProofFor } from '@hana-id/core/passkey';
import { mpcAnswer } from '../src/server/chain.ts';
import { API_URL, NEAR_RPC, NEAR_RPC_FALLBACK, PASSKEY_AUTH_ORIGIN, PASSKEY_ENV, VAULT_ORIGIN } from '../src/stack.ts';
import { expect, guardedClick, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['desktop', { width: 1280, height: 800 }],
  ['narrow', { width: 390, height: 760 }],
] as const;
const HARNESS = `${VAULT_ORIGIN}/__passkey-export-harness`;
const SCOPE = 'e2e';
const RP_ID = 'localhost';
const PK = 'pk_test_passkeyE2ePasskeyE2e';
const PARENT = 'http://localhost:4410';

test.skip(({ browserName }) => browserName !== 'chromium', 'The virtual authenticator is CDP’s: Chromium only');
test.use({ locale: 'en-GB', timezoneId: 'Asia/Kuala_Lumpur' });
// Never retried (D985): a key reveal behind a fresh proof, where a pass on a second try is a regression.
test.describe.configure({ retries: 0 });

// ---- a passkey as a device holds it, and as the chain records it ----

interface Passkey {
  /** CDP's credential (standard base64 fields). */
  credential: { credentialId: string; isResidentCredential: true; rpId: string; privateKey: string; userHandle: string; signCount: number };
  id: Uint8Array;
  /** The identity rule's key (the compressed point) and its `sub`. */
  key: Uint8Array;
  sub: string;
}

function newPasskey(): Passkey {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = Uint8Array.from(randomBytes(16));
  const { alg, key } = passkeyKeyFromSpki(Uint8Array.from(publicKey.export({ type: 'spki', format: 'der' })));
  return {
    credential: {
      credentialId: Buffer.from(id).toString('base64'),
      isResidentCredential: true,
      rpId: RP_ID,
      privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      userHandle: randomBytes(32).toString('base64'),
      signCount: 0,
    },
    id,
    key,
    sub: toHex(passkeyKeyId(alg, key)),
  };
}

const pathOf = (p: Passkey): string => `${SCOPE}#passkey#${p.sub}#0`;

/** The address the test MPC gives `path` (its answer decrypted as a wallet does). */
function addressFor(chain: 'stellar' | 'evm', path: string): string {
  const appKey = newAppKey();
  const s = decryptCkd(mpcAnswer(appKey.publicKey.AppPublicKeyPV.pk1, path), appKey.a, ckdAppId(PASSKEY_ENV.signer, path), PASSKEY_ENV.ckdNetworkKey);
  return chainAddress(extractPrk(s), chain, 0);
}

// ---- the API and the chain, as this window reaches them ----

class Backend {
  readonly records = new Map<string, PasskeyKey>();
  retirement: Record<string, unknown> | null = null;
  /** The second provider disagrees about the record. */
  secondLies = false;
  readonly logins: { body: LoginBody; verdict: string }[] = [];

  constructor(readonly wallet: Passkey) {
    this.record(wallet);
  }

  record(p: Passkey): void {
    this.records.set(`${toHex(passkeyCred(p.id))}|${p.sub}`, { alg: PASSKEY_ALG_ES256, key: p.key });
  }

  private view(method: string, args: Record<string, unknown>, second: boolean): unknown {
    switch (method) {
      case 'get_passkey_config':
        return { origins: [[RP_ID, PASSKEY_AUTH_ORIGIN]], pending_origins: [] };
      case 'scope_for_client':
        return args.provider === 'passkey' && args.aud === passkeyAud(SCOPE) ? SCOPE : null;
      case 'get_passkey': {
        const r = second && this.secondLies ? undefined : this.records.get(`${String(args.cred)}|${String(args.key_id)}`);
        return r ? { alg: r.alg, key: toHex(r.key) } : null;
      }
      case 'get_rsa_passkeys':
        return [];
      case 'get_identity': {
        const mine = args.provider === 'passkey' && args.sub === this.wallet.sub;
        return { key: identityKeyHex(SCOPE, String(args.provider), String(args.sub)), status: 'own', opened: mine, account_epoch: 0, ...(mine && this.retirement ? { retirement: this.retirement } : {}) };
      }
      default:
        throw new Error(`unexpected view ${method}`);
    }
  }

  private cors(extra = ''): Record<string, string> {
    return { 'access-control-allow-origin': PASSKEY_AUTH_ORIGIN, 'access-control-allow-headers': `content-type, accept${extra}`, 'access-control-allow-methods': 'GET, POST', vary: 'origin' };
  }

  async rpc(route: Route, second: boolean): Promise<void> {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: this.cors() });
    const call = JSON.parse(req.postData() as string) as { id: unknown; method: string; params: { method_name: string; args_base64: string } };
    const args = JSON.parse(Buffer.from(call.params.args_base64, 'base64').toString('utf8')) as Record<string, unknown>;
    const value = this.view(call.params.method_name, args, second);
    const result = { result: [...Buffer.from(JSON.stringify(value), 'utf8')], logs: [], block_height: 1, block_hash: '11111111111111111111111111111111' };
    return route.fulfill({ status: 200, headers: { ...this.cors(), 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: call.id, result }) });
  }

  async app(route: Route): Promise<void> {
    const headers = this.cors(', x-hana-key, x-hana-parent-origin');
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = { scopeId: SCOPE, signer: PASSKEY_ENV.signer, google: { clientId: 'e2e-shared.apps.googleusercontent.com', mode: 'shared' }, name: 'Passkey Demo', loginMethods: ['google', 'passkey'], serverTimeMs: Date.now(), requestId: 'e2e' };
    return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }

  /** POST /v1/login, judged as the contract judges a passkey session's opening. */
  async login(route: Route): Promise<void> {
    const headers = this.cors(', x-hana-key, x-hana-parent-origin');
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = JSON.parse(req.postData() as string) as LoginBody;
    const refuse = (verdict: string) => {
      this.logins.push({ body, verdict });
      return route.fulfill({ status: 401, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'invalid_token', message: verdict }, requestId: 'e2e' }) });
    };
    const sessionPublicKey = Uint8Array.from(body.sessionPublicKey);
    const nonce = passkeySessionNonce({ signer: PASSKEY_ENV.signer, scopeId: SCOPE, sessionPublicKey, expiresAtMs: body.expiresAtMs, keyIndex: body.keyIndex, maxUses: body.maxUses, salt: Uint8Array.from(body.salt) });
    const verified = await verifyPasskeyProofFor(
      body.jwt,
      { nowMs: Date.now(), origins: [{ rpId: RP_ID, origin: PASSKEY_AUTH_ORIGIN }], record: (cred, keyId) => this.records.get(`${toHex(cred)}|${toHex(keyId)}`) ?? null },
      { aud: passkeyAud(SCOPE), nonce },
    );
    if (!verified.ok) return refuse(verified.code);
    if (body.maxUses !== 1 || body.keyIndex !== 0) return refuse('not_an_export_session');
    if (!(await verifyEd25519(sessionPublicKey, Uint8Array.from(body.signature), sessionMessage(1, passkeyCkdPayload(body.jwt, body.pk1, body.pk2))))) return refuse('session_signature');
    this.logins.push({ body, verdict: `ok:${verified.proof.sub}:${verified.proof.form}` });
    const path = `${SCOPE}#passkey#${verified.proof.sub}#0`;
    const answer = { result: mpcAnswer(body.pk1, path), session: { scope_id: SCOPE, expires_at_ms: body.expiresAtMs, max_uses: 1, used: 1 }, nearTx: 'e2e', requestId: 'e2e' };
    return route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(answer) });
  }
}

interface Export {
  win: Page;
  backend: Backend;
  cdp: CDPSession;
  authenticatorId: string;
}

/**
 * A vault page on the vault's origin: opens /export (a top-level window, as the launcher does) and answers its hello
 * with the context of `backend.wallet`'s wallet. The window's own target gets the authenticator, holding `held`.
 */
async function openExport(context: BrowserContext, page: Page, backend: Backend, o: { held?: Passkey[]; chain?: 'stellar' | 'evm'; noAuthenticator?: boolean } = {}): Promise<Export> {
  await context.route(`${API_URL}/v1/app`, (r) => backend.app(r));
  await context.route(`${API_URL}/v1/login`, (r) => backend.login(r));
  await context.route(`${NEAR_RPC}/**`, (r) => backend.rpc(r, false));
  await context.route(`${NEAR_RPC_FALLBACK}/**`, (r) => backend.rpc(r, true));
  await context.route(HARNESS, (r) => r.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><title>vault</title><body>vault</body>' }));
  await page.goto(HARNESS);
  const chain = o.chain ?? 'stellar';
  const message = {
    v: 1,
    t: 'hana:export-context',
    pk: PK,
    appName: 'Passkey Demo',
    parentOrigin: PARENT,
    scopeId: SCOPE,
    signer: PASSKEY_ENV.signer,
    keyIndex: 0,
    chain,
    address: addressFor(chain, pathOf(backend.wallet)),
    sessionExpiresAtMs: Date.now() + 3_600_000,
    passkeySub: backend.wallet.sub,
  };
  const opened = page.waitForEvent('popup');
  await page.evaluate(
    ({ authOrigin, message }) => {
      const w = window.open(`${authOrigin}/export`, `hana-export-${Math.random().toString(16).slice(2)}`, '');
      const sent: string[] = [];
      (window as unknown as { sent: string[] }).sent = sent;
      window.addEventListener('message', (e) => {
        if (e.origin !== authOrigin || e.source !== w) return;
        sent.push(JSON.stringify(e.data));
        if ((e.data as { t?: string }).t === 'hana:export-hello') w?.postMessage(message, authOrigin);
      });
    },
    { authOrigin: PASSKEY_AUTH_ORIGIN, message },
  );
  const win = await opened;
  await win.waitForLoadState();
  if (o.noAuthenticator) return { win, backend, cdp: null as never, authenticatorId: '' };
  const cdp = await win.context().newCDPSession(win);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  for (const p of o.held ?? [backend.wallet]) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: p.credential });
  return { win, backend, cdp, authenticatorId };
}

async function shot(x: Export, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const before = x.win.viewportSize();
  for (const [size, viewport] of SIZES) {
    await x.win.setViewportSize(viewport);
    await x.win.screenshot({ path: join(SHOTS, `passkey-export-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
  }
  if (before) await x.win.setViewportSize(before);
}

const heading = (x: Export) => x.win.locator('h1').first();
const START = 'Sign in again to continue';

test.describe('the export window’s passkey step (D1041)', () => {
  test('a passkey wallet’s key: one prompt in the window, a proof the contract’s rules accept, the wallet’s own key shown', async ({ context, page }) => {
    const backend = new Backend(newPasskey());
    const x = await openExport(context, page, backend);
    // The auth host's headers allow WebAuthn on /export, and the first screen says the passkey's line.
    await expect(heading(x)).toHaveText('Export your Stellar key');
    await expect(x.win.locator('#export-passkey-intro')).toHaveText('Confirm with your passkey first.');
    await expect(x.win.getByText('Google')).toHaveCount(0);
    await shot(x, 'ready');
    const popups: Page[] = [];
    x.win.on('popup', (p) => popups.push(p));
    await x.win.getByRole('button', { name: START }).click();
    await expect(heading(x)).toHaveText('Signed in');
    // One login, made by this window: an ordinary proof of the wallet's passkey over this session's own nonce.
    expect(backend.logins.map((l) => l.verdict)).toEqual([`ok:${backend.wallet.sub}:ordinary`]);
    expect(backend.logins[0]!.body).toMatchObject({ maxUses: 1, keyIndex: 0, exportChain: 'stellar' });
    // No child sign-in window: the device's sheet was this window's own.
    expect(popups).toEqual([]);
    // The device was asked once, with user verification.
    const [used] = (await x.cdp.send('WebAuthn.getCredentials', { authenticatorId: x.authenticatorId })).credentials;
    expect(used?.signCount).toBe(1);

    await x.win.getByRole('textbox').fill('EXPORT');
    await guardedClick(x.win, 'Continue');
    await x.win.locator('.reveal-ack input').check();
    await guardedClick(x.win, 'Show key');
    const secret = x.win.locator('code.secret');
    await expect(secret).toHaveText(/^S[A-Z2-7]{55}$/u);
    expect(addressOfExport('stellar', (await secret.textContent()) ?? '')).toBe(addressFor('stellar', pathOf(backend.wallet)));
    // The vault's page got the hello and nothing else: no key, no proof, nothing of the passkey.
    expect(await page.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual(['{"v":1,"t":"hana:export-hello"}']);
  });

  test('the sheet’s line (W2); a closed sheet sends nothing and comes back to the start', async ({ context, page }) => {
    const backend = new Backend(newPasskey());
    const x = await openExport(context, page, backend);
    await expect(heading(x)).toHaveText('Export your Stellar key');
    // The sheet waits (no presence), so the prompt line shows.
    await x.cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: x.authenticatorId, enabled: false });
    await x.win.evaluate(() => {
      // The sheet closes after a moment in the test (the person closed it).
      const get = navigator.credentials.get.bind(navigator.credentials);
      navigator.credentials.get = (o?: CredentialRequestOptions) => {
        navigator.credentials.get = get;
        return get({ ...o, publicKey: { ...(o?.publicKey as PublicKeyCredentialRequestOptions), timeout: 4000 } });
      };
    });
    await x.win.getByRole('button', { name: START }).click();
    await expect(heading(x)).toHaveText('Signing in');
    await expect(x.win.locator('#export-passkey-prompt')).toHaveText('Use your passkey.');
    await shot(x, 'prompt');
    await expect(heading(x)).toHaveText('Export your Stellar key', { timeout: 20_000 });
    expect(backend.logins).toEqual([]);
    // The next try, with the device answering, goes through.
    await x.cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: x.authenticatorId, enabled: true });
    await x.win.getByRole('button', { name: START }).click();
    await expect(heading(x)).toHaveText('Signed in');
    expect(backend.logins.map((l) => l.verdict)).toEqual([`ok:${backend.wallet.sub}:ordinary`]);
  });

  test('a removal waiting is said first (D1017), then Continue exports; a removal in force sends nothing', async ({ context, page }) => {
    const waiting = new Backend(newPasskey());
    // Two days from now (the page compares it with its clock: a fixed date would be past, so "removed", once it came).
    const at = Date.now() + 2 * 86_400_000;
    const atText = new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    waiting.retirement = { requested_by: 'ab'.repeat(32), requested_at_ms: at - 7 * 86_400_000, effective_at_ms: at, in_force: false, in_force_at_ms: null, recorded: false };
    const x = await openExport(context, page, waiting, { chain: 'evm' });
    await x.win.getByRole('button', { name: START }).click();
    await expect(x.win.locator('#export-passkey-removal-waiting')).toHaveText(`Another sign-in asked to remove the passkey. It stops working on ${atText}.`);
    await expect(heading(x)).toHaveText('Signing in');
    expect(waiting.logins).toEqual([]);
    await shot(x, 'removal-waiting');
    await x.win.locator('#export-passkey-continue').click();
    await expect(heading(x)).toHaveText('Signed in');
    expect(waiting.logins.map((l) => l.verdict)).toEqual([`ok:${waiting.wallet.sub}:ordinary`]);
    expect(waiting.logins[0]!.body.exportChain).toBe('evm');
    await x.win.close();

    const removed = new Backend(newPasskey());
    const gone = Date.UTC(2026, 11, 10, 9);
    removed.retirement = { requested_by: 'ab'.repeat(32), requested_at_ms: gone - 7 * 86_400_000, effective_at_ms: gone, in_force: true, in_force_at_ms: gone, recorded: true };
    const y = await openExport(context, page, removed);
    await y.win.getByRole('button', { name: START }).click();
    await expect(heading(y)).toHaveText('Passkey removed on 10 December');
    await expect(y.win.locator('#export-passkey-removed')).toHaveText('Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.');
    await shot(y, 'removed-recorded');
    expect(removed.logins).toEqual([]);
    await y.win.close();

    const justNow = new Backend(newPasskey());
    justNow.retirement = { requested_by: 'ab'.repeat(32), requested_at_ms: gone - 7 * 86_400_000, effective_at_ms: gone, in_force: true, in_force_at_ms: gone, recorded: false };
    const z = await openExport(context, page, justNow);
    await z.win.getByRole('button', { name: START }).click();
    await expect(heading(z)).toHaveText('This passkey no longer works here');
    await shot(z, 'removed');
    expect(justNow.logins).toEqual([]);
  });

  test('nothing is sent on a doubt: another passkey than the wallet’s, one with no record, providers that disagree', async ({ context, page }) => {
    // Another passkey, recorded on the chain (another wallet's): its proof would pass the contract, and is not sent.
    const other = newPasskey();
    const wrong = new Backend(newPasskey());
    wrong.record(other);
    const x = await openExport(context, page, wrong, { held: [other] });
    await x.win.getByRole('button', { name: START }).click();
    await expect(heading(x)).toHaveText('Export stopped');
    await expect(x.win.getByText('Wrong passkey.', { exact: true })).toBeVisible();
    await expect(x.win.getByText('passkey_mismatch')).toBeVisible();
    await shot(x, 'other-passkey');
    expect(wrong.logins).toEqual([]);
    await x.win.close();

    // A passkey the chain has no record of (W20).
    const unknown = new Backend(newPasskey());
    const y = await openExport(context, page, unknown, { held: [newPasskey()] });
    await y.win.getByRole('button', { name: START }).click();
    await expect(heading(y)).toHaveText('Export stopped');
    await expect(y.win.getByText('This passkey isn’t ready yet.')).toBeVisible();
    await shot(y, 'not-ready');
    expect(unknown.logins).toEqual([]);
    await y.win.close();

    // The second provider says there is no record (W22).
    const split = new Backend(newPasskey());
    split.secondLies = true;
    const z = await openExport(context, page, split);
    await z.win.getByRole('button', { name: START }).click();
    await expect(heading(z)).toHaveText('Export stopped');
    await expect(z.win.getByText('Journear couldn’t check your passkey. Try again.')).toBeVisible();
    await expect(z.win.getByText('providers_disagree')).toBeVisible();
    await shot(z, 'unchecked');
    expect(split.logins).toEqual([]);
  });

  test('a set-up fault (SecurityError) and a browser without WebAuthn (W23) stop the export before anything is asked or sent', async ({ context, page }) => {
    const backend = new Backend(newPasskey());
    const x = await openExport(context, page, backend);
    await expect(heading(x)).toHaveText('Export your Stellar key');
    await x.win.evaluate(() => {
      navigator.credentials.get = async () => {
        throw new DOMException('', 'SecurityError');
      };
    });
    await x.win.getByRole('button', { name: START }).click();
    await expect(heading(x)).toHaveText('Export stopped');
    await expect(x.win.getByText('The export could not start.')).toBeVisible();
    await expect(x.win.getByText('webauthn_security')).toBeVisible();
    await shot(x, 'security');
    await x.win.close();

    // A browser with no PublicKeyCredential (many in-app browsers).
    await context.addInitScript(() => {
      if (location.origin.startsWith('http://localhost')) delete (window as unknown as { PublicKeyCredential?: unknown }).PublicKeyCredential;
    });
    const y = await openExport(context, page, backend, { noAuthenticator: true });
    await expect(heading(y)).toHaveText('Export stopped');
    await expect(y.win.getByText('Passkeys don’t work in this browser.')).toBeVisible();
    await expect(y.win.getByRole('button')).toHaveCount(0);
    await shot(y, 'no-webauthn');
    expect(backend.logins).toEqual([]);
  });
});
