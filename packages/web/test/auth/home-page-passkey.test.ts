// @vitest-environment happy-dom
// Passport Home with a passkey (piece 6-6, D1028, D1032, D1039, D1083): "Sign in with a passkey" only where the build
// and the API offer it; the sign-in's proof (`hana-home`, the Home key's nonce) is what every Home request carries; the
// wallets come from the chain on both providers; a passkey has no name on Home; opening a wallet is one passkey prompt
// whose proof carries the derive session's nonce and whose session key signs the passkey CKD payload, for the passkey's
// own path; and the refusals read in the chosen words.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base64UrlDecode, ckdAppId, decodeHomeIdentity, deriveWalletAddresses, extractPrk, homeNonce, identityKeyHex, newAppKey, sessionMessage, sessionNoncePreimage, sha256, toHex, utf8, verifyEd25519 } from '@hana-id/core';
import { PASSKEY_ALG_ES256, PASSKEY_HOME_AUD, decodePasskeyProof, passkeyCkdPayload, passkeyCred, passkeyKeyId } from '@hana-id/core/passkey';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mpcNetwork, readJson, simulateMpc } from '../../../core/test/helpers.ts';
import { homeApi } from '../../src/auth/home-api.ts';
import { HOME_TEXT, type HomePage, startHomePage } from '../../src/auth/home-page.ts';
import { HOME_PASSKEY_TEXT } from '../../src/auth/home-passkey.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import type { HanaEnv } from '../../src/hana-env.ts';
import { ENV, FakeWindow, pageText, resetDom } from './helpers.ts';
import { SoftAuthenticator, type SoftPasskey } from './passkey-helpers.ts';

const V = readJson<{ mpc: { signer: string; mskPreimage: string; networkKey: string } }>('vectors/derivation-v1.json');
const NET = mpcNetwork(BigInt(`0x${toHex(sha256(utf8(V.mpc.mskPreimage)))}`) % bls.fields.Fr.ORDER);
const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, signer: V.mpc.signer, ckdNetworkKey: V.mpc.networkKey, filesOrigin: 'https://files.hana.test', passkey: { rpId: RP_ID } });
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const MINE = 's1';
const OTHER = 's2';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': 'req_1' } });
const refusal = (status: number, code: string): Response => json(status, { error: 'internal words', code, requestId: 'req_9' });
const app = (name: string) => ({ appId: `app_${name}`, name, status: 'active', environment: 'live', origins: ['https://app.example'], logoUrl: null });
/** A listing as the API sends it to a passkey: never `mine` (no directory row), coverage `exit` while the exit client is in force. */
const listing = (scopeId: string, over: Record<string, unknown> = {}) => ({ scopeId, mine: false, coverage: 'exit', googleClientId: null, apps: [app(`App${scopeId}`)], ...over });
const subOf = (p: SoftPasskey): string => toHex(passkeyKeyId(PASSKEY_ALG_ES256, p.key));

interface Opts {
  passkeySignIn?: boolean;
  env?: HanaEnv;
  webAuthn?: boolean;
  scopes?: Record<string, unknown>[];
  /** A second page of the list ("Show more"), behind the cursor `MORE`. */
  more?: Record<string, unknown>[];
  /** The passkey's identity per scope (absent: none there). */
  wallets?: Record<string, { opened?: boolean; retirement?: unknown }>;
  /** What the second provider answers instead. */
  second?: (method: string, args: Record<string, unknown>, answer: unknown) => unknown;
  login?: (body: Record<string, unknown>) => Response;
  /** The device's clock, when a test moves it. */
  clock?: { now: number };
}

interface H {
  win: FakeWindow;
  page: HomePage;
  auth: SoftAuthenticator;
  passkey: SoftPasskey;
  fetches: { url: URL; method: string; header: string | null; body: Record<string, unknown> | null }[];
  nearCalls: { which: string; method: string; args: Record<string, unknown> }[];
  click(id: string): void;
  until(cond: () => boolean, what: string): Promise<void>;
}

async function start(o: Opts = {}): Promise<H> {
  const auth = new SoftAuthenticator(RP_ID, ENV.authOrigin);
  await auth.create({ publicKey: { rp: { id: RP_ID, name: 'x' }, user: { id: new Uint8Array(32), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } });
  const passkey = auth.passkeys[0]!;
  const sub = subOf(passkey);
  const win = new FakeWindow('/home', '');
  if (o.webAuthn !== false) Object.assign(win, { PublicKeyCredential: function PublicKeyCredential() {}, navigator: { credentials: auth } });
  const h = { win, auth, passkey, fetches: [], nearCalls: [] } as unknown as H;
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body instanceof Uint8Array ? (JSON.parse(new TextDecoder().decode(init.body)) as Record<string, unknown>) : null;
    h.fetches.push({ url, method: init?.method ?? 'GET', header: new Headers(init?.headers).get('x-hana-home'), body });
    if (url.pathname === '/v1/home/config') return json(200, { serverTimeMs: T0, signer: PK_ENV.signer, sharedGoogleClientId: 'google-client', exitGoogleClientId: null, emailSignIn: false, ...(o.passkeySignIn === undefined ? { passkeySignIn: true } : { passkeySignIn: o.passkeySignIn }) });
    if (url.pathname === '/v1/home/apps') {
      if (url.searchParams.get('cursor') === 'more') return json(200, { scopes: o.more ?? [], nextCursor: null });
      return json(200, { scopes: o.scopes ?? [listing(MINE), listing(OTHER)], nextCursor: o.more ? 'more' : null });
    }
    if (url.pathname === '/v1/home/devices') return json(200, { scopes: [], nextCursor: null });
    if (url.pathname === '/v1/home/login') {
      if (o.login) return o.login(body!);
      const { response } = simulateMpc(body!.pk1 as string, ckdAppId(PK_ENV.signer, `${MINE}#passkey#${sub}#0`), NET);
      return json(200, { result: response, session: { scope_id: MINE, expires_at_ms: body!.expiresAtMs, max_uses: 1, used: 1 }, nearTx: 'tx', requestId: 'req_1' });
    }
    throw new Error(`Unexpected fetch ${url.pathname}`);
  });
  const answer = (method: string, a: Record<string, unknown>): unknown => {
    if (method === 'get_passkey') return a.cred === toHex(passkeyCred(passkey.id)) && a.key_id === sub ? { alg: PASSKEY_ALG_ES256, key: toHex(passkey.key) } : null;
    if (method === 'get_passkey_config') return { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
    if (method === 'get_identity') {
      const w = (o.wallets ?? { [MINE]: {} })[a.scope_id as string];
      return { key: identityKeyHex(a.scope_id as string, a.provider as string, a.sub as string), status: 'own', opened: w ? (w.opened ?? true) : false, root: null, effective_at_ms: null, account_epoch: 0, ...(w?.retirement ? { retirement: w.retirement } : {}) };
    }
    if (method === 'get_account') return null;
    if (method === 'get_scope') return { id: a.scope_id, allow_shared: true, clients: [] };
    if (method === 'get_config') return { shared_clients: [['google', 'google-client']], exit_clients: [['passkey', PASSKEY_HOME_AUD]] };
    throw new Error(`unexpected view ${method}`);
  };
  const at = (which: string) => async (method: string, args: unknown) => {
    const a = args as Record<string, unknown>;
    h.nearCalls.push({ which, method, args: a });
    const v = answer(method, a);
    return which === 'second' && o.second ? o.second(method, a, v) : v;
  };
  const near: NearReader = {
    getSession: async () => null as never,
    txOutcome: async () => ({ status: 'pending' }) as never,
    view: async (_s, method, args) => at('any')(method, args),
    independent: () => ({ primary: at('primary'), second: at('second') }),
  };
  h.page = startHomePage({ win, env: o.env ?? PK_ENV, api: homeApi(ENV.apiUrl, fetchFn as unknown as typeof fetch), relay: { readRelay: () => new Promise(() => {}) }, near, deviceNow: () => o.clock?.now ?? T0, sleep: async () => {}, isGesture: () => true, clipboard: null, hasFocus: () => true, guardNow: () => T0 });
  h.click = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id}: ${pageText()}`);
    (el as HTMLElement).click();
  };
  h.until = async (cond, what) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (cond()) return;
      await new Promise((r) => setImmediate(r));
    }
    throw new Error(`Timed out waiting for ${what}: ${pageText()}`);
  };
  await h.page.idle();
  return h;
}

async function signedIn(o: Opts = {}): Promise<H> {
  const h = await start(o);
  h.click('home-sign-in-passkey');
  await h.until(() => h.page.stage === 'signed_in' && h.page.list !== 'loading' && h.page.list !== 'idle', 'the list');
  await h.page.idle();
  return h;
}

const ids = (sel: string): string[] => [...document.querySelectorAll(sel)].map((e) => e.getAttribute('data-scope') ?? '');

beforeEach(() => resetDom());
afterEach(() => vi.restoreAllMocks());

const SIGNED_OUT_HOW = 'Sign in the way you do in those apps. You stay signed in for a short time, and not after you close or reload this page.';

describe('the button', () => {
  it('the signed-out small print is the Tech Lead’s one line (D1039), with a passkey and without (Google alone)', async () => {
    await start();
    expect(document.getElementById('home-signed-out-how')?.textContent).toBe(SIGNED_OUT_HOW);
    expect(HOME_TEXT.signedOutHow).toBe(SIGNED_OUT_HOW);
    // The notices the logos' owners ask for (Stellar's brand policy, its own words), last on the page's card: only in a
    // build that shows the logos.
    expect(document.getElementById('home-trademarks')).toBeNull();
    resetDom();
    await start({ env: { ...PK_ENV, logos: true } });
    const notices = document.getElementById('home-trademarks');
    expect(notices?.textContent).toContain('This is independent software, not affiliated with, sponsored or endorsed by the Stellar Development Foundation.');
    expect(notices?.textContent).toContain('“Stellar” is a trademark of the Stellar Development Foundation. All rights reserved.');
    expect(notices?.nextElementSibling).toBeNull();
    resetDom();
    await start({ passkeySignIn: false });
    expect(document.getElementById('home-sign-in')?.textContent).toBe('Continue with Google');
    expect(document.getElementById('home-signed-out-how')?.textContent).toBe(SIGNED_OUT_HOW);
    expect(pageText()).not.toContain('Sign in with the Google account');
  });

  it('“Sign in with a passkey” with W33 under it, beside Google, and no create (D1083), when the build has a passkey domain on this host and the API’s switch is on', async () => {
    await start();
    expect(document.getElementById('home-sign-in-passkey')?.textContent).toBe('Sign in with a passkey');
    expect(HOME_PASSKEY_TEXT.button).toBe('Sign in with a passkey');
    expect(Array.from(document.querySelectorAll('button')).map((b) => b.textContent)).not.toContain('Create a passkey');
    expect(document.getElementById('home-sign-in')?.textContent).toBe('Continue with Google');
    expect(document.getElementById('home-passkey-lost')?.textContent).toBe('Lost this passkey? Sign in with your backup.');
  });

  it('W23 in place of the button where the browser has no WebAuthn', async () => {
    await start({ webAuthn: false });
    expect(document.getElementById('home-signed-out-how')?.textContent).toBe(SIGNED_OUT_HOW);
    expect(document.getElementById('home-sign-in-passkey')).toBeNull();
    expect(document.getElementById('home-no-passkeys')?.textContent).toBe('Passkeys don’t work in this browser.');
  });

  it('nothing of a passkey where the API says no, an older API sends no field, or the build has no passkey domain', async () => {
    for (const o of [{ passkeySignIn: false }, { env: ENV }] as Opts[]) {
      resetDom();
      await start(o);
      expect(document.getElementById('home-sign-in-passkey')).toBeNull();
      expect(pageText()).not.toMatch(/passkey/iu);
    }
  });
});

describe('signing in', () => {
  it('“Signing in” and W2 while the sheet is up; then every request carries the passkey’s proof for `hana-home` over the Home key’s nonce', async () => {
    const h = await start();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const get = h.auth.get.bind(h.auth);
    h.auth.get = async (opts) => {
      await gate;
      return get(opts);
    };
    h.click('home-sign-in-passkey');
    await h.until(() => document.getElementById('home-passkey-prompt') !== null, 'the prompt screen');
    expect(document.getElementById('home-title')?.textContent).toBe('Signing in');
    expect(document.getElementById('home-passkey-prompt')?.textContent).toBe('Use your passkey.');
    release();
    await h.until(() => h.page.stage === 'signed_in' && h.page.list === 'ready', 'the list');
    const apps = h.fetches.find((f) => f.url.pathname === '/v1/home/apps')!;
    const header = decodeHomeIdentity(apps.header as string)!;
    const proof = decodePasskeyProof(header.jwt);
    if (!proof.ok) throw new Error('not a proof');
    expect(proof.proof.aud).toBe('hana-home');
    expect(proof.proof.form).toBe('ordinary');
    expect(toHex(proof.proof.nonce)).toBe(toHex(base64UrlDecode(homeNonce({ signer: PK_ENV.signer, homePublicKey: header.key, expiresAtMs: header.expiresAtMs, salt: header.salt }))));
    // The proof lasts the Home sign-in (D1032).
    expect(proof.proof.expiresAtMs).toBe(header.expiresAtMs);
  });

  it('the wallets come from the chain, read on both providers: the passkey’s own opened identity is “Your wallets”, the rest “Other apps”', async () => {
    const h = await signedIn();
    expect(ids('#home-mine-list [data-scope]')).toEqual([MINE]);
    expect(ids('#home-others-list [data-scope]')).toEqual([OTHER]);
    for (const scope of [MINE, OTHER]) {
      for (const which of ['primary', 'second']) expect(h.nearCalls.some((c) => c.which === which && c.method === 'get_identity' && c.args.scope_id === scope && c.args.provider === 'passkey' && c.args.sub === subOf(h.passkey))).toBe(true);
    }
  });

  it('no wallet: W32 under “No wallets yet”', async () => {
    await signedIn({ wallets: {} });
    expect(document.getElementById('home-empty')?.textContent).toContain(HOME_TEXT.walletsEmptyTitle);
    expect(document.getElementById('home-empty')?.textContent).toContain('This passkey has no wallets yet.');
  });

  it('providers that disagree: the wallets didn’t load (never “no wallets”), and “Try again” reads again', async () => {
    let lie = true;
    const h = await signedIn({ second: (method, _a, v) => (method === 'get_identity' && lie ? { ...(v as object), opened: false } : v) });
    expect(document.getElementById('home-list-failed')?.textContent).toContain(HOME_TEXT.walletsFailed);
    expect(document.getElementById('home-empty')).toBeNull();
    lie = false;
    h.click('home-reload');
    await h.until(() => h.page.list === 'ready', 'the list again');
    expect(ids('#home-mine-list [data-scope]')).toEqual([MINE]);
  });

  it('a passkey has no name on Home: no “Your name” row, and no “What this app gets from you” on a wallet', async () => {
    const h = await signedIn();
    expect(document.getElementById('home-open-devices')).not.toBeNull();
    expect(document.getElementById('home-open-profile')).toBeNull();
    (document.querySelector(`#home-mine-list [data-scope="${MINE}"]`) as HTMLElement).click();
    await h.page.idle();
    expect(document.getElementById('home-app-gets')).toBeNull();
    expect(h.fetches.some((f) => f.url.pathname === '/v1/home/profile' || f.url.pathname === '/v1/home/name-sharing')).toBe(false);
    // The Tech Lead's who line (2026-12-11, D1039).
    expect(document.getElementById('home-who')?.textContent).toBe('Signed in with a passkey');
  });

  it('a wallet where the passkey’s removal is in force can’t be opened here', async () => {
    const removed = { requested_by: identityKeyHex(MINE, 'google', 'g1'), requested_at_ms: T0 - 8 * DAY, effective_at_ms: T0 - DAY, in_force: true, in_force_at_ms: T0 - DAY, recorded: true };
    await signedIn({ wallets: { [MINE]: { retirement: removed } } });
    expect(document.querySelector(`#home-mine-list [data-scope="${MINE}"]`)?.getAttribute('aria-label')).toContain('Can’t be opened here');
  });

  const failures: [string, string | null, string][] = [
    ['a closed sheet: W3', 'NotAllowedError', 'No passkey here?'],
    ['a SecurityError: “Sign-in stopped”', 'SecurityError', 'Sign-in stopped'],
  ];
  for (const [name, refusalName, line] of failures) {
    it(`${name}, and nothing but the config is fetched`, async () => {
      const h = await start();
      h.auth.refusals.push(refusalName!);
      h.click('home-sign-in-passkey');
      await h.until(() => document.getElementById('home-sign-in-problem') !== null, 'the problem');
      expect(document.getElementById('home-sign-in-problem')?.textContent).toContain(line);
      expect(h.page.stage).toBe('signed_out');
      expect(h.fetches.map((f) => f.url.pathname)).toEqual(['/v1/home/config']);
      expect(document.getElementById('home-sign-in-passkey')).not.toBeNull();
    });
  }

  it('a passkey whose record isn’t on the chain yet: W20 and W21', async () => {
    const h = await start();
    h.auth.passkeys.splice(0, 1, { ...h.passkey, id: new Uint8Array(16).fill(7) });
    h.click('home-sign-in-passkey');
    await h.until(() => document.getElementById('home-sign-in-problem') !== null, 'the problem');
    expect(document.getElementById('home-sign-in-problem')?.textContent).toContain('This passkey isn’t ready yet. Try again in a minute. Just made it on another device? Finish there first.');
  });
});

describe('opening the passkey’s wallet (the Addresses tab)', () => {
  async function openAddresses(o: Opts = {}): Promise<H> {
    const h = await signedIn(o);
    (document.querySelector(`#home-mine-list [data-scope="${MINE}"]`) as HTMLElement).click();
    await h.page.idle();
    // No address on record (no directory row): the three chains are hidden until it is opened here.
    expect(pageText()).toContain('Stellar: hidden');
    h.click('home-show-addresses');
    await h.page.idle();
    expect(pageText()).not.toContain('Google');
    h.click('home-export-start');
    return h;
  }

  it('one prompt of the signed-in passkey; the proof carries the derive session’s nonce; the session key signs the passkey CKD payload; the addresses are the passkey path’s', async () => {
    const h = await openAddresses();
    await h.until(() => document.getElementById('home-address-stellar') !== null, 'the addresses');
    const sent = h.fetches.find((f) => f.url.pathname === '/v1/home/login')!.body!;
    const proof = decodePasskeyProof(sent.jwt as string);
    if (!proof.ok) throw new Error('not a proof');
    expect(proof.proof.aud).toBe(PASSKEY_HOME_AUD);
    const spk = Uint8Array.from(sent.sessionPublicKey as number[]);
    const preimage = sessionNoncePreimage({ signer: PK_ENV.signer, scopeId: MINE, sessionPublicKey: spk, expiresAtMs: sent.expiresAtMs as number, keyIndex: 0, maxUses: 1, salt: Uint8Array.from(sent.salt as number[]) });
    expect(toHex(proof.proof.nonce)).toBe(toHex(sha256(preimage)));
    expect(await verifyEd25519(spk, Uint8Array.from(sent.signature as number[]), sessionMessage(1, passkeyCkdPayload(sent.jwt as string, sent.pk1 as string, sent.pk2 as string)))).toBe(true);
    // Only the sign-in's passkey was offered.
    expect(h.auth.of('get').at(-1)!.publicKey!.allowCredentials).toHaveLength(1);
    const want = deriveWalletAddresses(extractPrk(simulateMpc(newAppKey().publicKey.AppPublicKeyPV.pk1, ckdAppId(PK_ENV.signer, `${MINE}#passkey#${subOf(h.passkey)}#0`), NET).expected), 0);
    expect(document.getElementById('home-address-stellar')?.textContent).toBe(want.stellar);
    expect(document.getElementById('home-address-evm')?.textContent).toBe(want.evm);
  });

  it('the API’s `409 sign_in_removed`: “This passkey no longer works here”', async () => {
    const h = await openAddresses({ login: () => refusal(409, 'sign_in_removed') });
    await h.until(() => pageText().includes('This passkey no longer works here'), 'the refusal');
  });

  it('moving the wallet out: the Tech Lead’s line before it (D1039), never Google’s or email’s', async () => {
    const h = await signedIn();
    (document.querySelector(`#home-mine-list [data-scope="${MINE}"]`) as HTMLElement).click();
    await h.page.idle();
    h.click('home-tab-move');
    await h.page.idle();
    h.click('home-export-open');
    await h.page.idle();
    expect(document.getElementById('home-export-passkey-intro')?.textContent).toBe('Confirm with your passkey first.');
    expect(pageText()).not.toContain('Google account again');
    expect(pageText()).not.toContain('sends a new code');
  });

  it('a closed sheet goes back to the start, with nothing sent', async () => {
    const h = await signedIn();
    (document.querySelector(`#home-mine-list [data-scope="${MINE}"]`) as HTMLElement).click();
    await h.page.idle();
    h.click('home-show-addresses');
    await h.page.idle();
    h.auth.refusals.push('NotAllowedError');
    h.click('home-export-start');
    await h.page.idle();
    expect(document.getElementById('home-export-start')).not.toBeNull();
    expect(h.fetches.some((f) => f.url.pathname === '/v1/home/login')).toBe(false);
  });
});

describe('reading the wallets again (security review of PR 359)', () => {
  const THIRD = 's3';
  it('a failed read on “Show more” leaves the page’s chosen words and “Try again”; Try again reads every scope still unread and places the wallet', async () => {
    let lie = false;
    const h = await signedIn({ more: [listing(THIRD)], wallets: { [MINE]: {}, [THIRD]: {} }, second: (method, a, v) => (method === 'get_identity' && lie && a.scope_id === THIRD ? { ...(v as object), opened: false } : v) });
    lie = true;
    h.click('home-more');
    await h.until(() => document.getElementById('home-problem') !== null, 'the problem');
    expect(document.getElementById('home-problem')?.textContent).toContain(HOME_TEXT.walletsFailed);
    expect(ids('#home-mine-list [data-scope]')).toEqual([MINE]);
    lie = false;
    const reads = h.nearCalls.filter((c) => c.method === 'get_identity').length;
    h.click('home-passkey-reread');
    await h.until(() => ids('#home-mine-list [data-scope]').includes(THIRD), 'the wallet placed');
    expect(document.getElementById('home-problem')).toBeNull();
    // Only the scope still unread was read again, on both providers.
    const again = h.nearCalls.filter((c) => c.method === 'get_identity').slice(reads);
    expect(new Set(again.map((c) => c.args.scope_id))).toEqual(new Set([THIRD]));
    expect(new Set(again.map((c) => c.which))).toEqual(new Set(['primary', 'second']));
  });

  it('the next read (here “Show more”) reads a scope an earlier read failed for too', async () => {
    let lie = true;
    const h = await signedIn({ more: [listing(THIRD)], wallets: { [MINE]: {}, [THIRD]: {} }, second: (method, a, v) => (method === 'get_identity' && lie && a.scope_id === OTHER ? { ...(v as object), opened: true } : v) });
    // The first list failed whole (fail closed); "Try again" there reads the first page again.
    expect(document.getElementById('home-list-failed')).not.toBeNull();
    lie = false;
    h.click('home-reload');
    await h.until(() => h.page.list === 'ready', 'the list');
    h.click('home-more');
    await h.until(() => ids('#home-mine-list [data-scope]').includes(THIRD), 'the third wallet');
    expect(ids('#home-mine-list [data-scope]').sort()).toEqual([MINE, THIRD].sort());
  });

  it('Home’s sign-in renewed with the same passkey (“Sign in again”) reads its wallets again: none kept from before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const clock = { now: T0 };
      const wallets: Opts['wallets'] = { [MINE]: {} };
      const h = await signedIn({ clock, wallets });
      expect(ids('#home-mine-list [data-scope]')).toEqual([MINE]);
      const before = h.nearCalls.filter((c) => c.method === 'get_identity').length;
      // The 15 minutes run out: the banner offers "Sign in again" and the screen stays.
      clock.now += 15 * 60_000;
      vi.advanceTimersByTime(15 * 60_000);
      await h.until(() => document.getElementById('home-sign-in-again') !== null, 'Sign in again');
      // Meanwhile the passkey's wallet in OTHER was made.
      wallets[OTHER] = {};
      h.click('home-sign-in-again');
      await h.until(() => ids('#home-mine-list [data-scope]').includes(OTHER), 'the new wallet');
      const after = h.nearCalls.filter((c) => c.method === 'get_identity').slice(before);
      expect(new Set(after.map((c) => c.args.scope_id))).toEqual(new Set([MINE, OTHER]));
    } finally {
      vi.useRealTimers();
    }
  });
});
