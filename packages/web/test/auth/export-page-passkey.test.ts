// @vitest-environment happy-dom
// /export for a wallet a passkey opened (docs/passkey-spec.md piece 6 "Key export", 6.2, 6.7; D1041). The vault's
// context names the passkey (`passkeySub`); the window then asks for a fresh proof itself, in the click: a challenge it
// built from its own one-use export session, user verification required, checked by the vault's own check on both NEAR
// providers before anything is sent (the record, the identity, a removal waiting or in force), and used only when it
// is the proof of the very passkey the vault named. From there the key is handled exactly as for Google and email.
// Every line on these screens is a chosen one (D1027's W2, W11, W20, W22, W23; D1017; the Tech Lead's line for Home's move, 2026-12-11, "Confirm with your
// passkey first."), or this window's existing one.
import { ApiError, type AppConfig, type LoginBody, addressOfExport, chainAddress, ckdAppId, extractPrk, identityKeyHex, newAppKey, sessionMessage, toHex, verifyEd25519 } from '@hana-id/core';
import { PASSKEY_ALG_ES256, decodePasskeyProof, ordinaryChallenge, passkeyAud, passkeyCkdPayload, passkeyCred, passkeyKeyId, passkeySessionNonce } from '@hana-id/core/passkey';
import { p256 } from '@noble/curves/nist';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthApi } from '../../src/auth/api.ts';
import { EXPORT_CHECK_MS, EXPORT_CONFIRMATION, EXPORT_END_TEXT, EXPORT_KEY_LIFETIME_MS, EXPORT_PASSKEY_TEXT, EXPORT_SESSION_TTL_MS, startExportPage } from '../../src/auth/export-page.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { simulateMpc } from '../../../core/test/helpers.ts';
import { CLIENT_ID, ENV, EVIL, FakeWindow, NET, PARTNER, PK, type RemoteWindow, asWindow, pageText, remoteWindow, resetDom } from './helpers.ts';
import { SoftAuthenticator, type SoftPasskey } from './passkey-helpers.ts';

const SCOPE = 's1';
const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, passkey: { rpId: RP_ID } });
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function softPasskey(): SoftPasskey {
  const priv = p256.utils.randomPrivateKey();
  return { id: crypto.getRandomValues(new Uint8Array(16)), priv, key: p256.getPublicKey(priv, true) };
}
const subOf = (p: SoftPasskey): string => toHex(passkeyKeyId(PASSKEY_ALG_ES256, p.key));
const pathOf = (p: SoftPasskey): string => `${SCOPE}#passkey#${subOf(p)}#0`;

/** The address the fixed MPC network gives `path`. */
function addressFor(chain: 'stellar' | 'evm' | 'near', path: string): string {
  const { expected } = simulateMpc(newAppKey().publicKey.AppPublicKeyPV.pk1, ckdAppId(ENV.signer, path), NET);
  return chainAddress(extractPrk(Uint8Array.from(expected)), chain, 0);
}

const appConfig = (): AppConfig => ({ scopeId: SCOPE, signer: ENV.signer, google: { clientId: CLIENT_ID, mode: 'shared' }, name: 'Partner App', loginMethods: ['google', 'passkey'], serverTimeMs: NOW, requestId: 'r' });

type View = (method: string, args: Record<string, unknown>) => unknown;

interface Options {
  env?: HanaEnv;
  chain?: 'stellar' | 'evm' | 'near';
  /** The wallet's passkey (the vault's `passkeySub`, the chain's record, the address). */
  wallet?: SoftPasskey;
  /** The passkeys the device holds (default: the wallet's). */
  held?: SoftPasskey[];
  /** The passkeys with a record on the chain (default: the wallet's). */
  recorded?: SoftPasskey[];
  /** `retirement` of the wallet passkey's identity (or of `retired`'s). */
  retirement?: Record<string, unknown>;
  /** The passkey whose identity has the `retirement` (default: the wallet's). */
  retired?: SoftPasskey;
  /** The second provider's answers, where they differ from the first's; null: no second provider. */
  second?: View | null;
  /** No WebAuthn in this browser. */
  noWebAuthn?: boolean;
  /** The page the device's statement names (default the auth origin). */
  deviceOrigin?: string;
  address?: string;
  /** No `passkeySub` in the context (a Google wallet). */
  googleWallet?: boolean;
  login?: (body: LoginBody) => Promise<unknown>;
  gesture?: boolean;
}

interface Run {
  win: FakeWindow;
  vault: RemoteWindow;
  device: SoftAuthenticator;
  wallet: SoftPasskey;
  api: AuthApi & Record<'getApp' | 'readRelay' | 'writeRelay' | 'login', ReturnType<typeof vi.fn>>;
  page: ReturnType<typeof startExportPage>;
  loginBodies: LoginBody[];
  viewCalls: { provider: 'primary' | 'second'; method: string }[];
  /** Moves the window's clock. */
  advance(ms: number): void;
}

let guardTime = 0;
let current: FakeWindow | null = null;
let pointerX = 0;
const button = (label: RegExp) => [...document.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '')) ?? null;
/** A user's click: the pointer moves (arming the guard), then presses and clicks. */
const click = (b: Element | null) => {
  if (!b) throw new Error('no such button');
  pointerX += 7;
  current?.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1, clientX: pointerX, clientY: 10 });
  current?.dispatch('pointerdown', { pointerType: 'mouse', clientX: pointerX, clientY: 10 });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
};

function run(o: Options = {}): Run {
  const env = o.env ?? PK_ENV;
  const chain = o.chain ?? 'stellar';
  const wallet = o.wallet ?? softPasskey();
  const device = new SoftAuthenticator(RP_ID, o.deviceOrigin ?? ENV.authOrigin);
  device.passkeys.push(...(o.held ?? [wallet]));
  const records = new Map<string, { alg: number; key: string }>();
  for (const p of o.recorded ?? [wallet]) records.set(`${toHex(passkeyCred(p.id))}|${subOf(p)}`, { alg: PASSKEY_ALG_ES256, key: toHex(p.key) });
  const viewCalls: Run['viewCalls'] = [];
  const first: View = (method, args) => {
    switch (method) {
      case 'get_passkey_config':
        return { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
      case 'scope_for_client':
        return args.provider === 'passkey' && args.aud === passkeyAud(SCOPE) ? SCOPE : null;
      case 'get_passkey':
        return records.get(`${String(args.cred)}|${String(args.key_id)}`) ?? null;
      case 'get_rsa_passkeys':
        return [];
      case 'get_identity': {
        const mine = args.provider === 'passkey' && args.sub === subOf(o.retired ?? wallet);
        return { key: identityKeyHex(SCOPE, String(args.provider), String(args.sub)), status: 'own', opened: mine, account_epoch: 0, ...(mine && o.retirement ? { retirement: o.retirement } : {}) };
      }
      default:
        throw new Error(`unexpected view ${method}`);
    }
  };
  const at =
    (provider: 'primary' | 'second', view: View) =>
    async (method: string, args: unknown): Promise<unknown> => {
      viewCalls.push({ provider, method });
      return view(method, args as Record<string, unknown>);
    };
  // `undefined` from the override: as the first provider answers (null is an answer of its own).
  const second: View | null =
    o.second === null
      ? null
      : (method, args) => {
          const over = o.second ? o.second(method, args) : undefined;
          return over === undefined ? first(method, args) : over;
        };
  const near: NearReader = {
    getSession: vi.fn(),
    txOutcome: vi.fn(),
    view: vi.fn(async (_signer: string, method: string, args: unknown) => first(method, args as Record<string, unknown>)),
    independent: vi.fn(() => (second ? { primary: at('primary', first), second: at('second', second) } : null)),
  };
  const loginBodies: LoginBody[] = [];
  const api = {
    getApp: vi.fn(async () => appConfig()),
    emailPreview: vi.fn(),
    writeRelay: vi.fn(),
    readRelay: vi.fn(),
    login: vi.fn(async (_pk: string, _parent: string, body: LoginBody) => {
      loginBodies.push(structuredClone(body));
      if (o.login) return o.login(body);
      const { response } = simulateMpc(body.pk1, ckdAppId(ENV.signer, pathOf(wallet)), NET);
      return { result: response, session: { scope_id: SCOPE, expires_at_ms: body.expiresAtMs, max_uses: 1, used: 1 as const }, nearTx: 'tx', requestId: 'r' };
    }),
  };
  const win = new FakeWindow('/export');
  const vault = remoteWindow();
  win.opener = asWindow(vault);
  let clock = NOW;
  const page = startExportPage({
    win,
    env,
    api: api as never,
    near,
    deviceNow: () => clock,
    sleep: async () => {},
    isGesture: () => o.gesture ?? true,
    clipboard: null,
    hasFocus: () => true,
    guardNow: () => (guardTime += 2000),
    credentials: o.noWebAuthn ? null : device,
  });
  current = win;
  win.message(
    {
      v: 1,
      t: 'hana:export-context',
      pk: PK,
      appName: 'Vault name',
      parentOrigin: PARTNER,
      scopeId: SCOPE,
      signer: ENV.signer,
      keyIndex: 0,
      chain,
      address: o.address ?? addressFor(chain, pathOf(wallet)),
      sessionExpiresAtMs: NOW + 3_600_000,
      ...(o.googleWallet ? {} : { passkeySub: subOf(wallet) }),
    },
    ENV.vaultOrigin,
    vault,
  );
  return {
    win,
    vault,
    device,
    wallet,
    api: api as never,
    page,
    loginBodies,
    viewCalls,
    advance(ms) {
      clock += ms;
    },
  };
}

const ready = (r: Run) => vi.waitFor(() => expect(r.page.state).toBe('ready'));
const start = async (r: Run): Promise<void> => {
  await ready(r);
  // The next prompt's session key is made ahead of the click.
  await new Promise((resolve) => setTimeout(resolve, 5));
  click(button(/^Sign in again to continue$/u));
};
const text = (): string => pageText();
const heading = (): string => document.querySelector('h1')?.textContent ?? '';

/** The challenge the window must have built for the session a login body names. */
function challengeFor(body: LoginBody, proofExpiresAtMs: number): Uint8Array {
  const nonce = passkeySessionNonce({ signer: ENV.signer, scopeId: SCOPE, sessionPublicKey: Uint8Array.from(body.sessionPublicKey), expiresAtMs: body.expiresAtMs, keyIndex: 0, maxUses: 1, salt: Uint8Array.from(body.salt) });
  return ordinaryChallenge({ aud: passkeyAud(SCOPE), expiresAtMs: proofExpiresAtMs, nonce });
}

beforeEach(() => {
  resetDom();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('/export for a passkey’s wallet: the screens and their words', () => {
  it('the first screen asks to confirm with the passkey (the line chosen for Home’s move), with the window’s own button and warnings; nothing about Google', async () => {
    const r = run();
    await ready(r);
    expect(heading()).toBe('Export your Stellar key');
    expect(document.querySelector('#export-passkey-intro')?.textContent).toBe('Confirm with your passkey first.');
    expect(button(/^Sign in again to continue$/u)).not.toBeNull();
    expect(text()).not.toMatch(/Google|email/u);
    expect(r.device.calls).toEqual([]);
  });

  it('the click opens the device’s sheet at once, in this window: "Signing in", "Use your passkey." (W2); no child window, no relay', async () => {
    const r = run();
    // The sheet stays up.
    let answer: (c: Credential) => void = () => {};
    r.device.get = vi.fn(
      (o: CredentialRequestOptions) =>
        new Promise<Credential | null>((resolve) => {
          r.device.calls.push({ kind: 'get', options: o });
          answer = resolve;
        }),
    );
    await start(r);
    // Synchronously in the click: the call is made before anything is awaited.
    expect(r.device.calls).toHaveLength(1);
    expect(r.page.state).toBe('signing_in');
    expect(heading()).toBe('Signing in');
    expect(document.querySelector('#export-passkey-prompt')?.textContent).toBe('Use your passkey.');
    expect(r.win.opened).toEqual([]);
    expect(r.page.childName).toBeNull();
    void answer;
  });

  it('pins the prompt: this env’s passkey domain, user verification required, no credential named by anyone', async () => {
    const r = run();
    await start(r);
    await r.page.settled;
    const [o] = r.device.of('get');
    const pk = o!.publicKey as PublicKeyCredentialRequestOptions;
    expect(pk.rpId).toBe(RP_ID);
    expect(pk.userVerification).toBe('required');
    expect(pk.allowCredentials).toBeUndefined();
    expect(pk.timeout).toBeGreaterThanOrEqual(30_000);
    expect(r.device.of('create')).toEqual([]);
  });
});

describe('/export for a passkey’s wallet: a fresh proof bound to this export', () => {
  it('exports the key after one prompt: the challenge is this window’s own one-use session’s, the login carries the checked proof, the session key signs the passkey CKD payload', async () => {
    const r = run();
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) => vi.spyOn(console, m as 'log').mockImplementation(() => undefined));
    await start(r);
    expect(await r.page.settled).toBe('confirm');
    expect(r.device.of('get')).toHaveLength(1);
    const [body] = r.loginBodies;
    expect(r.loginBodies).toHaveLength(1);
    expect(body).toMatchObject({ maxUses: 1, keyIndex: 0, expiresAtMs: NOW + EXPORT_SESSION_TTL_MS, exportChain: 'stellar' });
    expect(Object.keys(body!).sort()).toEqual(['expiresAtMs', 'exportChain', 'jwt', 'keyIndex', 'maxUses', 'pk1', 'pk2', 'salt', 'sessionPublicKey', 'signature']);
    // The proof: an ordinary one for the scope's passkey audience, ending with the proof's own 10 minutes, of this passkey.
    const decoded = decodePasskeyProof(body!.jwt);
    if (!decoded.ok) throw new Error(decoded.code);
    expect(decoded.proof.form).toBe('ordinary');
    expect(decoded.proof.aud).toBe(passkeyAud(SCOPE));
    expect(decoded.proof.expiresAtMs).toBe(NOW + 600_000);
    // The challenge the device signed is the one this session's values give: nothing came from a message or a server.
    const asked = new Uint8Array((r.device.of('get')[0]!.publicKey as PublicKeyCredentialRequestOptions).challenge as ArrayBuffer);
    expect(toHex(asked)).toBe(toHex(challengeFor(body!, NOW + 600_000)));
    // Counter 1 over the passkey CKD payload (it covers the proof's exact text), as the contract checks it.
    const payload = passkeyCkdPayload(body!.jwt, body!.pk1, body!.pk2);
    expect(await verifyEd25519(Uint8Array.from(body!.sessionPublicKey), Uint8Array.from(body!.signature), sessionMessage(1, payload))).toBe(true);
    // Both providers were asked for the settings, the record and the identity.
    for (const provider of ['primary', 'second'] as const) {
      for (const method of ['get_passkey_config', 'scope_for_client', 'get_passkey', 'get_identity']) expect(r.viewCalls.some((c) => c.provider === provider && c.method === method), `${provider} ${method}`).toBe(true);
    }
    // Nothing of it went anywhere but the API's login: no relay, no child window, one hello to the vault.
    expect(r.api.writeRelay).not.toHaveBeenCalled();
    expect(r.api.readRelay).not.toHaveBeenCalled();
    expect(r.win.opened).toEqual([]);
    expect(r.vault.received).toEqual([{ v: 1, t: 'hana:export-hello' }]);
    for (const l of logs) expect(l).not.toHaveBeenCalled();

    // The same last steps as every export: the typed word, then Show key; the key is this wallet's.
    expect(heading()).toBe('Signed in');
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = EXPORT_CONFIRMATION;
    input.dispatchEvent(new Event('input'));
    click(button(/^Continue$/u));
    expect(r.page.state).toBe('reveal');
    const box = document.querySelector('.reveal-ack input[type="checkbox"]') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    click(button(/^Show key$/u));
    const shown = document.querySelector('.secret')?.textContent ?? '';
    expect(shown).toMatch(/^S[A-Z2-7]{55}$/u);
    expect(addressOfExport('stellar', shown)).toBe(addressFor('stellar', pathOf(r.wallet)));
    // The proof, the passkey's id and its `sub` are on no screen.
    expect(document.body.innerHTML).not.toContain(body!.jwt);
    expect(document.body.innerHTML).not.toContain(subOf(r.wallet));
  });

  it('an EVM and a NEAR export name their chain; the key is the wallet’s', async () => {
    for (const chain of ['evm', 'near'] as const) {
      resetDom();
      const r = run({ chain });
      await start(r);
      expect(await r.page.settled, chain).toBe('confirm');
      // NEAR only to an API that lists it (D755): this app's answer doesn't.
      expect(r.loginBodies[0]?.exportChain).toBe(chain === 'evm' ? 'evm' : undefined);
    }
  });

  it('needs the click: without a user gesture nothing is asked', async () => {
    const r = run({ gesture: false });
    await start(r);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(r.page.state).toBe('ready');
    expect(r.device.calls).toEqual([]);
  });

  it('a closed sheet sends nothing and comes back to the start; the next try is a new session with a new challenge', async () => {
    const r = run();
    r.device.refusals.push('NotAllowedError');
    await start(r);
    await vi.waitFor(() => expect(r.page.state).toBe('ready'));
    expect(heading()).toBe('Export your Stellar key');
    expect(r.api.login).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 5));
    click(button(/^Sign in again to continue$/u));
    expect(await r.page.settled).toBe('confirm');
    const [a, b] = r.device.of('get').map((o) => toHex(new Uint8Array((o.publicKey as PublicKeyCredentialRequestOptions).challenge as ArrayBuffer)));
    expect(a).not.toBe(b);
    expect(b).toBe(toHex(challengeFor(r.loginBodies[0]!, NOW + 600_000)));
  });

  it('a proof of another passkey than the wallet’s is never sent, even one with its own record', async () => {
    const other = softPasskey();
    const wallet = softPasskey();
    const r = run({ wallet, held: [other], recorded: [wallet, other] });
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('passkey_mismatch');
    // The Tech Lead's line (2026-12-11), under the window's "Export stopped".
    expect(heading()).toBe('Export stopped');
    expect(document.querySelector('.panel.error p')?.textContent).toBe('Wrong passkey.');
    expect(text()).not.toContain('couldn’t be checked');
    expect(r.api.login).not.toHaveBeenCalled();
  });

  it('a passkey with no record on the chain: "This passkey isn’t ready yet." (W20), nothing sent', async () => {
    const stranger = softPasskey();
    const r = run({ held: [stranger] });
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('passkey_not_ready');
    expect(heading()).toBe('Export stopped');
    expect(text()).toContain('This passkey isn’t ready yet.');
    expect(r.api.login).not.toHaveBeenCalled();
  });

  it('any doubt about the chain is a refusal with W22, nothing sent: providers that disagree, one provider only', async () => {
    const lying = run({ second: (method) => (method === 'get_passkey' ? null : undefined) });
    await start(lying);
    expect(await lying.page.settled).toBe('error');
    expect(lying.page.errorCode).toBe('providers_disagree');
    expect(text()).toContain('Journear couldn’t check your passkey. Try again.');
    expect(lying.api.login).not.toHaveBeenCalled();

    resetDom();
    const one = run({ second: null });
    await start(one);
    expect(await one.page.settled).toBe('error');
    expect(one.page.errorCode).toBe('one_provider');
    expect(text()).toContain('Journear couldn’t check your passkey. Try again.');
    expect(one.api.login).not.toHaveBeenCalled();

    resetDom();
    const identity = run({ second: (method, args) => (method === 'get_identity' ? { key: identityKeyHex(SCOPE, 'passkey', String(args.sub)), status: 'own', opened: false, account_epoch: 3 } : undefined) });
    await start(identity);
    expect(await identity.page.settled).toBe('error');
    expect(identity.page.errorCode).toBe('providers_disagree');
    expect(identity.api.login).not.toHaveBeenCalled();
  });

  it('an answer the contract would refuse is refused here first: no user verification, a statement for another page', async () => {
    const noUv = run();
    noUv.device.flags = 0x01;
    await start(noUv);
    expect(await noUv.page.settled).toBe('error');
    expect(text()).toContain('Journear couldn’t check your passkey. Try again.');
    expect(noUv.api.login).not.toHaveBeenCalled();

    resetDom();
    const elsewhere = run({ deviceOrigin: EVIL });
    await start(elsewhere);
    expect(await elsewhere.page.settled).toBe('error');
    expect(text()).toContain('Journear couldn’t check your passkey. Try again.');
    expect(elsewhere.api.login).not.toHaveBeenCalled();
  });

  it('the device refusing the page’s domain (SecurityError) stops the export with the window’s own line and the code', async () => {
    const r = run();
    r.device.refusals.push('SecurityError');
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('webauthn_security');
    expect(heading()).toBe('Export stopped');
    expect(text()).toContain('The export could not start.');
    expect(r.api.login).not.toHaveBeenCalled();
  });

  it('a browser without WebAuthn: "Passkeys don’t work in this browser." (W23)', async () => {
    const r = run({ noWebAuthn: true });
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('passkey_unavailable');
    expect(text()).toContain('Passkeys don’t work in this browser.');
    expect(button(/Sign in/u)).toBeNull();
  });

  it('a build without a passkey domain, or with one that isn’t this origin’s host, exports no passkey wallet', async () => {
    for (const env of [ENV, { ...ENV, passkey: { rpId: 'elsewhere.test' } } as HanaEnv]) {
      resetDom();
      const r = run({ env });
      expect(await r.page.settled).toBe('error');
      expect(r.page.errorCode).toBe('config_mismatch');
      expect(text()).toContain('This export couldn’t be checked, so it was stopped. Start again from the app.');
      expect(r.device.calls).toEqual([]);
    }
  });

  it('the API’s refusal of the proof reads as the passkey’s line (W22), never as a Google sign-in’s', async () => {
    const r = run({ login: async () => Promise.reject(new ApiError(401, 'invalid_token', 'no', null, null)) });
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('token_invalid');
    expect(text()).toContain('Journear couldn’t check your passkey. Try again.');
    expect(text()).not.toContain('Google');
  });

  it('shows nothing when the key isn’t the vault session’s address, or the answer is for another path', async () => {
    const wallet = softPasskey();
    const mismatch = run({ wallet, address: addressFor('stellar', `${SCOPE}#passkey#${'ab'.repeat(32)}#0`) });
    await start(mismatch);
    expect(await mismatch.page.settled).toBe('error');
    expect(mismatch.page.errorCode).toBe('address_mismatch');
    expect(document.querySelector('.secret')).toBeNull();

    resetDom();
    const otherPath = run({
      wallet,
      login: async (body) => ({ result: simulateMpc(body.pk1, ckdAppId(ENV.signer, `${SCOPE}#passkey#${'cd'.repeat(32)}#0`), NET).response, session: { scope_id: SCOPE, expires_at_ms: body.expiresAtMs, max_uses: 1, used: 1 }, nearTx: 'tx', requestId: 'r' }),
    });
    await start(otherPath);
    expect(await otherPath.page.settled).toBe('error');
    expect(otherPath.page.errorCode).toBe('pairing_failed');
  });

  it('the vault session ending while the sheet is up ends the export; the late answer is dropped unsent', async () => {
    const r = run();
    let answer: () => void = () => {};
    const real = r.device.get.bind(r.device);
    r.device.get = (o: CredentialRequestOptions) =>
      new Promise<Credential | null>((resolve) => {
        answer = () => void real(o).then(resolve);
      });
    await start(r);
    expect(r.page.state).toBe('signing_in');
    r.win.message({ v: 1, t: 'hana:export-end' }, ENV.vaultOrigin, r.vault);
    expect(r.page.state).toBe('ended');
    answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.page.state).toBe('ended');
    expect(r.api.login).not.toHaveBeenCalled();
    expect(heading()).toBe('Export ended');
  });
});

describe('/export for a passkey’s wallet: a removal, checked as the sign-in checks it', () => {
  const retirement = (effectiveAtMs: number, inForce: boolean, recorded = false, waitMs = 7 * DAY) => ({
    requested_by: 'ab'.repeat(32),
    requested_at_ms: effectiveAtMs - waitMs,
    effective_at_ms: effectiveAtMs,
    in_force: inForce,
    in_force_at_ms: inForce ? effectiveAtMs : null,
    recorded,
  });
  // 17 December 2026, 00:00 UTC.
  const DEC17 = Date.UTC(2026, 11, 17);

  it('in force and recorded: "Passkey removed on 17 December" with the "move your money" line; nothing is sent', async () => {
    const r = run({ retirement: retirement(DEC17, true, true) });
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('passkey_removed');
    expect(heading()).toBe('Passkey removed on 17 December');
    expect(document.querySelector('#export-passkey-removed')?.textContent).toBe('Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.');
    expect(r.api.login).not.toHaveBeenCalled();
    expect(button(/./u)).toBeNull();
  });

  it('in force, not yet recorded: "This passkey no longer works here"; nothing is sent', async () => {
    const r = run({ retirement: retirement(NOW - 1000, true) });
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(heading()).toBe('This passkey no longer works here');
    expect(r.api.login).not.toHaveBeenCalled();
  });

  it('waiting: the notice first (D1017 line 6) with Continue; the export goes on, the removal left as it is', async () => {
    const r = run({ retirement: retirement(NOW + 3 * DAY, false) });
    await start(r);
    await vi.waitFor(() => expect(document.querySelector('#export-passkey-removal-waiting')).not.toBeNull());
    const when = new Date(NOW + 3 * DAY);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    expect(document.querySelector('#export-passkey-removal-waiting')?.textContent).toBe(`Another sign-in asked to remove the passkey. It stops working on ${when.getUTCDate()} ${months[when.getUTCMonth()]}.`);
    expect(heading()).toBe('Signing in');
    // Nothing was sent before the person read it.
    expect(r.api.login).not.toHaveBeenCalled();
    expect(r.page.state).toBe('signing_in');
    click(button(/^Continue$/u));
    expect(await r.page.settled).toBe('confirm');
    expect(r.loginBodies).toHaveLength(1);
    // No second prompt: the proof already checked is the one used.
    expect(r.device.of('get')).toHaveLength(1);
  });

  it('waiting, but in force (or within a minute of it) by the time Continue is clicked: stopped as removed, nothing sent', async () => {
    const r = run({ retirement: retirement(NOW + 5 * 60_000, false, false, 10 * 60_000) });
    await start(r);
    await vi.waitFor(() => expect(document.querySelector('#export-passkey-removal-waiting')).not.toBeNull());
    // Under a day's wait: the time too (D1023).
    expect(document.querySelector('#export-passkey-removal-waiting')?.textContent).toMatch(/, \d\d:\d\d UTC\.$/u);
    r.advance(4 * 60_000 + 1000);
    click(button(/^Continue$/u));
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('passkey_removed');
    expect(heading()).toBe('This passkey no longer works here');
    expect(r.api.login).not.toHaveBeenCalled();
  });
});

describe('/export for a passkey’s wallet: a removal and the key already held, and another passkey’s removal', () => {
  const retirement = (effectiveAtMs: number, inForce: boolean, recorded = false, waitMs = 10 * 60_000) => ({
    requested_by: 'ab'.repeat(32),
    requested_at_ms: effectiveAtMs - waitMs,
    effective_at_ms: effectiveAtMs,
    in_force: inForce,
    in_force_at_ms: inForce ? effectiveAtMs : null,
    recorded,
  });
  const toConfirm = async (r: Run): Promise<void> => {
    await start(r);
    await vi.waitFor(() => expect(document.querySelector('#export-passkey-removal-waiting')).not.toBeNull());
    click(button(/^Continue$/u));
    expect(await r.page.settled).toBe('confirm');
  };
  const toReveal = (): void => {
    const input = document.querySelector('input') as HTMLInputElement;
    input.value = EXPORT_CONFIRMATION;
    input.dispatchEvent(new Event('input'));
    click(button(/Continue/u));
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  // Its own limit: it waits in real time for the removal’s moment (2 s), so most of vitest’s default 5 s is gone before a slow
  // machine has done any of the work around it. The wait is what is tested; there is nothing to split.
  it('a held key never outlives the waiting removal: at the removal’s time it is erased and the export stops as removed', async () => {
    // In force in 3 minutes: sooner than the key's 5 minutes and the session's end.
    const r = run({ retirement: retirement(NOW + 3 * 60_000, false) });
    await toConfirm(r);
    toReveal();
    expect(r.page.state).toBe('reveal');
    r.advance(3 * 60_000 - 1000);
    await new Promise((resolve) => setTimeout(resolve, EXPORT_CHECK_MS + 200));
    expect(r.page.state).toBe('reveal');
    r.advance(1000);
    // The window's own regular check (here: the next thing that runs it).
    await vi.waitFor(() => expect(r.page.state).toBe('error'), { timeout: 3 * EXPORT_CHECK_MS });
    expect(r.page.errorCode).toBe('passkey_removed');
    expect(heading()).toBe('This passkey no longer works here');
    expect(document.querySelector('#export-passkey-removed')).not.toBeNull();
    expect(document.querySelector('.secret')).toBeNull();
    expect(button(/./u)).toBeNull();
  }, 15_000);

  it('the key’s own timer is set to the removal’s time when that is the soonest (a timer, not only the regular check)', async () => {
    const timeouts: number[] = [];
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      timeouts.push(ms ?? 0);
      return real(fn, ms, ...rest);
    }) as never);
    try {
      const r = run({ retirement: retirement(NOW + 3 * 60_000, false) });
      await toConfirm(r);
      expect(timeouts).toContain(3 * 60_000);
      expect(timeouts).not.toContain(EXPORT_KEY_LIFETIME_MS);
    } finally {
      spy.mockRestore();
    }
  });

  it('a removal further off than the key’s 5 minutes changes nothing: the key ends as "expired" at 5 minutes', async () => {
    const r = run({ retirement: retirement(NOW + 3 * DAY, false, false, 7 * DAY) });
    await toConfirm(r);
    r.advance(EXPORT_KEY_LIFETIME_MS);
    await vi.waitFor(() => expect(r.page.state).toBe('ended'), { timeout: 3 * EXPORT_CHECK_MS });
    expect(heading()).toBe('Export ended');
    expect(text()).toContain(EXPORT_END_TEXT.expired);
  });

  it('another passkey’s removal in force is the wrong passkey, never "Passkey removed … move your money" for this wallet', async () => {
    const other = softPasskey();
    const wallet = softPasskey();
    for (const recorded of [true, false]) {
      const r = run({ wallet, held: [other], recorded: [wallet, other], retired: other, retirement: retirement(NOW - 1000, true, recorded) });
      await start(r);
      expect(await r.page.settled).toBe('error');
      expect(r.page.errorCode).toBe('passkey_mismatch');
      expect(heading()).toBe('Export stopped');
      expect(document.querySelector('.panel.error p')?.textContent).toBe('Wrong passkey.');
      expect(document.querySelector('#export-passkey-removed')).toBeNull();
      expect(text()).not.toContain('move your money');
      expect(r.api.login).not.toHaveBeenCalled();
    }
  });

  it('another passkey’s waiting removal is the wrong passkey too: no notice, no Continue, nothing sent', async () => {
    const other = softPasskey();
    const wallet = softPasskey();
    const r = run({ wallet, held: [other], recorded: [wallet, other], retired: other, retirement: retirement(NOW + 3 * DAY, false, false, 7 * DAY) });
    await start(r);
    expect(await r.page.settled).toBe('error');
    expect(r.page.errorCode).toBe('passkey_mismatch');
    expect(document.querySelector('.panel.error p')?.textContent).toBe('Wrong passkey.');
    expect(document.querySelector('#export-passkey-removal-waiting')).toBeNull();
    expect(button(/^Continue$/u)).toBeNull();
    expect(r.api.login).not.toHaveBeenCalled();
  });
});

describe('/export: every other wallet is as before', () => {
  it('a context without `passkeySub` in a passkey build: the Google sign-in in its child window, no passkey prompt', async () => {
    const wallet = softPasskey();
    const r = run({ wallet, googleWallet: true });
    r.win.openResult = remoteWindow();
    await ready(r);
    expect(document.querySelector('#export-passkey-intro')).toBeNull();
    expect(text()).toContain('To be sure it’s you, sign in with Google again first.');
    click(button(/^Sign in with Google to continue$/u));
    expect(r.win.opened.map((w) => w.url)).toEqual([`${ENV.authOrigin}/login?mode=export`]);
    expect(r.device.calls).toEqual([]);
  });

  it('the passkey step’s words are the chosen ones, and its code keeps the window’s rules (source check)', () => {
    expect(EXPORT_PASSKEY_TEXT).toEqual({
      intro: 'Confirm with your passkey first.',
      signingIn: 'Signing in',
      useYours: 'Use your passkey.',
      finishing: 'Finishing sign-in…',
      notReady: 'This passkey isn’t ready yet.',
      unchecked: 'Journear couldn’t check your passkey. Try again.',
      noWebAuthn: 'Passkeys don’t work in this browser.',
      removedNow: 'This passkey no longer works here',
      removedOnStart: 'Passkey removed on ',
      removedMoney: 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.',
      waitingStart: 'Another sign-in asked to remove the passkey. It stops working on ',
      waitingEnd: '.',
      continue: 'Continue',
      wrongPasskey: 'Wrong passkey.',
      notChecked: 'This export couldn’t be checked, so it was stopped. Start again from the app.',
      notStarted: 'The export could not start.',
    });
    const source = readFileSync(join(process.cwd(), 'src', 'auth', 'export-page.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '');
    // No passkey is made here, none is named by a message, and nothing asks the browser to forget one.
    expect(source).not.toMatch(/credentials\.create|\.create\(|allowCredentials|signal(?:Unknown|All|Current)/u);
    // Both login bodies are built from a session's public values and the sign-in's token or proof, never the key.
    const bodies = [...source.matchAll(/const body: LoginBody = \{([\s\S]*?)\};/gu)].map((m) => m[1]!);
    expect(bodies).toHaveLength(2);
    for (const b of bodies) expect(b).not.toMatch(/\bkey\b|chainKey|prk|exportString/u);
  });
});
