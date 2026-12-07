// @vitest-environment happy-dom
// Hana Home (`/home`, docs/hana-home-spec.md): the page's states, the sign-in child and its opener checks, the signed API
// call, partner strings as text only, the sign-in's end (detect, warn, lose nothing, never retry, memory only) and how
// each API refusal reads.
import { ApiError, type RelayPayload, type RelayReadResponse, decodeHomeIdentity, encryptRelayPayload, homeMessage, homeNonce, identityKeyHex, parseWindowMessage } from '@hana-id/core';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_UNNAMED_APP, HOME_UNNAMED_SITE, hasAddressShape, homeApi, homeAppName, homeSiteShown, parseHomeApps, parseHomeConfig } from '../../src/auth/home-api.ts';
import { HOME_EXPIRY_WARN_MS, HOME_TEXT, REWIND_GIVE_UP_MS, coverageText, HOME_LOGIN_LIMIT_MS, type HomePage, homeProblem, homeViewTitle, linkedAppId, startHomePage } from '../../src/auth/home-page.ts';
import { CLIENT_ID, ENV, EVIL, FakeWindow, type RemoteWindow, type TokenSigner, asWindow, crossOriginWindow, flush, pageText, remoteWindow, resetDom, tokenSigner } from './helpers.ts';

const FILES = 'https://files.hana.test';
const HOME_ENV = { ...ENV, filesOrigin: FILES };
const G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const EVM = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const T0 = 1_800_000_000_000;
const MIN = 60_000;
const XSS = '<img src=x onerror="__pwned=1"><script>__pwned=1</script>';
/** The sign-in child as Hana Home sees it: on this origin, at /login?mode=home. */
const childWindow = (): RemoteWindow => remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });

type Scope = Record<string, unknown>;
const app = (name: string, over: Record<string, unknown> = {}) => ({ appId: `app_${name.replace(/[^A-Za-z0-9]/gu, '').slice(0, 20) || 'x'}`, name, status: 'active', environment: 'live', origins: ['https://app.example'], logoUrl: null, ...over });
const scope = (scopeId: string, over: Scope = {}): Scope => ({ scopeId, mine: false, coverage: 'shared', googleClientId: CLIENT_ID, apps: [app(`App ${scopeId}`)], ...over });
const mine = (scopeId: string, over: Scope = {}): Scope => scope(scopeId, { mine: true, supportId: 'HANA-AB12-CD34', addresses: [{ chain: 'stellar', address: G }, { chain: 'evm', address: EVM }], ...over });

const json = (status: number, body: unknown, requestId = 'req_1'): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': requestId } });
const refusal = (status: number, code: string, error = 'internal words'): Response => json(status, { error, code, requestId: 'req_9' }, 'req_9');

/** Lets real crypto and promise work finish (timers are faked, setImmediate isn't). */
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
/**
 * Waits for `cond` by real time, not by a count of ticks: a sign-in's key and nonce are real WebCrypto work, which on a
 * busy machine (verify runs four packages at once) can take more than a few hundred ticks. `Date` isn't faked here.
 */
const UNTIL_MS = 10_000;
async function until(cond: () => boolean, what = 'condition'): Promise<void> {
  const deadline = Date.now() + UNTIL_MS;
  while (Date.now() < deadline) {
    if (cond()) return;
    await tick();
  }
  if (cond()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

const noChain = (): never => {
  throw new Error('Hana Home read NEAR without the user opening a wallet');
};

interface Call {
  url: URL;
  header: string | null;
}

interface Harness {
  win: FakeWindow;
  page: HomePage;
  child: RemoteWindow;
  calls: Call[];
  /** Calls to `/v1/home/apps` only. */
  appCalls(): Call[];
  /** Calls to `/v1/home/profile` and `/v1/home/name-sharing` ("Your name", home-profile.ts). */
  nameCalls(): Call[];
  /** What those calls answer. */
  nameAnswer: (url: URL, body: string | null) => Response | Promise<Response>;
  /** Calls to `/v1/home/devices` ("Devices and auto-approve", home-devices.ts), and what they answer. */
  deviceCalls(): Call[];
  devicesAnswer: (url: URL) => Response | Promise<Response>;
  /** What the next `/v1/home/apps` calls answer, by the request's query. */
  answer: (url: URL) => Response | Promise<Response>;
  config: () => Response | Promise<Response>;
  relayReads: { relayId: string; readKey: string }[];
  /** Resolves the pending relay read with `payload`, encrypted as the callback page would. */
  relay(payload: RelayPayload | ((params: Record<string, unknown>) => Promise<RelayPayload> | RelayPayload)): Promise<void>;
  relayFail(err: unknown): void;
  token(over?: Record<string, unknown>): (params: Record<string, unknown>) => Promise<RelayPayload>;
  clipboard: { writeText: Mock<(text: string) => Promise<void>> };
  click(id: string): void;
  /** The whole sign-in, from the click to the list on screen. */
  signIn(sub?: string, button?: string): Promise<void>;
  /** The same, without waiting for what the page does next (a request may still be on its way). */
  signInStart(sub?: string, button?: string): Promise<void>;
  hello(): void;
  params(): Record<string, unknown>;
}

let now = T0;
let signer: TokenSigner;
let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];

function start(opts: { search?: string; isGesture?: boolean; framed?: boolean; opener?: RemoteWindow; clipboard?: null; config?: () => Response; view?: (signer: string, method: string, args: unknown) => Promise<unknown> } = {}): Harness {
  const independentViews = opts.view ? (s: string) => ({ primary: (m: string, a: unknown) => opts.view!(s, `primary:${m}`, a), second: (m: string, a: unknown) => opts.view!(s, `second:${m}`, a) }) : noChain;
  const win = new FakeWindow('/home', opts.search ?? '');
  if (opts.framed) win.top = {};
  if (opts.opener) win.opener = asWindow(opts.opener);
  let child = childWindow();
  win.openResult = child;
  const calls: Call[] = [];
  const relayReads: { relayId: string; readKey: string }[] = [];
  let relayResolve: ((v: RelayReadResponse) => void) | null = null;
  let relayReject: ((e: unknown) => void) | null = null;
  const h = {
    win,
    calls,
    relayReads,
    answer: (_url: URL): Response | Promise<Response> => json(200, { scopes: [], nextCursor: null }),
    config: opts.config ?? ((): Response | Promise<Response> => json(200, { serverTimeMs: now, signer: ENV.signer, sharedGoogleClientId: CLIENT_ID, exitGoogleClientId: null })),
    clipboard: { writeText: vi.fn(async (_text: string) => {}) },
    nameAnswer: (): Response => json(200, { name: null, shares: [], more: false, app: null }),
    devicesAnswer: (): Response => json(200, { scopes: [], nextCursor: null }),
  } as unknown as Harness;
  Object.defineProperty(h, 'child', { get: () => child });
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const header = new Headers(init?.headers).get('x-hana-home');
    calls.push({ url, header });
    if (url.pathname === '/v1/home/config') return h.config();
    if (url.pathname === '/v1/home/apps') return h.answer(url);
    if (url.pathname === '/v1/home/profile' || url.pathname === '/v1/home/name-sharing') return h.nameAnswer(url, init?.body ? new TextDecoder().decode(init.body as Uint8Array) : null);
    if (url.pathname === '/v1/home/devices') return h.devicesAnswer(url);
    throw new Error(`Unexpected fetch ${url.pathname}`);
  });
  h.appCalls = () => calls.filter((c) => c.url.pathname === '/v1/home/apps');
  h.nameCalls = () => calls.filter((c) => c.url.pathname === '/v1/home/profile' || c.url.pathname === '/v1/home/name-sharing');
  h.deviceCalls = () => calls.filter((c) => c.url.pathname === '/v1/home/devices');
  h.page = startHomePage({
    win,
    env: HOME_ENV,
    api: homeApi(ENV.apiUrl, fetchFn as unknown as typeof fetch),
    relay: {
      readRelay: (relayId, readKey) => {
        relayReads.push({ relayId, readKey });
        return new Promise<RelayReadResponse>((resolve, reject) => {
          relayResolve = resolve;
          relayReject = reject;
        });
      },
    },
    // Listing and viewing read no chain: any NEAR read in these tests is a failure (opening a wallet is home-export.test.ts).
    // "Ways to sign in" reads its two views on both providers only when asked (`opts.view`, named `primary:` or `second:`).
    near: { getSession: noChain, txOutcome: noChain, view: noChain, independent: independentViews },
    jwks: async (kid) => (kid === signer.jwk.kid ? signer.jwk : null),
    deviceNow: () => now,
    sleep: async () => {},
    ...(opts.isGesture === false ? {} : { isGesture: () => true }),
    clipboard: opts.clipboard === null ? null : h.clipboard,
  });
  h.click = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id} on the page: ${pageText()}`);
    (el as HTMLElement).click();
  };
  h.params = () => {
    const sent = child.received.at(-1);
    if (!sent) throw new Error('Nothing was posted to the child');
    return sent as Record<string, unknown>;
  };
  h.hello = () => win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, child);
  h.relay = async (payload) => {
    await until(() => relayResolve !== null, 'a relay read');
    const p = h.params();
    const value = await encryptRelayPayload(p.relayKey as Uint8Array, p.relayId as string, typeof payload === 'function' ? await payload(p) : payload);
    const resolve = relayResolve as unknown as (v: RelayReadResponse) => void;
    relayResolve = null;
    resolve({ ...value, serverTimeMs: now });
  };
  h.relayFail = (err) => {
    const reject = relayReject as unknown as (e: unknown) => void;
    relayResolve = null;
    relayReject = null;
    reject(err);
  };
  h.token =
    (over = {}) =>
    async (p) => ({ idToken: await signer.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 'sub-1', nonce: p.nonce, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600, ...over }) });
  h.signInStart = async (sub = 'sub-1', button = 'home-sign-in') => {
    child = childWindow();
    win.openResult = child;
    h.click(button);
    await until(() => h.page.awaitingChild, 'the sign-in to be prepared');
    h.hello();
    await h.relay(h.token({ sub }));
  };
  h.signIn = async (sub = 'sub-1', button = 'home-sign-in') => {
    await h.signInStart(sub, button);
    await h.page.idle();
  };
  return h;
}

/** A started page, past `GET /v1/home/config`. */
async function ready(opts: Parameters<typeof start>[0] = {}): Promise<Harness> {
  const h = start(opts);
  await h.page.idle();
  return h;
}

beforeEach(async () => {
  resetDom();
  window.localStorage.clear();
  now = T0;
  signer ??= await tokenSigner();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  delete (window as unknown as Record<string, unknown>).__pwned;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Moves the clock and the timers together. */
function advance(ms: number): void {
  now += ms;
  vi.advanceTimersByTime(ms);
}

async function verifiedHeader(call: Call) {
  const header = decodeHomeIdentity(call.header as string);
  if (!header) throw new Error('x-hana-home did not parse');
  const key = await crypto.subtle.importKey('raw', header.key as BufferSource, { name: 'Ed25519' }, false, ['verify']);
  const message = homeMessage({ signer: ENV.signer, counter: header.counter, method: 'GET', path: call.url.pathname + call.url.search, body: new Uint8Array(0) });
  return { header, signed: await crypto.subtle.verify({ name: 'Ed25519' }, key, header.sig as BufferSource, message as BufferSource) };
}

describe('start', () => {
  it('reads the config and offers Google, with nothing else fetched', async () => {
    const h = await ready();
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.session).toBe('none');
    expect(h.calls.map((c) => c.url.pathname)).toEqual(['/v1/home/config']);
    expect(h.calls[0]?.header).toBeNull();
    expect(document.getElementById('home-sign-in')?.textContent).toBe('Continue with Google');
    expect(document.getElementById('home-title')?.textContent).toBe('Passport Home');
  });

  it('refuses to run framed, and fetches nothing', async () => {
    const h = await ready({ framed: true });
    expect(h.page.stage).toBe('stopped');
    expect(h.calls).toEqual([]);
    expect(pageText()).toContain('can’t run inside another page');
    expect(h.win.listenerCount('message')).toBe(0);
  });

  it('drops its opener at load and takes no message from it', async () => {
    const opener = remoteWindow();
    const h = await ready({ opener });
    expect(h.win.opener).toBeNull();
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, opener);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, EVIL, opener);
    expect(opener.received).toEqual([]);
    expect(h.win.opened).toEqual([]);
    expect(h.page.stage).toBe('signed_out');
  });

  it.each([
    ['the config can’t be read', () => refusal(503, 'rate_limiter_unavailable'), 'rate_limiter_unavailable'],
    ['no sign-in client is in force', () => json(200, { serverTimeMs: T0, signer: ENV.signer, sharedGoogleClientId: null, exitGoogleClientId: null }), 'no_google_client'],
    ['the API names another signer', () => json(200, { serverTimeMs: T0, signer: 'other-signer.testnet', sharedGoogleClientId: CLIENT_ID, exitGoogleClientId: null }), 'config_mismatch'],
    ['the answer is malformed', () => json(200, { serverTimeMs: 'soon', signer: ENV.signer, sharedGoogleClientId: CLIENT_ID }), 'bad_response'],
  ])('is unavailable when %s, and reads again only on a click', async (_, config, code) => {
    const h = start({ config });
    await h.page.idle();
    expect(h.page.stage).toBe('unavailable');
    expect(h.page.errorCode).toBe(code);
    expect(document.getElementById('home-sign-in')).toBeNull();
    advance(30 * MIN);
    await h.page.idle();
    expect(h.calls).toHaveLength(1);
    h.config = () => json(200, { serverTimeMs: now, signer: ENV.signer, sharedGoogleClientId: CLIENT_ID, exitGoogleClientId: null });
    h.click('home-retry');
    await h.page.idle();
    expect(h.page.stage).toBe('signed_out');
    expect(h.calls).toHaveLength(2);
  });

  it('acts only on real clicks', async () => {
    const h = await ready({ isGesture: false });
    h.click('home-sign-in');
    expect(h.win.opened).toEqual([]);
    expect(h.page.stage).toBe('signed_out');
  });
});

describe('sign-in', () => {
  it('opens the child in the click, at /login?mode=home', async () => {
    const h = await ready();
    h.click('home-sign-in');
    expect(h.win.opened).toHaveLength(1);
    expect(h.win.opened[0]?.url).toBe(`${ENV.authOrigin}/login?mode=home`);
    expect(h.win.opened[0]?.target).toMatch(/^hana-home-login-[0-9a-f]{32}$/u);
    expect(h.page.stage).toBe('signing_in');
    expect(pageText()).toContain('Finish signing in with Google in the other window.');
    await until(() => h.page.awaitingChild);
  });

  it('says so when the browser blocks the window', async () => {
    const h = await ready();
    h.win.openResult = null;
    h.click('home-sign-in');
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.errorCode).toBe('popup_blocked');
    expect(pageText()).toContain('blocked the sign-in window');
  });

  it('answers only its own child’s hello, once, with a nonce that commits to this sign-in’s key', async () => {
    const h = await ready();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    const stranger = childWindow();
    // Another window, another origin, another message: none is answered.
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, stranger);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.vaultOrigin, h.child);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, EVIL, h.child);
    h.win.message({ v: 1, t: 'hana:export-hello' }, ENV.authOrigin, h.child);
    h.win.message({ v: 1, t: 'hana:auth-hello', extra: 1 }, ENV.authOrigin, h.child);
    expect(h.child.received).toEqual([]);
    expect(stranger.received).toEqual([]);

    h.hello();
    expect(h.child.postMessage).toHaveBeenCalledTimes(1);
    expect(h.child.postMessage.mock.calls[0]?.[1]).toBe(ENV.authOrigin);
    const params = parseWindowMessage(h.child.received[0], ['hana:home-params']);
    expect(params).not.toBeNull();
    if (!params) return;
    expect(params.signer).toBe(ENV.signer);
    expect(params.clientId).toBe(CLIENT_ID);
    expect(params.expiresAtMs).toBe(T0 + 15 * MIN);
    expect(params.nonce).toBe(homeNonce({ signer: ENV.signer, homePublicKey: params.homePublicKey, expiresAtMs: params.expiresAtMs, salt: params.salt }));
    // No token, no private key: the message has exactly the fields above (parseWindowMessage is strict).
    h.hello();
    h.hello();
    expect(h.child.postMessage).toHaveBeenCalledTimes(1);
    // The page's own copy of what it posted no longer holds the relay key.
    expect(Array.from((h.child.postMessage.mock.calls[0]?.[0] as { relayKey: Uint8Array }).relayKey).every((b) => b === 0)).toBe(true);
  });

  it('signs in, then lists with a request the API’s gate would accept', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1')], nextCursor: null });
    await h.signIn();
    expect(h.page.stage).toBe('signed_in');
    expect(h.page.session).toBe('active');
    expect(h.page.list).toBe('ready');
    expect(h.child.closed).toBe(true);
    expect(h.appCalls()).toHaveLength(1);
    const call = h.appCalls()[0] as Call;
    expect(call.url.search).toBe('');
    const { header, signed } = await verifiedHeader(call);
    expect(signed).toBe(true);
    expect(header.expiresAtMs).toBe(T0 + 15 * MIN);
    expect(header.counter).toBe(1);
    const claims = JSON.parse(Buffer.from(header.jwt.split('.')[1] as string, 'base64url').toString()) as { nonce: string };
    expect(claims.nonce).toBe(homeNonce({ signer: ENV.signer, homePublicKey: header.key, expiresAtMs: header.expiresAtMs, salt: header.salt }));
    expect(pageText()).toContain('App s1');
    // Who is signed in is in the top bar, outside the page's content (D888).
    expect(document.getElementById('home-account')?.textContent).toContain('Signed in with Google');
  });

  it.each([
    ['a token for another nonce', (h: Harness) => h.token({ nonce: 'x'.repeat(43) }), 'token_invalid'],
    ['a token for another client', (h: Harness) => h.token({ aud: 'partner-client.apps.googleusercontent.com' }), 'token_invalid'],
    ['a token with an email claim', (h: Harness) => h.token({ email: 'a@b.example' }), 'token_has_pii'],
    ['an expired token', (h: Harness) => h.token({ exp: Math.floor(T0 / 1000) - 3600, iat: Math.floor(T0 / 1000) - 7200 }), 'token_invalid'],
    ['an email-issuer token', () => ({ idToken: '{"payload":"e30","signatures":[]}' }), 'token_invalid'],
    ['a token with an access token beside it', (h: Harness) => async (p: Record<string, unknown>) => ({ ...(await h.token()(p)), accessToken: 'ya29.x' }), 'token_invalid'],
    ['Google’s cancel', () => ({ error: 'access_denied' }), 'login_cancelled'],
    ['another Google error', () => ({ error: 'server_error' }), 'google_error'],
  ] as const)('refuses %s and stays signed out', async (_, payload, code) => {
    const h = await ready();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    h.hello();
    await h.relay(payload(h) as never);
    await h.page.idle();
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.session).toBe('none');
    expect(h.page.errorCode).toBe(code);
    expect(h.appCalls()).toEqual([]);
    expect(document.getElementById('home-sign-in')).not.toBeNull();
  });

  it('answers no hello from its child at any other address, or one whose address it can’t read', async () => {
    for (const location of [{ pathname: '/login', search: '?mode=export' }, { pathname: '/login', search: '' }, { pathname: '/export', search: '?mode=home' }, { pathname: '/login/callback', search: '?mode=home' }, { pathname: '/home', search: '' }]) {
      resetDom();
      const h = await ready();
      h.win.openResult = remoteWindow({ location: location as never });
      h.click('home-sign-in');
      await until(() => h.page.awaitingChild);
      const child = h.win.openResult as RemoteWindow;
      h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, child);
      expect(child.received, JSON.stringify(location)).toEqual([]);
      expect(h.page.awaitingChild).toBe(true);
    }
    resetDom();
    const h = await ready();
    const cross = crossOriginWindow();
    h.win.openResult = cross;
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, cross);
    expect(cross.received).toEqual([]);
  });

  it('offers a new attempt when the child closes before it connects', async () => {
    const h = await ready();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    h.child.closed = true;
    vi.advanceTimersByTime(600);
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.errorCode).toBe('login_cancelled');
    // The hello of a window that is no longer this sign-in's is not answered.
    h.hello();
    expect(h.child.received).toEqual([]);
  });

  it('Cancel ends the attempt; a late answer changes nothing', async () => {
    const h = await ready();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    h.hello();
    const late = h.relay(h.token());
    h.click('home-cancel');
    expect(h.page.stage).toBe('signed_out');
    expect(h.child.closed).toBe(true);
    await late;
    await h.page.idle();
    expect(h.page.stage).toBe('signed_out');
    expect(h.appCalls()).toEqual([]);
  });

  it('gives up after the time limit', async () => {
    const h = await ready();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    h.hello();
    await until(() => h.relayReads.length === 1);
    now += HOME_LOGIN_LIMIT_MS + 1000;
    h.relayFail(new Error('network'));
    await h.page.idle();
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.errorCode).toBe('login_timeout');
  });

  it('a relay slot that is gone ends the attempt', async () => {
    const h = await ready();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild);
    h.hello();
    await until(() => h.relayReads.length === 1);
    h.relayFail(new ApiError(410, 'relay_gone', 'gone', null, null));
    await h.page.idle();
    expect(h.page.errorCode).toBe('token_invalid');
  });
});

describe('your apps', () => {
  const LIST = () =>
    json(200, {
      scopes: [
        mine('s1', { apps: [app('Sodax'), app('Sodax Earn', { status: 'suspended' })] }),
        mine('s2', { coverage: 'exit', apps: [app('Old Exchange', { status: 'deleted', origins: [] })], addresses: [], supportId: undefined }),
        scope('s3', { coverage: 'partner_client' }),
        scope('s4', { coverage: 'none' }),
        scope('s5', { coverage: 'unknown', googleClientId: null }),
        scope('s6', { coverage: 'hana_client', apps: [app('Sandbox', { environment: 'test' })] }),
      ],
      nextCursor: 's6',
    });

  it('shows the user’s own apps first, each with its coverage, state and origin', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    // D893: the view's h1 is "Your wallets"; "Your account" and "Other apps" follow it.
    expect([...document.querySelectorAll('#app h1, #app h2, #app h3')].map((x) => `${x.tagName} ${x.textContent}`)).toEqual(['H1 Your wallets', 'H2 Your account', 'H2 Other apps']);
    expect(document.title).toBe('Your wallets – Passport Home');
    // The user's own wallets under "Your wallets", the others under "Other apps" (after the search).
    expect([...document.querySelectorAll('#home-mine .home-row')].map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's2']);
    expect([...document.querySelectorAll('#home-others .home-row')].map((c) => c.getAttribute('data-scope'))).toEqual(['s3', 's4', 's5', 's6']);
    const cards = [...document.querySelectorAll('.home-row[data-scope]')];
    expect(cards.map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    // A row names every app that shares the wallet, with their state, and where the first runs (quieter, D893).
    expect([...(cards[0]?.querySelectorAll('.home-row-name') ?? [])].map((x) => x.textContent)).toEqual(['Sodax', 'Sodax Earn']);
    expect(cards[0]?.querySelector('.home-row-sub')?.textContent).toBe('https://app.example and 1 more website');
    expect(cards[0]?.getAttribute('aria-label')).toBe('Sodax, Sodax Earn (Paused), Safe if the apps close');
    expect(cards[5]?.getAttribute('aria-label')).toBe('Sandbox (Test app), Safe if the app closes');
    // Every row has a tile: a neutral placeholder where the app has no logo.
    expect(cards.every((c) => c.querySelector('.home-tile > svg.ic') !== null && c.querySelector('.home-tile')?.getAttribute('aria-hidden') === 'true')).toBe(true);
    const badgeOf = (id: string) => document.querySelector(`.home-row[data-scope="${id}"] > .badge`)?.textContent;
    expect(badgeOf('s1')).toBe('Safe if the apps close');
    expect(badgeOf('s2')).toBe('Safe if the app closes');
    expect(badgeOf('s3')).toBe('Needs the app');
    expect(badgeOf('s4')).toBe('Can’t be opened here');
    // An app where the user has no wallet is never called theirs, or "available".
    expect(badgeOf('s6')).toBe('Safe if the app closes');
    expect(badgeOf('s5')).toBe('Not checked yet');
    expect(cards[0]?.textContent).toContain('Sodax Earn');
    expect(cards[0]?.textContent).toContain('Paused');
    expect(cards[1]?.textContent).toContain('Closed');
    expect(cards[5]?.textContent).toContain('Test app');
    expect(cards[0]?.textContent).toContain('https://app.example');
    expect(document.getElementById('home-more')).not.toBeNull();
    // No internal word reaches the page.
    for (const word of ['scope', 'coverage', 'shared', 'exit', 'hana_client', 'partner_client', 'derive', 'nonce', 'identity']) expect(pageText().toLowerCase()).not.toContain(word);
  });

  it('every coverage has a badge and a sentence', () => {
    for (const c of ['shared', 'hana_client', 'exit', 'partner_client', 'email', 'none', 'unknown'] as const) {
      for (const own of [true, false]) {
        const t = coverageText(c, own);
        expect(t.badge.length).toBeGreaterThan(3);
        expect(t.detail.length).toBeGreaterThan(20);
        // No promise of an action the page doesn't offer, and nothing called "your wallet" where Hana knows of none.
        expect(`${t.badge} ${t.question} ${t.detail}`).not.toMatch(/\b(?:export|move|open|recover|available)\b/iu);
        if (!own) expect(`${t.question} ${t.detail}`).not.toMatch(/this wallet|your wallet/iu);
      }
    }
  });

  it('says so when the account has no app yet, and still lets the user search', async () => {
    const h = await ready();
    await h.signIn();
    expect(document.getElementById('home-empty')?.textContent).toBe('No wallets yetYou don’t have a wallet with this Google account yet. A wallet appears here after you sign in to an app with Journear.');
    expect(document.querySelectorAll('.home-row[data-scope]')).toHaveLength(0);
    expect(document.getElementById('home-search')).not.toBeNull();
    // D893: "Other apps" says it has none to list, in the same pattern.
    expect(document.getElementById('home-others-empty')?.textContent).toBe('No other apps listedSome apps appear only when you search for their whole name.');
    expect(document.getElementById('home-others-empty')?.classList.contains('jp-empty')).toBe(true);
  });

  it('D925: a wallet several partners’ apps share says the company behind them can see which they use, and labels its Support ID as Journear’s own', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { apps: [app('Sodax'), app('Stamp Rally')], sharedScope: true }), mine('s2', { apps: [app('Old Exchange')] })], nextCursor: null });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(document.getElementById('home-shared-seen')?.textContent).toBe('The company behind these apps can see which of them you use with this wallet.');
    const support = document.getElementById('home-support-id')!.closest('.home-support')!;
    expect(support.querySelector('h2')?.textContent).toBe('Journear Support ID');
    expect(document.getElementById('home-support-line')?.textContent).toBe('Give this only to Journear support, not to an app’s support team. If an app’s support team asks for your Support ID, give them the one that app shows you.');
  });

  it('D925 after PR 153’s review: a shared wallet with one app has no “which of them” line (its Support ID is still labelled)', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { apps: [app('Sodax')], sharedScope: true })], nextCursor: null });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(document.getElementById('home-shared-seen')).toBeNull();
    expect(document.getElementById('home-support-id')!.closest('.home-support')!.querySelector('h2')?.textContent).toBe('Journear Support ID');
  });

  it('D925: an ordinary wallet keeps the usual Support ID words and has no line about the company behind its apps', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s2', { apps: [app('Old Exchange')] })], nextCursor: null });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s2"]') as HTMLElement).click();
    expect(document.getElementById('home-shared-seen')).toBeNull();
    expect(document.getElementById('home-support-id')!.closest('.home-support')!.querySelector('h2')?.textContent).toBe('Support ID');
    expect(document.getElementById('home-support-line')?.textContent).toBe('Give this to the app’s support team if you need help. It doesn’t reveal your email or your Google account.');
  });

  it('opens an app’s page: addresses hidden (D967), no explorer link, the Support ID, copy', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(h.page.openScope).toBe('s1');
    expect(h.page.view).toBe('wallet');
    expect(document.getElementById('home-app-title')?.tagName).toBe('H1');
    expect(document.getElementById('home-app-title')?.textContent).toBe('Wallet details');
    expect(document.title).toBe('Wallet details – Passport Home');
    expect(document.activeElement?.id).toBe('home-app-title');
    expect(document.getElementById('home-app-label')?.textContent).toBe('Apps that use this wallet');
    expect([...document.querySelectorAll('.home-app-all .home-app-name strong')].map((x) => x.textContent)).toEqual(['Sodax', 'Sodax Earn']);
    // D967: the addresses on record are the API's word: hidden, with no Copy and no link, until the wallet is opened here.
    expect(document.getElementById('home-address-hidden-stellar')?.textContent).toBe('Stellar: hidden');
    expect(document.getElementById('home-address-hidden-evm')?.textContent).toBe('Ethereum-style (Ethereum and similar networks): hidden');
    expect(document.documentElement.outerHTML).not.toContain(G.slice(0, 6));
    expect(document.documentElement.outerHTML).not.toContain(EVM.slice(-4));
    expect(document.getElementById('home-address-stellar')).toBeNull();
    expect(document.getElementById('home-copy-stellar')).toBeNull();
    expect(document.getElementById('home-support-id')?.textContent).toBe('HANA-AB12-CD34');
    // PR 122's review: a wallet two apps use reads "these apps".
    expect(pageText()).toContain('If these apps shut down, you can still sign in to this wallet through Journear.');
    expect(document.querySelector('#home-coverage .sr-only')?.textContent).toBe('Does this wallet need these apps? No. ');
    expect([...document.querySelectorAll('#app a')]).toHaveLength(0);
    // Opening a page whose coverage is known reads nothing.
    expect(h.appCalls()).toHaveLength(1);

    h.click('home-copy-support');
    await h.page.idle();
    expect(h.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(h.clipboard.writeText).toHaveBeenLastCalledWith('HANA-AB12-CD34');
    // A copy that worked is a toast (D765), outside the page's content; the inline status line stays empty.
    expect([...document.querySelectorAll('.home-toasts .jp-toast')].map((t) => t.textContent)).toEqual(['Copied the Support ID.']);
    expect(document.querySelector('.home-toasts .jp-toast')?.getAttribute('role')).toBe('status');
    expect(document.getElementById('home-copied')?.textContent).toBe('');

    h.click('home-back');
    expect(h.page.openScope).toBeNull();
    expect(h.page.view).toBe('front');
    expect(document.querySelectorAll('.home-row[data-scope]')).toHaveLength(6);
    // Back on the front page, focus is on the row the user opened.
    expect(document.activeElement?.getAttribute('data-scope')).toBe('s1');
  });

  it('D765: a copy the browser refuses stays on the page (the user must copy by hand), never as a toast; sign-out clears the toasts', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    h.click('home-copy-support');
    await h.page.idle();
    expect(document.getElementById('home-copied')?.textContent).toBe('This browser didn’t allow the copy. Select the Support ID and copy it yourself.');
    expect(document.querySelectorAll('.home-toasts .jp-toast')).toHaveLength(0);
    h.click('home-copy-support');
    await h.page.idle();
    // A copy that works clears the hand-copy line and says so in a toast instead.
    expect(document.getElementById('home-copied')?.textContent).toBe('');
    expect(document.querySelectorAll('.home-toasts .jp-toast')).toHaveLength(1);
    h.click('home-sign-out');
    expect(document.querySelectorAll('.home-toasts .jp-toast')).toHaveLength(0);
    // The stack is outside the page's content, so a redraw of #app never drops it.
    expect(document.querySelector('.home-toasts')?.closest('#app')).toBeNull();
  });

  it('D765: the empty list is the system’s empty state; the signed-out screen offers Google as the one primary provider', async () => {
    const h = await ready();
    expect(document.getElementById('home-sign-in')?.className).toBe('jp-provider primary');
    expect(document.getElementById('home-title')?.textContent).toBe('Passport Home');
    await h.signIn();
    expect(document.getElementById('home-empty')?.classList.contains('jp-empty')).toBe(true);
  });

  it('names a NEAR account on record, hidden like the others (D967); a listing without one says so plainly (D755)', async () => {
    const NEAR = 'ab'.repeat(32);
    const h = await ready();
    h.answer = () =>
      json(200, {
        // The answer's order doesn't matter: Stellar, EVM, then NEAR. A malformed NEAR id is left out.
        scopes: [mine('s1', { addresses: [{ chain: 'near', address: NEAR }, { chain: 'stellar', address: G }, { chain: 'evm', address: EVM }] }), mine('s2', { addresses: [{ chain: 'stellar', address: G }, { chain: 'near', address: 'alice.testnet' }] })],
        nextCursor: null,
      });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    // Stellar, EVM, then NEAR, whatever the answer's order.
    expect([...document.querySelectorAll('.home-address-hidden')].map((x) => [x.id, x.textContent])).toEqual([
      ['home-address-hidden-stellar', 'Stellar: hidden'],
      ['home-address-hidden-evm', 'Ethereum-style (Ethereum and similar networks): hidden'],
      ['home-address-hidden-near', 'NEAR: hidden'],
    ]);
    expect(document.getElementById('home-address-near')).toBeNull();
    expect(document.getElementById('home-no-near')).toBeNull();
    expect([...document.querySelectorAll('#app a')]).toHaveLength(0);
    expect(document.querySelectorAll('[id^="home-copy-"]:not(#home-copy-support)')).toHaveLength(0);
    for (const full of [G, EVM, NEAR]) expect(document.documentElement.outerHTML).not.toContain(full.slice(-6));
    expect(document.documentElement.outerHTML).not.toContain('abab');
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s2"]') as HTMLElement).click();
    expect(document.getElementById('home-address-hidden-near')).toBeNull();
    expect(document.getElementById('home-no-near')?.textContent).toBe('No NEAR account on record here yet. It appears after you next sign in to this app, if the app uses NEAR.');
    expect(pageText()).not.toContain('alice.testnet');
  });

  it('shows no Support ID and no address where the API gave none', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s2"]') as HTMLElement).click();
    expect(document.getElementById('home-app-title')?.textContent).toBe('Wallet details');
    expect(document.getElementById('home-app-label')?.textContent).toBe('App that uses this wallet');
    expect(document.querySelector('.home-app-all')?.textContent).toBe('App that uses this walletOld ExchangeClosed');
    expect(document.querySelector('#home-coverage .sr-only')?.textContent).toBe('Does this wallet need the app? No. ');
    expect(document.getElementById('home-support-id')).toBeNull();
    expect(pageText()).not.toContain('Support ID');
    expect(document.getElementById('home-no-address')?.textContent).toBe('Journear has no address on record for this wallet yet.');
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s4"]') as HTMLElement).click();
    // An app where the user has no wallet keeps "App details" and its label (D893: "wallet" only for the user's own).
    expect(document.getElementById('home-app-title')?.textContent).toBe('App details');
    expect(document.title).toBe('App details – Passport Home');
    expect(document.getElementById('home-app-label')?.textContent).toBe('App');
    expect(document.getElementById('home-no-address')?.textContent).toBe('Journear has no wallet on record for this Google account in this app.');
    expect(pageText()).toContain('If the app still runs, use the app itself.');
  });

  it('checks an unchecked app once when its page opens: the user’s own by its id, another by its app', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { coverage: 'unknown' }), scope('s5', { coverage: 'unknown' })], nextCursor: null });
    await h.signIn();
    h.answer = (url) => json(200, { scopes: [url.searchParams.has('scopeId') ? mine('s1', { coverage: 'shared' }) : scope('s5', { coverage: 'none' })], nextCursor: null });
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    await h.page.idle();
    expect(h.appCalls().at(-1)?.url.search).toBe('?scopeId=s1');
    expect(document.querySelector('#home-coverage .badge')?.textContent).toBe('Safe if the app closes');
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s5"]') as HTMLElement).click();
    await h.page.idle();
    expect(h.appCalls().at(-1)?.url.search).toBe('?appId=app_Apps5');
    expect(document.querySelector('#home-coverage .badge')?.textContent).toBe('Can’t be opened here');
    expect(h.appCalls()).toHaveLength(3);
  });

  it('searches by name: too short a term sends nothing; results replace the list until cleared', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const input = document.getElementById('home-search') as HTMLInputElement;
    input.value = ' a ';
    input.dispatchEvent(new Event('input'));
    h.click('home-search-go');
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(1);
    expect(h.page.errorCode).toBe('search_term');

    h.answer = () => json(200, { scopes: [scope('s9', { apps: [app('Quiet Bank')] })], nextCursor: null });
    const again = document.getElementById('home-search') as HTMLInputElement;
    again.value = ' Quiet Bank ';
    again.dispatchEvent(new Event('input'));
    h.click('home-search-go');
    await h.page.idle();
    expect(h.appCalls().at(-1)?.url.search).toBe('?q=Quiet+Bank');
    expect(document.getElementById('home-results-title')?.textContent).toBe('Results for Quiet Bank');
    expect(document.querySelector('#home-results .home-row')?.getAttribute('data-scope')).toBe('s9');
    // The results take the list's place under "Other apps" until cleared.
    expect(document.getElementById('home-results')?.closest('#home-others')).not.toBeNull();
    expect(document.getElementById('home-others-list')).toBeNull();

    h.click('home-search-clear');
    expect(document.getElementById('home-results')).toBeNull();
    expect(document.getElementById('home-others-list')).not.toBeNull();
    expect((document.getElementById('home-search') as HTMLInputElement).value).toBe('');
  });

  it('Show more reads the next page and adds to the list', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    h.answer = () => json(200, { scopes: [scope('s7'), scope('s3')], nextCursor: null });
    h.click('home-more');
    await h.page.idle();
    expect(h.appCalls().at(-1)?.url.search).toBe('?cursor=s6');
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7']);
    expect(document.getElementById('home-more')).toBeNull();
    const counters = await Promise.all(h.appCalls().map(async (c) => (await verifiedHeader(c)).header.counter));
    expect(counters).toEqual([1, 2]);
  });

  it('a partner’s link to an app that isn’t the user’s shows their own list first, with the app under Hana’s notice', async () => {
    expect(linkedAppId('?appId=app_abc123')).toBe('app_abc123');
    for (const bad of ['', '?appId=', '?appId=abc', '?appId=app_a&x=1', '?appId=app_a&appId=app_b', '?scopeId=s1', '?appId=app_%3Cb%3E']) expect(linkedAppId(bad)).toBeNull();
    const h = await ready({ search: '?appId=app_quiet1' });
    h.answer = (url) => (url.searchParams.get('appId') === 'app_quiet1' ? json(200, { scopes: [scope('s8', { apps: [app('Quiet Bank', { appId: 'app_quiet1' })] })], nextCursor: null }) : json(200, { scopes: [mine('s1')], nextCursor: null }));
    await h.signIn();
    expect(h.appCalls().map((c) => c.url.search)).toEqual(['', '?appId=app_quiet1']);
    // The partner's words are never the landing screen: the user's own apps come first, nothing is opened.
    expect(h.page.openScope).toBeNull();
    expect([...document.querySelectorAll('#home-content h1, #home-content h2')].map((x) => x.textContent)).toEqual(['Your wallets', 'The app from your link', 'Your account', 'Other apps']);
    expect(document.querySelector('#home-linked .note')?.textContent).toContain('Journear has no wallet on record for this Google account in it.');
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's8']);
    expect(document.querySelector('#home-linked .home-row > .badge')?.textContent).toBe('Safe if the app closes');
    // The link's parameter is an app id, never anything of the user's; the page changed no URL.
    expect(h.win.replaced).toEqual([]);
    expect(h.win.location.assigned).toEqual([]);
  });
});

describe('a wallet used on more apps than one answer carries (D922, PR 150’s review)', () => {
  const many = (n: number, prefix = 'Partner', over: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => app(`${prefix} ${String(i + 1).padStart(3, '0')}`, over));

  it('the row says how many more; the wallet’s page says so and “Show all apps” asks for the full answer, then shows every app; the row still names 10', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { apps: many(10), appsTotal: 25, appsOpen: 25 })], nextCursor: null });
    await h.signIn();
    const row = document.querySelector('.home-row[data-scope="s1"]') as HTMLElement;
    expect(row.querySelectorAll('.home-row-name')).toHaveLength(10);
    expect(row.querySelector('.home-row-more')?.textContent).toBe(' and 15 more apps');
    expect(row.getAttribute('aria-label')).toMatch(/Partner 010, and 15 more apps, Safe if the apps close$/u);
    row.click();
    expect(document.querySelectorAll('.home-app-all .home-app')).toHaveLength(10);
    expect(document.getElementById('home-more-apps')?.textContent).toBe('This wallet is also used on 15 more apps.');
    // Journear's words sit under the partner's box, never inside it.
    expect(document.querySelector('.home-app-all #home-more-apps')).toBeNull();
    h.answer = (url) => json(200, { scopes: url.searchParams.get('scopeId') === 's1' && url.searchParams.get('all') === '1' ? [mine('s1', { apps: many(25), appsTotal: 25, appsOpen: 25 })] : [], nextCursor: null });
    h.click('home-more-apps-button');
    await h.page.idle();
    expect((h.appCalls().at(-1) as Call).url.search).toBe('?scopeId=s1&all=1');
    expect(document.querySelectorAll('.home-app-all .home-app')).toHaveLength(25);
    expect(document.getElementById('home-more-apps')).toBeNull();
    expect(document.getElementById('home-more-apps-button')).toBeNull();
    // Focus on the first app it added.
    expect(document.activeElement?.textContent).toContain('Partner 011');
    // Back on the list, the row is the fresher copy, and still names 10 and counts the rest.
    h.click('home-back');
    const again = document.querySelector('.home-row[data-scope="s1"]') as HTMLElement;
    expect(again.querySelectorAll('.home-row-name')).toHaveLength(10);
    expect(again.querySelector('.home-row-more')?.textContent).toBe(' and 15 more apps');
    expect(again.getAttribute('aria-label')).toMatch(/Partner 010, and 15 more apps, /u);
  });

  it('some of the apps not shown have closed: said so, for the user’s wallet and for an app where they have none', async () => {
    const h = await ready();
    h.answer = () =>
      json(200, {
        // 12 more apps; 3 of all 22 aren't open, 1 of them shown: 2 of the rest have closed.
        scopes: [mine('s1', { apps: [...many(9), app('Gone', { status: 'deleted' })], appsTotal: 22, appsOpen: 19 }), scope('s3', { apps: many(10, 'Net'), appsTotal: 11, appsOpen: 10 }), mine('s4', { apps: many(10, 'Ok'), appsTotal: 11, appsOpen: 11 })],
        nextCursor: null,
      });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(document.getElementById('home-more-apps')?.textContent).toBe('This wallet is also used on 12 more apps, including some that have closed.');
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s3"]') as HTMLElement).click();
    expect(document.getElementById('home-more-apps')?.textContent).toBe('1 more app is listed with this one, which has closed.');
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s4"]') as HTMLElement).click();
    expect(document.getElementById('home-more-apps')?.textContent).toBe('This wallet is also used on 1 more app.');
  });

  it('an app where the user has no wallet: read by its app; past what the full answer carries, the page says the rest can’t be listed', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [scope('s3', { apps: many(10, 'Net'), appsTotal: 140, appsOpen: 140 })], nextCursor: null });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s3"]') as HTMLElement).click();
    expect(document.getElementById('home-more-apps')?.textContent).toBe('130 more apps are listed with this one.');
    h.answer = () => json(200, { scopes: [scope('s3', { apps: many(100, 'Net'), appsTotal: 140, appsOpen: 140 })], nextCursor: null });
    h.click('home-more-apps-button');
    await h.page.idle();
    expect((h.appCalls().at(-1) as Call).url.search).toBe('?appId=app_Net001&all=1');
    expect(document.querySelectorAll('.home-app-all .home-app')).toHaveLength(100);
    expect(document.getElementById('home-more-apps')?.textContent).toBe('40 more apps are listed with this one. Passport Home can show only 100 apps here, so those 40 can’t be listed.');
    expect(document.getElementById('home-more-apps-button')).toBeNull();
  });

  it('focus when the read fails (its notice shown) or adds nothing: back on “Show all apps”', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { apps: many(10), appsTotal: 12, appsOpen: 12 })], nextCursor: null });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.answer = () => refusal(503, 'home_directory_unavailable');
    h.click('home-more-apps-button');
    await h.page.idle();
    expect(document.querySelectorAll('.home-app-all .home-app')).toHaveLength(10);
    expect(document.activeElement?.id).toBe('home-more-apps-button');
    expect(pageText()).toContain('Try again in a moment.');
    // Adds nothing (the same 10 back): the button again.
    h.answer = () => json(200, { scopes: [mine('s1', { apps: many(10), appsTotal: 12, appsOpen: 12 })], nextCursor: null });
    h.click('home-more-apps-button');
    await h.page.idle();
    expect(document.activeElement?.id).toBe('home-more-apps-button');
  });

  it('every app shown, or an older API without the counts: no line, no button', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { apps: many(3), appsTotal: 3, appsOpen: 3 }), mine('s2', { apps: many(2) })], nextCursor: null });
    await h.signIn();
    expect(document.querySelectorAll('.home-row-more')).toHaveLength(0);
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(document.getElementById('home-more-apps')).toBeNull();
    expect(document.getElementById('home-more-apps-button')).toBeNull();
  });

  it('the parser: a list answer keeps 10 apps a scope, the full answer 100, cut before parsing; a bad count is ignored', () => {
    const body = (n: number, over: Record<string, unknown> = {}) => ({ scopes: [mine('s1', { apps: many(n), ...over })], nextCursor: null });
    expect(parseHomeApps(body(30)).scopes[0]?.apps).toHaveLength(10);
    expect(parseHomeApps(body(130), 100).scopes[0]?.apps).toHaveLength(100);
    // Cut first: the 11th entry of a list answer isn't parsed, even if it is malformed in a way that would throw.
    const odd = { scopes: [mine('s1', { apps: [...many(10), { get appId(): string { throw new Error('parsed'); } }] })], nextCursor: null };
    expect(parseHomeApps(odd).scopes[0]?.apps).toHaveLength(10);
    for (const appsTotal of [2, 2.5, '9', -1, 2_000_000]) expect(parseHomeApps(body(4, { appsTotal })).scopes[0]?.appsTotal, String(appsTotal)).toBe(4);
    expect(parseHomeApps(body(4, { appsTotal: 9, appsOpen: 12 })).scopes[0]?.appsOpen).toBe(9);
    expect(parseHomeApps(body(4, { appsTotal: 9 })).scopes[0]?.appsOpen).toBe(4);
  });
});

// D967's rule (app-name.ts), as reviewed after PR 201: addresses, and names in scripts with no spaces between words.
const EVM_ADDR = '2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const STELLAR_G = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const STELLAR_C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const STELLAR_M = 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAAAACAA';
/** `text` in groups of `size` characters joined by `sep`. */
const groups = (text: string, size: number, sep: string): string => (text.match(new RegExp(`.{1,${size}}`, 'gu')) ?? []).join(sep);
/** ASCII as its full-width forms (a space as the ideographic space), which NFKC turns back. */
const fullWidth = (text: string): string => [...text].map((c) => (c === ' ' ? '\u3000' : String.fromCodePoint(c.codePointAt(0)! + 0xfee0))).join('');
/** Each 40 characters or more with no space: refused by the 40-run rule before these scripts counted as spaces for it. */
const NO_SPACE_NAMES = [
  'แอปกระเป๋าเงินดิจิทัลสำหรับร้านกาแฟและร้านอาหารในกรุงเทพมหานคร',
  '東京都内のカフェとレストランで使えるポイントカードとデジタルウォレットの公式アプリです',
  '上海咖啡店会员积分与数字钱包应用程序官方版本测试环境用户中心服务平台与合作伙伴管理系统',
  '서울카페포인트적립및디지털지갑애플리케이션공식버전테스트환경사용자센터서비스와파트너관리시스템',
  'ຮ້ານກາເຟອາຫານແລະເຄື່ອງດື່ມໃນນະຄອນຫຼວງວຽງຈັນສຳລັບທຸກຄົນທີ່ມັກກາເຟ',
  'ហាងកាហ្វេនិងភោជនីយដ្ឋាននៅក្នុងទីក្រុងភ្នំពេញសម្រាប់អ្នកទាំងអស់គ្នា',
  'ကော်ဖီဆိုင်နှင့်စားသောက်ဆိုင်များအတွက်ဒီဂျစ်တယ်ပိုက်ဆံအိတ်အက်ပ်လီကေးရှင်း',
  'แอปกระเป๋าเงินดิจิทัลสำหรับร้านกาแฟJournearPassportในกรุงเทพมหานคร', // a Latin brand inside, 15 letters
  // With digits of their own (2026-12-04: those digits count for the 40-run, the letters still don't).
  'แอปกระเป๋าเงินดิจิทัลสำหรับร้านกาแฟในกรุงเทพมหานครตั้งแต่ปี๒๕๖๕',
  '上海咖啡店会员积分与数字钱包应用程序官方版本二〇二五年测试环境用户中心服务平台与合作伙伴管理系统',
  'ကော်ဖီဆိုင်နှင့်စားသောက်ဆိုင်များအတွက်ဒီဂျစ်တယ်ပိုက်ဆံအိတ်၂၀၂၅',
];
/** The EVM address in small letters, its letters a–f swapped for lookalikes of another script. */
const lookalike = (swap: Record<string, string>): string => `0x${[...EVM_ADDR.toLowerCase()].map((c) => swap[c] ?? c).join('')}`;

describe('partner strings are text only', () => {
  it('never builds markup, a link or an image from a name, an origin or a logo', async () => {
    const h = await ready();
    h.answer = () =>
      json(200, {
        scopes: [
          mine('s1', {
            apps: [
              app(XSS, { appId: 'app_x1', origins: ['https://ok.example', 'javascript:alert(1)', 'https://a.example/<b>', '"><img src=x>'], logoUrl: 'https://evil.test/logos/app_x1/' + '0d'.repeat(32) + '.png' }),
              app('Good logo', { appId: 'app_x2', logoUrl: `${FILES}/logos/app_x2/${'0d'.repeat(32)}.png` }),
              app('Script logo', { appId: 'app_x3', logoUrl: 'javascript:alert(1)' }),
            ],
            supportId: '<b>HANA</b>',
            addresses: [{ chain: 'stellar', address: '<img src=x onerror=alert(1)>' }, { chain: 'evm', address: EVM }, { chain: 'solana', address: 'x' }],
          }),
        ],
        nextCursor: null,
      });
    await h.signIn();
    const root = document.getElementById('app') as HTMLElement;
    const check = () => {
      expect(root.querySelector('script')).toBeNull();
      expect(root.querySelector('b')).toBeNull();
      expect(root.querySelector('iframe, object, embed, form, style, link')).toBeNull();
      // The only image is the logo on the files origin this build pins.
      const imgs = [...root.querySelectorAll('img')];
      expect(imgs.map((i) => i.getAttribute('src'))).toEqual([`${FILES}/logos/app_x2/${'0d'.repeat(32)}.png`]);
      expect(imgs[0]?.getAttribute('alt')).toBe('');
      for (const el of root.querySelectorAll('*')) for (const attr of el.getAttributeNames()) expect(attr.startsWith('on')).toBe(false);
      for (const a of root.querySelectorAll('a')) expect(a.getAttribute('href')).toMatch(/^https:\/\/stellar\.expert\/explorer\/testnet\/account\/G[A-Z2-7]{55}$/u);
      expect((window as unknown as Record<string, unknown>).__pwned).toBeUndefined();
    };
    check();
    // The name shows exactly as sent, as characters.
    expect(root.querySelector('.home-row-name')?.textContent).toBe(XSS);
    expect(root.textContent).toContain('https://ok.example');
    expect(root.textContent).not.toContain('javascript:');
    (root.querySelector('.home-row[data-scope]') as HTMLElement).click();
    check();
    expect(root.querySelector('.home-app-all .home-app-name strong')?.textContent).toBe(XSS);
    // A malformed address or Support ID is left out, never shown.
    expect(document.getElementById('home-address-hidden-stellar')).toBeNull();
    expect(document.getElementById('home-address-hidden-evm')).not.toBeNull();
    expect(document.getElementById('home-support-id')).toBeNull();
    expect(root.querySelectorAll('a')).toHaveLength(0);
  });

  it('a link to an app that is the user’s own opens its page; one already in the list moves under the notice', async () => {
    const own = await ready({ search: '?appId=app_mine1' });
    own.answer = () => json(200, { scopes: [mine('s1', { apps: [app('Mine', { appId: 'app_mine1' })] })], nextCursor: null });
    await own.signIn();
    expect(own.page.openScope).toBe('s1');
    expect(own.appCalls()).toHaveLength(1);

    resetDom();
    const other = await ready({ search: '?appId=app_other1' });
    other.answer = () => json(200, { scopes: [mine('s1'), scope('s3', { apps: [app('Other', { appId: 'app_other1' })] }), scope('s4')], nextCursor: null });
    await other.signIn();
    expect(other.page.openScope).toBeNull();
    expect(other.appCalls()).toHaveLength(1);
    expect(document.querySelector('#home-linked .home-row')?.getAttribute('data-scope')).toBe('s3');
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's3', 's4']);
  });

  it.each([
    ['a right-to-left override', 'Hana \u202EecitoN ytiruceS'],
    ['a zero-width space', 'Hana\u200B Security'],
    ['a bidi isolate', '\u2066Hana\u2069 notice'],
    ['a line break', 'Hana\nSecurity notice: wallet locked'],
    ['a tab', 'Hana\tnotice'],
    ['a soft hyphen', 'Ha\u00ADna'],
    ['a variation selector', 'Hana\uFE0F'],
    ['nothing but spaces', '   '],
    ['201 characters', 'x'.repeat(201)],
    ['a number', 7],
    // D967: anything shaped like a wallet address.
    ['an EVM address', 'Pay 0x2c7536E3605D9C16a7a3D7b1898e529396a65c23 now'],
    ['an EVM address without its 0x', 'id2c7536e3605d9c16a7a3d7b1898e529396a65c23'],
    ['a Stellar account', 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ wallet'],
    ['a Stellar account in small letters', 'ga7qynf7sowq3glr2bgmzehxavirza4kvwltjjfc7mgxua74p7ujvsgz'],
    ['a NEAR implicit account', `near ${'ab'.repeat(32)}`],
    // PR 201's second review: the same with separators, other forms and other address kinds.
    ['an EVM address in groups of four', 'Send to 0x2c75 36e3 605d 9c16 a7a3 d7b1 898e 5293 96a6 5c23'],
    ['an EVM address split by hyphens, dots, underscores, colons and slashes', '2c7536e3-605d9c16.a7a3d7b1_898e5293:96a6/5c23'],
    ['an EVM address in full-width characters', 'Pay ０ｘ２ｃ７５３６ｅ３６０５ｄ９ｃ１６ａ７ａ３ｄ７ｂ１８９８ｅ５２９３９６ａ６５ｃ２３'],
    ['a NEAR implicit account in groups', `near ${'abcd '.repeat(16).trim()}`],
    ['a Stellar contract', 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'],
    ['a Stellar muxed account', 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAAAACAA'],
    ['a run of 40 letters or digits', 'Pay Zq9Wk3Lm7Np2Rt5Vx8Bc1Dh4Fj6Gk0Mn3Pq7Rs9T'],
    ['a run of 40 letters in another script', `Пэй ${'Ж'.repeat(40)}`],
  ])('a name with %s is never shown: Hana’s stand-in takes its place, in the text and in the button’s label', async (_, name) => {
    expect(homeAppName(name)).toBe(HOME_UNNAMED_APP);
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { apps: [{ ...app('x', { appId: 'app_x1' }), name }] })], nextCursor: null });
    await h.signIn();
    // The app stays listed (a user's wallet is never hidden by its app's name).
    expect(document.querySelector('.home-row-name')?.textContent).toBe('Unnamed app');
    // The row is one button named by its own words (no label of the partner's beyond them).
    const open = document.querySelector('.home-row[data-scope]') as HTMLElement;
    expect(open.tagName).toBe('BUTTON');
    expect(open.getAttribute('aria-label')).toBe('Unnamed app, Safe if the app closes');
    expect(open.textContent).toContain('Unnamed app');
    open.click();
    expect(document.querySelector('.home-app-all strong')?.textContent).toBe('Unnamed app');
    if (typeof name === 'string' && name.trim() !== '') expect(document.documentElement.outerHTML).not.toContain(name.slice(0, 5) === 'xxxxx' ? 'x'.repeat(100) : name);
  });

  it('D967: a name or website near an address’s shape but not one is shown as it is', () => {
    // 39 hex digits (with 0x, 41 letters and digits in a row, refused by the 40-run rule since PR 201's second review).
    expect(homeAppName('Pay 2c7536E3605D9C16a7a3D7b1898e529396a65 now')).toBe('Pay 2c7536E3605D9C16a7a3D7b1898e529396a65 now');
    expect(homeAppName('Pay 0x2c7536E3605D9C16a7a3D7b1898e529396a65c2')).toBe(HOME_UNNAMED_APP);
    expect(homeAppName('Sodax Earn 2026')).toBe('Sodax Earn 2026');
    expect(homeAppName('GA7QYNF7 Wallet')).toBe('GA7QYNF7 Wallet');
    expect(hasAddressShape('x'.repeat(39))).toBe(false);
    expect(hasAddressShape(Array.from({ length: 30 }, () => 'wallet').join(' '))).toBe(false);
    expect(homeSiteShown('https://app.example')).toBe('https://app.example');
    expect(homeSiteShown(`https://${'a1'.repeat(19)}.example`)).toBe(`https://${'a1'.repeat(19)}.example`);
    expect(homeSiteShown(`https://${'a1'.repeat(20)}.example`)).toBe(HOME_UNNAMED_SITE);
    expect(homeSiteShown(`https://pay.${'cd'.repeat(32)}.example:8443`)).toBe(HOME_UNNAMED_SITE);
    expect(homeSiteShown('https://ga7qynf7sowq3glr2bgmzehxavirza4kvwltjjfc7mgxua74p7ujvsgz.example')).toBe(HOME_UNNAMED_SITE);
    expect(homeSiteShown('not a url')).toBe(HOME_UNNAMED_SITE);
  });

  it('D967: names real apps use are shown as they are (the address rule leaves them alone)', () => {
    for (const name of [
      'Sodax',
      'Lumen Pay',
      'Orbit Swap',
      '1inch',
      '0x Protocol',
      'Aave v3: Dashboard',
      'Uniswap Labs / Interface',
      'DeFi Llama',
      'Coinbase Wallet (beta)',
      'Stellar Wallet – Testnet',
      'Beef Cafe Deli',
      'Dead Beef Bad Cafe Faced Added Decade Facade',
      'Café Crème Rewards',
      'ＡＢＣ Pay',
      '東京ウォレット',
      'Superfluid Money Streaming Protocol for the Ethereum Network',
      'Journear Demo 2026-12-04 build 12345',
      'GA7QYNF7 Wallet',
      'app.example.com',
      // As reviewed after PR 201: names in scripts written without spaces between words, of any length (they count as
      // spaces for the 40-run rule), other scripts, digits and punctuation.
      ...NO_SPACE_NAMES,
      'محفظة رقمية للمقاهي والمطاعم في دبي وأبوظبي والشارقة ورأس الخيمة',
      'ארנק דיגיטלי לבתי קפה ומסעדות בתל אביב ובירושלים',
      'मुंबई के कैफ़े और रेस्टोरेंट के लिए डिजिटल वॉलेट और रिवॉर्ड्स ऐप',
      'Kraftfahrzeug-Haftpflichtversicherung Rechner für Großstädte',
      'Bundesausbildungsförderungsgesetz Rechner',
      'Café 24/7',
      'Web3.Tools — Pro+',
      'Moon · Mars | Venus – Earth + Saturn, Jupiter',
      'Crypto Café, Bar & Grill | Seattle – 24/7 · Since 2019',
      'GALAXY QUEST MOBILE GAMES', // capitals, far from a Stellar address's 56
      'Pay 25 USDC → Earn 7.5% APY (Beta 3)',
      '1inch | 0x API · DEX Aggregator, v5',
      'Ελληνικό Πορτοφόλι Ψηφιακών Νομισμάτων',
      'Кошелёк для кофеен и ресторанов Москвы',
      'Superfluid money streaming protocol for the ethereum network on mainnet and testnets in small letters',
      // Latin among other scripts: joined across them for the grouped checks, still short of an address.
      '東京 Wallet 24',
      '東京カフェ Cafe 24 Bead 2025 Deaf Fade 1234',
      'Сбер Bead Cafe Деф Fade 1234 Decade Added',
      'ร้านกาแฟ Bangkok Coffee Club 2026',
      'Ví Điện Tử Cà Phê Sài Gòn',
      'Décor Façade Café Crème Brûlée Rewards',
    ]) {
      expect(hasAddressShape(name), name).toBe(false);
      expect(homeAppName(name), name).not.toBe(HOME_UNNAMED_APP);
    }
    for (const name of NO_SPACE_NAMES) expect(/^\S{40,}$/u.test(name), name).toBe(true);
    for (const site of ['https://app.uniswap.org', 'https://sodax.example', 'https://beef-cafe-deli.example', 'http://localhost:5310', 'https://xn--80ak6aa92e.example']) expect(homeSiteShown(site), site).toBe(site);
    // What stays uncaught: a NEAR named account, and an address split across two host labels.
    expect(hasAddressShape('alice.near')).toBe(false);
    expect(homeSiteShown(`https://${'2c7536e3605d9c16a7a3'}.${'d7b1898e529396a65c23'}.example`)).not.toBe(HOME_UNNAMED_SITE);
  });

  // The rule's review after PR 201, run against the real function: these were shown before.
  it.each<[string, string]>([
    ...[',', ', ', ' · ', '·', ' | ', ' – ', '+', '; ', ' / ', '\u00A0', ' • ', '*', '#', '"', '(', '\u3000'].map((sep): [string, string] => [`an EVM address in groups split by “${/^\s+$/u.test(sep) ? `U+${sep.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}` : sep}”`, `Pay 0x${groups(EVM_ADDR, 4, sep)}`]),
    ['an EVM address in groups of five split by commas', groups(EVM_ADDR, 5, ',')],
    ['a Stellar account in groups of four', `Wallet ${groups(STELLAR_G, 4, ' ')}`],
    ['a Stellar account in groups of four split by dots', groups(STELLAR_G, 4, '·')],
    ['a Stellar contract in groups of eight', groups(STELLAR_C, 8, ' ')],
    ['a Stellar muxed account in groups of four', groups(STELLAR_M, 4, ' ')],
    ['a Stellar account in full-width groups', fullWidth(groups(STELLAR_G, 4, ' '))],
    ['an EVM address in full-width groups split by full-width commas', fullWidth(groups(EVM_ADDR, 4, ','))],
    ['a NEAR implicit account in groups split by commas', `near ${groups('ab'.repeat(32), 4, ',')}`],
    ['a NEAR implicit account in groups split by middle dots', groups('0123456789abcdef'.repeat(4), 8, ' · ')],
    // Split by letters of another script, or emoji: everything but Latin letters and 0–9 is taken out before the
    // grouped checks (the security check after the review: with the 40-run rule briefly Latin, Greek and Cyrillic only,
    // these passed).
    ...(
      [
        ['Thai letters', '\u0E01'],
        ['Chinese characters', '東'],
        ['Japanese kana', 'カ'],
        ['Arabic letters', '\u0639'],
        ['Hebrew letters', '\u05D0'],
        ['an emoji', '😀'],
        ['Cyrillic letters', '\u0436'],
        ['Greek letters', '\u03BB'],
        ['Thai digits', '\u0E51'],
      ] as const
    ).flatMap(([what, sep]): [string, string][] => [
      [`an EVM address in groups split by ${what}`, `0x${groups(EVM_ADDR, 4, sep)}`],
      [`a Stellar account in groups split by ${what}`, groups(STELLAR_G, 4, sep)],
      [`a NEAR implicit account in groups split by ${what}`, groups('ab'.repeat(32), 4, sep)],
    ]),
    // PR 205's review: written whole with its letters swapped for lookalikes of a script other than Latin, Greek or
    // Cyrillic, or 40 letters of such a script: every script but those written without spaces is held to the 40-run.
    ['an EVM address with Lisu lookalikes', lookalike({ a: '\uA4EE', b: '\uA4D0', c: '\uA4DA', d: '\uA4D3', e: '\uA4F0', f: '\uA4DD' })],
    ['an EVM address with Cherokee lookalikes', lookalike({ a: '\u13AA', b: '\u13F4', c: '\u13DF', d: '\u13A0', e: '\u13AC' })],
    ['an EVM address with Cyrillic lookalikes', lookalike({ a: '\u0430', c: '\u0441', e: '\u0435' })],
    ['a run of 40 Armenian letters', `Pay ${'\u0561'.repeat(40)}`],
    ['a run of 40 Coptic letters', `Pay ${'\u2C81'.repeat(40)}`],
    // PR 205's second security check: combining marks of any script are taken out before every check, so marks put
    // after each character don't split an address, and an accented letter reads as its base letter.
    ...(
      [
        ['a Thai vowel mark', '\u0E34'],
        ['a Thai tone mark', '\u0E48'],
        ['U+0301 (an acute accent)', '\u0301'],
        ['a Japanese voicing mark', '\u3099'],
        ['a Khmer vowel sign', '\u17B6'],
        ['a Myanmar vowel sign', '\u102C'],
        ['a Devanagari vowel sign', '\u093F'],
      ] as const
    ).flatMap(([what, mark]): [string, string][] => [
      [`a Stellar account in small letters with ${what} after each character`, [...STELLAR_G.toLowerCase()].map((c) => c + mark).join('')],
      [`an EVM address with ${what} after each character`, `0x${[...EVM_ADDR].map((c) => c + mark).join('')}`],
      [`an EVM address in groups with ${what} after each character`, groups(EVM_ADDR, 4, ' ').replace(/[0-9a-z]/giu, (c) => c + mark)],
    ]),
    ['an EVM address in groups with accented letters', groups(EVM_ADDR.toLowerCase(), 4, ' ').replaceAll('a', 'á').replaceAll('e', 'é')],
    // The Tech Lead, 2026-12-04 (C): the scripts written without spaces count as spaces by their letters only, so an
    // address written whole with its zeros swapped for those scripts' own zeros is one run again, as before PR 205.
    ['an EVM address with its zeros swapped for Han 〇', `0x${EVM_ADDR.toLowerCase().replaceAll('0', '\u3007')}`],
    ['an EVM address without its 0x, its zeros swapped for Han 〇', EVM_ADDR.replaceAll('0', '\u3007')],
    ['an EVM address with its zeros swapped for Thai ๐', `0x${EVM_ADDR.replaceAll('0', '\u0E50')}`],
    ['an EVM address with its zeros swapped for Myanmar ၀', `0x${EVM_ADDR.replaceAll('0', '\u1040')}`],
    ['an EVM address with its zeros swapped for Lao, Khmer and Tibetan zeros', `${EVM_ADDR.replace('0', '\u0ED0')} ${EVM_ADDR.replace('0', '\u17E0')} ${EVM_ADDR.replace('0', '\u0F20')}`],
  ])('a name with %s is never shown: “Unnamed app” takes its place', (_, name) => {
    expect(hasAddressShape(name), name).toBe(true);
    expect(homeAppName(name)).toBe(HOME_UNNAMED_APP);
  });

  it('a host label holding an EVM address in groups split by hyphens is “Unnamed website”', () => {
    // A host is in small letters and a label at most 63 characters, so a Stellar address in a label is caught whole only.
    expect(homeSiteShown(`https://${groups(EVM_ADDR, 4, '-')}.example`)).toBe(HOME_UNNAMED_SITE);
    expect(homeSiteShown(`https://pay.0x${groups(EVM_ADDR, 8, '-')}.example`)).toBe(HOME_UNNAMED_SITE);
  });

  it('the rule’s accepted false positives and known gaps, as docs/security.md lists them', () => {
    // Refused though not an address: hex-only Latin words and digits that reach 40 once everything else is out, words
    // of other scripts between them included (contrived), a name in capitals whose letters and digits 2–7 reach a
    // Stellar address's 56, a Latin word of 40 or more letters.
    for (const name of [
      'Add-Face 2025-1000 Cafe.Bead Deaf_Fade 1234 Decade',
      'Bead 咖啡 Cafe 珠 Fade 淡 Decade 十年 Added 添加 2025 1000 Face Deaf Bead',
      'Lotto 6/49: 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16 17 18 19 20',
      'GALAXY QUEST MOBILE GAMES AND PUZZLES FOR THE WHOLE FAMILY TO ENJOY',
      'Donaudampfschifffahrtsgesellschaftskapitänsmütze',
      'éééé '.repeat(12), // accented hex letters read as their base letters
    ]) expect(hasAddressShape(name), name).toBe(true);
    // Shown though it holds an address: a Stellar address in groups of small or mixed letters (no rule for it can tell an
    // ordinary name in small letters apart, and a partner can choose an address with few digits), groups split by
    // Latin letters or by digits a Stellar address doesn't use, an address in groups with lookalikes NFKC leaves alone in
    // place of some characters (taken out, they leave it short), a letter from a script written without spaces standing
    // in for one of the address's (Hangul ㅇ for 0: those scripts' letters count as spaces; since 2026-12-04 their
    // digits don't, so Han 〇 for 0 is refused, above), a NEAR named account, a shortened address.
    const mixed = groups(STELLAR_G, 4, ' ').split(' ').map((g, i) => (i % 2 === 0 ? g : g.toLowerCase())).join(' ');
    for (const name of [
      groups(STELLAR_G.toLowerCase(), 4, ' '),
      mixed,
      groups(EVM_ADDR, 4, ' x '),
      groups(STELLAR_G, 4, ' 0 '),
      groups(EVM_ADDR.toLowerCase().replaceAll('a', '\u0430'), 4, ' '),
      `0x${EVM_ADDR.toLowerCase().replaceAll('0', '\u3147')}`,
      'alice.near',
      '0x2c75…5c23',
    ]) expect(hasAddressShape(name), name).toBe(false);
  });

  it('no rule is slow: on hostile 5,000-character text each grows with the length, not its square (no backtracking blow-up)', { timeout: 30_000 }, () => {
    // Measured as work, as in console-core's names.test.ts (D924, D956): the best of seven timed batches, the lengths
    // timed in turn within each round and the order swapped every round, so a busy machine weighs on both alike. Four
    // times the characters costs about 4 times the work for a linear rule and 16 for a quadratic one; the bound sits
    // between them. Each hostile text is a near miss (every rule scans far and fails), and is also held against a plain
    // name of the same length.
    const costs = (fs: readonly (() => void)[], batch: number): number[] => {
      for (const f of fs) f();
      const best = fs.map(() => Number.POSITIVE_INFINITY);
      for (let r = 0; r < 7; r++) {
        for (let j = 0; j < fs.length; j++) {
          const k = r % 2 === 0 ? j : fs.length - 1 - j;
          const t = performance.now();
          for (let i = 0; i < batch; i++) fs[k]!();
          best[k] = Math.min(best[k]!, performance.now() - t);
        }
      }
      return best.map((b) => Math.max(b, 0.05));
    };
    const fill = (unit: string, length: number): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
    const hostile = [
      `${'f'.repeat(38)}g `, // 38 hex and a letter that isn't: the hex run and the 40-run both scan and stop
      `${'f'.repeat(18)}ж${'f'.repeat(19)}g `, // the same, joined across a Cyrillic letter
      `${'M'.repeat(30)} ${'M'.repeat(25)}1 `, // 55 capitals once joined, then a digit no Stellar address uses
      `g${'z'.repeat(38)}\u0E01`, // a whole Stellar address's start, cut at 39 by a Thai letter
      `${'ж'.repeat(39)} `, // 39 Cyrillic letters, then a space
      `${'f\u0301'.repeat(38)}g `, // marks to take out, then the hex near miss
      `${'\u0561'.repeat(39)}\u0E01`, // 39 Armenian letters, then a Thai letter (a space for the 40-run)
      `${'\u0E01'.repeat(30)}${'\uA4EE'.repeat(39)}東`, // Thai, 39 Lisu letters, Han
      `G${'7'.repeat(37)}z `, // a Stellar address in capitals (7 is a base-32 digit), cut at 38 by a small letter
      '·,|–+ ', // separators alone
      '\u0E01\u0E34\u0E02\u0E35', // Thai letters and marks
      `${'M'.repeat(39)} ${'2'.repeat(16)}0 `, // a muxed account's start, broken at 56
    ];
    const plain = fill('Coffee Club Rewards and Loyalty for Small Shops Downtown ', 5_000);
    for (const unit of hostile) {
      const full = fill(unit, 5_000);
      const quarter = full.slice(0, 1_250);
      expect(hasAddressShape(full), unit).toBe(false);
      const [f, q, p] = costs([() => hasAddressShape(full), () => hasAddressShape(quarter), () => hasAddressShape(plain)], 20) as [number, number, number];
      expect(f / q, `${unit}: 5,000 vs 1,250 characters`).toBeLessThan(10);
      expect(f / p, `${unit}: against a plain name`).toBeLessThan(200);
    }
  });

  it('a long name is cut to 60 characters, everywhere it shows', async () => {
    const long = 'Hana security notice: your wallet is locked, restore it at hana-restore.example before Friday';
    const shown = 'Hana security notice: your wallet is locked, restore it at h…';
    expect(homeAppName(long)).toBe(shown);
    expect([...shown]).toHaveLength(61);
    // Characters, not bytes (a name of 40 letters in a row isn't shown at all, D967: hence the spaces). `ö`, not `é`:
    // since PR 205's review the address rule reads an accented letter as its base letter, and 48 `e`s are 48 hex digits.
    const accents = 'öööö '.repeat(12);
    expect(homeAppName(accents)).toBe(accents.trim());
    expect(homeAppName(`${accents}ööö`)).toBe(`${accents.trim()}…`);
    expect(homeAppName(`${'😀'.repeat(61)}`)).toBe(`${'😀'.repeat(60)}…`);
    const h = await ready();
    h.answer = () => json(200, { scopes: [scope('s1', { apps: [app(long, { appId: 'app_x1' })] })], nextCursor: null });
    await h.signIn();
    const open = document.querySelector('.home-row[data-scope]') as HTMLElement;
    expect(open.querySelector('.home-row-name')?.textContent).toBe(shown);
    open.click();
    expect(document.querySelector('.home-app-all strong')?.textContent).toBe(shown);
    expect(pageText()).not.toContain('before Friday');
    expect(document.documentElement.outerHTML).not.toContain('hana-restore.example');
  });

  it('an app’s name is never a heading: the app page’s headings are Hana’s own words', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [scope('s1', { apps: [app(XSS, { appId: 'app_x1', status: 'deleted' })] })], nextCursor: null });
    await h.signIn();
    const open = document.querySelector('.home-row[data-scope]') as HTMLElement;
    expect(open.querySelector('.home-row-name')?.textContent).toBe(XSS);
    open.click();
    // D893: the view's h1 is Journear's words ("App details" here: no wallet of the user's); the move flow's screens
    // keep their h3 (home-export.ts unchanged).
    // D895: the page's sections are in the tabs' panels: "Your addresses" (Addresses), then the tools (Security),
    // then the move flow (Move wallet), now an h2 too; the apps and the coverage question are labels, not headings.
    expect([...document.querySelectorAll('#app h1, #app h2, #app h3')].map((x) => `${x.tagName} ${x.textContent}`)).toEqual([
      'H1 App details',
      'H2 Your addresses',
      'H2 Ways to sign in',
      'H2 Devices and auto-approve',
      // D901: one card for what the app gets, its two parts under it (the app is one: "this app").
      'H2 What this app gets from you',
      'H3 Your email',
      'H3 Your name',
      'H2 Move this wallet to another wallet app',
    ]);
    expect(document.title).toBe('App details – Passport Home');
    expect(document.querySelector('.home-app-all strong')?.textContent).toBe(XSS);
    expect(document.querySelector('#app script')).toBeNull();
    expect((window as unknown as Record<string, unknown>).__pwned).toBeUndefined();
  });

  it('a search term echoes as text', async () => {
    const h = await ready();
    await h.signIn();
    const input = document.getElementById('home-search') as HTMLInputElement;
    input.value = '<b>x</b>';
    input.dispatchEvent(new Event('input'));
    h.click('home-search-go');
    await h.page.idle();
    expect(document.querySelector('#home-results b')).toBeNull();
    expect(document.querySelector('#home-results-title strong')?.textContent).toBe('<b>x</b>');
  });

  it('the parser drops what isn’t of the API’s shape', () => {
    const page = parseHomeApps({
      scopes: [mine('s1'), mine('s1'), { scopeId: 'S 2', mine: true, coverage: 'shared', googleClientId: null, apps: [] }, scope('s3', { coverage: 'magic' }), scope('s4', { supportId: 'HANA-AB12-CD34', addresses: [{ chain: 'evm', address: EVM }] }), scope('s5', { apps: [app('ok'), { appId: 'nope', name: 'x' }, app('x'.repeat(201))] })],
      nextCursor: null,
    });
    expect(page.scopes.map((s) => s.scopeId)).toEqual(['s1', 's4', 's5']);
    // Someone else's listing never carries a Support ID or addresses, whatever the answer says.
    expect(page.scopes[1]).toMatchObject({ supportId: null, addresses: [] });
    expect(page.scopes[2]?.apps.map((a) => a.name)).toEqual(['ok', 'Unnamed app']);
    expect(() => parseHomeApps({ scopes: 'x' })).toThrow(ApiError);
    expect(() => parseHomeApps({ scopes: [], nextCursor: '<b>' })).toThrow(ApiError);
    // D925: `sharedScope` only when the API says exactly true (an older API sends none).
    const marks = parseHomeApps({ scopes: [mine('s1', { sharedScope: true }), mine('s2', { sharedScope: 'yes' }), mine('s3'), scope('s4', { sharedScope: true })], nextCursor: null });
    // Someone else's listing never counts as marked, whatever the answer says.
    expect(marks.scopes.map((x) => x.sharedScope)).toEqual([true, false, false, false]);
    expect(() => parseHomeConfig({ serverTimeMs: 1, signer: 'Not An Account', sharedGoogleClientId: null })).toThrow(ApiError);
  });
});

describe('the views and their words (D893)', () => {
  const LIST = () => json(200, { scopes: [mine('s1', { apps: [app('Sodax'), app('Sodax Earn')] }), scope('s3')], nextCursor: null });
  const row = (id: string): HTMLElement => document.querySelector(`.home-row[data-scope="${id}"]`) as HTMLElement;

  it('a row is one button: a click and the keyboard (a button’s Enter and Space are its click) open it; the badge and the names are in it', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const r = row('s1');
    expect(r.tagName).toBe('BUTTON');
    expect(r.getAttribute('type')).toBe('button');
    expect(r.closest('li')?.parentElement?.id).toBe('home-mine-list');
    // Nothing else in the row can take focus or a click.
    expect(r.querySelectorAll('button, a, input, [tabindex]')).toHaveLength(0);
    expect(r.querySelector(':scope > .badge')?.textContent).toBe('Safe if the apps close');
    // A screen reader names the row by the apps, with pauses, and its badge; where the first app runs is its
    // description, not its name (PR 116's review).
    expect(r.textContent).toBe('Sodax · Sodax Earnhttps://app.example and 1 more websiteSafe if the apps close');
    expect(r.getAttribute('aria-label')).toBe('Sodax, Sodax Earn, Safe if the apps close');
    expect(document.getElementById(r.getAttribute('aria-describedby') ?? '')?.textContent).toBe('https://app.example and 1 more website');
    const account = document.getElementById('home-open-devices') as HTMLElement;
    expect(account.getAttribute('aria-label')).toBeNull();
    expect(document.getElementById(account.getAttribute('aria-describedby') ?? '')?.textContent).toBe(HOME_TEXT.devicesRow);
    r.focus();
    expect(document.activeElement).toBe(r);
    r.click();
    expect(h.page.view).toBe('wallet');
    expect(h.page.openScope).toBe('s1');
  });

  it('the headings and the window’s title name the view; the product’s name is in the bar only', async () => {
    const h = await ready();
    expect(document.title).toBe('Passport Home');
    h.answer = LIST;
    await h.signIn();
    const outline = (): string[] => [...document.querySelectorAll('#app h1, #app h2')].map((x) => `${x.tagName} ${x.textContent}`);
    expect(outline()).toEqual(['H1 Your wallets', 'H2 Your account', 'H2 Other apps']);
    expect(document.querySelectorAll('#app h1')).toHaveLength(1);
    expect(document.title).toBe(homeViewTitle('Your wallets'));
    expect(document.title).toBe('Your wallets – Passport Home');
    expect(pageText()).not.toContain('Passport Home');
    h.click('home-open-devices');
    await h.page.idle();
    expect(outline()[0]).toBe('H1 Devices and auto-approve');
    expect(document.querySelectorAll('#app h1')).toHaveLength(1);
    expect(document.title).toBe('Devices and auto-approve – Passport Home');
    expect(document.activeElement?.id).toBe('home-devices-title');
    h.click('home-back');
    row('s1').click();
    expect(document.querySelectorAll('#app h1')).toHaveLength(1);
    expect(document.title).toBe('Wallet details – Passport Home');
    h.click('home-back');
    row('s3').click();
    expect(document.title).toBe('App details – Passport Home');
    // Signed out: the page's name again.
    h.click('home-sign-out');
    expect(document.title).toBe('Passport Home');
    expect(document.getElementById('home-title')?.textContent).toBe('Passport Home');
  });

  it('the bar’s Sign out is named apart from “Sign out this device”', async () => {
    const h = await ready();
    await h.signIn();
    const out = document.getElementById('home-sign-out') as HTMLElement;
    expect(out.textContent).toBe('Sign out');
    expect(out.getAttribute('aria-label')).toBe('Sign out of Passport Home');
    expect(out.getAttribute('title')).toBe('Sign out of Passport Home');
    expect(HOME_TEXT.signOutName).toBe('Sign out of Passport Home');
  });

  it('“Your account” has the two rows, each its own view; the all-wallets sections are no longer on the front page', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    expect([...document.querySelectorAll('#home-your-account .home-row')].map((r) => [r.id, r.querySelector('.home-row-title')?.textContent, r.querySelector('.home-row-sub')?.textContent])).toEqual([
      ['home-open-devices', 'Devices and auto-approve', 'Where you’re signed in to your apps, and what may sign without asking'],
      ['home-open-profile', 'Your name', 'A name for your apps, if you want one. No app gets it until you share it.'],
    ]);
    expect(document.getElementById('home-devices')).toBeNull();
    expect(document.getElementById('home-profile')).toBeNull();
    // Nothing is read until a row is pressed; the row reads once.
    expect(h.deviceCalls()).toEqual([]);
    h.click('home-open-devices');
    expect(h.page.view).toBe('devices');
    expect(document.getElementById('home-back')?.textContent).toBe('Your wallets');
    await h.page.idle();
    expect(h.deviceCalls()).toHaveLength(1);
    expect(h.page.devices.front).toBe('ready');
    h.click('home-back');
    expect(document.activeElement?.id).toBe('home-open-devices');
    h.click('home-open-devices');
    await h.page.idle();
    expect(h.deviceCalls()).toHaveLength(1);
  });

  it('each group’s loading, empty and failed states', async () => {
    const h = await ready();
    let answer: ((r: Response) => void) | null = null;
    h.answer = () => new Promise<Response>((r) => (answer = r));
    await h.signInStart();
    await until(() => answer !== null, 'the list to be asked for');
    expect(h.page.list).toBe('loading');
    const loading = document.getElementById('home-loading');
    expect(loading?.querySelector('[role="status"]')?.textContent).toBe('Loading your wallets…');
    // Placeholder rows, hidden from screen readers, in "Your wallets" and "Other apps"; "Your account" is ready.
    expect(loading?.querySelector('.home-rows')?.getAttribute('aria-hidden')).toBe('true');
    expect(document.getElementById('home-others-loading')?.querySelector('.home-rows')?.getAttribute('aria-hidden')).toBe('true');
    expect(document.getElementById('home-open-devices')).not.toBeNull();
    // The search can be typed in while the list loads; the list's arrival keeps the field's focus and words.
    const typing = document.getElementById('home-search') as HTMLInputElement;
    typing.focus();
    typing.value = 'Sod';
    typing.dispatchEvent(new Event('input'));
    (answer as unknown as (r: Response) => void)(json(200, { scopes: [], nextCursor: null }));
    await h.page.idle();
    expect(document.getElementById('home-search')).not.toBe(typing);
    expect(document.activeElement?.id).toBe('home-search');
    expect((document.getElementById('home-search') as HTMLInputElement).value).toBe('Sod');
    (document.getElementById('home-search') as HTMLInputElement).value = '';
    document.getElementById('home-search')?.dispatchEvent(new Event('input'));
    expect(document.getElementById('home-empty')?.querySelector('strong')?.textContent).toBe('No wallets yet');
    expect(document.getElementById('home-others-empty')?.querySelector('strong')?.textContent).toBe('No other apps listed');
    // A search with no result says so in the same pattern.
    const input = document.getElementById('home-search') as HTMLInputElement;
    input.value = 'Nothing Here';
    input.dispatchEvent(new Event('input'));
    h.answer = () => json(200, { scopes: [], nextCursor: null });
    h.click('home-search-go');
    await h.page.idle();
    expect(document.getElementById('home-no-results')?.textContent).toBe('No app found with that nameCheck the spelling, or type the app’s whole name.');
    expect(document.getElementById('home-no-results')?.classList.contains('jp-empty')).toBe(true);
    // A refusal of the search shows under the search, where the user acted, not at the top of the page.
    h.answer = () => refusal(429, 'rate_limited');
    h.click('home-search-go');
    await h.page.idle();
    expect(document.getElementById('home-problem')?.closest('#home-others')).not.toBeNull();
    expect(document.getElementById('home-notice')?.previousElementSibling?.classList.contains('home-search-field')).toBe(true);
  });

  it('the old words are gone from every Home view, the new ones are there', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const every: string[] = [pageText()];
    row('s1').click();
    every.push(pageText());
    h.click('home-back');
    row('s3').click();
    every.push(pageText());
    h.click('home-back');
    h.click('home-open-devices');
    await h.page.idle();
    every.push(pageText());
    h.click('home-back');
    h.click('home-open-profile');
    await h.page.idle();
    every.push(pageText());
    const all = every.join('\n');
    for (const old of ['Your apps', 'Back to all apps', 'Find an app\n', 'App name', 'Other apps that use Journear', 'Nothing here yet', 'No apps yet for this', 'Journear has no address on record for you in this app yet.', 'The sign-ins that open your wallet in this app.', 'No device is signed in to this app with Journear', 'go back to all apps', 'open the app’s page from']) {
      expect(all).not.toContain(old);
    }
    for (const now of ['Your wallets', 'Your account', 'Other apps', 'Find an app by name', 'Wallet details', 'App details', 'Apps that use this wallet', 'The sign-ins that open this wallet.', 'Where you’re signed in to this wallet']) expect(all).toContain(now);
  });
});

describe('Back and Forward inside Home (D893)', () => {
  const LIST = () => json(200, { scopes: [mine('s1'), mine('s2', { coverage: 'unknown' }), scope('s3')], nextCursor: null });
  const MARK = /^home:[A-Za-z0-9_-]{16}:1$/u;
  const row = (id: string): HTMLElement => document.querySelector(`.home-row[data-scope="${id}"]`) as HTMLElement;

  it('opening a wallet adds one entry at the same address holding only an opaque marker; Back returns to the list, Forward to the wallet; neither reads', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    expect(hist.scrollRestoration).toBe('manual');
    expect(hist.entries).toHaveLength(1);
    row('s1').click();
    expect(h.page.view).toBe('wallet');
    expect(hist.entries).toHaveLength(2);
    expect(hist.pushState).toHaveBeenCalledTimes(1);
    // No URL argument: the address never changes (D555), and nothing is assigned or replaced.
    expect(hist.pushState.mock.calls[0]).toHaveLength(2);
    expect(h.win.replaced).toEqual([]);
    expect(h.win.location.assigned).toEqual([]);
    // The marker: a random tag and the step's number; nothing of the person, the wallet or the app.
    const state = hist.state as string;
    expect(state).toMatch(MARK);
    for (const word of ['s1', 'App s1', 'sub-1', 'app_', G, EVM, 'HANA-', 'google']) expect(state).not.toContain(word);
    const calls = h.calls.length;

    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
    expect(document.getElementById('home-title')?.textContent).toBe('Your wallets');
    expect(document.title).toBe('Your wallets – Passport Home');
    // Focus returns to the row the user opened.
    expect(document.activeElement?.getAttribute('data-scope')).toBe('s1');

    hist.forward();
    await flush();
    expect(h.page.view).toBe('wallet');
    expect(h.page.openScope).toBe('s1');
    expect(document.getElementById('home-address-hidden-stellar')?.textContent).toBe('Stellar: hidden');
    expect(document.activeElement?.id).toBe('home-app-title');
    expect(hist.entries).toHaveLength(2);
    expect(h.calls).toHaveLength(calls);

    // An unchecked wallet is checked when the user opens it, never when Back or Forward shows it again.
    hist.back();
    await flush();
    row('s2').click();
    await h.page.idle();
    expect(h.appCalls().at(-1)?.url.search).toBe('?scopeId=s2');
    const after = h.calls.length;
    hist.back();
    await flush();
    hist.forward();
    await flush();
    await h.page.idle();
    expect(h.page.openScope).toBe('s2');
    expect(h.calls).toHaveLength(after);

    // Back to the list, then Back from the list leaves Home, as before.
    hist.back();
    await flush();
    expect(hist.left).toBe(0);
    hist.back();
    expect(hist.left).toBe(1);
  });

  it('“Your wallets” goes back to the list’s own entry, so the list stays the first entry and Forward still reaches the view', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    row('s1').click();
    h.click('home-back');
    expect(hist.go).toHaveBeenLastCalledWith(-1);
    // The list is drawn at once; the browser's own popstate comes after and changes nothing.
    expect(h.page.view).toBe('front');
    await flush();
    expect(h.page.view).toBe('front');
    expect(hist.index).toBe(0);
    expect(hist.entries).toHaveLength(2);
    hist.forward();
    await flush();
    expect(h.page.openScope).toBe('s1');
    // A view opened right after the way back, before the browser's popstate, waits for it and then takes the entry after
    // the list's: still one entry past the list.
    h.click('home-back');
    row('s3').click();
    expect(h.page.openScope).toBe('s3');
    expect(document.getElementById('home-app-title')?.textContent).toBe('App details');
    await flush();
    expect(hist.index).toBe(1);
    expect(hist.entries).toHaveLength(2);
    expect(hist.state).toMatch(MARK);
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
    hist.forward();
    await flush();
    expect(h.page.openScope).toBe('s3');
  });

  it('the account views: Back returns to the list, Forward shows them again without a read; `?view=devices` opens Devices with one read and an entry', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    h.click('home-open-devices');
    await h.page.idle();
    expect(h.deviceCalls()).toHaveLength(1);
    expect(hist.state).toMatch(MARK);
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
    expect(document.activeElement?.id).toBe('home-open-devices');
    hist.forward();
    await flush();
    await h.page.idle();
    expect(h.page.view).toBe('devices');
    expect(h.deviceCalls()).toHaveLength(1);

    resetDom();
    const l = await ready({ search: '?view=devices' });
    l.answer = LIST;
    await l.signIn();
    expect(l.page.view).toBe('devices');
    expect(l.deviceCalls()).toHaveLength(1);
    expect(l.win.history.entries).toHaveLength(2);
    expect(document.activeElement?.id).toBe('home-devices-title');
    l.win.history.back();
    await flush();
    expect(l.page.view).toBe('front');
    expect(l.page.list).toBe('ready');
    // The link is the page's address: it never changed.
    expect(l.win.replaced).toEqual([]);
  });

  it('after the sign-in ends, Back and Forward move between what is on screen and read nothing; after Sign out they show nothing of the account', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    row('s1').click();
    advance(15 * MIN);
    expect(h.page.session).toBe('ended');
    const calls = h.calls.length;
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
    expect(row('s1')).not.toBeNull();
    hist.forward();
    await flush();
    expect(h.page.openScope).toBe('s1');
    expect(h.calls).toHaveLength(calls);

    // Sign out: everything goes, and the browser goes back to the page's first entry.
    h.click('home-sign-out');
    expect(hist.go).toHaveBeenLastCalledWith(-1);
    await flush();
    expect(hist.index).toBe(0);
    expect(h.page.stage).toBe('signed_out');
    for (const move of [() => hist.forward(), () => hist.back()]) {
      move();
      await flush();
      expect(h.page.stage).toBe('signed_out');
      expect(document.getElementById('home-sign-in')).not.toBeNull();
      expect(document.querySelector('.home-row')).toBeNull();
      expect(document.getElementById('home-address-hidden-stellar')).toBeNull();
      expect(document.documentElement.outerHTML).not.toContain(G);
    }
    expect(h.calls).toHaveLength(calls);
  });

  it('another account’s sign-in: the entries left by the one before show nothing of it', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn('sub-1');
    const hist = h.win.history;
    row('s1').click();
    advance(15 * MIN);
    h.answer = () => json(200, { scopes: [mine('s9')], nextCursor: null });
    await h.signIn('sub-2', 'home-sign-in-again');
    expect(h.page.view).toBe('front');
    expect(hist.go).toHaveBeenLastCalledWith(-1);
    await flush();
    expect(hist.index).toBe(0);
    // Forward reaches the first account's entry: it shows this account's list, nothing of the other's wallet.
    hist.forward();
    await flush();
    expect(h.page.view).toBe('front');
    expect(row('s9')).not.toBeNull();
    expect(document.querySelector('[data-scope="s1"]')).toBeNull();
    expect(document.getElementById('home-address-hidden-stellar')).toBeNull();
  });

  it('a reload signs out (D553): the entries the page before left show the signed-out page, and after a sign-in only the list', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    row('s1').click();
    const old = h.win.history.state;
    expect(old).toMatch(MARK);
    // The reloaded page: a new page on the same entries, with nothing in memory.
    resetDom();
    const r = start();
    r.win.history.entries.push({ state: old });
    r.win.history.index = 1;
    await r.page.idle();
    for (const move of [() => r.win.history.back(), () => r.win.history.forward()]) {
      move();
      await flush();
      expect(r.page.stage).toBe('signed_out');
    }
    r.answer = LIST;
    await r.signIn();
    r.win.history.back();
    await flush();
    expect(r.page.view).toBe('front');
    r.win.history.forward();
    await flush();
    // The old entry's tag isn't this sign-in's: it is the list, never the wallet it was.
    expect(r.page.view).toBe('front');
    expect(r.page.openScope).toBeNull();
  });

  it('a browser that refuses a new entry: the view still opens, and the way back draws the list without going back in history', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    hist.pushState.mockImplementationOnce(() => {
      throw new DOMException('Too many calls', 'SecurityError');
    });
    row('s1').click();
    expect(h.page.view).toBe('wallet');
    expect(hist.entries).toHaveLength(1);
    h.click('home-back');
    expect(hist.go).not.toHaveBeenCalled();
    expect(h.page.view).toBe('front');
  });

  it('keeps nothing: no storage, and the history entries hold only the marker', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    row('s1').click();
    h.click('home-back');
    await flush();
    h.click('home-open-profile');
    await h.page.idle();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(h.win.history.entries.map((e) => e.state)).toEqual([null, expect.stringMatching(MARK)]);
    expect(h.win.history.pushState.mock.calls.every((c) => c.length === 2 && typeof c[0] === 'string' && MARK.test(c[0] as string))).toBe(true);
  });
});


describe('PR 116’s review (D893)', () => {
  const row = (id: string): HTMLElement => document.querySelector(`.home-row[data-scope="${id}"]`) as HTMLElement;

  it('the link’s wallet never pulls the person out of a view they opened while the list loaded; it stays a row', async () => {
    const h = await ready({ search: '?appId=app_mine1' });
    let answer: ((r: Response) => void) | null = null;
    h.answer = () => new Promise<Response>((r) => (answer = r));
    await h.signInStart();
    await until(() => answer !== null, 'the list to be asked for');
    h.click('home-open-devices');
    expect(h.page.view).toBe('devices');
    (answer as unknown as (r: Response) => void)(json(200, { scopes: [mine('s1', { apps: [app('Mine', { appId: 'app_mine1' })] })], nextCursor: null }));
    await h.page.idle();
    expect(h.page.view).toBe('devices');
    expect(h.win.history.entries).toHaveLength(2);
    expect(h.win.history.state).toMatch(/^home:[A-Za-z0-9_-]{16}:1$/u);
    h.win.history.back();
    await flush();
    expect(h.page.view).toBe('front');
    expect(row('s1')).not.toBeNull();
    // On the front page, the link's wallet opens as before (one entry over the list).
    resetDom();
    const f = await ready({ search: '?appId=app_mine1' });
    f.answer = () => json(200, { scopes: [mine('s1', { apps: [app('Mine', { appId: 'app_mine1' })] })], nextCursor: null });
    await f.signIn();
    expect(f.page.openScope).toBe('s1');
    expect(f.win.history.entries).toHaveLength(2);
  });

  it('an app where the person has no wallet keeps the app’s words in its tools: no wallet is called theirs', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: null });
    await h.signIn();
    row('s3').click();
    expect(document.getElementById('home-app-title')?.textContent).toBe('App details');
    expect(document.querySelector('#home-app-devices > p')?.textContent).toBe('Where you’re signed in to this app with Journear, and what those devices may sign without asking.');
    // D901: the email, in its own card, says "this app" too.
    expect(document.getElementById('home-app-email-summary')?.textContent).toBe('Whether you share your email address with this app.');
    expect(document.querySelector('#home-sign-ins > p')?.textContent).toBe('The sign-ins that open a wallet in this app, if you have one.');
    h.click('home-back');
    row('s1').click();
    expect(document.querySelector('#home-app-devices > p')?.textContent).toContain('signed in to this wallet');
    expect(document.getElementById('home-app-email-summary')?.textContent).toBe('Whether you share your email address with this app.');
    expect(document.querySelector('#home-sign-ins > p')?.textContent).toBe('The sign-ins that open this wallet.');
  });

  it('a view opened while the page’s own Back is on its way waits for it, however late: no flip back to the list', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: null });
    await h.signIn();
    const hist = h.win.history;
    row('s1').click();
    hist.hold = true;
    h.click('home-back');
    row('s3').click();
    // The browser is slow: well past a second, the traversal hasn't landed (the browser is still on the wallet's entry)
    // and no entry was added during it.
    advance(5_000);
    expect(hist.entries).toHaveLength(2);
    expect(hist.index).toBe(1);
    hist.hold = false;
    hist.release();
    await flush();
    expect(h.page.openScope).toBe('s3');
    expect(hist.index).toBe(1);
    expect(hist.state).toMatch(/^home:[A-Za-z0-9_-]{16}:1$/u);
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
  });

  it('a traversal that never lands: after 10 s the view keeps no entry, and a popstate that comes even later changes nothing', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: null });
    await h.signIn();
    const hist = h.win.history;
    row('s1').click();
    hist.hold = true;
    h.click('home-back');
    row('s3').click();
    advance(11_000);
    hist.hold = false;
    hist.release();
    await flush();
    expect(h.page.openScope).toBe('s3');
    expect(hist.index).toBe(0);
  });
});


describe('a wallet’s tabs (D895)', () => {
  const LIST = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: null });
  const MARK = (n: number) => new RegExp(`^home:[A-Za-z0-9_-]{16}:${n}$`, 'u');
  const tab = (which: string): HTMLElement => document.getElementById(`home-tab-${which}`) as HTMLElement;
  const panel = (which: string): HTMLElement => document.getElementById(`home-panel-${which}`) as HTMLElement;
  const key = (el: HTMLElement, k: string): void => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  };

  it('Addresses, Security and Move wallet as tabs: roles, names, one open, Addresses first', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    const list = document.querySelector('[role="tablist"]') as HTMLElement;
    expect(list.getAttribute('aria-label')).toBe('This wallet');
    expect([...list.querySelectorAll('[role="tab"]')].map((t) => [t.id, t.textContent, t.getAttribute('aria-selected'), t.getAttribute('tabindex'), t.getAttribute('aria-controls')])).toEqual([
      ['home-tab-addresses', 'Addresses', 'true', '0', 'home-panel-addresses'],
      ['home-tab-security', 'Security', 'false', '-1', 'home-panel-security'],
      ['home-tab-move', 'Move wallet', 'false', '-1', 'home-panel-move'],
    ]);
    for (const which of ['addresses', 'security', 'move']) {
      expect(panel(which).getAttribute('role')).toBe('tabpanel');
      expect(panel(which).getAttribute('aria-labelledby')).toBe(`home-tab-${which}`);
    }
    expect([panel('addresses').hidden, panel('security').hidden, panel('move').hidden]).toEqual([false, true, true]);
    expect(panel('addresses').contains(document.getElementById('home-address-hidden-stellar'))).toBe(true);
    expect(panel('security').contains(document.getElementById('home-sign-ins'))).toBe(true);
    expect(panel('move').contains(document.getElementById('home-export'))).toBe(true);
    expect(h.page.tab).toBe('addresses');
    // An app where the person has no wallet: the same tabs, its list named for the app.
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s3"]') as HTMLElement).click();
    expect(document.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('This app');
  });

  it('the arrow keys, Home and End move between the tabs without opening one; Enter or Space (a click) opens it', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    tab('addresses').focus();
    key(tab('addresses'), 'ArrowRight');
    expect(document.activeElement?.id).toBe('home-tab-security');
    expect(tab('security').getAttribute('tabindex')).toBe('0');
    expect(tab('addresses').getAttribute('tabindex')).toBe('-1');
    expect(h.page.tab).toBe('addresses');
    key(tab('security'), 'End');
    expect(document.activeElement?.id).toBe('home-tab-move');
    key(tab('move'), 'ArrowRight');
    expect(document.activeElement?.id).toBe('home-tab-addresses');
    key(tab('addresses'), 'ArrowLeft');
    expect(document.activeElement?.id).toBe('home-tab-move');
    key(tab('move'), 'Home');
    expect(document.activeElement?.id).toBe('home-tab-addresses');
    expect(h.win.history.entries).toHaveLength(2);
    // A button's Enter and Space are its click.
    tab('security').click();
    expect(h.page.tab).toBe('security');
    expect(tab('security').getAttribute('aria-selected')).toBe('true');
    expect(panel('security').hidden).toBe(false);
    expect(panel('addresses').hidden).toBe(true);
    expect(document.activeElement?.id).toBe('home-tab-security');
  });

  it('D901: only “Move wallet” adds a history entry; Addresses and Security replace what it shows; Back from “Move wallet” returns to the tab the person came from; nothing is read', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(hist.entries).toHaveLength(2);
    expect(hist.state).toMatch(MARK(1));
    // Addresses ↔ Security, as often as the person likes: the wallet's one entry, its marker unchanged.
    for (let i = 0; i < 25; i++) {
      tab('security').click();
      tab('addresses').click();
    }
    tab('security').click();
    expect(hist.entries).toHaveLength(2);
    expect(hist.index).toBe(1);
    expect(hist.state).toMatch(MARK(1));
    expect(hist.pushState).toHaveBeenCalledTimes(1);
    expect(hist.replaceState).not.toHaveBeenCalled();
    const calls = h.calls.length;
    // "Move wallet": one entry.
    tab('move').click();
    expect(hist.state).toMatch(MARK(2));
    expect(hist.entries).toHaveLength(3);
    // Back: the tab the person came from, with the focus on it.
    hist.back();
    await flush();
    expect(h.page.tab).toBe('security');
    expect(document.activeElement?.id).toBe('home-tab-security');
    // Forward: "Move wallet" again.
    hist.forward();
    await flush();
    expect(h.page.tab).toBe('move');
    // Another tab from "Move wallet": the browser goes back to the entry it was entered from, which shows that tab; the
    // page's own popstate changes nothing on screen.
    tab('addresses').click();
    expect(h.page.tab).toBe('addresses');
    expect(hist.go).toHaveBeenLastCalledWith(-1);
    await flush();
    expect(hist.index).toBe(1);
    expect(h.page.tab).toBe('addresses');
    expect(document.activeElement?.id).toBe('home-tab-addresses');
    // Forward reaches "Move wallet" again; Back from it, the tab chosen.
    hist.forward();
    await flush();
    expect(h.page.tab).toBe('move');
    hist.back();
    await flush();
    expect(h.page.tab).toBe('addresses');
    // Back from a tab other than "Move wallet": the list.
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
    expect(hist.index).toBe(0);
    hist.forward();
    await flush();
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).toBe('addresses');
    // Tab changes, Back and Forward read nothing.
    expect(h.calls).toHaveLength(calls);
    // "Move wallet" and another tab, back and forth: never more than the wallet's entry and "Move wallet"'s.
    for (let i = 0; i < 10; i++) {
      tab('move').click();
      tab(i % 2 === 0 ? 'security' : 'addresses').click();
      await flush();
    }
    expect(hist.entries.length).toBeLessThanOrEqual(3);
    expect(hist.index).toBe(1);
    // The same tab again adds nothing.
    tab('addresses').click();
    expect(hist.index).toBe(1);
    // "Your wallets" goes back to the list's own entry.
    h.click('home-back');
    expect(hist.go).toHaveBeenLastCalledWith(-1);
    await flush();
    expect(h.page.view).toBe('front');
    expect(hist.index).toBe(0);
    // Opening the wallet again starts on Addresses.
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(h.page.tab).toBe('addresses');
  });

  it('D901: “Your wallets” from “Move wallet” goes back past both entries; the entries hold only the marker', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    tab('security').click();
    tab('move').click();
    expect(hist.entries).toHaveLength(3);
    h.click('home-back');
    expect(hist.go).toHaveBeenLastCalledWith(-2);
    await flush();
    expect(h.page.view).toBe('front');
    expect(hist.index).toBe(0);
    for (const e of hist.entries) expect(JSON.stringify(e.state ?? null)).toMatch(/^(null|"home:[A-Za-z0-9_-]{16}:[12]")$/u);
  });

  it('D901: tabs pressed while the page’s own Back is on its way: one entry for “Move wallet” at most, never the list’s replaced', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    tab('move').click();
    hist.hold = true;
    // Leaving "Move wallet" asks the browser to go back; before it has, "Move wallet" again, then Security.
    tab('addresses').click();
    tab('move').click();
    expect(h.page.tab).toBe('move');
    hist.release();
    await flush();
    // "Move wallet"'s entry, added once the traversal is done.
    expect(hist.index).toBe(2);
    expect(hist.state).toMatch(MARK(2));
    hist.hold = false;
    hist.back();
    await flush();
    expect(h.page.tab).toBe('addresses');
    // "Your wallets" while held, then a tab change on the list's way back can't replace the list's entry.
    tab('move').click();
    hist.hold = true;
    h.click('home-back');
    expect(h.page.view).toBe('front');
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    tab('security').click();
    hist.release();
    await flush();
    hist.hold = false;
    expect(h.page.tab).toBe('security');
    expect(hist.index).toBe(1);
    expect(hist.state).toMatch(MARK(1));
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
    hist.forward();
    await flush();
    expect(h.page.tab).toBe('security');
  });

  it('D901, PR 130’s review: a traversal that lands after the page stopped waiting leaves “Move wallet”, opened again meanwhile, on screen', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    tab('move').click();
    hist.hold = true;
    tab('addresses').click();
    tab('move').click();
    h.click('home-export-open');
    const state = h.page.moving.state;
    expect(h.page.tab).toBe('move');
    advance(REWIND_GIVE_UP_MS + 1000);
    hist.hold = false;
    hist.release();
    await flush();
    // The late landing on the entry "Move wallet" was entered from changes nothing on screen.
    expect(h.page.tab).toBe('move');
    expect(h.page.moving.state).toBe(state);
    expect(document.getElementById('home-export-start')).not.toBeNull();
    expect(hist.index).toBe(1);
    // "Move wallet" kept no entry (the page stopped waiting): Back leaves the wallet's page.
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
  });

  it('D901, PR 130’s review: “Your wallets” pressed before the browser has gone back from “Move wallet” waits for it, then goes on to the list: screen and entry agree', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    tab('move').click();
    hist.hold = true;
    tab('addresses').click();
    // Not landed yet: the browser is still on "Move wallet"'s entry.
    expect(hist.state).toMatch(MARK(2));
    h.click('home-back');
    expect(h.page.view).toBe('front');
    hist.hold = false;
    hist.release();
    await flush();
    await flush();
    expect(hist.index).toBe(0);
    expect(h.page.view).toBe('front');
    // Back from the list leaves Home; Forward shows the wallet (on the tab chosen) again.
    hist.back();
    await flush();
    expect(hist.left).toBe(1);
    hist.forward();
    await flush();
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).toBe('addresses');
  });

  it('D901, PR 130’s review: a browser that can’t go back (`history.go` throws): “Move wallet” keeps one entry over the wallet’s, however often it is left and entered', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const hist = h.win.history;
    const realGo = hist.go.getMockImplementation()!;
    hist.go.mockImplementation(() => {
      throw new Error('refused');
    });
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    for (let i = 0; i < 5; i++) {
      tab('move').click();
      expect(h.page.tab).toBe('move');
      tab(i % 2 === 0 ? 'addresses' : 'security').click();
      expect(h.page.tab).toBe(i % 2 === 0 ? 'addresses' : 'security');
    }
    expect(hist.entries).toHaveLength(3);
    tab('move').click();
    expect(hist.entries).toHaveLength(3);
    expect(hist.index).toBe(2);
    // The browser's own Back still works: from "Move wallet" to the wallet's entry, then the list.
    hist.go.mockImplementation(realGo);
    hist.back();
    await flush();
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).not.toBe('move');
    hist.back();
    await flush();
    expect(h.page.view).toBe('front');
  });
});

describe('the phone’s “Sign in again” chip (D895, as revised after PR 122’s review)', () => {
  const LIST = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: null });
  const rect = (top: number, height: number, left = 0, width = 390): DOMRect => ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  const frame = (): Promise<void> => new Promise((r) => setImmediate(r));
  const shown = (): boolean => document.getElementById('home-again-chip')?.hasAttribute('data-shown') === true;

  it('shows once the notice offers "Sign in again" and is out of view, and stays: on the list, Addresses and Security, over controls too; room at the foot while it shows', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const chip = document.getElementById('home-again-chip') as HTMLElement;
    expect(chip.closest('#app')).toBeNull();
    chip.getBoundingClientRect = () => rect(window.innerHeight - 60, 44, 120, 150);
    const banner = document.getElementById('home-banner') as HTMLElement;
    banner.getBoundingClientRect = () => rect(-200, 60);
    expect(shown()).toBe(false);
    expect(document.body.classList.contains('home-chip-on')).toBe(false);
    advance(13 * MIN + 1000);
    // The list, mid-page: shown, with room at the page's foot.
    expect(shown()).toBe(true);
    expect(document.body.classList.contains('home-chip-on')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--home-chip-space')).toBe('76px');
    // A control under it changes nothing: it stays (no flicker).
    (document.querySelector('#app button') as HTMLElement).getBoundingClientRect = () => rect(790, 32, 140, 80);
    window.dispatchEvent(new Event('scroll'));
    await frame();
    expect(shown()).toBe(true);
    // A wallet's Addresses and Security.
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(h.page.tab).toBe('addresses');
    expect(shown()).toBe(true);
    h.click('home-tab-security');
    expect(shown()).toBe(true);
    // The notice in view: gone, and so is the room.
    banner.getBoundingClientRect = () => rect(70, 60);
    window.dispatchEvent(new Event('scroll'));
    await frame();
    expect(shown()).toBe(false);
    expect(document.body.classList.contains('home-chip-on')).toBe(false);
    // Hidden, it takes no click or focus: `visibility: hidden` (home.css) unless data-shown; it is a real button only when shown.
    expect(chip.getAttribute('data-shown')).toBeNull();
  });

  it('never on “Move wallet”, in any screen of the flow, even when the flow changes screen with no scroll', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.getElementById('home-again-chip') as HTMLElement).getBoundingClientRect = () => rect(780, 44, 120, 150);
    (document.getElementById('home-banner') as HTMLElement).getBoundingClientRect = () => rect(-200, 60);
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.click('home-tab-move');
    advance(13 * MIN + 1000);
    expect(document.getElementById('home-ending')).not.toBeNull();
    expect(shown()).toBe(false);
    h.click('home-export-open');
    expect(shown()).toBe(false);
    // Security: it shows; Forward to Move wallet (D901: Security went back to the entry before it): it goes, with no
    // scroll event.
    h.click('home-tab-security');
    expect(shown()).toBe(true);
    await flush();
    h.win.history.forward();
    await flush();
    expect(h.page.tab).toBe('move');
    expect(shown()).toBe(false);
  });

  it('pressed: up to the notice, focus on its "Sign in again"; it leaves nothing; signed out it goes', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.getElementById('home-again-chip') as HTMLElement).getBoundingClientRect = () => rect(780, 44, 120, 150);
    (document.getElementById('home-banner') as HTMLElement).getBoundingClientRect = () => rect(-200, 60);
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.click('home-tab-security');
    advance(13 * MIN + 1000);
    const chip = document.getElementById('home-again-chip') as HTMLElement;
    expect(chip.textContent).toContain('Sign in again');
    expect(document.getElementById(chip.getAttribute('aria-describedby') ?? '')?.textContent?.trim()).toBe('Your sign-in to Passport Home ends soon.');
    const scrolled = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    chip.click();
    expect(scrolled).toHaveBeenCalledWith(0, 0);
    expect(document.activeElement?.id).toBe('home-sign-in-again');
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).toBe('security');
    advance(2 * MIN + 1000);
    expect(document.getElementById('home-again-chip-why')?.textContent?.trim()).toBe('Your sign-in to Passport Home has ended.');
    h.click('home-sign-out');
    expect(shown()).toBe(false);
    expect(document.body.classList.contains('home-chip-on')).toBe(false);
  });
});

describe('PR 122’s review: Back between tabs and the tab stop', () => {
  const LIST = () => json(200, { scopes: [mine('s1')], nextCursor: null });
  const rect = (top: number, height: number): DOMRect => ({ top, bottom: top + height, left: 0, right: 390, width: 390, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

  it('Back or Forward to a tab with the tab list above the window brings it back into view (smooth only without reduced motion)', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    // D901: only "Move wallet" has an entry of its own over the wallet's.
    document.getElementById('home-tab-move')?.click();
    const scrolled = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 900 });
    // Every redraw makes a new list: wherever it is drawn, it is 400 px above the window's top.
    const orig = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('home-tabs') ? rect(-400, 48) : orig.call(this);
    };
    h.win.history.back();
    await flush();
    expect(h.page.tab).toBe('addresses');
    expect(scrolled).toHaveBeenLastCalledWith({ top: 492, behavior: 'smooth' });
    expect(document.activeElement?.id).toBe('home-tab-addresses');
    // Reduced motion: no smooth scroll.
    const realMatch = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    h.win.history.forward();
    await flush();
    expect(h.page.tab).toBe('move');
    expect(scrolled).toHaveBeenLastCalledWith({ top: 492, behavior: 'auto' });
    // A tab opened by a click doesn't scroll (the person is at the tabs), nor does the page's own Back it starts.
    scrolled.mockClear();
    document.getElementById('home-tab-addresses')?.click();
    await flush();
    expect(scrolled).not.toHaveBeenCalled();
    HTMLElement.prototype.getBoundingClientRect = orig;
    window.matchMedia = realMatch;
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  });

  it('focus leaving the tab list puts the tab stop back on the open tab', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    const tab = (w: string) => document.getElementById(`home-tab-${w}`) as HTMLElement;
    tab('addresses').focus();
    tab('addresses').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(tab('security').getAttribute('tabindex')).toBe('0');
    expect(tab('addresses').getAttribute('tabindex')).toBe('-1');
    // Focus moves within the list: nothing resets.
    tab('security').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: tab('move') }));
    expect(tab('security').getAttribute('tabindex')).toBe('0');
    // Focus leaves the list: the open tab (Addresses) is the stop again.
    tab('security').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.getElementById('home-back') }));
    expect(tab('addresses').getAttribute('tabindex')).toBe('0');
    expect(tab('security').getAttribute('tabindex')).toBe('-1');
    expect(tab('move').getAttribute('tabindex')).toBe('-1');
  });
});

describe('D897: the Security tab’s reads, and the badges of a shared wallet', () => {
  const LIST = () => json(200, { scopes: [mine('s1', { apps: [app('Sodax'), app('Sodax Earn')] }), mine('s2')], nextCursor: null });

  it('opening Security reads the wallet’s devices once; Back and Forward to it read nothing; another visit reads again', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    h.devicesAnswer = () => json(200, { scopes: [{ scopeId: 's1', apps: [{ appId: 'app_Sodax', name: 'Sodax', status: 'active' }], devices: [], consents: [], email: [], more: false, canStop: true }], nextCursor: null });
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(h.deviceCalls()).toHaveLength(0);
    h.click('home-tab-security');
    await h.page.idle();
    expect(h.deviceCalls().map((c) => c.url.search)).toEqual(['?scopeId=s1']);
    expect(document.getElementById('home-app-devices-summary')?.textContent).toBe('Not signed in to this wallet anywhere right now.');
    // The other sections read nothing until asked.
    expect(h.nameCalls()).toHaveLength(0);
    h.click('home-tab-addresses');
    h.click('home-tab-security');
    await h.page.idle();
    h.win.history.back();
    await flush();
    h.win.history.forward();
    await flush();
    await h.page.idle();
    expect(h.page.tab).toBe('security');
    expect(h.deviceCalls()).toHaveLength(1);
    h.click('home-back');
    await flush();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.click('home-tab-security');
    await h.page.idle();
    expect(h.deviceCalls()).toHaveLength(2);
  });

  it('a wallet two apps share reads "the apps" in its badge and its answer; one app keeps "the app"', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    expect(document.querySelector('.home-row[data-scope="s1"] > .badge')?.textContent).toBe('Safe if the apps close');
    expect(document.querySelector('.home-row[data-scope="s2"] > .badge')?.textContent).toBe('Safe if the app closes');
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(document.querySelector('#home-coverage .badge')?.textContent).toBe('Safe if the apps close');
    // The answer's "No." is read with the question, before the badge; not shown.
    expect(document.querySelector('#home-coverage > .sr-only')?.textContent).toBe('Does this wallet need these apps? No. ');
    expect(document.querySelector('#home-coverage .home-coverage-text')?.textContent).toBe('If these apps shut down, you can still sign in to this wallet through Journear.');
    expect([...document.querySelector('#home-coverage')!.children].map((c) => c.className.split(' ')[0])).toEqual(['sr-only', 'badge', 'home-coverage-text']);
    expect(coverageText('partner_client', true, false, 2).badge).toBe('Needs the apps');
    expect(coverageText('partner_client', true, false, 1).badge).toBe('Needs the app');
  });
});

describe('D901: one card for what the apps get from the person', () => {
  const LIST = () => json(200, { scopes: [mine('s1', { apps: [app('Sodax'), app('Sodax Earn')] }), mine('s2')], nextCursor: null });
  const headings = (): string[] => [...document.querySelectorAll('#home-panel-security h1, #home-panel-security h2, #home-panel-security h3')].map((x) => `${x.tagName} ${x.textContent}`);

  it('Security’s order: Ways to sign in, Devices and auto-approve, then the card with the email and the name; its title plural for a shared wallet, singular for one app', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.click('home-tab-security');
    expect(headings()).toEqual(['H2 Ways to sign in', 'H2 Devices and auto-approve', 'H2 What these apps get from you', 'H3 Your email', 'H3 Your name']);
    const card = document.getElementById('home-app-gets') as HTMLElement;
    expect(card.tagName).toBe('SECTION');
    expect(card.getAttribute('aria-labelledby')).toBe('home-app-gets-title');
    expect(document.getElementById('home-app-gets-summary')?.textContent).toBe('Your email and your name, if you chose to share them.');
    // Each part is a section named by its own heading.
    expect(document.getElementById('home-app-email')?.getAttribute('aria-labelledby')).toBe('home-app-email-title');
    expect(document.getElementById('home-app-profile')?.getAttribute('aria-labelledby')).toBe('home-app-profile-title');
    // The devices' line no longer speaks of the email.
    expect(document.getElementById('home-app-devices-summary')?.textContent).toBe('Where you’re signed in to this wallet, and what those devices may sign without asking.');
    h.click('home-back');
    await flush();
    (document.querySelector('.home-row[data-scope="s2"]') as HTMLElement).click();
    h.click('home-tab-security');
    expect(headings()).toContain('H2 What this app gets from you');
    expect(HOME_TEXT.getsTitle(1)).toBe('What this app gets from you');
    expect(HOME_TEXT.getsTitle(2)).toBe('What these apps get from you');
  });

  it('the Security tab’s one read gives the email part its line; its rows wait for “Show email sharing”, which reads nothing more while fresh; the name reads only on its own button', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    h.devicesAnswer = () =>
      json(200, {
        scopes: [{ scopeId: 's1', apps: [{ appId: 'app_Sodax', name: 'Sodax', status: 'active' }, { appId: 'app_SodaxEarn', name: 'Sodax Earn', status: 'active' }], devices: [], consents: [], email: [{ appId: 'app_Sodax', addresses: ['ada@example.com'] }], more: false, canStop: true }],
        nextCursor: null,
      });
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.click('home-tab-security');
    await h.page.idle();
    expect(h.deviceCalls()).toHaveLength(1);
    expect(document.getElementById('home-app-devices-summary')?.textContent).toBe('Not signed in to this wallet anywhere right now.');
    expect(document.getElementById('home-app-email-summary')?.textContent).toBe('Your email is shared with Sodax.');
    expect(document.getElementById('home-app-email-summary')?.hasAttribute('data-read')).toBe(true);
    // Not the address until asked.
    expect(pageText()).not.toContain('ada@example.com');
    h.click('home-app-email-show');
    await h.page.idle();
    expect(h.deviceCalls()).toHaveLength(1);
    expect(document.querySelector('#home-app-email .home-email')?.textContent).toContain('ada@example.com');
    expect(document.getElementById('home-stop-email-app-s1-app_Sodax')?.textContent).toBe('Stop sharing email');
    expect(document.activeElement?.id).toBe('home-app-email-title');
    // The devices' cards still wait for their own button; the email rows are not in the devices section.
    expect(h.page.devices.app).toBe('ready');
    expect(document.getElementById('home-app-devices-show')).not.toBeNull();
    expect(document.querySelector('#home-app-devices .home-email')).toBeNull();
    expect(h.nameCalls()).toHaveLength(0);
    // Leaving the page drops it: next time the email part starts closed again.
    h.click('home-back');
    await flush();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    h.click('home-tab-security');
    await h.page.idle();
    expect(document.querySelector('#home-app-email .home-email')).toBeNull();
    expect(document.getElementById('home-app-email-show')).not.toBeNull();
  });
});

describe('the shell (D888)', () => {
  const LIST = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: null });

  it('one header outside the page’s content: who is signed in and Sign out in it while signed in (no nav: it holds no navigation), nothing of them after sign-out', async () => {
    const h = await ready();
    const headers = document.querySelectorAll('header');
    expect(headers).toHaveLength(1);
    expect(headers[0]?.closest('#app')).toBeNull();
    // Signed out: the bar has no account part and no notice.
    const account = document.getElementById('home-account') as HTMLElement;
    expect(account.closest('header')).toBe(headers[0]);
    expect(account.textContent).toBe('');
    expect(document.getElementById('home-banner')?.textContent).toBe('');
    h.answer = LIST;
    await h.signIn();
    expect(document.querySelector('nav')).toBeNull();
    expect(account.querySelector('#home-who')?.textContent).toBe('Signed in with Google');
    expect(account.querySelector('#home-sign-out')).not.toBeNull();
    // The page's content has its heading, no second header, and none of the bar's parts.
    expect(document.querySelector('#app header, #app #home-who, #app #home-sign-out, #app #home-banner')).toBeNull();
    expect(document.getElementById('home-title')?.closest('#app')).not.toBeNull();
    h.click('home-sign-out');
    expect(account.textContent).toBe('');
    expect(document.getElementById('home-who')).toBeNull();
    expect(document.querySelectorAll('header')).toHaveLength(1);
  });

  it('the notice is a row of the bar: it sits after who is signed in, inside the header, never over the page', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const header = document.querySelector('header') as HTMLElement;
    const notice = document.getElementById('home-banner')?.parentElement as HTMLElement;
    expect(notice.parentElement).toBe(header);
    expect(notice.previousElementSibling?.id).toBe('home-account');
    expect(notice.nextElementSibling).toBeNull();
  });

  it('a sign-in again that fails is said in the bar’s notice, where it was started, not at the top of the page', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    advance(15 * MIN);
    // The browser blocks the window.
    h.win.openResult = null;
    h.click('home-sign-in-again');
    expect(h.page.errorCode).toBe('popup_blocked');
    expect(document.getElementById('home-notice')?.textContent).toBe('');
    const failed = document.getElementById('home-renew-problem') as HTMLElement;
    expect(failed.closest('#home-banner')).not.toBeNull();
    expect(failed.textContent).toContain('Your browser blocked the sign-in window.');
    // The ended notice and its Sign in again stay under it.
    expect(document.getElementById('home-ended')).not.toBeNull();
    // Dismiss takes it away; a new attempt clears it too.
    (failed.querySelector('button.link') as HTMLElement).click();
    expect(document.getElementById('home-renew-problem')).toBeNull();
    expect(h.page.errorCode).toBeNull();
  });

  it('the notice is in the bar, a live region kept for the page’s life; it never touches the page’s content', async () => {
    const h = await ready();
    const banner = document.getElementById('home-banner');
    expect(banner?.getAttribute('aria-live')).toBe('polite');
    expect(banner?.closest('header')).not.toBeNull();
    h.answer = LIST;
    await h.signIn();
    const app = document.getElementById('app')?.innerHTML;
    advance(15 * MIN - HOME_EXPIRY_WARN_MS);
    expect(document.getElementById('home-ending')?.closest('#home-banner')).toBe(banner);
    advance(HOME_EXPIRY_WARN_MS);
    expect(document.getElementById('home-ended')?.closest('#home-banner')).toBe(banner);
    expect(document.getElementById('app')?.innerHTML).toBe(app);
    // The same element throughout: a live region that is there before it speaks.
    expect(document.getElementById('home-banner')).toBe(banner);
  });

  it('a skip link before the bar moves focus into the page and never follows its #app', async () => {
    await ready();
    const skip = document.body.firstElementChild as HTMLAnchorElement;
    expect(skip.tagName).toBe('A');
    expect(skip.textContent).toBe('Skip to content');
    expect(skip.getAttribute('href')).toBe('#app');
    expect(skip.nextElementSibling?.tagName).toBe('HEADER');
    const main = document.getElementById('app') as HTMLElement;
    expect(main.getAttribute('tabindex')).toBe('-1');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    skip.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(main);
  });

  it('D895: the copy line takes no space until a copy fails (Copy and the guarded buttons are on different tabs now)', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    const line = document.getElementById('home-copied') as HTMLElement;
    const box = line.parentElement as HTMLElement;
    expect(box.classList.contains('reserved')).toBe(false);
    expect(box.classList.contains('home-copied-box')).toBe(true);
    expect(box.querySelectorAll(':scope > .sizer')).toHaveLength(0);
    expect(line.getAttribute('role')).toBe('status');
    expect(line.textContent).toBe('');
    // The addresses and the Support ID sit side by side where there is room; the per-app tools come after the line.
    expect(document.querySelector('.home-app-split > .home-app-addresses + .home-support')).not.toBeNull();
    expect(box.nextElementSibling).toBeNull();
    // D895: the line is in the Addresses tab's panel; the tools are in Security's, after it.
    expect(document.getElementById('home-panel-addresses')?.contains(box)).toBe(true);
    expect(document.getElementById('home-panel-security')?.contains(document.getElementById('home-app-extras'))).toBe(true);
  });
});

describe('the sign-in’s end', () => {
  const LIST = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: 's3' });

  it('warns two minutes before, then ends at 15 minutes; the screen stays and nothing is fetched', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    const before = document.getElementById('home-content')?.innerHTML;
    advance(15 * MIN - HOME_EXPIRY_WARN_MS - 1000);
    expect(h.page.session).toBe('active');
    expect(document.getElementById('home-ending')).toBeNull();
    advance(1000);
    expect(h.page.session).toBe('ending');
    expect(document.getElementById('home-ending')?.textContent).toContain('ends in about 2 minutes');
    expect(document.getElementById('home-banner')?.getAttribute('aria-live')).toBe('polite');
    expect(document.getElementById('home-content')?.innerHTML).toBe(before);

    advance(HOME_EXPIRY_WARN_MS);
    expect(h.page.session).toBe('ended');
    expect(h.page.stage).toBe('signed_in');
    expect(document.getElementById('home-ended')?.textContent).toContain('has ended. Everything on screen stays.');
    expect(document.getElementById('home-content')?.innerHTML).toBe(before);
    expect(document.getElementById('home-address-hidden-stellar')?.textContent).toBe('Stellar: hidden');

    // Nothing is sent after the end: not by the page on its own, however long it waits, and not by a click.
    advance(60 * MIN);
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(1);
    h.click('home-back');
    h.click('home-more');
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(1);
    expect(h.page.requests).toBe(1);
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's3']);
  });

  it('notices the end when the page is shown again after its timers slept', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    now += 16 * MIN;
    expect(h.page.session).toBe('active');
    h.win.dispatch('visibilitychange');
    expect(h.page.session).toBe('ended');
    expect(h.appCalls()).toHaveLength(1);
  });

  it('a 401 ends it: the screen stays, the request is not sent again', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    h.answer = () => refusal(401, 'home_identity_expired');
    h.click('home-more');
    await h.page.idle();
    expect(h.page.session).toBe('ended');
    expect(h.appCalls()).toHaveLength(2);
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s1', 's3']);
    expect(document.getElementById('home-ended')).not.toBeNull();
    expect(document.getElementById('home-problem')).toBeNull();
    advance(30 * MIN);
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(2);
  });

  it('signing in again as the same account keeps the screen, fetches nothing, and uses a new key', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    const first = (await verifiedHeader(h.appCalls()[0] as Call)).header;
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    advance(15 * MIN);
    expect(h.page.session).toBe('ended');
    const before = document.getElementById('home-content')?.innerHTML;

    h.click('home-sign-in-again');
    expect(h.page.renewing).toBe(true);
    expect(h.page.stage).toBe('signed_in');
    expect(document.getElementById('home-banner')?.textContent).toContain('Finish signing in with Google in the other window.');
    expect(document.getElementById('home-content')?.innerHTML).toBe(before);
    await until(() => h.page.awaitingChild);
    h.hello();
    await h.relay(h.token());
    await h.page.idle();
    expect(h.page.session).toBe('active');
    expect(h.page.renewing).toBe(false);
    expect(document.getElementById('home-banner')?.textContent).toBe('');
    expect(document.getElementById('home-content')?.innerHTML).toBe(before);
    // The page sent nothing by itself after the new sign-in.
    expect(h.appCalls()).toHaveLength(1);

    h.click('home-back');
    h.answer = () => json(200, { scopes: [scope('s7')], nextCursor: null });
    h.click('home-more');
    await h.page.idle();
    const second = await verifiedHeader(h.appCalls()[1] as Call);
    expect(second.signed).toBe(true);
    expect(Array.from(second.header.key)).not.toEqual(Array.from(first.key));
    expect(Array.from(second.header.salt)).not.toEqual(Array.from(first.salt));
    expect(second.header.expiresAtMs).toBe(T0 + 30 * MIN);
    expect(second.header.counter).toBe(1);
  });

  it('signing in again early replaces the warning; another account starts the screen over', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    advance(15 * MIN - HOME_EXPIRY_WARN_MS);
    expect(h.page.session).toBe('ending');
    h.answer = () => json(200, { scopes: [mine('s2', { apps: [app('Other account app')] })], nextCursor: null });
    await h.signIn('sub-2', 'home-sign-in-again');
    expect(h.page.session).toBe('active');
    expect(h.appCalls()).toHaveLength(2);
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s2']);
    expect(pageText()).not.toContain('App s1');
  });

  it('an answer for one account that arrives after another signed in is thrown away, never shown', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn('sub-1');
    advance(15 * MIN - HOME_EXPIRY_WARN_MS);
    let release: (r: Response) => void = () => {};
    h.answer = () => new Promise<Response>((r) => (release = r));
    h.click('home-more');
    await until(() => h.appCalls().length === 2);
    // Account B signs in while A's request is still on its way.
    h.answer = () => json(200, { scopes: [mine('s2', { apps: [app('B only')] })], nextCursor: null });
    await h.signInStart('sub-2', 'home-sign-in-again');
    await until(() => document.querySelector('.home-row[data-scope="s2"]') !== null, 'account B’s list');
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s2']);
    release(json(200, { scopes: [mine('s7', { apps: [app('A secret app')], supportId: 'HANA-ZZZZ-ZZZZ' })], nextCursor: null }));
    await h.page.idle();
    await tick();
    expect(pageText()).not.toContain('A secret app');
    expect(document.documentElement.outerHTML).not.toContain('HANA-ZZZZ-ZZZZ');
    expect([...document.querySelectorAll('.home-row[data-scope]')].map((c) => c.getAttribute('data-scope'))).toEqual(['s2']);
    expect(h.page.errorCode).toBeNull();
  });

  it('a request cut off by signing in again as the same account shows no problem and is not sent again', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    advance(15 * MIN - HOME_EXPIRY_WARN_MS);
    let fail: (e: unknown) => void = () => {};
    h.answer = () => new Promise<Response>((_, reject) => (fail = reject));
    h.click('home-more');
    await until(() => h.appCalls().length === 2);
    // The old request dies (its sign-in was replaced) only after the new sign-in is in.
    await h.signInStart('sub-1', 'home-sign-in-again');
    await until(() => h.page.session === 'active' && !h.page.renewing, 'the new sign-in');
    fail(new TypeError('The request was cut off'));
    await h.page.idle();
    expect(h.page.errorCode).toBeNull();
    expect(document.getElementById('home-problem')).toBeNull();
    expect(pageText()).not.toContain('not reachable');
    expect([...document.querySelectorAll('.home-row[data-scope]')]).toHaveLength(2);
    expect(document.getElementById('home-more')?.hasAttribute('disabled')).toBe(false);
    advance(MIN);
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(2);
  });

  it('a failed new sign-in leaves the screen and the ended state as they were', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    advance(15 * MIN);
    h.click('home-sign-in-again');
    await until(() => h.page.awaitingChild);
    h.hello();
    await h.relay({ error: 'access_denied' });
    await h.page.idle();
    expect(h.page.session).toBe('ended');
    expect(h.page.errorCode).toBe('login_cancelled');
    expect(document.getElementById('home-ended')).not.toBeNull();
    expect([...document.querySelectorAll('.home-row[data-scope]')]).toHaveLength(2);
  });

  it('keeps the sign-in in memory only: no storage, no URL, no log', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    advance(15 * MIN);
    await h.signIn('sub-1', 'home-sign-in-again');
    expect(setItem).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
    expect(window.localStorage.length).toBe(0);
    expect(document.cookie).toBe('');
    expect(h.win.location.assigned).toEqual([]);
    expect(h.win.replaced).toEqual([]);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    // The token is nowhere in the document, and no request URL carries the header's parts.
    const { header } = await verifiedHeader(h.appCalls()[0] as Call);
    expect(document.documentElement.outerHTML).not.toContain(header.jwt.slice(0, 40));
    for (const c of h.calls) expect(c.url.toString()).not.toContain(header.jwt.slice(0, 40));
  });

  it('Sign out drops everything, and an answer still on its way is ignored', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    let release: (r: Response) => void = () => {};
    h.answer = () => new Promise<Response>((r) => (release = r));
    h.click('home-more');
    await until(() => h.appCalls().length === 2);
    h.click('home-sign-out');
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.session).toBe('none');
    expect(pageText()).not.toContain('App s1');
    release(json(200, { scopes: [scope('s7')], nextCursor: null }));
    await h.page.idle();
    expect(pageText()).not.toContain('App s7');
    advance(20 * MIN);
    expect(h.page.session).toBe('none');
    expect(document.getElementById('home-ended')).toBeNull();
  });
});

describe('API refusals', () => {
  it.each([
    [404, 'home_no_wallet', 'There is no wallet for this sign-in in that app.'],
    [429, 'home_busy', 'Passport Home has reached its limit for today. Try again tomorrow.'],
    [429, 'rate_limited', 'Too many requests. Wait a minute and try again.'],
    [403, 'home_account_mismatch', 'Sign in as the same account you used in Passport Home.'],
    [409, 'link_pending', 'A sign-in method is still being added to this wallet. Try again once that has finished.'],
    [409, 'counter_reused', 'That request was already sent. Try again.'],
    [503, 'home_directory_unavailable', 'Passport Home is not reachable right now. Nothing on screen was lost. Try again in a moment.'],
    [503, 'rate_limiter_unavailable', 'Passport Home is not reachable right now. Nothing on screen was lost. Try again in a moment.'],
    [502, 'near_unavailable', 'Passport Home is not reachable right now. Nothing on screen was lost. Try again in a moment.'],
    [500, 'something_new', 'Passport Home is not reachable right now. Nothing on screen was lost. Try again in a moment.'],
    [429, 'something_new', 'Too many requests. Wait a minute and try again.'],
    [400, 'something_new', 'Something went wrong. Try again.'],
  ])('%i %s reads as a plain sentence, never the API’s own words', (status, code, text) => {
    const p = homeProblem(new ApiError(status, code, '<b>internal</b> scope s1 sub 123', null, 'req_abc'));
    expect(p).toEqual({ code, text, requestId: 'req_abc', signInAgain: false });
  });

  it('every 401 asks for a new sign-in; a network failure is "not reachable"; odd codes and ids are not shown', () => {
    for (const code of ['home_identity_expired', 'invalid_signature', 'not_a_home_client', 'nonce_mismatch', 'missing_home_identity']) expect(homeProblem(new ApiError(401, code, 'x', null, null)).signInAgain).toBe(true);
    expect(homeProblem(new TypeError('Failed to fetch'))).toMatchObject({ code: 'api_unavailable', signInAgain: false });
    expect(homeProblem(new ApiError(500, '<script>', 'x', null, '<img>'))).toMatchObject({ code: 'error', requestId: null });
  });

  it('a 503 on the first list shows the problem and a Try again that only a click runs', async () => {
    const h = await ready();
    h.answer = () => refusal(503, 'home_directory_unavailable', '<b>D1 is down</b>');
    await h.signIn();
    expect(h.page.stage).toBe('signed_in');
    expect(h.page.list).toBe('error');
    expect(h.page.errorCode).toBe('home_directory_unavailable');
    // D893: the group says what failed, with the refusal and "Try again" together, never a lone button.
    const alert = document.getElementById('home-list-failed');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.closest('#home-mine')).not.toBeNull();
    expect(alert?.querySelector('strong')?.textContent).toBe('Your wallets didn’t load');
    expect(alert?.textContent).toContain('Passport Home is not reachable right now.');
    expect([...(alert?.querySelectorAll('.code') ?? [])].map((x) => x.textContent)).toEqual(['Error code (for support): home_directory_unavailable', 'Request ID (for support): req_9']);
    expect(document.getElementById('home-reload')?.closest('#home-list-failed')).toBe(alert);
    // "Other apps" says its list didn't load either; the search still works.
    expect(document.getElementById('home-others-failed')?.textContent).toBe('The list of other apps didn’t load either. You can still find an app by name.');
    expect(document.getElementById('home-search')).not.toBeNull();
    expect(pageText()).not.toContain('D1 is down');
    advance(5 * MIN);
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(1);
    h.answer = () => json(200, { scopes: [mine('s1')], nextCursor: null });
    h.click('home-reload');
    await h.page.idle();
    expect(h.page.list).toBe('ready');
    expect(h.page.errorCode).toBeNull();
    expect(h.appCalls()).toHaveLength(2);
  });

  it('a refusal later on keeps the list, shows the problem, and is not repeated', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1'), scope('s3')], nextCursor: 's3' });
    await h.signIn();
    h.answer = () => refusal(429, 'rate_limited');
    h.click('home-more');
    await h.page.idle();
    expect(document.getElementById('home-problem')?.textContent).toContain('Too many requests.');
    expect([...document.querySelectorAll('.home-row[data-scope]')]).toHaveLength(2);
    expect(h.page.session).toBe('active');
    advance(2 * MIN);
    await h.page.idle();
    expect(h.appCalls()).toHaveLength(2);
    // The button is back for the user to press.
    expect(document.getElementById('home-more')?.hasAttribute('disabled')).toBe(false);
  });

  it('a network failure reads the same way', async () => {
    const h = await ready();
    h.answer = () => {
      throw new TypeError('Failed to fetch');
    };
    await h.signIn();
    expect(h.page.errorCode).toBe('api_unavailable');
    expect(h.page.list).toBe('error');
  });
});

describe('“Your name” on the page (home-profile.ts)', () => {
  const LIST = () => json(200, { scopes: [mine('s1')], nextCursor: null });
  const ADA = { givenName: 'Ada', familyName: 'Lovelace' };

  it('D893: its own view under “Your account”; nothing is read at sign-in, opening the view reads once', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    expect(document.getElementById('home-profile')).toBeNull();
    expect(document.getElementById('home-open-profile')?.closest('#home-your-account')).not.toBeNull();
    expect(h.nameCalls()).toEqual([]);
    h.nameAnswer = () => json(200, { name: ADA, shares: [], more: false, app: null });
    h.click('home-open-profile');
    expect(h.page.view).toBe('profile');
    await h.page.idle();
    expect(h.nameCalls().map((c) => c.url.pathname + c.url.search)).toEqual(['/v1/home/profile']);
    expect(h.page.profile.front).toBe('ready');
    expect((document.getElementById('home-name-given') as HTMLInputElement).value).toBe('Ada');
    expect([...document.querySelectorAll('#app h1, #app h2')].map((x) => `${x.tagName} ${x.textContent}`)).toEqual(['H1 Your name', 'H2 Apps you share your name with']);
    expect(document.title).toBe('Your name – Passport Home');
    expect(document.getElementById('home-back')?.textContent).toBe('Your wallets');
    // Back on the front page and in again: what it shows stays, and nothing is read again.
    h.click('home-back');
    expect(document.activeElement?.id).toBe('home-open-profile');
    h.click('home-open-profile');
    await h.page.idle();
    expect(h.nameCalls()).toHaveLength(1);
    expect((document.getElementById('home-name-given') as HTMLInputElement).value).toBe('Ada');
  });

  it('an app’s page has it between the devices and the move, and reads ?appId= only on a click', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    const extras = [...(document.getElementById('home-app-extras')?.children ?? [])].map((c) => c.id);
    // D895, D901: the Security tab holds the ways to sign in, the devices, then one card for what the apps get: the
    // email, then the name (option A's a3).
    expect(extras).toEqual(['home-sign-ins', 'home-app-devices', 'home-app-gets']);
    expect([...(document.getElementById('home-app-gets')?.children ?? [])].map((c) => c.id)).toEqual(['home-app-gets-title', 'home-app-gets-summary', 'home-app-email', 'home-app-profile']);
    expect(h.nameCalls()).toEqual([]);
    h.nameAnswer = (url) => json(200, { name: ADA, shares: [], more: false, app: { appId: url.searchParams.get('appId'), shared: false } });
    h.click('home-app-profile-show');
    await h.page.idle();
    expect(h.nameCalls().map((c) => c.url.search)).toEqual(['?appId=app_Apps1']);
    expect(document.getElementById('home-app-name-share-app_Apps1')?.textContent).toBe('Share my name with App s1');
    // Leaving the page closes it: back on it, it reads again only when asked.
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(document.getElementById('home-app-profile-show')).not.toBeNull();
    expect(h.nameCalls()).toHaveLength(1);
  });

  it('after the 15 minutes nothing is sent: the name stays on screen, a Save asks for a new sign-in', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    h.nameAnswer = () => json(200, { name: ADA, shares: [], more: false, app: null });
    h.click('home-open-profile');
    await h.page.idle();
    advance(15 * MIN);
    expect(h.page.session).toBe('ended');
    h.click('home-name-remove');
    h.click('home-name-remove-confirm-go');
    await h.page.idle();
    expect(h.nameCalls()).toHaveLength(1);
    expect(document.getElementById('home-profile-problem-front')?.textContent).toContain('Your sign-in to Passport Home has ended.');
  });

  it('Sign out clears the name and anything typed; the next account starts with the section closed', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    h.nameAnswer = () => json(200, { name: ADA, shares: [], more: false, app: null });
    h.click('home-open-profile');
    await h.page.idle();
    const given = document.getElementById('home-name-given') as HTMLInputElement;
    given.value = 'Typed, never saved';
    given.dispatchEvent(new Event('input', { bubbles: true }));
    h.click('home-sign-out');
    expect(document.documentElement.outerHTML).not.toContain('Lovelace');
    await h.signIn('sub-2');
    expect(h.page.profile.front).toBe('closed');
    expect(h.page.view).toBe('front');
    expect(document.getElementById('home-name-given')).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain('Typed, never saved');
    expect(document.documentElement.outerHTML).not.toContain('Lovelace');
  });
});

describe('“Ways to sign in” on the page (home-sign-ins.ts, D874)', () => {
  it('sits on each app’s page, reads the chain only when asked, for the signed-in identity, and starts over for another account', async () => {
    const views: { method: string; args: unknown }[] = [];
    const h = await ready({
      view: async (s, method, args) => {
        expect(s).toBe(ENV.signer);
        views.push({ method, args });
        const a = args as { scope_id: string; provider: string; sub: string };
        return method.endsWith(':get_identity') ? { key: identityKeyHex(a.scope_id, a.provider, a.sub), status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 0 } : null;
      },
    });
    h.answer = () => json(200, { scopes: [mine('s1')], nextCursor: null });
    await h.signIn();
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    await h.page.idle();
    expect(document.getElementById('home-sign-ins-title')?.textContent).toBe('Ways to sign in');
    expect(views).toEqual([]);
    expect(h.page.signIns.state).toBe('closed');
    h.click('home-sign-ins-show');
    await h.page.idle();
    const args = { scope_id: 's1', provider: 'google', sub: 'sub-1' };
    expect(views).toEqual([
      { method: 'primary:get_identity', args },
      { method: 'primary:get_account', args },
      { method: 'second:get_identity', args },
      { method: 'second:get_account', args },
    ]);
    expect(h.page.signIns.state).toBe('ready');
    expect(document.querySelector('#home-sign-ins-list > li')?.textContent).toContain('Your Google account');
    // Back and in again: what was read is shown again, nothing is read.
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(h.page.signIns.state).toBe('ready');
    expect(views).toHaveLength(4);
    // Signed out, then another account: nothing of the first one's stays.
    h.click('home-sign-out');
    await h.signIn('sub-2');
    (document.querySelector('.home-row[data-scope="s1"]') as HTMLElement).click();
    expect(h.page.signIns.state).toBe('closed');
    expect(views).toHaveLength(4);
  });
});

describe('D967: an address from the records alone is never in the page', () => {
  const NEAR = 'cd'.repeat(32);
  const G2 = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
  const EVM2 = '0x52908400098527886E0F7030069857D2E4169EE7';
  const LIST = () =>
    json(200, {
      scopes: [mine('s1', { addresses: [{ chain: 'stellar', address: G }, { chain: 'evm', address: EVM }, { chain: 'near', address: NEAR }] }), mine('s2', { addresses: [{ chain: 'stellar', address: G2 }, { chain: 'evm', address: EVM2 }] }), mine('s3', { addresses: [] }), scope('s4')],
      nextCursor: null,
    });
  const openRow = (id: string): void => (document.querySelector(`.home-row[data-scope="${id}"]`) as HTMLElement).click();
  /** Every attribute value and text of the page in one string: ids, labels, titles, data attributes, links. */
  const everything = (): string => document.documentElement.outerHTML;
  /** No run of 4 characters of any of `addresses` anywhere in the page (the decision's bound: not even a start or an end). */
  function expectNothingOf(...addresses: string[]): void {
    const html = everything();
    for (const a of addresses) for (let i = 0; i + 4 <= a.length; i++) expect(html.includes(a.slice(i, i + 4)), `“${a.slice(i, i + 4)}” is in the page`).toBe(false);
  }

  it('before the wallet is opened: each chain named and hidden, no Copy, no link, and nothing of any address in the page', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    openRow('s1');
    expect(h.page.tab).toBe('addresses');
    expect([...document.querySelectorAll('#home-panel-addresses .home-address')].map((r) => r.textContent)).toEqual([
      'Stellar: hidden',
      'Ethereum-style (Ethereum and similar networks): hidden',
      'NEAR: hidden',
    ]);
    expect(document.querySelectorAll('#home-panel-addresses .home-address-value')).toHaveLength(0);
    // No Copy but the Support ID's, no explorer link, nothing of an address anywhere: text, attributes, names, titles.
    expect([...document.querySelectorAll('#app button')].filter((b) => b.textContent === 'Copy').map((b) => b.id)).toEqual(['home-copy-support']);
    expect(document.querySelectorAll('#app a')).toHaveLength(0);
    expectNothingOf(G, EVM, EVM.toLowerCase(), NEAR);
    // Why, and how to see them: one line and one button, in plain words.
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe(HOME_TEXT.addressesHidden);
    expect(HOME_TEXT.addressesHidden).toBe('Your addresses stay hidden until you press “Show my addresses”. You’ll sign in again so Journear can check they’re really yours.');
    expect(document.getElementById('home-show-addresses')?.textContent).toBe('Show my addresses');
    expect(document.getElementById('home-address-mismatch')).toBeNull();
    // Another wallet of the same person: hidden too, and nothing of either.
    h.click('home-back');
    openRow('s2');
    expect(document.getElementById('home-address-hidden-stellar')).not.toBeNull();
    expect(document.getElementById('home-address-hidden-evm')).not.toBeNull();
    expect(document.getElementById('home-no-near')).not.toBeNull();
    expectNothingOf(G, G2, EVM, EVM2);
  });

  it('“Show my addresses” opens the first screen on the Addresses tab itself, no history entry, and starts nothing more', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    openRow('s1');
    const hist = h.win.history;
    const entries = hist.entries.length;
    const opened = h.win.opened.length;
    const calls = h.calls.length;
    h.click('home-show-addresses');
    expect(h.page.tab).toBe('addresses');
    expect(hist.entries).toHaveLength(entries);
    expect(h.page.moving.state).toBe('intro');
    expect(h.page.moving.purpose).toBe('addresses');
    expect(document.querySelector('#home-panel-addresses #home-export-intro')?.textContent).toBe('To show your addresses, sign in again. This checks that they really are yours.');
    expect(document.getElementById('home-export-start')?.textContent).toBe('Sign in again');
    expect(document.activeElement?.id).toBe('home-export-title');
    expect(document.getElementById('home-panel-move')?.querySelector('#home-export')).toBeNull();
    // No window, no request, no chain read (the harness fails on any): the person still presses "Sign in again".
    expect(h.win.opened).toHaveLength(opened);
    expect(h.calls).toHaveLength(calls);
    // To "Move wallet": the opening stops, and the move's section is there, collapsed.
    document.getElementById('home-tab-move')?.click();
    expect(h.page.moving.state).toBe('closed');
    expect(h.page.moving.purpose).toBe('move');
    expect(document.getElementById('home-panel-move')?.querySelector('#home-export-open')).not.toBeNull();
    document.getElementById('home-tab-addresses')?.click();
    expect(document.getElementById('home-show-addresses')).not.toBeNull();
  });

  it('where Home can’t open the wallet, it says so and offers no button', async () => {
    const h = await ready();
    h.answer = () => json(200, { scopes: [mine('s1', { coverage: 'none', googleClientId: null })], nextCursor: null });
    await h.signIn();
    openRow('s1');
    expect(document.getElementById('home-address-hidden-stellar')?.textContent).toBe('Stellar: hidden');
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe('Journear can’t open this wallet here, so its addresses stay hidden. To copy an address, use the app itself.');
    expect(document.getElementById('home-show-addresses')).toBeNull();
    expect(document.querySelectorAll('#app a')).toHaveLength(0);
    expectNothingOf(G, EVM);
  });

  it('a wallet reached by a partner’s link: hidden, and the way to see the addresses is to come back without the link', async () => {
    const h = await ready({ search: '?appId=app_Sodax' });
    h.answer = () => json(200, { scopes: [mine('s1', { apps: [app('Sodax')] })], nextCursor: null });
    await h.signIn();
    expect(h.page.openScope).toBe('s1');
    expect(document.getElementById('home-address-hidden-stellar')?.textContent).toBe('Stellar: hidden');
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe('You opened Passport Home from a link, so it won’t open this wallet now. To see your addresses, open Passport Home yourself, not from a link.');
    expect(document.getElementById('home-show-addresses')).toBeNull();
    expectNothingOf(G, EVM);
  });

  it('a wallet with no address on record says so, with nothing to open for addresses', async () => {
    const h = await ready();
    h.answer = LIST;
    await h.signIn();
    openRow('s3');
    expect(document.getElementById('home-no-address')?.textContent).toBe(HOME_TEXT.noAddress);
    expect(document.getElementById('home-addresses-closed')).toBeNull();
    expect(document.getElementById('home-show-addresses')).toBeNull();
    expect(document.querySelectorAll('.home-address')).toHaveLength(0);
    // An app where the person has no wallet: the same, and no address of any kind.
    h.click('home-back');
    openRow('s4');
    expect(document.getElementById('home-addresses-closed')).toBeNull();
    expect(document.querySelectorAll('.home-address')).toHaveLength(0);
  });

  describe('an app name or website shaped like an address is never shown', () => {
    const NAMES = [`Send to ${EVM}`, `pay${EVM2.slice(2).toLowerCase()}now`, `Wallet ${G2}`, `near ${NEAR}`];
    const SITES = [`https://${EVM2.slice(2).toLowerCase()}.example`, `https://0x${EVM2.slice(2).toLowerCase()}.pay.example`, `https://${NEAR}.example`, `https://${G2.toLowerCase()}.example`];
    const named = (i: number) => app(`x${i}`, { appId: `app_addr${i}`, name: NAMES[i], origins: [SITES[i]!, 'https://fine.example'] });
    const LIST2 = () => json(200, { scopes: [mine('s1', { apps: [named(0), named(1)] }), scope('s2', { apps: [named(2), named(3)] })], nextCursor: null });

    it('front page rows, the wallet’s header, search results and the Security tab say “Unnamed app”, and list only the plain website', async () => {
      const h = await ready();
      h.answer = LIST2;
      await h.signIn();
      const bad = [...NAMES, ...SITES];
      const clean = (): void => {
        const html = everything();
        for (const b of bad) expect(html).not.toContain(b);
        for (const a of [EVM, EVM2, G2, NEAR]) for (const run of [a.slice(2, 14), a.slice(2, 14).toLowerCase(), a.slice(-12)]) expect(html).not.toContain(run);
      };
      // The front page.
      expect([...document.querySelectorAll('.home-row-name')].map((x) => x.textContent)).toEqual(expect.arrayContaining(['Unnamed app']));
      expect(pageText()).toContain('fine.example');
      clean();
      // The wallet's header.
      openRow('s1');
      expect([...document.querySelectorAll('.home-app-all .home-app-name strong')].map((x) => x.textContent)).toEqual(['Unnamed app', 'Unnamed app']);
      clean();
      // The Security tab: the devices' read names the apps by the same rule, and a device's website likewise.
      h.devicesAnswer = () =>
        json(200, {
          scopes: [{ scopeId: 's1', apps: [{ appId: 'app_addr0', name: NAMES[0], status: 'active' }], devices: [{ shareId: `01${'A'.repeat(20)}`, appId: 'app_addr0', partnerOrigin: SITES[0], label: 'Chrome on macOS', signedInAtMs: T0 - 3_600_000, lastUsedAtMs: T0 - 600_000, idleUntilMs: T0 + 6_600_000, expiresAtMs: T0 + 39_600_000, consent: null }], consents: [], email: [], more: false, canStop: true }],
          nextCursor: null,
        });
      h.click('home-tab-security');
      await h.page.idle();
      if (document.getElementById('home-app-devices-show')) {
        h.click('home-app-devices-show');
        await h.page.idle();
      }
      clean();
      // Search results.
      h.click('home-back');
      h.answer = () => json(200, { scopes: [scope('s9', { apps: [named(3)] })], nextCursor: null });
      const input = document.getElementById('home-search') as HTMLInputElement;
      input.value = 'near';
      input.dispatchEvent(new Event('input'));
      h.click('home-search-go');
      await h.page.idle();
      expect(document.querySelector('#home-results .home-row-name')?.textContent).toBe('Unnamed app');
      clean();
    });
  });
});
