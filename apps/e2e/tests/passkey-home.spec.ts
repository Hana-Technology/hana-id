// Piece 6-6 (docs/passkey-spec.md "Piece 6", 6-6; D1028, D1032, D1039): Passport Home signed in with a passkey, in real
// Chromium with the browser's own WebAuthn against a virtual authenticator (CDP WebAuthn). The page is the stack's
// real /home of PASSKEY_ENV (src/stack.ts: its auth host at `localhost`, with the auth host's real headers: its CSP and
// its Permissions-Policy, which lets /home ask for a passkey). The API's Home routes and the NEAR RPC are played here
// (both providers, as one chain): the API by routes answering the passkey origin, the chain by the views the page
// reads (the passkey settings and record, the passkey's identities, the wallet's account), and the MPC by the test
// network key, so an opened wallet's addresses are the passkey path's own.
//
// Chromium only (the CDP authenticator). With HANA_SHOTS_DIR set, every new screen is saved at the desktop size and
// the narrow size (`passkey-home-<screen>-<size>.png`).
import type { BrowserContext, CDPSession, Page, Route } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ckdAppId, decodeHomeIdentity, deriveWalletAddresses, extractPrk, identityKeyHex, newAppKey, toHex } from '@hana-id/core';
import { PASSKEY_ALG_ES256, PASSKEY_HOME_AUD, decodePasskeyProof, passkeyCred, passkeyKeyId } from '@hana-id/core/passkey';
import { mpcNetwork, simulateMpc } from '../../../packages/core/test/helpers.ts';
import { API_URL, NEAR_RPC, NEAR_RPC_FALLBACK, PASSKEY_AUTH_ORIGIN, PASSKEY_ENV, TEST_MPC_MSK } from '../src/stack.ts';
import { expect, test } from './fixtures.ts';

const SHOTS = process.env.HANA_SHOTS_DIR;
const SIZES = [
  ['desktop', { width: 1280, height: 800 }],
  ['narrow', { width: 390, height: 760 }],
] as const;
const RP_ID = 'localhost';
const NET = mpcNetwork(TEST_MPC_MSK);
const DAY = 86_400_000;
const MINE = 'pkhomemine';
const OTHER = 'pkhomeother';
const EMAIL_MEMBER = identityKeyHex(MINE, 'email', 'e1.member');

test.skip(({ browserName }) => browserName !== 'chromium', 'The virtual authenticator is CDP’s: Chromium only');
test.use({ locale: 'en-GB', timezoneId: 'Asia/Kuala_Lumpur' });

/** A passkey made outside the page: its CDP credential and what the chain records for it. */
function makePasskey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const key = Uint8Array.from([(y[31]! & 1) === 1 ? 3 : 2, ...x]);
  const id = crypto.getRandomValues(new Uint8Array(16));
  const sub = toHex(passkeyKeyId(PASSKEY_ALG_ES256, key));
  return {
    sub,
    cred: toHex(passkeyCred(id)),
    key: toHex(key),
    credential: {
      credentialId: Buffer.from(id).toString('base64'),
      isResidentCredential: true,
      rpId: RP_ID,
      privateKey: (privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'),
      userHandle: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64'),
      signCount: 0,
    },
  };
}
type Passkey = ReturnType<typeof makePasskey>;

/** What the chain holds for the test: the passkey's wallets, and the account of the one it made. */
interface ChainState {
  wallets: string[];
  removal: 'none' | 'waiting' | 'in_force';
  /** When the removal waits until, or took force. */
  atMs: number;
}

const CORS = { 'access-control-allow-origin': PASSKEY_AUTH_ORIGIN, 'access-control-allow-headers': 'content-type, x-hana-home', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'Origin' };
const RPC_CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, OPTIONS' };

interface Stage {
  page: Page;
  cdp: CDPSession;
  authenticatorId: string;
  passkey: Passkey;
  chain: ChainState;
  /** Every Home API request: path and its JSON body (POSTs). */
  api: { path: string; header: string | null; body: Record<string, unknown> | null }[];
  /** How the API answers the passkey's derive and its Keep (a status and body), when set. */
  answers: { login?: () => { status: number; body: unknown }; keep?: () => { status: number; body: unknown } };
}

const json = (route: Route, status: number, body: unknown, headers: Record<string, string>) => route.fulfill({ status, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function stage(context: BrowserContext, page: Page, chain: Partial<ChainState> = {}): Promise<Stage> {
  const s = { page, passkey: makePasskey(), chain: { wallets: [MINE], removal: 'none', atMs: Date.now() + 5 * DAY, ...chain }, api: [], answers: {} } as unknown as Stage;
  await context.route(`${API_URL}/v1/home/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url());
    const raw = req.postDataBuffer();
    const body = raw && raw.length > 0 ? (JSON.parse(raw.toString()) as Record<string, unknown>) : null;
    s.api.push({ path: url.pathname, header: req.headers()['x-hana-home'] ?? null, body });
    const ok = (b: unknown) => json(route, 200, { ...(b as object), requestId: 'req_e2e' }, CORS);
    switch (url.pathname) {
      case '/v1/home/config':
        return ok({ serverTimeMs: Date.now(), signer: PASSKEY_ENV.signer, sharedGoogleClientId: 'e2e-shared.apps.googleusercontent.com', exitGoogleClientId: null, emailSignIn: false, passkeySignIn: true });
      case '/v1/home/apps': {
        const listing = (scopeId: string, name: string) => ({ scopeId, mine: false, coverage: 'exit', googleClientId: null, supportId: 'HANA-PK66-E2E0', apps: [{ appId: `app_${scopeId}`, name, status: 'active', environment: 'test', origins: ['http://localhost:4410'], logoUrl: null }] });
        return ok({ scopes: [listing(MINE, 'Passkey Wallet App'), listing(OTHER, 'Another App')], nextCursor: null });
      }
      case '/v1/home/devices':
        return ok({ scopes: [], nextCursor: null });
      case '/v1/home/login': {
        if (s.answers.login) {
          const a = s.answers.login();
          return json(route, a.status, a.body, CORS);
        }
        const { response } = simulateMpc(body!.pk1 as string, ckdAppId(PASSKEY_ENV.signer, `${MINE}#passkey#${s.passkey.sub}#0`), NET);
        return ok({ result: response, session: { scope_id: MINE, expires_at_ms: body!.expiresAtMs, max_uses: 1, used: 1 }, nearTx: 'tx_e2e' });
      }
      case '/v1/home/link/retire/cancel': {
        const a = s.answers.keep?.() ?? { status: 200, body: { result: null, nearTx: 'tx_keep', sharesRevoked: true } };
        // The chain as the contract leaves it: a stop ends the removal (the page believes nothing it doesn't show).
        if (a.status === 200) s.chain.removal = 'none';
        return json(route, a.status, a.body, CORS);
      }
      default:
        return json(route, 404, { error: 'not here', code: 'not_found', requestId: 'req_e2e' }, CORS);
    }
  });
  // One moment for both providers: a view that differs between them is a dispute, never shown.
  const memberSince = Date.now() - 30 * DAY;
  const view = (method: string, a: Record<string, unknown>): unknown => {
    const c = s.chain;
    const removal =
      c.removal === 'none'
        ? null
        : { requested_by: EMAIL_MEMBER, requested_at_ms: c.atMs - 7 * DAY, effective_at_ms: c.atMs, in_force: c.removal === 'in_force', in_force_at_ms: c.removal === 'in_force' ? c.atMs : null, recorded: c.removal === 'in_force' };
    switch (method) {
      case 'get_passkey_config':
        return { origins: [[RP_ID, PASSKEY_AUTH_ORIGIN]], pending_origins: [] };
      case 'get_passkey':
        return a.cred === s.passkey.cred && a.key_id === s.passkey.sub ? { alg: PASSKEY_ALG_ES256, key: s.passkey.key } : null;
      case 'get_identity': {
        const scope = String(a.scope_id);
        const has = a.provider === 'passkey' && a.sub === s.passkey.sub && c.wallets.includes(scope);
        return { key: identityKeyHex(scope, String(a.provider), String(a.sub)), status: 'own', opened: has, root: null, effective_at_ms: null, account_epoch: has ? 4 : 0, ...(has && scope === MINE && removal ? { retirement: removal } : {}) };
      }
      case 'get_account':
        if (String(a.scope_id) !== MINE || !c.wallets.includes(MINE)) return null;
        return {
          root: { provider: 'passkey', sub: s.passkey.sub },
          members: [{ key: EMAIL_MEMBER, provider: 'email', effective_at_ms: memberSince, active: true, auto: false }],
          epoch: 4,
          unlinked: [],
          ...(removal ? { retirement: removal } : {}),
        };
      // The exit client `("passkey", "hana-home")` in force: a passkey wallet opens through it (D1032).
      case 'get_config':
        return { shared_clients: [['google', 'e2e-shared.apps.googleusercontent.com']], exit_clients: [['passkey', PASSKEY_HOME_AUD]] };
      case 'get_scope':
        return { id: a.scope_id, allow_shared: true, clients: [] };
      default:
        return null;
    }
  };
  for (const rpc of [NEAR_RPC, NEAR_RPC_FALLBACK]) {
    await context.route(`${rpc}/**`, async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: RPC_CORS });
      const call = JSON.parse(req.postData() ?? '{}') as { id: unknown; params: { method_name: string; args_base64: string } };
      const args = JSON.parse(Buffer.from(call.params.args_base64, 'base64').toString()) as Record<string, unknown>;
      const v = view(call.params.method_name, args);
      return json(route, 200, { jsonrpc: '2.0', id: call.id, result: { result: [...Buffer.from(JSON.stringify(v))], logs: [], block_height: 1, block_hash: '11111111111111111111111111111111' } }, RPC_CORS);
    });
  }
  await page.goto(`${PASSKEY_AUTH_ORIGIN}/home`);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: s.passkey.credential });
  s.cdp = cdp;
  s.authenticatorId = authenticatorId;
  return s;
}

async function shot(page: Page, name: string): Promise<void> {
  for (const [size, viewport] of SIZES) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${size}: no sideways scroll`).toBe(true);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `passkey-home-${name}-${size}.png`), fullPage: true, animations: 'disabled' });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

/** Holds the next sheet open (the device's answer waits) until `release`. */
async function holdSheet(s: Stage): Promise<() => Promise<void>> {
  await s.page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (o?: CredentialRequestOptions) =>
      new Promise((resolve, reject) => {
        navigator.credentials.get = get;
        (window as unknown as { releaseSheet: () => void }).releaseSheet = () => get(o).then(resolve, reject);
      });
  });
  return async () => {
    await s.page.evaluate(() => (window as unknown as { releaseSheet: () => void }).releaseSheet());
  };
}

async function signIn(s: Stage): Promise<void> {
  await s.page.locator('#home-sign-in-passkey').click();
  await expect(s.page.locator('#home-mine-list, #home-empty').first()).toBeVisible({ timeout: 15_000 });
}

const row = (page: Page, scope: string) => page.locator(`.home-row[data-scope="${scope}"]`);

test.describe('Passport Home with a passkey (piece 6-6)', () => {
  test('signed out: the button and W33; the prompt (W2); signed in: the wallet from the chain, no name; open it with one prompt', async ({ context, page }) => {
    test.setTimeout(120_000);
    const s = await stage(context, page);
    // D1083: W1's new words, and no create on Home.
    await expect(page.locator('#home-sign-in-passkey')).toHaveText('Sign in with a passkey');
    await expect(page.getByRole('button', { name: 'Create a passkey' })).toHaveCount(0);
    await expect(page.locator('#home-passkey-lost')).toHaveText('Lost this passkey? Sign in with your backup.');
    await expect(page.locator('#home-signed-out-how')).toHaveText('Sign in the way you do in those apps. You stay signed in for a short time, and not after you close or reload this page.');
    await shot(page, 'signed-out');

    // The sheet held open: "Signing in", "Use your passkey."
    const release = await holdSheet(s);
    await page.locator('#home-sign-in-passkey').click();
    await expect(page.locator('#home-passkey-prompt')).toHaveText('Use your passkey.');
    await expect(page.locator('h1').first()).toHaveText('Signing in');
    await shot(page, 'signing-in');
    await release();
    await expect(row(page, MINE).first()).toBeVisible();
    await expect(page.locator(`#home-mine-list .home-row[data-scope="${MINE}"]`)).toHaveCount(1);
    await expect(page.locator(`#home-others-list .home-row[data-scope="${OTHER}"]`)).toHaveCount(1);
    // Every Home request carries the passkey's proof for `hana-home`.
    const apps = s.api.find((c) => c.path === '/v1/home/apps')!;
    const proof = decodePasskeyProof(decodeHomeIdentity(apps.header as string)!.jwt);
    expect(proof.ok && proof.proof.aud).toBe('hana-home');
    // No name on Home for a passkey (D1032).
    await expect(page.locator('#home-open-profile')).toHaveCount(0);
    // The Tech Lead's lines (2026-12-11, D1039).
    await expect(page.locator('#home-who')).toHaveText('Signed in with a passkey');
    await shot(page, 'wallets');

    // The wallet's page: addresses hidden until opened; "What this app gets" isn't there.
    await row(page, MINE).first().click();
    await expect(page.locator('#home-app-gets')).toHaveCount(0);
    await shot(page, 'wallet');
    await page.locator('#home-show-addresses').click();
    const release2 = await holdSheet(s);
    await page.locator('#home-export-start').click();
    await expect(page.locator('#home-export-passkey')).toHaveText('Use your passkey.');
    await shot(page, 'open-prompt');
    await release2();
    // The addresses are the passkey path's own (the test MPC's key for `{scope}#passkey#{sub}#0`).
    const want = deriveWalletAddresses(extractPrk(simulateMpc(newAppKey().publicKey.AppPublicKeyPV.pk1, ckdAppId(PASSKEY_ENV.signer, `${MINE}#passkey#${s.passkey.sub}#0`), NET).expected), 0);
    await expect(page.locator('#home-address-evm')).toHaveText(want.evm, { timeout: 20_000 });
    await expect(page.locator('#home-address-stellar')).toHaveText(want.stellar);
    const login = s.api.find((c) => c.path === '/v1/home/login')!.body!;
    const derive = decodePasskeyProof(login.jwt as string);
    expect(derive.ok && derive.proof.aud).toBe('hana-home');
    await shot(page, 'opened');

    // Moving the wallet out: the Tech Lead's line before it.
    await page.getByRole('tab', { name: 'Move wallet', exact: true }).click();
    await page.locator('#home-export-open').click();
    await expect(page.locator('#home-export-passkey-intro')).toHaveText('Confirm with your passkey first.');
    await shot(page, 'move-intro');
  });

  test('no wallets yet (W32); a closed sheet (W3)', async ({ context, page }) => {
    test.setTimeout(120_000);
    const s = await stage(context, page, { wallets: [] });
    // The person closes the sheet: W3, nothing but the config fetched.
    await page.evaluate(() => {
      const get = navigator.credentials.get.bind(navigator.credentials);
      navigator.credentials.get = async () => {
        navigator.credentials.get = get;
        throw new DOMException('', 'NotAllowedError');
      };
    });
    await page.locator('#home-sign-in-passkey').click();
    await expect(page.locator('#home-sign-in-problem')).toContainText('No passkey here?');
    expect(s.api.map((c) => c.path)).toEqual(['/v1/home/config']);
    await shot(page, 'cancelled');
    await signIn(s);
    await expect(page.locator('#home-empty')).toContainText('This passkey has no wallets yet.');
    await shot(page, 'no-wallets');
  });

  test('D1059: the added sign-in’s row sends the passkey to the sign-in window to remove it, as for a Google or email wallet', async ({ context, page }) => {
    const s = await stage(context, page);
    await signIn(s);
    await row(page, MINE).first().click();
    await page.getByRole('tab', { name: 'Security', exact: true }).click();
    await page.locator('#home-sign-ins-show').click();
    const other = page.locator('#home-sign-ins-list > li:not([data-you="true"])');
    await expect(other).toContainText('Sign in to this app the way you signed in here, and choose “Remove it”.');
    await expect(page.locator('#home-sign-ins-sign-out-first')).toHaveText('If you’re already signed in to this app, sign out of it first.');
    await shot(page, 'sign-ins-remove-pointer');
    // The narrowest window too (320 px): no sideways scroll.
    await page.setViewportSize({ width: 320, height: 760 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'passkey-home-sign-ins-remove-pointer-320.png'), fullPage: true, animations: 'disabled' });
  });

  test('a removal waiting: “Keep this passkey” on its own row, one prompt, “Removal stopped”; a removal in force: the removed line', async ({ context, page }) => {
    test.setTimeout(120_000);
    const s = await stage(context, page, { removal: 'waiting' });
    await signIn(s);
    await row(page, MINE).first().click();
    await page.getByRole('tab', { name: 'Security', exact: true }).click();
    await page.locator('#home-sign-ins-show').click();
    const own = page.locator('#home-sign-ins-list > li[data-you="true"]');
    await expect(own).toContainText('This passkey stops working on');
    await expect(own.locator('#home-passkey-keep-0')).toHaveText('Keep this passkey');
    await shot(page, 'keep');

    // Kept: one prompt, one request, "Removal stopped" once the chain shows no removal.
    await own.locator('#home-passkey-keep-0').click();
    await expect(page.locator('#home-passkey-keep')).toContainText('Removal stopped');
    await expect(page.locator('#home-passkey-keep')).toContainText('The passkey still works.');
    const sent = s.api.filter((c) => c.path === '/v1/home/link/retire/cancel').at(-1)!.body!;
    expect(Object.keys(sent)).toEqual(['jwt', 'epoch', 'salt', 'scopeId']);
    expect(sent.scopeId).toBe(MINE);
    expect(sent.epoch).toBe(4);
    const keepProof = decodePasskeyProof(sent.jwt as string);
    expect(keepProof.ok && keepProof.proof.aud).toBe(`passkey:${MINE}`);
    await shot(page, 'keep-done');

    // A new removal asked meanwhile; Close reads the ways to sign in again.
    s.chain.removal = 'waiting';
    await page.waitForTimeout(500);
    await page.locator('#home-passkey-keep-close').click();
    await expect(page.locator('#home-passkey-keep-0')).toBeVisible();

    // The API says it is too late, and the chain shows the removal in force: L, with the chain's date.
    s.answers.keep = () => {
      s.chain.removal = 'in_force';
      s.chain.atMs = Date.now() - DAY;
      return { status: 409, body: { error: 'x', code: 'sign_in_removed', requestId: 'req_e2e' } };
    };
    await page.locator('#home-passkey-keep-0').click();
    await expect(page.locator('#home-passkey-keep')).toContainText('Too late. Passkey removed on');
    await shot(page, 'keep-too-late');

    // In force: the removed line and the warning.
    await page.locator('#home-passkey-keep-close').click();
    await expect(page.locator('#home-sign-ins-passkey-removed')).toContainText('Passkey removed on');
    await expect(page.locator('#home-sign-ins-passkey-removed-money')).toHaveText('Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.');
    await shot(page, 'removed');
  });
});
