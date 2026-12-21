// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://hana-id-demo-sandbox-dev.tingtc.workers.dev/"}
// Boots the demo page (index.html + src/page.ts) against a fake partner client: the createHana config, login from the
// click with timings, the addresses and explorer links, signing, export, logout, the plain error messages, and the
// diagnostics report.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LoginResult, decodeNearDelegateAction, decodeNearTransaction, from0xHex, isHashMessage, utf8 } from '@hana-id/core';
import { base58 } from '@scure/base';
import type { HanaAddresses, HanaConfig, HanaStatus, UnconfirmedAddresses } from '@hana-id/web';
import { loadEnv } from '@hana-id/env';
import { demoConfigFromVars } from '../src/config.ts';
import { ALMOST_READY, type DemoClient, appOffersPasskey, SEND_WAIT_MS, SIGNIN_FAILED, mayHaveGoneThrough, startDemo, statusText, untilText } from '../src/page.ts';
import type { Timers } from '../src/toast.ts';
import { TEST_MESSAGE, utf8Hex } from '../src/requests.ts';
import { NEAR_TEST_MESSAGE } from '../src/near-card.ts';
import { ADDRESSES, CONFIG, NEAR_ACCOUNT } from './fixtures.ts';
import { BLOCK_HASH, FakeNearRpc, TX_HASH, fakeNear } from './near-fakes.ts';

const html = readFileSync(join(import.meta.dirname, '..', 'index.html'), 'utf8');
const body = /<body>([\s\S]*)<\/body>/u.exec(html)![1]!;
const TIMINGS = { app: 120, popup: 900, google: 4000, verify: 15, chain: 6200, decrypt: 40 };
const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
const IDENTITY_CLAIMS = { iss: 'https://hana-id-api-sandbox-dev.tingtc.workers.dev/v1/identity', aud: 'app_demo1', sub: 'u1_8pQm3yR0tZ1vW5xA7cB2dE', sid: 's1_Jf2kL9mN0pQ3rS6tU8vW1x', iat: 1_800_000_000, exp: 1_800_003_600 };
const IDENTITY_TOKEN = `${b64url({ alg: 'ES256', kid: 'k', typ: 'hana-identity+jwt' })}.${b64url(IDENTITY_CLAIMS)}.${'A'.repeat(86)}`;

type Listener = (...args: unknown[]) => void;

class FakeClient {
  status: HanaStatus = 'unlocking';
  walletLoading = false;
  addresses: HanaAddresses | null = null;
  supportId: string | null = null;
  expiresAtMs: number | null = null;
  persistence: 'session' | 'none' | null = null;
  warning: 'storage_unavailable' | null = null;
  lastLogin: LoginResult | null = null;
  unconfirmedAddresses: UnconfirmedAddresses | null = null;
  vaultOrigin = CONFIG.vaultOrigin;
  readonly ready: Promise<void>;
  resolveReady!: () => void;
  rejectReady!: (e: unknown) => void;
  readonly listeners = new Map<string, Listener[]>();
  finishLogin: ((r: LoginResult | Error) => void) | null = null;
  readonly cancelLogin = vi.fn();
  readonly logout = vi.fn(async () => {
    this.addresses = null;
    this.status = 'logged_out';
    this.emit('accountsChanged', null);
  });
  readonly exportKey = vi.fn(async (_chain: 'stellar' | 'evm' | 'near') => null);
  readonly revokeOtherDevices = vi.fn(async () => ({ revoked: 2 }));
  readonly getIdentityToken = vi.fn(async (): Promise<string | null> => IDENTITY_TOKEN);
  readonly stellar = { signMessage: vi.fn(async (_m: string, _o: unknown) => ({ signedMessage: 'c2lnbmVk', signerAddress: ADDRESSES.stellar })) };
  readonly ethereum = { request: vi.fn(async (_a: { method: string; params?: unknown }): Promise<unknown> => `0x${'ab'.repeat(65)}`) };
  readonly near = fakeNear(() => this.addresses?.near ?? null);
  readonly prepareApproval = vi.fn(() => ({ cancel: vi.fn() }));
  /** The running sign-in, as `hana.walletReady()` follows it. */
  running: Promise<HanaAddresses> | null = null;
  readonly walletReady = vi.fn((): Promise<HanaAddresses> => {
    if (this.status === 'logged_in' && this.addresses) return Promise.resolve({ ...this.addresses });
    if (this.running) return this.running.then((a) => ({ ...a }));
    return Promise.reject(Object.assign(new Error('4100'), { code: 4100 }));
  });
  /** The sign-in window has closed and the wallet is on its way (`loginProgress: chain`, then the flag). */
  startLoading(): void {
    this.emit('loginProgress', { stage: 'chain' });
    this.walletLoading = true;
    this.emit('walletLoadingChanged', true);
  }
  private endLoading(): void {
    if (!this.walletLoading) return;
    this.walletLoading = false;
    this.emit('walletLoadingChanged', false);
  }
  /** How often the page read `hana.evm` (the gas-free card's only way in, D867). */
  evmReads = 0;
  readonly fakeEvm = {
    sponsoredChains: [31337],
    sponsorship: vi.fn(async (_chainId: number) => ({ available: true })),
    sendSponsored: vi.fn(async (_p: unknown): Promise<{ transactionHash: `0x${string}`; status: 'executed' }> => ({ transactionHash: `0x${'cd'.repeat(32)}`, status: 'executed' })),
  };
  get evm() {
    this.evmReads += 1;
    return this.fakeEvm;
  }

  constructor(readonly config: HanaConfig) {
    this.ready = new Promise((res, rej) => {
      this.resolveReady = res;
      this.rejectReady = rej;
    });
  }

  on(event: string, l: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), l]);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const l of this.listeners.get(event) ?? []) l(...args);
  }

  readyWith(addresses: HanaAddresses | null): void {
    this.persistence = 'session';
    this.status = addresses ? 'logged_in' : 'logged_out';
    this.addresses = addresses;
    this.expiresAtMs = addresses ? Date.UTC(2026, 9, 29, 23) : null;
    this.resolveReady();
  }

  /** Every login's options (each demo button names its method). */
  readonly loginOptions: unknown[] = [];

  login(options?: unknown): Promise<HanaAddresses> {
    this.loginOptions.push(options);
    this.status = 'logging_in';
    this.emit('statusChanged', 'logging_in');
    const running = new Promise<HanaAddresses>((resolve, reject) => {
      this.finishLogin = (r) => {
        this.running = null;
        if (r instanceof Error) {
          this.status = 'logged_out';
          this.emit('statusChanged', 'logged_out');
          this.endLoading();
          reject(r);
          return;
        }
        this.lastLogin = r;
        this.addresses = r.addresses;
        this.persistence = r.persistence;
        this.expiresAtMs = r.expiresAtMs;
        this.status = 'logged_in';
        this.emit('accountsChanged', r.addresses);
        this.emit('statusChanged', 'logged_in');
        this.endLoading();
        resolve(r.addresses);
      };
    });
    this.running = running;
    running.catch(() => {});
    return running;
  }
}

const $ = (id: string): HTMLElement => document.getElementById(id)!;
/** The toasts on screen, oldest first: "title" or "title: line". */
const toastTexts = (): string[] =>
  [...$('toasts').querySelectorAll('.jp-toast:not(.out)')].map((t) => {
    const body = t.querySelector('.tx span')?.textContent;
    return `${t.querySelector('.tx b')!.textContent}${body ? `: ${body}` : ''}`;
  });
const click = (id: string): void => ($(id) as HTMLButtonElement).click();
const flush = () => new Promise((r) => setTimeout(r, 0));
const hanaError = (code: unknown, data?: unknown) => Object.assign(new Error(String(code)), { code, data });

let fake: FakeClient;
let copied: string[];
let copyFails = false;
let t = 0;
let rpc: FakeNearRpc;
let wall = Date.UTC(2026, 9, 29, 12);
/** The app's `GET /v1/app` answer to `offersPasskey` (only asked with the env's passkey block). */
let offers = true;

function boot(config = CONFIG, timers?: Timers): void {
  copied = [];
  rpc = new FakeNearRpc();
  startDemo({
    ...(timers ? { timers } : {}),
    offersPasskey: async () => offers,
    fetch: rpc.fetch,
    sleep: async () => {},
    config,
    sdkVersion: '0.0.0',
    createClient: (c) => {
      fake = new FakeClient(c);
      return fake as unknown as DemoClient;
    },
    now: () => t,
    clock: () => wall,
    copy: async (text) => {
      if (copyFails) throw new Error('denied');
      copied.push(text);
    },
  });
}

beforeEach(() => {
  document.body.innerHTML = body;
  t = 0;
  wall = Date.UTC(2026, 9, 29, 12);
  copyFails = false;
  offers = true;
  vi.useFakeTimers({ toFake: ['setInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

async function loginFlow(): Promise<void> {
  fake.readyWith(null);
  await flush();
  t = 1000;
  click('login');
  t = 8000;
  fake.emit('loginProgress', { stage: 'chain' });
  expect($('progress').textContent).toBe('Creating your wallet key on NEAR’s test network (a few seconds)…');
  fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
  await flush();
}

describe('demo page', () => {
  it('instant sign-in’s steps (D982): the sign-in window’s own words for the wait', async () => {
    boot();
    fake.readyWith(null);
    await flush();
    click('login');
    fake.emit('loginProgress', { stage: 'chain' });
    fake.emit('loginProgress', { stage: 'wallet_found' });
    expect($('progress').textContent).toBe('Loading your wallet…');
    fake.emit('loginProgress', { stage: 'wallet_new' });
    expect($('progress').textContent).toBe('Creating your wallet…');
  });

  it('“Sign in with Google” and “Sign in with email” each open their own method (batch 8a)', async () => {
    boot();
    fake.readyWith(null);
    await flush();
    expect($('login-email').hidden).toBe(false);
    expect(($('login-email') as HTMLButtonElement).disabled).toBe(false);
    click('login');
    expect(fake.loginOptions).toEqual([{ method: 'google' }]);
    // D1009: while a sign-in runs both buttons stay enabled (the same one joins it, the other replaces it).
    expect(($('login') as HTMLButtonElement).disabled).toBe(false);
    expect(($('login-email') as HTMLButtonElement).disabled).toBe(false);
    expect($('cancel-login').hidden).toBe(false);
    fake.finishLogin!(Object.assign(new Error('x'), { code: 'login_cancelled' }));
    await flush();
    click('login-email');
    expect(fake.loginOptions).toEqual([{ method: 'google' }, { method: 'email' }]);
  });

  it('the passkey button (passkey piece 6-3): hidden without the env’s passkey block; with it, “Use a passkey” (D1083) opens a passkey sign-in', async () => {
    boot();
    fake.readyWith(null);
    await flush();
    expect($('login-passkey').hidden).toBe(true);
    expect($('passkey-hint').hidden).toBe(true);

    document.body.innerHTML = body;
    boot({ ...CONFIG, passkey: true });
    fake.readyWith(null);
    await flush();
    const button = $('login-passkey') as HTMLButtonElement;
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(false);
    // The chosen words (D1083), and not a second primary action.
    expect(button.textContent).toBe('Use a passkey');
    expect(button.classList.contains('jp-btn-primary')).toBe(false);
    // D1068 point 4: the staff test app says its passkeys are temporary, beside the button only.
    expect($('passkey-hint').hidden).toBe(false);
    expect($('passkey-hint').textContent).toBe('Passkeys made here are temporary.');
    t = 1000;
    click('login-passkey');
    expect(fake.loginOptions).toEqual([{ method: 'passkey' }]);
    // While the device asks: the sign-in window's own words (D1027, W2).
    fake.emit('loginProgress', { stage: 'passkey' });
    expect($('progress').textContent).toBe('Use your passkey.');
    t = 4000;
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
    await flush();
    expect(button.hidden).toBe(true);
    expect($('passkey-hint').hidden).toBe(true);
    // The timings keep the method; the stats cell shows the time with no note (no words chosen for one yet).
    const last = [...$('login-stats').querySelectorAll('.jp-statcell')][0]!;
    expect(last.querySelector('.k')!.textContent).toBe('Last login');
    expect(last.querySelector('.v')!.textContent).toBe('3.0s');
    expect(last.querySelector('.muted')!.textContent).toBe('');
    expect($('timings').textContent).toContain('passkey');
  });

  it('the passkey button needs the app to offer passkeys too (D1068 point 1): the env’s passkey block alone shows nothing', async () => {
    offers = false;
    boot({ ...CONFIG, passkey: true });
    fake.readyWith(null);
    await flush();
    expect($('login-passkey').hidden).toBe(true);
    expect($('passkey-hint').hidden).toBe(true);
    expect($('login').hidden).toBe(false);
    expect($('login-email').hidden).toBe(false);
  });

  it('appOffersPasskey: GET /v1/app with the page’s key; yes only when loginMethods names passkey, no on any failure', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const answer = (r: Response | Error) => async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (r instanceof Error) throw r;
      return r;
    };
    const api = 'https://api.test.invalid';
    expect(await appOffersPasskey(api, 'pk_test_x', answer(Response.json({ loginMethods: ['google', 'passkey'] })))).toBe(true);
    expect(calls[0]!.url).toBe('https://api.test.invalid/v1/app');
    expect(calls[0]!.init).toMatchObject({ method: 'GET', headers: { 'x-hana-key': 'pk_test_x' }, credentials: 'omit' });
    for (const r of [
      Response.json({ loginMethods: ['google', 'email'] }),
      Response.json({ loginMethods: 'passkey' }),
      Response.json({}),
      Response.json(null),
      Response.json({ loginMethods: ['google', 'passkey'] }, { status: 403 }),
      new Response('not json'),
      new Error('offline'),
    ]) {
      expect(await appOffersPasskey(api, 'pk_test_x', answer(r))).toBe(false);
    }
  });

  it('a passkey click the app can’t take yet (login_method_unavailable): the SDK’s own sentence, not the demo’s email one', async () => {
    boot({ ...CONFIG, passkey: true });
    fake.readyWith(null);
    await flush();
    click('login-passkey');
    fake.finishLogin!(Object.assign(new Error('x'), { code: 'login_method_unavailable', userMessage: 'This way of signing in isn’t available for this app. Choose another one.' }));
    await flush();
    expect($('error').hidden).toBe(false);
    expect($('error-text').textContent).toBe('This way of signing in isn’t available for this app. Choose another one.');
    // Email's own click keeps the demo's sentence.
    click('login-email');
    fake.finishLogin!(Object.assign(new Error('x'), { code: 'login_method_unavailable', userMessage: 'This way of signing in isn’t available for this app. Choose another one.' }));
    await flush();
    expect($('error-text').textContent).toMatch(/^Email login isn’t turned on/u);
  });

  it('creates the client exactly as a partner does, from the baked configuration, and says NEAR in the banner', () => {
    boot();
    expect(fake.config).toEqual({
      publishableKey: 'pk_test_LDdtACFeHCNnfAE7rjZJchv7C88kHEPu7',
      environment: 'sandbox-dev',
      evm: { chains: [{ id: 84532, rpcUrl: 'https://sepolia.base.org' }], defaultChainId: 84532 },
      stellar: { networkPassphrase: 'Test SDF Network ; September 2015' },
      unconfirmedAddresses: 'read-only',
      announce: false,
    });
    expect($('testnet-banner').textContent).toBe('This demo uses test networks only (Stellar, EVM and NEAR), so nothing here holds real money.');
    expect(document.querySelector('.lead')!.textContent).toMatch(/^\s*Sign in with email \(we send a code to your inbox; Google sign-in works for listed testers\) to get\s+a Stellar, an EVM and a NEAR wallet/u);
    // One primary action per view: signed out, it is the email login.
    expect($('login-email').classList.contains('jp-btn-primary')).toBe(true);
    expect([...document.querySelectorAll('#h-account ~ .row .jp-btn-primary')].map((b) => b.id)).toEqual(['login-email']);
    expect($('footer-env').textContent).toContain('NEAR: testnet, guestbook hana-id-guestbook-dev1.testnet');
    expect($('env-badge').textContent).toBe('sandbox-dev · test network');
    expect($('status').textContent).toBe('Connecting to the Journear vault…');
    expect(($('login') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows unconfirmed addresses shortened, marked “still loading”, with nothing to copy; gone at their end', async () => {
    boot();
    const full = ADDRESSES.evm;
    const u = { evm: Object.freeze({ chain: 'evm', status: 'unconfirmed', display: `${full.slice(0, 6)}…${full.slice(-4)}`, readOnlyAddress: full, toString: () => `${full.slice(0, 6)}…${full.slice(-4)}`, toJSON: () => ({}) }) } as unknown as UnconfirmedAddresses;
    fake.unconfirmedAddresses = u;
    fake.emit('unconfirmedAddresses', { attempt: 'a'.repeat(32), addresses: u });
    const list = $('unconfirmed');
    expect(list.hidden).toBe(false);
    expect(list.textContent).toBe(`Ethereum-style ${full.slice(0, 6)}…${full.slice(-4)} (still loading)`);
    expect(list.outerHTML).not.toContain(full);
    expect(list.querySelectorAll('button, a')).toHaveLength(0);
    // Never in the signed-in surfaces.
    expect($('evm-address').textContent).toBe('');
    fake.unconfirmedAddresses = null;
    fake.emit('unconfirmedAddressesEnd', { attempt: 'a'.repeat(32), outcome: 'confirmed' });
    expect(list.hidden).toBe(true);
    expect(list.textContent).toBe('');
  });

  it('logs in from the click, then shows addresses, explorer links, status and timings', async () => {
    boot();
    await loginFlow();
    expect($('stellar-address').textContent).toBe(ADDRESSES.stellar);
    expect($('evm-address').textContent).toBe(ADDRESSES.evm);
    expect(($('stellar-link') as HTMLAnchorElement).href).toBe(`https://stellar.expert/explorer/testnet/account/${ADDRESSES.stellar}`);
    expect(($('evm-link') as HTMLAnchorElement).href).toBe(`https://sepolia.basescan.org/address/${ADDRESSES.evm}`);
    expect($('evm-link').getAttribute('rel')).toBe('noopener noreferrer');
    expect($('wallet').hidden).toBe(false);
    expect($('login').hidden).toBe(true);
    expect($('logout').hidden).toBe(false);
    expect($('status').textContent).toMatch(/^Signed in · session ends by .* \(in 11 h 0 min\), or sooner if idle · persistence: session/u);
    const cells = [...$('timings').querySelectorAll('td')].map((td) => td.textContent);
    expect(cells.slice(1)).toEqual(['google', '120', '900', '4000', '15', '6200', '40', '7000']);
  });

  it('an email login shows its method, the email step as sign-in and its parts, and no google stage', async () => {
    boot();
    fake.readyWith(null);
    await flush();
    t = 1000;
    click('login-email');
    t = 40_000;
    const stages = { app: 9954, popup: 300, emailLoad: 150, emailEntry: 4000, emailStart: 420, emailCode: 25_000, emailVerify: 310, emailRelay: 600, verify: 20, chain: 6200, decrypt: 40 };
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: stages });
    await flush();
    const rows = [...$('timings').querySelectorAll('tr')];
    expect([...rows[0]!.querySelectorAll('td')].map((td) => td.textContent).slice(1)).toEqual(['email', '9954', '300', '29730', '20', '6200', '40', '39000']);
    expect(rows[1]!.textContent).toBe('Email sign-in: address 4000, code request 420, code wait 25000, verify 310');
    expect(rows[2]!.textContent).toBe('Other stages: emailLoad 150, emailRelay 600');
    expect($('timings').textContent).not.toContain('google');
    click('copy-diagnostics');
    await flush();
    const d = JSON.parse(copied.at(-1)!) as { logins: unknown[] };
    expect(d.logins).toEqual([{ at: '2026-10-29T12:00:00.000Z', method: 'email', totalMs: 39000, earlyShownMs: null, stages }]);
  });

  it('copies addresses', async () => {
    boot();
    await loginFlow();
    click('copy-evm');
    await flush();
    expect(copied).toEqual([ADDRESSES.evm]);
    // A transient result: a toast, not the inline notice.
    expect(toastTexts()).toEqual(['EVM address copied']);
    expect($('notice').hidden).toBe(true);
  });

  it('signs a personal_sign message, a Stellar message and a test transaction, never broadcasting', async () => {
    boot();
    await loginFlow();
    click('sign-personal');
    await flush();
    expect(fake.ethereum.request).toHaveBeenLastCalledWith({ method: 'personal_sign', params: [utf8Hex(TEST_MESSAGE), ADDRESSES.evm] });
    // Never a blind hash (32 bytes, or a hash's hex as text): a test app's would be refused before any window.
    expect(isHashMessage(from0xHex(utf8Hex(TEST_MESSAGE)))).toBe(false);
    expect(isHashMessage(utf8(NEAR_TEST_MESSAGE))).toBe(false);
    click('sign-stellar');
    await flush();
    expect(fake.stellar.signMessage).toHaveBeenLastCalledWith(TEST_MESSAGE, { address: ADDRESSES.stellar });
    click('sign-evm-tx');
    await flush();
    expect(fake.ethereum.request).toHaveBeenLastCalledWith({
      method: 'eth_signTransaction',
      params: [{ type: '0x2', chainId: '0x14a34', nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x5f5e100', to: ADDRESSES.evm, value: '0x0', data: '0x' }],
    });
    expect(fake.ethereum.request.mock.calls.map(([a]) => a.method)).not.toContain('eth_sendTransaction');
    const items = [...$('results').querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(items).toHaveLength(3);
    expect(items[0]).toMatch(/Base Sepolia transaction .*: signed/u);
    expect(items[2]).toContain(`0x${'ab'.repeat(65)}`);
  });

  it('runs one request at a time and shows a rejection in plain words', async () => {
    boot();
    await loginFlow();
    let reject!: (e: unknown) => void;
    fake.ethereum.request.mockImplementationOnce(() => new Promise((_res, rej) => (reject = rej)));
    click('sign-personal');
    expect(($('sign-stellar') as HTMLButtonElement).disabled).toBe(true);
    expect(($('export-evm') as HTMLButtonElement).disabled).toBe(true);
    // A notice (after an auto-sign) asks for no click; a button does.
    fake.emit('launcher', { visible: true, label: 'Signed by Hana under Demo', clickable: false });
    expect($('notice').textContent ?? '').not.toContain('Click');
    fake.emit('launcher', { visible: true, label: 'Review in Hana', clickable: true });
    expect($('notice').textContent).toBe('Click “Review in Hana” on the Journear button at the bottom right of the page to continue.');
    reject(Object.assign(new Error('User rejected'), { code: 4001, data: { reason: 'rejected' } }));
    await flush();
    expect($('error').hidden).toBe(false);
    expect($('error').textContent).toBe('Not signed: rejected or window closed.');
    expect(($('sign-stellar') as HTMLButtonElement).disabled).toBe(false);
    expect($('results').textContent).toContain('EVM personal_sign: not signed');
  });

  it('shows plain messages for a blocked popup, a cancelled login and an unreachable vault', async () => {
    boot();
    fake.readyWith(null);
    await flush();
    click('login');
    expect($('cancel-login').hidden).toBe(false);
    click('cancel-login');
    expect(fake.cancelLogin).toHaveBeenCalled();
    fake.finishLogin!(hanaError('popup_blocked'));
    await flush();
    expect($('error').textContent).toMatch(/blocked the Journear sign-in window/u);
    click('login');
    expect($('error').hidden).toBe(true);
    fake.finishLogin!(hanaError('login_cancelled'));
    await flush();
    expect($('error').textContent).toBe('Sign-in cancelled.');
    // D1026: a sign-in the page's own sign-out ended (`data.reason: 'logout'`) says nothing.
    click('login');
    expect($('error').hidden).toBe(true);
    fake.finishLogin!(Object.assign(hanaError('login_cancelled'), { data: { reason: 'logout' } }));
    await flush();
    expect($('error').hidden).toBe(true);
    expect($('error').textContent).toBe('');

    document.body.innerHTML = body;
    boot();
    fake.rejectReady(hanaError('vault_unavailable'));
    await flush();
    expect($('error').textContent).toMatch(/Could not load the Journear vault/u);
  });

  it('D695: signed out by Journear while a signature waits: one notice to log in again, never the reload text, also after the refusal', async () => {
    boot();
    await loginFlow();
    let reject!: (e: unknown) => void;
    fake.ethereum.request.mockImplementationOnce(() => new Promise((_res, rej) => (reject = rej)));
    click('sign-personal');
    // The vault ends the session: the client reports logged out, then the disconnect with its reason.
    fake.addresses = null;
    fake.status = 'logged_out';
    fake.emit('accountsChanged', null);
    fake.emit('statusChanged', 'logged_out');
    fake.emit('disconnect', { code: 4900, reason: 'signed_out' });
    const signedOut = 'You were signed out on this device (from Passport Home, another tab or another device). Sign in again.';
    expect($('notice').textContent).toBe(signedOut);
    expect($('notice').hidden).toBe(false);
    expect($('error').hidden).toBe(true);
    // The approved signature is refused in the same moment: it must not turn this into "reload".
    reject(hanaError(4900, { reason: 'signed_out' }));
    await flush();
    expect($('notice').textContent).toBe(signedOut);
    expect($('error').hidden).toBe(true);
    expect(document.body.textContent).not.toContain('Reload the page');
    const refused = $('results').querySelector('li')!;
    expect(refused.querySelector('.result-title')!.textContent).toBe('EVM personal_sign: not signed');
    expect(refused.querySelector('.result-note')!.textContent).toBe(signedOut);
    expect($('login').hidden).toBe(false);
    // Both are in the diagnostics, with their reason.
    click('copy-diagnostics');
    await flush();
    const d = JSON.parse(copied.at(-1)!) as { errors: { action: string; code: unknown; reason: unknown }[] };
    expect(d.errors.map((e) => [e.action, e.code, e.reason])).toEqual([
      ['load', 4900, 'signed_out'],
      ['sign', 4900, 'signed_out'],
    ]);
  });

  it('D695: a disconnect with no reason is still a lost vault: the reload text', async () => {
    boot();
    await loginFlow();
    fake.emit('disconnect', { code: 4900 });
    expect($('error').hidden).toBe(false);
    expect($('error').textContent).toBe('The connection to the Journear vault was lost. Reload the page.');
  });

  it('exports through the Journear window, logs out other devices and logs out', async () => {
    boot();
    await loginFlow();
    click('export-stellar');
    await flush();
    expect(fake.exportKey).toHaveBeenCalledWith('stellar');
    expect($('export-near').hidden).toBe(false);
    click('export-near');
    await flush();
    expect(fake.exportKey).toHaveBeenLastCalledWith('near');
    expect(toastTexts().at(-1)).toBe('Export window open: Your key is shown only in the Journear window, never on this page.');
    click('revoke');
    await flush();
    expect(toastTexts().at(-1)).toBe('Signed out 2 other devices: This app, everywhere else. This device stays signed in.');
    fake.revokeOtherDevices.mockRejectedValueOnce(hanaError(4100, { reason: 'share_not_fresh' }));
    click('revoke');
    await flush();
    expect($('error').textContent).toMatch(/within 5 minutes/u);
    click('logout');
    await flush();
    expect(fake.logout).toHaveBeenCalled();
    // Signed in, no sign-in runs: nothing to cancel.
    expect(fake.cancelLogin).not.toHaveBeenCalled();
    expect($('wallet').hidden).toBe(true);
    expect($('login').hidden).toBe(false);
    expect($('status').textContent).toBe('Signed out.');
  });

  it('gets an identity token without a popup, shows its decoded claims and a verify snippet for its iss and aud', async () => {
    boot();
    expect($('identity').hidden).toBe(true);
    await loginFlow();
    expect($('identity').hidden).toBe(false);
    expect($('identity-result').hidden).toBe(true);
    click('identity-token');
    await flush();
    expect(fake.getIdentityToken).toHaveBeenCalledTimes(1);
    expect($('identity-result').hidden).toBe(false);
    expect(JSON.parse($('identity-claims').textContent!)).toEqual({ header: { alg: 'ES256', kid: 'k', typ: 'hana-identity+jwt' }, claims: IDENTITY_CLAIMS });
    const snippet = $('identity-snippet').textContent!;
    expect(snippet).toContain(`new URL('${IDENTITY_CLAIMS.iss}/jwks.json')`);
    expect(snippet).toContain(`audience: '${IDENTITY_CLAIMS.aud}'`);
    expect(snippet).toContain("algorithms: ['ES256']");
    // A failure is shown in plain words; a logout hides the token.
    fake.getIdentityToken.mockRejectedValueOnce(hanaError('identity_unavailable'));
    click('identity-token');
    await flush();
    expect($('error').textContent).toMatch(/could not issue an identity token/u);
    click('logout');
    await flush();
    expect($('identity').hidden).toBe(true);
    expect($('identity-claims').textContent).toBe('');
  });

  it('records an unlock on a logged-in page load', async () => {
    boot();
    t = 180;
    fake.readyWith(ADDRESSES);
    await flush();
    expect($('unlock').textContent).toContain('restored your session in 180 ms');
    expect($('stellar-address').textContent).toBe(ADDRESSES.stellar);
  });

  it('copies diagnostics with timings and errors, and nothing sensitive', async () => {
    boot();
    await loginFlow();
    fake.supportId = 'HANA-2750-G5HM';
    fake.ethereum.request.mockRejectedValueOnce(Object.assign(new Error(`relay Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5 failed`), { code: -32603 }));
    click('sign-personal');
    await flush();
    click('copy-diagnostics');
    await flush();
    expect(copied).toHaveLength(1);
    const text = copied[0]!;
    expect($('diagnostics').textContent).toBe(text);
    const d = JSON.parse(text) as Record<string, unknown>;
    expect(d).toMatchObject({ environment: 'sandbox-dev', appKey: 'pk_test_LDdt…', status: 'logged_in', addresses: ADDRESSES, supportId: 'HANA-2750-G5HM', pageOrigin: 'https://hana-id-demo-sandbox-dev.tingtc.workers.dev' });
    expect(d.logins).toEqual([{ at: '2026-10-29T12:00:00.000Z', method: 'google', totalMs: 7000, earlyShownMs: null, stages: TIMINGS }]);
    expect(d.errors).toEqual([{ at: '2026-10-29T12:00:00.000Z', action: 'sign', code: -32603, reason: null, message: 'relay [redacted] failed', requestId: null }]);
    expect(d.requestIds).toEqual([]);
    expect(text).not.toContain(CONFIG.publishableKey);
    expect(text).not.toContain('ab'.repeat(65));
    expect(text).not.toContain('Zm9vYmFy');
  });

  it('D405: an error from a Hana API answer puts its request ID in the diagnostics', async () => {
    boot();
    await loginFlow();
    const RQ = '3f2a9c1e-7b4d-4e8f-9a6b-0c1d2e3f4a5b';
    fake.ethereum.request.mockRejectedValueOnce(Object.assign(new Error('The Hana API could not complete the request'), { code: -32603, data: { code: 'api_unavailable', requestId: RQ } }));
    click('sign-personal');
    await flush();
    click('copy-diagnostics');
    await flush();
    const d = JSON.parse(copied[0]!) as { requestIds: string[]; errors: { code: unknown; requestId: unknown }[] };
    expect(d.requestIds).toEqual([RQ]);
    expect(d.errors).toEqual([expect.objectContaining({ code: 'api_unavailable', requestId: RQ })]);
  });

  it("says so when the clipboard refuses, and leaves the report on the page", async () => {
    boot();
    fake.readyWith(null);
    await flush();
    copyFails = true;
    click('copy-diagnostics');
    await flush();
    expect($('error').textContent).toMatch(/Could not copy/u);
    expect($('diagnostics').textContent).toContain('"environment": "sandbox-dev"');
  });

  it("refuses to pretend when the SDK's vault isn't the one the CSP allows", () => {
    startDemo({
      config: CONFIG,
      sdkVersion: '0.0.0',
      createClient: (c) => Object.assign(new FakeClient(c), { vaultOrigin: 'https://other.example' }) as unknown as DemoClient,
    });
    expect($('error').textContent).toMatch(/Sign-in failed \(config_mismatch\)/u);
  });
});

describe('the design system’s patterns on the demo (D765)', () => {
  it('signed in: the wallet pill in the top bar, with the EVM address short, linking to the addresses; gone on logout', async () => {
    boot();
    fake.readyWith(null);
    await flush();
    expect($('wallet-pill').hidden).toBe(true);
    await loginFlow();
    expect($('wallet-pill').hidden).toBe(false);
    expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
    expect($('wallet-pill').getAttribute('aria-label')).toBe('Signed in as 0x8ba1…BA72: show your addresses');
    expect($('status').dataset.state).toBe('logged_in');
    click('logout');
    await flush();
    expect($('wallet-pill').hidden).toBe(true);
    expect($('status').dataset.state).toBe('logged_out');
    // The logout's outcome is a toast.
    expect(toastTexts()).toEqual(['Signed out: On this device, in every tab of this site.']);
  });

  it('a signature is shown confirm-style: the outcome, the chain’s badge, then the signature as a mono row', async () => {
    boot();
    await loginFlow();
    click('sign-personal');
    await flush();
    const item = $('results').querySelector('li.result.ok')!;
    expect(item.querySelector('.result-title')!.textContent).toBe('EVM personal_sign: signed');
    expect(item.querySelector('.jp-chain.chain-evm')!.textContent).toBe('Base Sepolia (test network)');
    expect([...item.querySelectorAll('.jp-kv dt')].map((d) => d.textContent)).toEqual(['Signature']);
    expect(item.querySelector('.jp-kv dd code')!.textContent).toBe(`0x${'ab'.repeat(65)}`);
    expect(item.querySelector('.result-note')).toBeNull();
    click('sign-stellar');
    await flush();
    expect($('results').querySelector('li .jp-chain')!.textContent).toBe('Stellar test network');
  });

  it('the stats strip: the latest login’s total, sign-in and wallet-key times; and a restored session', async () => {
    boot();
    expect($('login-stats').hidden).toBe(true);
    await loginFlow();
    const cells = () => [...$('login-stats').querySelectorAll('.jp-statcell')].map((c) => [c.querySelector('.k')!.textContent, c.querySelector('.v')!.textContent]);
    expect($('login-stats').hidden).toBe(false);
    expect(cells()).toEqual([
      ['Last login', '7.0s'],
      ['Sign-in step', '4.0s'],
      ['Wallet key', '6.2s'],
    ]);

    document.body.innerHTML = body;
    t = 0;
    boot();
    t = 180;
    fake.readyWith(ADDRESSES);
    await flush();
    expect(cells()).toEqual([['Session restore', '180ms']]);
  });

  it('errors are inline alerts, notices that last are info alerts, and neither is a toast', async () => {
    boot();
    await loginFlow();
    fake.emit('launcher', { visible: true, label: 'Review in Hana', clickable: true });
    expect($('notice').classList.contains('jp-alert-info')).toBe(true);
    expect($('notice').hidden).toBe(false);
    fake.ethereum.request.mockRejectedValueOnce(Object.assign(new Error('User rejected'), { code: 4001 }));
    click('sign-personal');
    await flush();
    expect($('error').classList.contains('jp-alert-danger')).toBe(true);
    expect($('error').getAttribute('role')).toBe('alert');
    expect($('error').hidden).toBe(false);
    expect(toastTexts()).toEqual([]);
  });
});

describe('status text', () => {
  it('formats the remaining session time', () => {
    expect(untilText(10_000)).toBe('now');
    expect(untilText(4 * 60_000)).toBe('in 4 min');
    expect(untilText((11 * 60 + 58) * 60_000)).toBe('in 11 h 58 min');
  });

  it('describes each status and the storage fallback', () => {
    expect(statusText(null, 0)).toBe('The Journear client could not start.');
    expect(statusText({ status: 'error', expiresAtMs: null, persistence: null, warning: null }, 0)).toMatch(/Reload/u);
    expect(statusText({ status: 'logged_in', expiresAtMs: null, persistence: 'none', warning: 'storage_unavailable' }, 0)).toBe(
      'Signed in · persistence: none, every page load signs in again (your browser blocks storage here).',
    );
  });
});

// ---- the NEAR card ----

const settle = async () => {
  for (let i = 0; i < 12; i++) await flush();
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const type = (text: string): void => {
  const input = $('near-text') as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new Event('input'));
};

/** The delegate action the vault was asked to sign, decoded. */
const signedDelegate = () => decodeNearDelegateAction(fake.near.signDelegateAction.mock.calls.at(-1)![0].delegateAction as Uint8Array);

const FAILED = 'NEAR’s test network refused this transaction, or it failed there: it didn’t go through. Check the guestbook list, then use “Write to the guestbook (no NEAR needed)” if your message isn’t there.';
const UNCONFIRMED = 'NEAR’s test network didn’t confirm this transaction, so it may or may not have gone through. Check the guestbook list before you try again.';
const message = (index: number, account_id: string, text: string) => ({ index, account_id, text, block_timestamp_ms: Date.UTC(2026, 10, 11, 9, 30) });

describe('the NEAR card', () => {
  it('is hidden while signed out, and shows the account short with copy, in full on demand, and its explorer link', async () => {
    boot();
    fake.readyWith(null);
    await settle();
    expect($('near').hidden).toBe(true);
    await loginFlow();
    await settle();
    expect($('near').hidden).toBe(false);
    expect($('near-account').textContent).toBe(`${NEAR_ACCOUNT.slice(0, 6)}…${NEAR_ACCOUNT.slice(-6)}`);
    expect($('near-account-full').textContent).toBe(NEAR_ACCOUNT);
    expect(($('near-link') as HTMLAnchorElement).href).toBe(`https://testnet.nearblocks.io/address/${NEAR_ACCOUNT}`);
    expect($('near-link').getAttribute('rel')).toBe('noopener noreferrer');
    expect($('near-guestbook').textContent).toBe('hana-id-guestbook-dev1.testnet');
    expect($('near-balance').textContent).toBe('Balance: 0 NEAR. The guestbook write needs none.');
    click('copy-near');
    await flush();
    expect(copied).toEqual([NEAR_ACCOUNT]);
    expect(toastTexts()).toEqual(['NEAR account copied']);
    // Reads only, at login: no activation, no signing.
    expect(fake.near.activate).not.toHaveBeenCalled();
    expect(rpc.count((c) => c.params.request_type === 'view_access_key')).toBe(1);
    expect(rpc.calls.every((c) => c.url === CONFIG.near.rpcUrl)).toBe(true);
    click('logout');
    await settle();
    expect($('near').hidden).toBe(true);
  });

  it('works the same after an email login', async () => {
    boot();
    fake.readyWith(null);
    await settle();
    click('login-email');
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: { app: 1, popup: 1, emailEntry: 1, emailStart: 1, emailCode: 1, emailVerify: 1, verify: 1, chain: 1, decrypt: 1 } });
    await settle();
    expect(fake.loginOptions).toEqual([{ method: 'email' }]);
    expect($('near').hidden).toBe(false);
    type('gm by email');
    click('near-write-button');
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    await settle();
    expect($('near-done').hidden).toBe(false);
  });

  it('stays hidden with a vault that has no NEAR account', async () => {
    boot();
    fake.readyWith({ stellar: ADDRESSES.stellar, evm: ADDRESSES.evm });
    await settle();
    expect($('wallet').hidden).toBe(false);
    expect($('near').hidden).toBe(true);
    expect($('export-near').hidden).toBe(true);
    expect(rpc.calls).toEqual([]);
  });

  it('counts characters as the contract does and refuses an empty or long message before any request', async () => {
    boot();
    await loginFlow();
    await settle();
    type('  🌸🌸  ');
    expect($('near-count').textContent).toBe('2 / 200');
    type('a'.repeat(201));
    expect($('near-count').textContent).toBe('201 / 200');
    expect($('near-count').classList.contains('over')).toBe(true);
    click('near-write-button');
    expect($('near-hint').textContent).toBe('That is 201 characters: the guestbook takes at most 200.');
    type('   ');
    click('near-write-button');
    expect($('near-hint').textContent).toBe('Write a message first (1 to 200 characters).');
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
    expect(fake.prepareApproval).not.toHaveBeenCalled();
  });

  it('validates the message on blur, not on each key: the field turns invalid with the reason, and fixing it clears it', async () => {
    boot();
    await loginFlow();
    await settle();
    const input = $('near-text') as HTMLInputElement;
    // Typing past the limit only updates the count.
    type('a'.repeat(201));
    expect($('near-hint').hidden).toBe(true);
    expect($('near-field').classList.contains('is-invalid')).toBe(false);
    input.dispatchEvent(new Event('blur'));
    expect($('near-hint').hidden).toBe(false);
    expect($('near-hint').textContent).toBe('That is 201 characters: the guestbook takes at most 200.');
    expect($('near-field').classList.contains('is-invalid')).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    // Still too long: it stays; back within the limit: it goes at once.
    type('a'.repeat(202));
    expect($('near-hint').hidden).toBe(false);
    type('a'.repeat(200));
    expect($('near-hint').hidden).toBe(true);
    expect($('near-field').classList.contains('is-invalid')).toBe(false);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    // An empty box left alone says nothing; a box of spaces says what's missing.
    type('');
    input.dispatchEvent(new Event('blur'));
    expect($('near-hint').hidden).toBe(true);
    type('   ');
    input.dispatchEvent(new Event('blur'));
    expect($('near-hint').textContent).toBe('Write a message first (1 to 200 characters).');
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
  });

  it('prepared: the click signs at once (the popup opens in the click), then relays, shows each stage, the transaction and the list', async () => {
    boot();
    rpc.messages = [message(0, 'alice.testnet', 'first!')];
    await loginFlow();
    await settle();
    expect($('near-messages').textContent).toContain('first!');
    type('gm from Hana');
    await settle();
    const sign = deferred<{ signature: string; signedDelegateAction: string }>();
    const relay = deferred<{ transactionHash: string; status: string }>();
    fake.near.signDelegateAction.mockImplementationOnce(() => sign.promise);
    fake.near.relay.mockImplementationOnce(() => relay.promise);
    click('near-write-button');
    // Synchronously in the click: the request is sent, and no window was opened in advance.
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    expect(fake.prepareApproval).not.toHaveBeenCalled();
    expect($('near-stage').textContent).toBe('Waiting for your approval in the Journear Passport window…');
    expect(($('near-write-button') as HTMLButtonElement).disabled).toBe(true);
    expect(fake.near.signDelegateAction.mock.calls[0]![0].network).toBe('testnet');
    const d = signedDelegate();
    expect(d).toMatchObject({ senderId: NEAR_ACCOUNT, receiverId: 'hana-id-guestbook-dev1.testnet', nonce: 199_999_900_000_000n, maxBlockHeight: BigInt(rpc.height) + 600n });
    expect(d.actions).toEqual([{ type: 'functionCall', methodName: 'add_message', args: utf8(JSON.stringify({ text: 'gm from Hana' })), gas: 10_000_000_000_000n, deposit: 0n }]);
    sign.resolve({ signature: 'c2ln', signedDelegateAction: 'U0RB' });
    await settle();
    expect($('near-stage').textContent).toBe('Sending it. Journear pays the network fee…');
    expect(fake.near.relay).toHaveBeenCalledWith({ network: 'testnet', signedDelegateAction: 'U0RB' });
    rpc.messages = [message(1, NEAR_ACCOUNT, 'gm from Hana'), ...rpc.messages];
    relay.resolve({ transactionHash: TX_HASH, status: 'executed' });
    await settle();
    expect($('near-stage').hidden).toBe(true);
    expect($('near-done').hidden).toBe(false);
    expect($('near-done-text').textContent).toBe('Written to the guestbook on NEAR’s test network. Journear paid the network fee, so it cost you nothing.');
    expect(($('near-tx-link') as HTMLAnchorElement).href).toBe(`https://testnet.nearblocks.io/txns/${TX_HASH}`);
    const items = [...$('near-messages').querySelectorAll('li')];
    expect(items).toHaveLength(2);
    expect(items[0]!.classList.contains('mine')).toBe(true);
    expect(items[0]!.querySelector('.you')!.textContent).toBe('you');
    expect(items[0]!.querySelector('.text')!.textContent).toBe('gm from Hana');
    expect(items[1]!.querySelector('.you')).toBeNull();
    expect(($('near-text') as HTMLInputElement).value).toBe('');
    expect(fake.near.activate).not.toHaveBeenCalled();
    // A second write before the next read still uses a higher nonce.
    type('again');
    click('near-write-button');
    expect(signedDelegate().nonce).toBe(199_999_900_000_001n);
    await settle();
  });

  it('a new account: focusing the box activates it once, in the background, so the click still signs at once', async () => {
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    expect($('near-balance').textContent).toBe('Not on NEAR’s test network yet: your first guestbook write creates it, at no cost to you.');
    fake.near.activate.mockImplementationOnce(async () => {
      rpc.key = { nonce: 199_999_999_000_000 };
      return { created: true };
    });
    $('near-text').dispatchEvent(new Event('focus'));
    await settle();
    expect(fake.near.activate).toHaveBeenCalledTimes(1);
    expect($('near-balance').textContent).toBe('Balance: 0 NEAR. The guestbook write needs none.');
    type('first write');
    click('near-write-button');
    expect(fake.prepareApproval).not.toHaveBeenCalled();
    expect(signedDelegate().nonce).toBe(199_999_999_000_001n);
    await settle();
    expect(fake.near.activate).toHaveBeenCalledTimes(1);
  });

  it('not prepared: the click opens Hana’s window first (prepareApproval), activates, reads, then signs into it', async () => {
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    const activation = deferred<{ created: boolean }>();
    fake.near.activate.mockImplementationOnce(() => activation.promise);
    // Typed long ago: the read is stale, as on a slow first visit.
    ($('near-text') as HTMLInputElement).value = 'hello';
    wall += 61_000;
    click('near-write-button');
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
    expect($('near-stage').textContent).toBe('Reading your NEAR account…');
    await settle();
    expect($('near-stage').textContent).toBe('Setting up your account… this takes a few seconds the first time.');
    rpc.key = { nonce: 5_000_000 };
    // D941: the vault holds the request while the new account settles (up to 10 s): the card says so meanwhile.
    const signing = deferred<void>();
    const realSign = fake.near.signDelegateAction.getMockImplementation()!;
    fake.near.signDelegateAction.mockImplementationOnce(async (p: Parameters<typeof realSign>[0]) => {
      await signing.promise;
      return realSign(p);
    });
    activation.resolve({ created: true });
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    expect($('near-stage').textContent).toBe('Setting up your account… this takes a few seconds the first time. Then approve your message in the Journear Passport window.');
    signing.resolve();
    await settle();
    // The key's nonce is far below testnet's window: the nonce is the floor, (height − 100) × 10^6 (core’s nearDelegateNonce).
    expect(signedDelegate().nonce).toBe(199_999_900_000_000n);
    expect($('near-done-text').textContent).toBe('Written to the guestbook on NEAR’s test network. Your NEAR account was created for it. Journear paid the network fee, so it cost you nothing.');
    // Cached for the session: the next write doesn't activate again.
    type('second');
    click('near-write-button');
    await settle();
    expect(fake.near.activate).toHaveBeenCalledTimes(1);
  });

  it('right after login: retries activate and relay while the account is not in Hana’s wallet directory yet (409), then gives up', async () => {
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    const unrecorded = () => hanaError(4100, { status: 409, reason: 'near_account_unrecorded' });
    fake.near.activate
      .mockRejectedValueOnce(unrecorded())
      .mockRejectedValueOnce(unrecorded())
      .mockImplementationOnce(async () => {
        rpc.key = { nonce: 199_999_999_000_000 };
        return { created: true };
      });
    fake.near.relay.mockRejectedValueOnce(unrecorded());
    ($('near-text') as HTMLInputElement).value = 'early bird';
    click('near-write-button');
    await settle();
    expect(fake.near.activate).toHaveBeenCalledTimes(3);
    expect(fake.near.relay).toHaveBeenCalledTimes(2);
    expect($('near-done').hidden).toBe(false);

    // Still unrecorded after about 20 s: a plain error, not an endless wait.
    document.body.innerHTML = body;
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    fake.near.activate.mockRejectedValue(unrecorded());
    ($('near-text') as HTMLInputElement).value = 'too early';
    click('near-write-button');
    await settle();
    await settle();
    expect(fake.near.activate.mock.calls.length).toBeGreaterThan(3);
    expect(fake.near.activate.mock.calls.length).toBeLessThan(12);
    expect($('near-error').textContent).toMatch(/still setting up your NEAR account/u);
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
  });

  it("uses the relayer's answer to activate (the key's nonce and height) when the RPC doesn't show the new key yet", async () => {
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    fake.near.activate.mockImplementationOnce(async () => ({ created: true, accountId: NEAR_ACCOUNT, accessKeyNonce: '199999999000000', blockHeight: 200_000_005 }));
    ($('near-text') as HTMLInputElement).value = 'lagging rpc';
    click('near-write-button');
    await settle();
    expect(rpc.key).toBeNull();
    expect(signedDelegate()).toMatchObject({ nonce: 199_999_999_000_001n, maxBlockHeight: 200_000_605n });
    expect($('near-done-text').textContent).toContain('Your NEAR account was created for it.');
  });

  it("the relayer's delegate_nonce_used: read again, build above its nonce, ask for one more approval, never more", async () => {
    boot();
    await loginFlow();
    await settle();
    const used = (held: string) => hanaError(4100, { status: 409, reason: 'delegate_nonce_used', accessKeyNonce: held });
    fake.near.relay.mockRejectedValueOnce(used('199999900000007'));
    type('again please');
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(2);
    expect(signedDelegate().nonce).toBe(199_999_900_000_008n);
    expect($('near-done').hidden).toBe(false);
    // Refused again: one retry only, then the message.
    fake.near.relay.mockRejectedValueOnce(used('199999900000020')).mockRejectedValueOnce(used('199999900000021'));
    type('third');
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(4);
    // D889: refused before sending; the request that took its place may have been this text: check first.
    expect($('near-error').textContent).toBe('Another request from your account just used this one’s place, perhaps from another tab, so this one wasn’t sent. Check the guestbook list for your message before you try again.');
  });

  it('D889: after delegate_nonce_used, the guestbook is read first: the same message from this account already there, no second approval', async () => {
    boot();
    await loginFlow();
    await settle();
    rpc.messages = [message(3, NEAR_ACCOUNT, 'from the other tab'), message(2, 'alice.testnet', 'gm')];
    fake.near.relay.mockRejectedValueOnce(hanaError(4100, { status: 409, reason: 'delegate_nonce_used', accessKeyNonce: '199999900000007' }));
    type('from the other tab');
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    expect(fake.near.relay).toHaveBeenCalledTimes(1);
    expect($('near-error').hidden).toBe(true);
    expect($('near-done').hidden).toBe(false);
    expect($('near-done-text').textContent).toBe('Your message is already in the guestbook.');
    expect(($('near-tx-link') as HTMLInputElement).hidden).toBe(true);
    expect($('near-messages').querySelector('li.mine')!.textContent).toContain('from the other tab');
  });

  it('D889: after delegate_nonce_used, a guestbook that can’t be read means no automatic retry: the check-first sentence', async () => {
    boot();
    await loginFlow();
    await settle();
    fake.near.relay.mockRejectedValueOnce(hanaError(4100, { status: 409, reason: 'delegate_nonce_used', accessKeyNonce: '199999900000007' }));
    type('unread list');
    rpc.listDown = true;
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    expect($('near-error').textContent).toBe('Another request from your account just used this one’s place, perhaps from another tab, so this one wasn’t sent. Check the guestbook list for your message before you try again.');
  });

  it('D889: after delegate_nonce_used, a message not in the guestbook gets the one second approval, as before', async () => {
    boot();
    await loginFlow();
    await settle();
    rpc.messages = [message(3, NEAR_ACCOUNT, 'something else')];
    fake.near.relay.mockRejectedValueOnce(hanaError(4100, { status: 409, reason: 'delegate_nonce_used', accessKeyNonce: '199999900000007' }));
    type('not there yet');
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(2);
    expect($('near-done-text').textContent).toBe('Written to the guestbook on NEAR’s test network. Journear paid the network fee, so it cost you nothing.');
  });

  it('D941: a new account’s retry after delegate_nonce_used keeps the retry line through the second approval (not the settling line)', async () => {
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    rpc.messages = [];
    fake.near.activate.mockImplementationOnce(async () => {
      rpc.key = { nonce: 199_999_999_000_000 };
      return { created: true };
    });
    fake.near.relay.mockRejectedValueOnce(hanaError(4100, { status: 409, reason: 'delegate_nonce_used', accessKeyNonce: '199999999000007' }));
    const realSign = fake.near.signDelegateAction.getMockImplementation()!;
    const second = deferred<void>();
    fake.near.signDelegateAction.mockImplementationOnce(realSign).mockImplementationOnce(async (p: Parameters<typeof realSign>[0]) => {
      await second.promise;
      return realSign(p);
    });
    type('first words');
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(2);
    expect($('near-stage').textContent).toBe('Another request took this one’s place. The demo is preparing a new one: approve it once more in the Journear Passport window…');
    second.resolve();
    await settle();
    expect($('near-done-text').textContent).toContain('Written to the guestbook');
  });

  it.each([
    ['relayer_unavailable', hanaError('api_unavailable', { status: 503, reason: 'relayer_unavailable' }), 'Journear couldn’t finish setting up your NEAR account. Nothing was signed. Try again in a minute.'],
    ['no answer', hanaError('api_unavailable'), 'Journear couldn’t finish setting up your NEAR account. Nothing was signed. Try again in a minute.'],
    ['timeout with a transaction', hanaError('api_unavailable', { status: 504, reason: 'timeout', transactionHash: TX_HASH }), 'Your NEAR account is still being set up. Wait a few seconds and try again.'],
  ] as const)('D889: an activation failure (%s) is about the account, never the message or "Sent, still confirming"', async (_name, error, text) => {
    boot();
    rpc.key = null;
    await loginFlow();
    await settle();
    fake.near.activate.mockRejectedValue(error);
    type('first write');
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
    expect($('near-pending').hidden).toBe(true);
    expect($('near-error').textContent).toBe(text);
  });

  it('a busy relayer (503 relayer_busy) is retried twice, then said so', async () => {
    boot();
    await loginFlow();
    await settle();
    const busy = () => hanaError('api_unavailable', { status: 503, reason: 'relayer_busy' });
    fake.near.relay.mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy());
    type('second try');
    click('near-write-button');
    await settle();
    expect(fake.near.relay).toHaveBeenCalledTimes(3);
    expect($('near-done').hidden).toBe(false);
    fake.near.relay.mockRejectedValue(busy());
    type('busy');
    click('near-write-button');
    await settle();
    expect(fake.near.relay).toHaveBeenCalledTimes(6);
    // D889: busy can follow a send that was dropped: check first.
    expect($('near-error').textContent).toBe('Journear is busy right now. Check the guestbook list for your message before you try again in a moment.');
  });

  it('a relay that timed out may still land: says so and looks at the list again', async () => {
    boot();
    await loginFlow();
    await settle();
    fake.near.relay.mockImplementationOnce(async () => {
      rpc.messages = [message(0, NEAR_ACCOUNT, 'slow one')];
      throw hanaError('api_unavailable', { status: 504, reason: 'timeout' });
    });
    type('slow one');
    click('near-write-button');
    await settle();
    expect($('near-error').textContent).toMatch(/it may still arrive\. Click Refresh on the guestbook list/u);
    expect($('near-messages').textContent).toContain('slow one');
    expect($('near-pending').hidden).toBe(true);
  });

  // D788: the SDK passes on the transaction a timed-out relay sent.
  it('a relay that timed out with its transaction: "sent, still confirming" with the explorer link, not an error', async () => {
    boot();
    await loginFlow();
    await settle();
    fake.near.relay.mockImplementationOnce(async () => {
      rpc.messages = [message(0, NEAR_ACCOUNT, 'slow one')];
      throw hanaError('api_unavailable', { status: 504, reason: 'timeout', transactionHash: TX_HASH, requestId: '8d1f2c3a4b5e6f70-SIN' });
    });
    type('slow one');
    click('near-write-button');
    await settle();
    expect($('near-pending').hidden).toBe(false);
    expect($('near-pending-text').textContent).toBe('Sent, still confirming:');
    const link = $('near-pending-link') as HTMLAnchorElement;
    expect(link.hidden).toBe(false);
    expect(link.textContent).toBe('view the transaction ↗');
    expect(link.href).toBe(`https://testnet.nearblocks.io/txns/${TX_HASH}`);
    expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
    expect($('near-error').hidden).toBe(true);
    expect($('near-done').hidden).toBe(true);
    expect($('near-stage').hidden).toBe(true);
    // It looks at the list again, as for any timeout.
    expect($('near-messages').textContent).toContain('slow one');
    // The next write starts clean.
    type('next one');
    click('near-write-button');
    await settle();
    expect($('near-pending').hidden).toBe(true);
    expect($('near-done').hidden).toBe(false);
  });

  it('a timed-out relay whose hash is not base58 is shown as the plain timeout, the value nowhere in the page', async () => {
    boot();
    await loginFlow();
    await settle();
    const hostile = `${TX_HASH}"><img src=x onerror="window.__xss=1">`;
    fake.near.relay.mockRejectedValueOnce(hanaError('api_unavailable', { status: 504, reason: 'timeout', transactionHash: hostile }));
    type('slow one');
    click('near-write-button');
    await settle();
    expect($('near-pending').hidden).toBe(true);
    expect($('near-error').textContent).toMatch(/it may still arrive\. Click Refresh on the guestbook list/u);
    expect(document.body.innerHTML).not.toContain('onerror="window.__xss');
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('a timed-out relay with its transaction and no explorer configured: the same note, without a link', async () => {
    boot({ ...CONFIG, near: { ...CONFIG.near, explorer: null } });
    await loginFlow();
    await settle();
    fake.near.relay.mockRejectedValueOnce(hanaError('api_unavailable', { status: 504, reason: 'timeout', transactionHash: TX_HASH }));
    type('slow one');
    click('near-write-button');
    await settle();
    expect($('near-pending').hidden).toBe(false);
    expect($('near-pending-text').textContent).toBe('Sent, still confirming. The guestbook list shows it once it lands.');
    expect($('near-pending-link').hidden).toBe(true);
    expect($('near-pending-link').hasAttribute('href')).toBe(false);
    expect($('near-error').hidden).toBe(true);
  });

  it('a hash on any other refusal is not "still confirming": contract_rejected stays an error', async () => {
    boot();
    await loginFlow();
    await settle();
    fake.near.relay.mockRejectedValueOnce(Object.assign(hanaError(4100, { status: 422, reason: 'contract_rejected', transactionHash: TX_HASH }), { message: 'too long' }));
    type('hello');
    click('near-write-button');
    await settle();
    expect($('near-pending').hidden).toBe(true);
    expect($('near-error').textContent).toMatch(/^The guestbook refused the message/u);
  });

  it('near_account_unknown, which the API never sends, is not retried (D788)', async () => {
    boot();
    await loginFlow();
    await settle();
    fake.near.relay.mockRejectedValue(hanaError(4100, { status: 409, reason: 'near_account_unknown' }));
    type('hello');
    click('near-write-button');
    await settle();
    expect(fake.near.relay).toHaveBeenCalledTimes(1);
    expect($('near-error').textContent).toMatch(/refused this request \(near_account_unknown\)/u);
  });

  it('cancels the prepared window when reading NEAR fails, and says so in the card', async () => {
    boot();
    await loginFlow();
    await settle();
    rpc.down = true;
    wall += 61_000;
    ($('near-text') as HTMLInputElement).value = 'hello';
    const cancel = vi.fn();
    fake.prepareApproval.mockReturnValueOnce({ cancel });
    click('near-write-button');
    await settle();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
    expect($('near-error').textContent).toBe('This page couldn’t reach NEAR’s test network. Check your connection and try again.');
    expect($('near-stage').hidden).toBe(true);
    expect($('error').hidden).toBe(true);
    // The fallback RPC was tried too.
    expect(new Set(rpc.calls.map((c) => c.url))).toEqual(new Set([CONFIG.near.rpcUrl, CONFIG.near.rpcFallbackUrl]));
  });

  it.each([
    ['the vault refuses an unknown key', 'signDelegateAction', hanaError(4100, { reason: 'near_key_unknown' }), /^Your NEAR account is still being set up, so nothing was signed\. /u],
    ['the vault refuses an expired action', 'signDelegateAction', hanaError(4100, { reason: 'near_delegate_expiry' }), /ran out of time before it was approved.*nothing was signed/u],
    ['the user rejects', 'signDelegateAction', hanaError(4001, { reason: 'rejected' }), /^Not signed: rejected or window closed\.$/u],
    ['a 4001 comes with no reason', 'signDelegateAction', hanaError(4001), /^Not signed\. Try again\.$/u],
    ['the relayer refuses the receiver', 'relay', hanaError(4100, { status: 403, reason: 'receiver_not_allowed' }), /^Journear isn’t set up to pay for this guestbook, so it refused this request\. Nothing was sent\./u],
    ['the relayer refuses with a code the demo doesn’t know', 'relay', hanaError(4100, { status: 400, reason: 'brand_new_code' }), /^Journear refused this request \(brand_new_code\)/u],
    ['the relayer is down', 'relay', hanaError('api_unavailable', { status: 503, reason: 'relayer_unavailable' }), /can’t tell whether it went through\. Check the guestbook list/u],
    ['the relayer rate-limits', 'relay', hanaError('rate_limited', { status: 429, reason: 'rate_limited' }), /Too many guestbook writes/u],
  ] as const)('shows a plain message in the card when %s', async (_name, method, error, text) => {
    boot();
    await loginFlow();
    await settle();
    fake.near[method].mockRejectedValueOnce(error);
    type('hello');
    click('near-write-button');
    await settle();
    expect($('near-error').hidden).toBe(false);
    expect($('near-error').textContent).toMatch(text);
    expect($('near-error').textContent).not.toMatch(/[–—]/u);
    expect($('near-stage').hidden).toBe(true);
    expect($('near-done').hidden).toBe(true);
  });

  it('renders hostile guestbook entries strictly as text: no markup, no links, bidi and invisible characters neutralised, bounded', async () => {
    boot();
    rpc.messages = [
      message(5, NEAR_ACCOUNT, '<img src=x onerror="window.__xss=1">'),
      message(4, 'mallory.testnet', 'https://evil.example click me'),
      message(3, 'eve.testnet', 'gm‮txt.exe​'),
      message(2, '<b>bob</b>.testnet', 'invalid author: dropped'),
      message(1, 'long.testnet', 'y'.repeat(800)),
      { index: 0, account_id: 'x.testnet', text: { html: '<b>' }, block_timestamp_ms: 1 },
    ];
    await loginFlow();
    await settle();
    const list = $('near-messages');
    expect(list.querySelectorAll('img, a, b, script')).toHaveLength(0);
    const texts = [...list.querySelectorAll('.text')].map((p) => p.textContent);
    expect(texts).toEqual(['<img src=x onerror="window.__xss=1">', 'https://evil.example click me', 'gm�txt.exe�', `${'y'.repeat(200)}…`]);
    expect([...list.querySelectorAll('.text')].every((p) => p.childNodes.length === 1 && p.firstChild!.nodeType === 3)).toBe(true);
    expect([...list.querySelectorAll('.author')].map((a) => a.textContent)).toEqual([`${NEAR_ACCOUNT.slice(0, 6)}…${NEAR_ACCOUNT.slice(-6)}`, 'mallory.testnet', 'eve.testnet', 'long.testnet']);
    expect(list.querySelectorAll('.you')).toHaveLength(1);
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
    // Refresh reads again.
    rpc.messages = [];
    click('near-refresh');
    await settle();
    expect(list.children).toHaveLength(0);
    expect($('near-book-status').textContent).toBe('No messages yet. Be the first.');
  });

  it('Sign a transaction with no NEAR: signs a real add_message transaction, shows it and says it was not sent', async () => {
    boot();
    await loginFlow();
    await settle();
    type('signed only');
    click('sign-near-tx');
    expect(fake.near.signTransaction).toHaveBeenCalledTimes(1);
    const { network, transaction } = fake.near.signTransaction.mock.calls[0]![0];
    expect(network).toBe('testnet');
    const tx = decodeNearTransaction(transaction as Uint8Array);
    expect(tx).toMatchObject({ signerId: NEAR_ACCOUNT, receiverId: 'hana-id-guestbook-dev1.testnet', nonce: 1001n, blockHash: base58.decode(BLOCK_HASH) });
    expect(tx.actions).toEqual([{ type: 'functionCall', methodName: 'add_message', args: utf8(JSON.stringify({ text: 'signed only' })), gas: 10_000_000_000_000n, deposit: 0n }]);
    await settle();
    const item = $('near-results').querySelector('li')!;
    expect(item.textContent).toContain('NEAR transaction (a message to the guestbook): signed, not sent');
    expect(item.textContent).toContain('Not sent: your NEAR account has no NEAR to pay the network fee.');
    expect(item.textContent).toContain('“Write to the guestbook (no NEAR needed)”');
    expect(rpc.sent).toEqual([]);
  });

  it('Sign a transaction with NEAR for the fee: signs and sends it, with its explorer link', async () => {
    boot();
    rpc.balance = '2000000000000000000000000';
    await loginFlow();
    await settle();
    expect($('near-balance').textContent).toBe('Balance: 2 NEAR.');
    click('sign-near-tx');
    await settle();
    expect(rpc.sent).toEqual(['U0lHTkVEVFJBTlNBQ1RJT05TSUdORURUUkFOU0FDVElPTg==']);
    const tx = decodeNearTransaction(fake.near.signTransaction.mock.calls[0]![0].transaction as Uint8Array);
    expect(JSON.parse(new TextDecoder().decode((tx.actions[0] as { args: Uint8Array }).args))).toEqual({ text: 'Hello from Journear Passport (a signed NEAR transaction)' });
    const item = $('near-results').querySelector('li')!;
    expect(item.textContent).toContain('signed and sent');
    expect(item.querySelector('a')!.getAttribute('href')).toBe(`https://testnet.nearblocks.io/txns/${TX_HASH}`);
  });

  it.each([
    ['failure', 'signed, didn’t go through', FAILED, 1],
    ['invalid', 'signed, didn’t go through', FAILED, 1],
    ['none', 'signed, not confirmed', UNCONFIRMED, 2],
    ['timeout', 'signed, not confirmed', UNCONFIRMED, 1],
    ['failover', 'signed, not confirmed', UNCONFIRMED, 2],
  ] as const)('D889: Sign a transaction whose send fails (%s) says it was signed, and what happened to the send', async (answer, title, note, sends) => {
    boot();
    rpc.balance = '2000000000000000000000000';
    await loginFlow();
    await settle();
    rpc.sendAnswer = answer;
    click('sign-near-tx');
    await settle();
    // No JSON-RPC answer: the same signed bytes go to the fallback (they can run once only); an answer is final.
    expect(rpc.sent).toHaveLength(sends);
    const item = $('near-results').querySelector('li')!;
    expect(item.querySelector('.result-title')!.textContent).toBe(`NEAR transaction (a message to the guestbook): ${title}`);
    expect(item.textContent).toContain(note);
    // The page's own error box says the same.
    expect($('error').textContent).toBe(note);
  });

  it.each([
    ['the person rejects', (): void => void fake.near.signTransaction.mockRejectedValueOnce(hanaError(4001, { reason: 'rejected' })), 'Not signed: rejected or window closed.'],
    ['a 4001 comes with no reason', (): void => void fake.near.signTransaction.mockRejectedValueOnce(hanaError(4001)), 'Not signed. Try again.'],
    ['the read fails before the window', (): void => {
      wall += 61_000;
      rpc.down = true;
    }, 'This page couldn’t reach NEAR’s test network. Check your connection and try again.'],
  ] as const)('D889: Sign a transaction that never got signed (%s) says "not signed" and nothing about a send', async (_name, arrange, text) => {
    boot();
    await loginFlow();
    await settle();
    arrange();
    click('sign-near-tx');
    await settle();
    expect(rpc.sent).toEqual([]);
    const item = $('near-results').querySelector('li')!;
    expect(item.querySelector('.result-title')!.textContent).toBe('NEAR transaction (a message to the guestbook): not signed');
    expect(item.textContent).toContain(text);
    expect(item.textContent).not.toMatch(/may or may not|approved/u);
  });

  it('Sign a message (NEP-413): this page as the recipient, a fresh 32-byte nonce, signed in the click', async () => {
    boot();
    await loginFlow();
    await settle();
    click('sign-near-message');
    expect(fake.near.signMessage).toHaveBeenCalledTimes(1);
    const p = fake.near.signMessage.mock.calls[0]![0];
    expect(p.message).toBe('Journear Passport demo (test networks): signing in with NEAR. This signature moves nothing.');
    expect(p.recipient).toBe('hana-id-demo-sandbox-dev.tingtc.workers.dev');
    expect((p.nonce as Uint8Array).length).toBe(32);
    await settle();
    expect($('near-results').textContent).toContain('NEAR message (NEP-413): signed');
    expect($('near-results').textContent).toContain('TkVQNDEzU0lH');
  });

  it('the diagnostics carry the NEAR account, and a NEAR failure', async () => {
    boot();
    await loginFlow();
    await settle();
    fake.near.signDelegateAction.mockRejectedValueOnce(hanaError(4100, { reason: 'near_delegate_nonce_used' }));
    type('x');
    click('near-write-button');
    await settle();
    click('copy-diagnostics');
    await flush();
    const d = JSON.parse(copied.at(-1)!) as { addresses: Record<string, string>; errors: { action: string; code: unknown; reason: unknown }[] };
    expect(d.addresses.near).toBe(NEAR_ACCOUNT);
    expect(d.errors.map((e) => [e.action, e.code, e.reason])).toEqual([['near', 4100, 'near_delegate_nonce_used']]);
  });
});

describe('the gas-free check-in card (D867)', () => {
  const SPONSORED = { ...CONFIG, environment: 'local-e2e', evm: { id: 31337, name: 'Local test chain', rpcUrl: 'http://127.0.0.1:4460', explorer: null }, evmSponsor: { chainIds: [31337] } };

  it('sandbox-dev (no evm.sponsor block): the page is what it was, and hana.evm is never read', async () => {
    expect(CONFIG).not.toHaveProperty('evmSponsor');
    boot();
    await loginFlow();
    await settle();
    expect($('gas-free')).toBeNull();
    expect(document.querySelectorAll('main > section').length).toBe(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('main > section').length);
    expect(fake.evmReads).toBe(0);
    expect(fake.ethereum.request.mock.calls.some(([a]) => a.method === 'eth_call')).toBe(false);
  });

  it('the deployed sandbox-dev demo: the configuration its build bakes from envs/sandbox-dev.json gives no card, even when the SDK would offer one', async () => {
    // Exactly what vite.config.ts and gen-wrangler.ts compute for the deployed demo (no variables: sandbox-dev, its key).
    const deployed = demoConfigFromVars({}, loadEnv);
    // If sandbox-dev gets an evm.sponsor block, its deployed demo starts showing the card: this test then needs the
    // new expectation (and D867's rollout steps), on purpose.
    expect(deployed, 'envs/sandbox-dev.json has an evm.sponsor block now').not.toHaveProperty('evmSponsor');
    boot(deployed);
    // An SDK that sponsors the demo's chain and the local one, and says the app is allowed: only the manifest gate is left.
    fake.fakeEvm.sponsoredChains = [84532, 31337];
    await loginFlow();
    await settle();
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect($('gas-free')).toBeNull();
    expect(document.body.textContent).not.toContain('Check in');
    expect(fake.evmReads).toBe(0);
    expect(fake.fakeEvm.sponsorship).not.toHaveBeenCalled();
  });

  it('with the block and the app sponsored: the card after the addresses; a refusal in its own box, in the SDK’s words, in diagnostics', async () => {
    boot(SPONSORED);
    await loginFlow();
    await settle();
    expect($('gas-free')!.previousElementSibling!.id).toBe('wallet');
    expect(fake.fakeEvm.sponsorship).toHaveBeenCalledWith(31337);
    fake.fakeEvm.sendSponsored.mockRejectedValueOnce(Object.assign(hanaError(4100, { reason: 'budget_exhausted' }), { userMessage: 'Journear’s free network fees for this app are used up for today. Try again tomorrow.' }));
    click('gas-free-check-in');
    expect(fake.fakeEvm.sendSponsored).toHaveBeenCalledWith({ chainId: 31337, calls: [{ to: '0xa84BBd91a395ae028eE2890DcA0e20570C1Aa39e', data: '0x183ff085' }] });
    // While it runs, the page's other actions wait (one request at a time).
    expect(($('sign-personal') as HTMLButtonElement).disabled).toBe(true);
    await settle();
    expect($('gas-free-error')!.hidden).toBe(false);
    expect($('gas-free-error-text')!.textContent).toBe('Journear’s free network fees for this app are used up for today. Try again tomorrow.');
    expect($('error')!.hidden).toBe(true);
    click('copy-diagnostics');
    await flush();
    const d = JSON.parse(copied.at(-1)!) as { errors: { action: string; code: unknown; reason: unknown }[] };
    expect(d.errors.map((e) => [e.action, e.code, e.reason])).toEqual([['gasFree', 4100, 'budget_exhausted']]);
    // The next action clears it.
    click('gas-free-check-in');
    expect($('gas-free-error')!.hidden).toBe(true);
    await settle();
    expect($('gas-free-done')!.hidden).toBe(false);
  });
});

/** Whether the element and every parent are shown. */
const visible = (id: string): boolean => {
  for (let n: HTMLElement | null = $(id); n; n = n.parentElement) if (n.hidden) return false;
  return true;
};
/** Every word on show in the page's main part (not the header's list, which is its own check). */
const mainWords = (): string => {
  const words: string[] = [];
  const walk = (n: Element): void => {
    if ((n as HTMLElement).hidden) return;
    for (const child of n.childNodes) {
      if (child.nodeType === 3) words.push(child.textContent ?? '');
      else if (child.nodeType === 1) walk(child as Element);
    }
  };
  walk(document.querySelector('main')!);
  return words.join(' ');
};

// The best case for a partner app (quiet sign-in, D1009; the Tech Lead's ask of 2026-12-11): from the moment the
// sign-in window closes (`hana.walletLoading`) the page looks and works signed in. Only the addresses list, opened by
// a click on the header pill, says the wallet is still loading; an action that needs the wallet waits for it.
describe('usable while the wallet loads', () => {
  const LOGIN = { addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session' as const, timings: TIMINGS };

  async function loading(): Promise<void> {
    boot();
    fake.readyWith(null);
    await settle();
    click('login');
    fake.emit('loginProgress', { stage: 'popup_connected' });
    fake.startLoading();
    await settle();
  }

  it('while the person is still in the sign-in window nothing changes: the sign-in buttons, Cancel, the progress line; no pill, no sections', async () => {
    boot();
    fake.readyWith(null);
    await settle();
    click('login');
    fake.emit('loginProgress', { stage: 'popup_connected' });
    expect($('status').textContent).toBe('Signing in…');
    expect(visible('login')).toBe(true);
    expect(visible('cancel-login')).toBe(true);
    expect($('progress').textContent).toBe('The Journear sign-in window is open.');
    expect(visible('wallet-pill')).toBe(false);
    expect(visible('signing')).toBe(false);
    expect(visible('near')).toBe(false);
  });

  it('the moment the window closes the page looks signed in: the pill, "Signed in.", Sign out; no sign-in buttons, no progress line, no spinner, nothing busy or disabled, and no word about loading', async () => {
    await loading();
    expect(fake.status).toBe('logging_in');
    expect($('status').textContent).toBe('Signed in.');
    expect($('status').dataset.state).toBe('logged_in');
    expect(visible('wallet-pill')).toBe(true);
    expect($('wallet-pill').textContent!.trim()).toBe('Signed in');
    expect($('wallet-pill-address').textContent).toBe('');
    expect($('wallet-pill').getAttribute('aria-label')).toBe('Signed in: show your addresses');
    expect($('wallet-pill').getAttribute('aria-expanded')).toBe('false');
    for (const id of ['login', 'login-email', 'cancel-login', 'progress', 'wallet-menu']) expect(visible(id)).toBe(false);
    expect(visible('logout')).toBe(true);
    expect(($('logout') as HTMLButtonElement).disabled).toBe(false);
    // Nothing that reads as waiting.
    expect(document.querySelectorAll('.spin')).toHaveLength(0);
    expect(document.querySelectorAll('[aria-busy]')).toHaveLength(0);
    expect(mainWords()).not.toMatch(/loading|almost ready|signing in|creating your wallet|a few seconds/iu);
    // What works at once.
    expect(visible('signing')).toBe(true);
    for (const id of ['sign-personal', 'sign-stellar', 'sign-evm-tx', 'near-write-button', 'sign-near-message', 'sign-near-tx']) {
      expect(visible(id)).toBe(true);
      expect(($(id) as HTMLButtonElement).disabled).toBe(false);
    }
    // What needs the finished session comes with it: the addresses, export, the identity token, the other devices.
    for (const id of ['wallet', 'export', 'identity', 'revoke', 'revoke-hint']) expect(visible(id)).toBe(false);
    // No window was opened and nothing was asked of the wallet by drawing the page.
    expect(fake.prepareApproval).not.toHaveBeenCalled();
    expect(fake.walletReady).not.toHaveBeenCalled();
  });

  it('one status region speaks: the SDK’s screen-reader status is off (announce: false) and the page’s own says "Signed in." once; no other region says anything about signing in', async () => {
    await loading();
    expect((fake.config as { announce?: boolean }).announce).toBe(false);
    expect(document.querySelectorAll('[data-hana-status]')).toHaveLength(0);
    const speaking = [...document.querySelectorAll<HTMLElement>('[role="status"], [role="alert"]')].filter((n) => visible(n.id) && n.textContent!.trim() !== '');
    // The only other region with words is the guestbook's own (how many messages it holds): nothing about signing in.
    expect(speaking.map((n) => [n.id, n.textContent])).toEqual([
      ['status', 'Signed in.'],
      ['near-book-status', $('near-book-status').textContent],
    ]);
    expect($('near-book-status').textContent).not.toMatch(/sign|loading|ready|wallet/iu);
    // The wallet arriving changes that one region; it never says "Signing in…" after "Signed in.".
    const said: string[] = [];
    const seen = new MutationObserver(() => said.push($('status').textContent!));
    seen.observe($('status'), { childList: true, characterData: true, subtree: true });
    fake.finishLogin!(LOGIN);
    await settle();
    seen.disconnect();
    expect(said.every((t) => t.startsWith('Signed in'))).toBe(true);
  });

  /** The sign-in a sign-out ended (D1026): `login_cancelled` with `data.reason: 'logout'`. */
  const endedByLogout = () => hanaError('login_cancelled', { reason: 'logout' });
  /**
   * hana.logout() as the SDK does it while a sign-in loads the wallet (D1026): the waiting window closes, the vault
   * answers the sign-in at once (`endedByLogout`, which `walletReady()` follows), then the device is signed out.
   */
  function signOutAsTheSdkDoes(): void {
    fake.logout.mockImplementationOnce(async () => {
      fake.finishLogin!(endedByLogout());
      fake.addresses = null;
      fake.status = 'logged_out';
      fake.emit('accountsChanged', null);
    });
  }
  const ACTIONS = ['sign-personal', 'sign-stellar', 'sign-evm-tx', 'near-write-button', 'sign-near-message', 'sign-near-tx'];

  it('D1025: while an action waits for the wallet, Sign out stays clickable; the other action buttons are disabled until it ends (one request at a time)', async () => {
    await loading();
    click('sign-personal');
    expect($('sign-personal').textContent).toBe('Almost ready…');
    expect(visible('logout')).toBe(true);
    expect(($('logout') as HTMLButtonElement).disabled).toBe(false);
    for (const id of ACTIONS.filter((x) => x !== 'sign-personal')) expect(($(id) as HTMLButtonElement).disabled).toBe(true);
    // The guestbook form and the addresses list stay usable.
    expect(($('near-text') as HTMLInputElement).disabled).toBe(false);
    click('wallet-pill');
    expect(visible('wallet-menu')).toBe(true);
    // The wallet arrives: the action goes on to its request in Journear's window; while the window asks, Sign out
    // stays clickable too (D1029), and the other actions still wait their turn.
    const signing = deferred<unknown>();
    fake.ethereum.request.mockImplementationOnce(() => signing.promise);
    fake.finishLogin!(LOGIN);
    await settle();
    expect(fake.ethereum.request).toHaveBeenCalledTimes(1);
    expect(($('logout') as HTMLButtonElement).disabled).toBe(false);
    for (const id of ACTIONS.filter((x) => x !== 'sign-personal')) expect(($(id) as HTMLButtonElement).disabled).toBe(true);
    signing.resolve(`0x${'ab'.repeat(65)}`);
    await settle();
    for (const id of ['logout', ...ACTIONS]) expect(($(id) as HTMLButtonElement).disabled).toBe(false);
  });

  it('D1025: Sign out during a waiting action signs out: the action ends with no request and no words, its window closed, the signed-out look, the usual toast', async () => {
    await loading();
    const words = $('sign-personal').textContent;
    click('sign-personal');
    const held = fake.prepareApproval.mock.results[0]!.value;
    let answer = (): void => {};
    fake.logout.mockImplementationOnce(async () => {
      fake.finishLogin!(endedByLogout());
      await new Promise<void>((r) => (answer = r));
      fake.addresses = null;
      fake.status = 'logged_out';
      fake.emit('accountsChanged', null);
    });
    click('logout');
    // While the sign-out runs nothing else starts.
    for (const id of ['logout', ...ACTIONS]) expect(($(id) as HTMLButtonElement).disabled).toBe(true);
    answer();
    await settle();
    expect(fake.logout).toHaveBeenCalledTimes(1);
    expect(fake.cancelLogin).not.toHaveBeenCalled();
    expect($('status').textContent).toBe('Signed out.');
    expect($('status').dataset.state).toBe('logged_out');
    // The action ended: nothing signed, its window closed, its button itself again, no "not signed" entry.
    expect(fake.ethereum.request).not.toHaveBeenCalled();
    expect(held.cancel).toHaveBeenCalledTimes(1);
    expect($('sign-personal').textContent).toBe(words);
    expect($('sign-personal').hasAttribute('aria-busy')).toBe(false);
    expect($('results').children).toHaveLength(0);
    // No failure words: no error, no notice; the toast says what happened.
    for (const id of ['error', 'notice', 'near-error']) expect(visible(id)).toBe(false);
    expect(mainWords()).not.toMatch(/cancel|didn’t|did not|not signed|failed|almost ready/iu);
    expect(toastTexts()).toEqual(['Signed out: On this device, in every tab of this site.']);
    // The buttons are back in their signed-out state: sign in again, nothing else.
    for (const id of ['login', 'login-email']) {
      expect(visible(id)).toBe(true);
      expect(($(id) as HTMLButtonElement).disabled).toBe(false);
    }
    for (const id of ['wallet-pill', 'wallet-menu', 'logout', 'signing', 'near', 'wallet', 'cancel-login']) expect(visible(id)).toBe(false);
    // Signing in again works, and so do the actions once signed in.
    click('login');
    expect(fake.loginOptions).toHaveLength(2);
    fake.finishLogin!(LOGIN);
    await settle();
    for (const id of ['logout', ...ACTIONS]) expect(($(id) as HTMLButtonElement).disabled).toBe(false);
  });

  it('D1025: Sign out during a waiting guestbook write ends it the same way: nothing sent, the text kept, no words in the card', async () => {
    await loading();
    type('gm before the wallet');
    click('near-write-button');
    expect($('near-write-button').textContent).toBe('Almost ready…');
    const held = fake.prepareApproval.mock.results[0]!.value;
    signOutAsTheSdkDoes();
    click('logout');
    await settle();
    expect(fake.logout).toHaveBeenCalledTimes(1);
    expect(fake.near.activate).not.toHaveBeenCalled();
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
    expect(held.cancel).toHaveBeenCalledTimes(1);
    expect($('near-write-button').textContent).toBe('Write to the guestbook (no NEAR needed)');
    expect(($('near-text') as HTMLInputElement).value).toBe('gm before the wallet');
    for (const id of ['error', 'notice', 'near-error']) expect(visible(id)).toBe(false);
    expect($('status').textContent).toBe('Signed out.');
    expect(visible('login')).toBe(true);
  });

  it('D1025: the wallet arriving after Sign out was pressed (before the sign-out finished) starts nothing', async () => {
    await loading();
    click('sign-stellar');
    // This time the sign-in's own result comes first, then the sign-out's answer.
    let answer = (): void => {};
    fake.logout.mockImplementationOnce(async () => {
      fake.finishLogin!(LOGIN);
      await new Promise<void>((r) => (answer = r));
      fake.addresses = null;
      fake.status = 'logged_out';
      fake.emit('statusChanged', 'logged_out');
      fake.emit('accountsChanged', null);
    });
    click('logout');
    await settle();
    expect(fake.stellar.signMessage).not.toHaveBeenCalled();
    expect(fake.prepareApproval.mock.results[0]!.value.cancel).toHaveBeenCalledTimes(1);
    // Still signing out: a second click starts nothing.
    click('logout');
    for (const id of ACTIONS) expect(($(id) as HTMLButtonElement).disabled).toBe(true);
    answer();
    await settle();
    expect(fake.logout).toHaveBeenCalledTimes(1);
    expect(fake.stellar.signMessage).not.toHaveBeenCalled();
    expect($('results').children).toHaveLength(0);
    expect(visible('error')).toBe(false);
    expect($('status').textContent).toBe('Signed out.');
  });

  it('D1025: Sign in waits for the page’s own sign-out to end: shown once the sign-in is over, but not clickable; then focus moves to it', async () => {
    await loading();
    click('sign-personal');
    let answer = (): void => {};
    fake.logout.mockImplementationOnce(async () => {
      fake.finishLogin!(endedByLogout());
      await new Promise<void>((r) => (answer = r));
      fake.addresses = null;
      fake.status = 'logged_out';
      fake.emit('accountsChanged', null);
    });
    click('logout');
    await settle();
    // The sign-in has ended (D1026) while logout() still runs: Sign in is there, but a click starts nothing.
    for (const id of ['login', 'login-email']) {
      expect(visible(id)).toBe(true);
      expect(($(id) as HTMLButtonElement).disabled).toBe(true);
    }
    click('login');
    click('login-email');
    expect(fake.loginOptions).toHaveLength(1);
    answer();
    await settle();
    for (const id of ['login', 'login-email']) expect(($(id) as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe($('login'));
    expect(toastTexts()).toEqual(['Signed out: On this device, in every tab of this site.']);
  });

  it('D1025: a sign-out that fails before the sign-in ends: the wallet arriving later still starts nothing for the action Sign out was pressed over', async () => {
    await loading();
    click('sign-personal');
    const held = fake.prepareApproval.mock.results[0]!.value;
    fake.logout.mockImplementationOnce(async () => {
      throw hanaError('storage_unavailable', { reason: 'logout_incomplete' });
    });
    click('logout');
    await settle();
    expect(visible('error')).toBe(true);
    // Still loading; the wallet comes after the failed sign-out.
    fake.finishLogin!(LOGIN);
    await settle();
    expect(fake.ethereum.request).not.toHaveBeenCalled();
    expect(held.cancel).toHaveBeenCalledTimes(1);
    expect($('results').children).toHaveLength(0);
    expect($('sign-personal').textContent).toBe('Sign a message (EVM personal_sign)');
    // A new click after it works as usual.
    click('sign-personal');
    await settle();
    expect(fake.ethereum.request).toHaveBeenCalledTimes(1);
  });

  it('D1025: a sign-out that fails during a waiting action says so, and the page is usable again', async () => {
    await loading();
    click('sign-personal');
    fake.logout.mockImplementationOnce(async () => {
      fake.finishLogin!(endedByLogout());
      throw hanaError('storage_unavailable', { reason: 'logout_incomplete' });
    });
    click('logout');
    await settle();
    expect(visible('error')).toBe(true);
    expect($('error-text').textContent!.length).toBeGreaterThan(0);
    expect($('error-text').textContent).not.toMatch(/cancel/iu);
    expect(fake.ethereum.request).not.toHaveBeenCalled();
    expect(($('login') as HTMLButtonElement).disabled).toBe(false);
  });

  it('what needs no key works at once: the guestbook is read and listed, the form takes text and counts it; read once, not again when the wallet arrives', async () => {
    boot();
    rpc.messages = [message(0, 'someone.testnet', 'gm early')];
    fake.readyWith(null);
    await settle();
    click('login');
    fake.startLoading();
    await settle();
    expect(visible('near')).toBe(true);
    expect(visible('near-account-row')).toBe(false);
    expect(visible('near-balance')).toBe(false);
    expect(visible('near-book')).toBe(true);
    expect($('near-messages').textContent).toContain('gm early');
    const reads = () => rpc.count((c) => c.params.method_name === 'get_messages');
    expect(reads()).toBe(1);
    // Nothing of the account was read: there is none yet.
    expect(rpc.count((c) => c.params.request_type === 'view_access_key')).toBe(0);
    type('hello while loading');
    expect($('near-count').textContent).toBe('19 / 200');
    click('near-refresh');
    await settle();
    expect(reads()).toBe(2);
    fake.finishLogin!(LOGIN);
    await settle();
    expect(visible('near-account-row')).toBe(true);
    expect($('near-account').textContent).toBe(`${NEAR_ACCOUNT.slice(0, 6)}…${NEAR_ACCOUNT.slice(-6)}`);
    expect(reads()).toBe(2);
    expect(($('near-text') as HTMLInputElement).value).toBe('hello while loading');
  });

  it('only the addresses list says so: a click on the pill opens it with "Almost ready…"; Escape and a click elsewhere close it; with the wallet it lists the three addresses, short', async () => {
    await loading();
    click('wallet-pill');
    expect(visible('wallet-menu')).toBe(true);
    expect($('wallet-pill').getAttribute('aria-expanded')).toBe('true');
    expect(visible('wallet-menu-loading')).toBe(true);
    expect($('wallet-menu-loading').textContent).toBe('Almost ready…');
    expect($('wallet-menu-loading').textContent).toBe(ALMOST_READY);
    expect(visible('wallet-menu-list')).toBe(false);
    expect($('wallet-menu').textContent!.trim()).toBe('Almost ready…');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(visible('wallet-menu')).toBe(false);
    expect($('wallet-pill').getAttribute('aria-expanded')).toBe('false');
    click('wallet-pill');
    expect(visible('wallet-menu')).toBe(true);
    $('status').click();
    expect(visible('wallet-menu')).toBe(false);
    // Open when the wallet arrives: the line goes, the addresses come.
    click('wallet-pill');
    fake.finishLogin!(LOGIN);
    await settle();
    expect(visible('wallet-menu')).toBe(true);
    expect(visible('wallet-menu-loading')).toBe(false);
    expect([...$('wallet-menu-list').querySelectorAll('li')].map((li) => [li.querySelector('span')!.textContent, li.querySelector('code')!.textContent])).toEqual([
      ['Stellar test network', 'GAEQSC…SH7S'],
      [$('evm-label').textContent!.replace('EVM · ', ''), '0x8ba1…BA72'],
      ['NEAR test network', `${NEAR_ACCOUNT.slice(0, 6)}…${NEAR_ACCOUNT.slice(-4)}`],
    ]);
    expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
    // A click on the pill closes it again; signing out closes and hides it.
    click('wallet-pill');
    expect(visible('wallet-menu')).toBe(false);
    click('wallet-pill');
    click('logout');
    await settle();
    expect(visible('wallet-pill')).toBe(false);
    expect($('wallet-menu').hidden).toBe(true);
  });

  it('addresses sent before the key confirms them: in that list, under "Almost ready…", shortened and marked; the pill shows the EVM one marked " · loading" (D1148)', async () => {
    await loading();
    const early = (chain: 'stellar' | 'evm', display: string) => ({ chain, display, toString: () => display });
    fake.unconfirmedAddresses = { attempt: 'a1', stellar: early('stellar', 'GAEQSC…SH7S'), evm: early('evm', '0x8ba1…BA72') } as unknown as UnconfirmedAddresses;
    fake.emit('unconfirmedAddresses', {});
    expect(visible('unconfirmed')).toBe(false);
    expect($('wallet-menu').contains($('unconfirmed'))).toBe(true);
    expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72 · loading');
    click('wallet-pill');
    expect(visible('unconfirmed')).toBe(true);
    expect($('unconfirmed').textContent).toBe('Stellar GAEQSC…SH7S (still loading)Ethereum-style 0x8ba1…BA72 (still loading)');
    expect(mainWords()).not.toMatch(/loading/iu);
  });

  describe('the early address in the pill (D1148), for every login method', () => {
    const OTHER_EVM = '0x3Ab7aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa5fd';
    /** An early address as the SDK hands it: only the shortened form is shown; the whole one is never on the page. */
    const earlyOf = (chain: 'stellar' | 'evm' | 'near', full: string) => {
      const display = chain === 'stellar' ? `${full.slice(0, 5)}…${full.slice(-4)}` : chain === 'evm' ? `${full.slice(0, 6)}…${full.slice(-4)}` : `${full.slice(0, 4)}…${full.slice(-4)}`;
      return Object.freeze({ chain, status: 'unconfirmed', display, readOnlyAddress: full, toString: () => display, toJSON: () => ({ chain, status: 'unconfirmed', display }) });
    };
    const allEarly = (evm = ADDRESSES.evm) =>
      ({ stellar: earlyOf('stellar', ADDRESSES.stellar), evm: earlyOf('evm', evm), near: earlyOf('near', NEAR_ACCOUNT) }) as unknown as UnconfirmedAddresses;
    const BUTTON = { google: 'login', email: 'login-email', passkey: 'login-passkey' } as const;

    async function signingIn(method: keyof typeof BUTTON): Promise<void> {
      boot({ ...CONFIG, passkey: true });
      fake.readyWith(null);
      await settle();
      t = 1000;
      click(BUTTON[method]);
      t = 3000;
      fake.startLoading();
      await settle();
    }
    async function diagnosticsLogins(): Promise<{ method: string; earlyShownMs: unknown }[]> {
      click('copy-diagnostics');
      await settle();
      return (JSON.parse(copied.at(-1)!) as { logins: { method: string; earlyShownMs: unknown }[] }).logins;
    }

    for (const method of ['google', 'email', 'passkey'] as const) {
      it(`${method}: early → the pill shows "0x8ba1…BA72 · loading" at once, the menu lists every chain early; the confirmed address replaces it; diagnostics say when`, async () => {
        await signingIn(method);
        expect($('wallet-pill-address').textContent).toBe('');
        t = 3500;
        fake.unconfirmedAddresses = allEarly();
        fake.emit('unconfirmedAddresses', { attempt: 'a'.repeat(32), addresses: fake.unconfirmedAddresses });
        expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72 · loading');
        expect($('wallet-pill').classList.contains('early')).toBe(true);
        expect($('wallet-pill').classList.contains('no-address')).toBe(false);
        expect($('wallet-pill').getAttribute('aria-label')).toBe('Signed in as 0x8ba1…BA72 · loading: show your addresses');
        // Never the whole address, and nothing to copy on the pill.
        expect($('wallet-pill').outerHTML).not.toContain(ADDRESSES.evm);
        expect($('evm-address').textContent).toBe('');
        expect([...$('unconfirmed').querySelectorAll('li')].map((li) => li.textContent)).toEqual([
          `Stellar ${ADDRESSES.stellar.slice(0, 5)}…${ADDRESSES.stellar.slice(-4)} (still loading)`,
          'Ethereum-style 0x8ba1…BA72 (still loading)',
          `NEAR ${NEAR_ACCOUNT.slice(0, 4)}…${NEAR_ACCOUNT.slice(-4)} (still loading)`,
        ]);
        // Confirmed: the mark goes; the confirmed address shows.
        t = 9000;
        fake.unconfirmedAddresses = null;
        fake.emit('unconfirmedAddressesEnd', { attempt: 'a'.repeat(32), outcome: 'confirmed' });
        fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
        await settle();
        expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
        expect($('wallet-pill').classList.contains('early')).toBe(false);
        expect($('wallet-pill').getAttribute('aria-label')).toBe('Signed in as 0x8ba1…BA72: show your addresses');
        expect(visible('unconfirmed')).toBe(false);
        const logins = await diagnosticsLogins();
        expect(logins.map((l) => [l.method, l.earlyShownMs])).toEqual([[method, 2500]]);
        expect(copied.at(-1)).not.toContain('· loading');
      });

      it(`${method}: no early addresses → the pill stays "Signed in" with no address until the wallet comes; earlyShownMs null`, async () => {
        await signingIn(method);
        expect($('wallet-pill-address').textContent).toBe('');
        expect($('wallet-pill').classList.contains('no-address')).toBe(true);
        expect($('wallet-pill').getAttribute('aria-label')).toBe('Signed in: show your addresses');
        t = 9000;
        fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
        await settle();
        expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
        expect((await diagnosticsLogins()).map((l) => [l.method, l.earlyShownMs])).toEqual([[method, null]]);
      });
    }

    it('early then a different confirmed address: the confirmed one wins, the early one is gone', async () => {
      await signingIn('google');
      fake.unconfirmedAddresses = allEarly(OTHER_EVM);
      fake.emit('unconfirmedAddresses', { attempt: 'b'.repeat(32), addresses: fake.unconfirmedAddresses });
      expect($('wallet-pill-address').textContent).toBe('0x3Ab7…a5fd · loading');
      // The SDK says `discard` and the login brings the key's own addresses.
      fake.unconfirmedAddresses = null;
      fake.emit('unconfirmedAddressesEnd', { attempt: 'b'.repeat(32), outcome: 'discard' });
      expect($('wallet-pill-address').textContent).toBe('');
      expect($('wallet-pill').classList.contains('early')).toBe(false);
      fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
      await settle();
      expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
      expect(document.body.textContent).not.toContain('0x3Ab7');
    });

    it('confirmed addresses win even while the early ones are still held', async () => {
      await signingIn('passkey');
      fake.unconfirmedAddresses = allEarly(OTHER_EVM);
      fake.emit('unconfirmedAddresses', { attempt: 'c'.repeat(32), addresses: fake.unconfirmedAddresses });
      fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
      await settle();
      expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
    });

    it('early addresses with no EVM one: the pill keeps "Signed in" (it shows the EVM chain only); the menu lists the rest', async () => {
      await signingIn('email');
      fake.unconfirmedAddresses = { stellar: earlyOf('stellar', ADDRESSES.stellar) } as unknown as UnconfirmedAddresses;
      fake.emit('unconfirmedAddresses', { attempt: 'd'.repeat(32), addresses: fake.unconfirmedAddresses });
      expect($('wallet-pill-address').textContent).toBe('');
      expect($('unconfirmed').textContent).toContain('Stellar');
    });

    it('a sign-in that fails after early addresses: the pill goes with the signed-in look', async () => {
      await signingIn('google');
      fake.unconfirmedAddresses = allEarly();
      fake.emit('unconfirmedAddresses', { attempt: 'e'.repeat(32), addresses: fake.unconfirmedAddresses });
      fake.unconfirmedAddresses = null;
      fake.emit('unconfirmedAddressesEnd', { attempt: 'e'.repeat(32), outcome: 'discard' });
      fake.finishLogin!(hanaError('wallet_check_failed'));
      await settle();
      expect(visible('wallet-pill')).toBe(false);
      expect($('wallet-pill-address').textContent).toBe('');
    });
  });

  it('a signing button clicked while the wallet loads: Journear’s window opens in the click, the button says "Almost ready…", nothing is asked to be signed; with the wallet the request goes on and the button is itself again', async () => {
    await loading();
    const words = $('sign-personal').textContent;
    click('sign-personal');
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    expect(fake.walletReady).toHaveBeenCalledTimes(1);
    expect($('sign-personal').textContent).toBe('Almost ready…');
    expect($('sign-personal').getAttribute('aria-busy')).toBe('true');
    expect(fake.ethereum.request).not.toHaveBeenCalled();
    // One request at a time, as when signed in: a second click starts nothing.
    click('sign-stellar');
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    expect($('sign-stellar').textContent).toBe('Sign a message (Stellar)');
    // Nowhere else: the page still says nothing about loading.
    expect(mainWords().match(/Almost ready…/gu)).toHaveLength(1);
    fake.finishLogin!(LOGIN);
    await settle();
    expect(fake.ethereum.request).toHaveBeenCalledTimes(1);
    expect(fake.ethereum.request).toHaveBeenCalledWith({ method: 'personal_sign', params: [utf8Hex(TEST_MESSAGE), ADDRESSES.evm] });
    expect($('sign-personal').textContent).toBe(words);
    expect($('sign-personal').hasAttribute('aria-busy')).toBe(false);
    expect($('results').querySelector('li')!.textContent).toContain('EVM personal_sign: signed');
    // The window the click opened was used, not closed.
    expect(fake.prepareApproval.mock.results[0]!.value.cancel).not.toHaveBeenCalled();
    expect(($('sign-personal') as HTMLButtonElement).disabled).toBe(false);
  });

  it('signed in, a signing button works as before: synchronously in the click, no window prepared, no waiting words', async () => {
    boot();
    await loginFlow();
    click('sign-stellar');
    expect(fake.stellar.signMessage).toHaveBeenCalledTimes(1);
    expect(fake.prepareApproval).not.toHaveBeenCalled();
    expect(fake.walletReady).not.toHaveBeenCalled();
    expect($('sign-stellar').textContent).toBe('Sign a message (Stellar)');
    await settle();
  });

  it('the guestbook write clicked while the wallet loads: the window opens in the click, "Almost ready…" on the button, then the write goes on in that same window', async () => {
    await loading();
    type('gm before the wallet');
    click('near-write-button');
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    expect($('near-write-button').textContent).toBe('Almost ready…');
    expect(fake.near.signDelegateAction).not.toHaveBeenCalled();
    expect(fake.near.activate).not.toHaveBeenCalled();
    fake.finishLogin!(LOGIN);
    await settle();
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    // The one window the click opened: no second one for the card's own reads.
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    expect($('near-write-button').textContent).toBe('Write to the guestbook (no NEAR needed)');
    expect($('near-done').hidden).toBe(false);
    expect($('near-error').hidden).toBe(true);
  });

  it('a first-time account (not yet on NEAR) writing while the wallet loads: still the one window from the click, used for the activation and the write', async () => {
    boot();
    rpc.key = null;
    fake.readyWith(null);
    await settle();
    click('login');
    fake.startLoading();
    await settle();
    type('first gm');
    click('near-write-button');
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    fake.near.activate.mockImplementationOnce(async () => {
      rpc.key = { nonce: 1 };
      return { created: true };
    });
    fake.finishLogin!(LOGIN);
    await settle();
    await settle();
    expect(fake.near.activate).toHaveBeenCalledTimes(1);
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    expect(fake.prepareApproval).toHaveBeenCalledTimes(1);
    expect(fake.prepareApproval.mock.results[0]!.value.cancel).not.toHaveBeenCalled();
    expect($('near-done').hidden).toBe(false);
  });

  it('a NEAR message signed while the wallet loads waits the same way', async () => {
    await loading();
    click('sign-near-message');
    expect($('sign-near-message').textContent).toBe('Almost ready…');
    expect(fake.near.signMessage).not.toHaveBeenCalled();
    fake.finishLogin!(LOGIN);
    await settle();
    expect(fake.near.signMessage).toHaveBeenCalledTimes(1);
    expect($('near-results').textContent).toContain('NEAR message (NEP-413): signed');
    expect($('sign-near-message').textContent).toBe('Sign a message (NEP-413)');
  });

  it('the sign-in fails while the page looked signed in: the signed-out look again, with the card’s own words, once; a waiting action ends quietly and its window is closed', async () => {
    await loading();
    click('sign-personal');
    const held = fake.prepareApproval.mock.results[0]!.value;
    fake.finishLogin!(hanaError('api_unavailable'));
    await settle();
    expect($('error').hidden).toBe(false);
    expect($('error-text').textContent).toBe('Sign-in didn’t finish.');
    expect($('error-text').textContent).toBe(SIGNIN_FAILED);
    expect($('status').textContent).toBe('Signed out.');
    expect($('status').dataset.state).toBe('logged_out');
    for (const id of ['login', 'login-email']) {
      expect(visible(id)).toBe(true);
      expect(($(id) as HTMLButtonElement).disabled).toBe(false);
    }
    for (const id of ['wallet-pill', 'wallet-menu', 'logout', 'signing', 'near', 'wallet']) expect(visible(id)).toBe(false);
    // The waiting action: its window closed, its button itself again, nothing signed, no "not signed" entry, no second message.
    expect(held.cancel).toHaveBeenCalledTimes(1);
    expect($('sign-personal').textContent).toBe('Sign a message (EVM personal_sign)');
    expect(fake.ethereum.request).not.toHaveBeenCalled();
    expect($('results').children).toHaveLength(0);
    expect($('near-messages').children).toHaveLength(0);
    // The real reason is kept for the report.
    click('copy-diagnostics');
    expect($('diagnostics').textContent).toContain('api_unavailable');
    // Signing in again works.
    click('login');
    expect(fake.loginOptions).toHaveLength(2);
    expect($('error').hidden).toBe(true);
  });

  it('a sign-in that fails while its window is still open keeps its own message (the page never looked signed in)', async () => {
    boot();
    fake.readyWith(null);
    await settle();
    click('login');
    fake.finishLogin!(hanaError('api_unavailable'));
    await settle();
    expect($('error-text').textContent).not.toBe(SIGNIN_FAILED);
    expect($('error-text').textContent!.length).toBeGreaterThan(0);
  });

  it('Sign out works while the wallet loads: the sign-in ends, the signed-out look, and no failure words for the page’s own act', async () => {
    await loading();
    signOutAsTheSdkDoes();
    click('logout');
    await settle();
    expect(fake.logout).toHaveBeenCalledTimes(1);
    // D1026: the sign-out itself ends the sign-in; the page cancels nothing.
    expect(fake.cancelLogin).not.toHaveBeenCalled();
    expect($('status').textContent).toBe('Signed out.');
    expect($('error-text').textContent).not.toBe(SIGNIN_FAILED);
    // D1026: not even "Sign-in cancelled.": the sign-in ended because the person signed out.
    expect(visible('error')).toBe(false);
    expect(toastTexts()).toEqual(['Signed out: On this device, in every tab of this site.']);
    expect(visible('wallet-pill')).toBe(false);
    expect(visible('login')).toBe(true);
  });

  it('the wallet arrives with nothing clicked: the same page, now with the addresses, export and the identity token; nothing flashed "loading" on the way', async () => {
    await loading();
    fake.finishLogin!(LOGIN);
    await settle();
    expect($('status').textContent).toContain('Signed in');
    for (const id of ['wallet', 'export', 'identity', 'revoke', 'signing', 'near', 'wallet-pill']) expect(visible(id)).toBe(true);
    expect($('wallet-pill-address').textContent).toBe('0x8ba1…BA72');
    expect(fake.walletReady).not.toHaveBeenCalled();
  });

  it('statusText: "Signed in." while the wallet loads, "Signing in…" while the sign-in window is open', () => {
    const base = { expiresAtMs: null, persistence: null, warning: null };
    expect(statusText({ ...base, status: 'logging_in', walletLoading: true }, 0)).toBe('Signed in.');
    expect(statusText({ ...base, status: 'logging_in', walletLoading: false }, 0)).toBe('Signing in…');
    expect(statusText({ ...base, status: 'logging_in' }, 0)).toBe('Signing in…');
    expect(statusText({ ...base, status: 'logged_out', walletLoading: true }, 0)).toBe('Signed out.');
  });
});

// D1029 (the Tech Lead, 2026-12-11): Sign out is also clickable while Journear's window asks the person (an approval,
// the export window, the email sheet). `hana.logout()` ends the session in the vault, which closes the window and
// refuses the request (4900); the page shows the signed-out look with no words for it, and nothing of it lands after.
// What the window had already approved and sends: a NEAR send waits (Sign out is disabled once the signature is back);
// the gas-free check-in (approve and send are one call) is told after the sign-out when Journear may have sent it.
describe('Sign out while Journear’s window asks (D1029)', () => {
  const ACTIONS = ['sign-personal', 'sign-stellar', 'sign-evm-tx', 'near-write-button', 'sign-near-message', 'sign-near-tx'];
  const SIGNATURE = `0x${'ab'.repeat(65)}`;
  const SIGNED_OUT_TOAST = 'Signed out: On this device, in every tab of this site.';
  /** The vault's answer to a request its ended session refused (the window closed with it). */
  const sessionEnded = () => hanaError(4900);
  const enabled = (id: string): boolean => !($(id) as HTMLButtonElement).disabled;

  /** `funded`: the NEAR account holds NEAR for a transaction's fee. */
  async function signedIn(config = CONFIG, timers?: Timers, funded = false): Promise<void> {
    boot(config, timers);
    if (funded) rpc.balance = '2000000000000000000000000';
    await loginFlow();
    await settle();
  }

  /** The page's timers, run by hand (`fire(ms)` runs those set for exactly `ms`). */
  function handTimers(): Timers & { fire(ms: number): void } {
    let set: { fn: () => void; ms: number; id: number }[] = [];
    let next = 0;
    return {
      setTimeout: (fn, ms) => {
        next += 1;
        set.push({ fn, ms, id: next });
        return next;
      },
      clearTimeout: (id) => {
        set = set.filter((x) => x.id !== id);
      },
      now: () => 0,
      fire(ms) {
        const due = set.filter((x) => x.ms === ms);
        set = set.filter((x) => x.ms !== ms);
        for (const x of due) x.fn();
      },
    };
  }

  /** Holds the NEAR RPC's answers to calls `which` picks until `open()`. */
  function holdRpc(which: (body: { method: string; params: Record<string, unknown> }) => boolean): { open: () => void } {
    const gate = deferred<void>();
    const answer = rpc.fetch.getMockImplementation()!;
    rpc.fetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (which(JSON.parse(init.body as string))) await gate.promise;
      return answer(url, init);
    });
    return { open: () => gate.resolve() };
  }
  const isListRead = (b: { params: Record<string, unknown> }) => b.params.method_name === 'get_messages';
  const isKeyRead = (b: { params: Record<string, unknown> }) => b.params.request_type === 'view_access_key';

  /** hana.logout() held until `answer()`: the device is then signed out. */
  function heldLogout(): { answer: () => void } {
    const held = { answer: (): void => {} };
    fake.logout.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (held.answer = r));
      fake.addresses = null;
      fake.status = 'logged_out';
      fake.emit('statusChanged', 'logged_out');
      fake.emit('accountsChanged', null);
    });
    return held;
  }

  function expectSignedOutQuietly(): void {
    expect($('status').textContent).toBe('Signed out.');
    for (const id of ['error', 'notice', 'near-error']) expect(visible(id)).toBe(false);
    expect($('results').children).toHaveLength(0);
    expect($('near-results').children).toHaveLength(0);
    for (const id of ['wallet-pill', 'signing', 'near', 'wallet', 'logout']) expect(visible(id)).toBe(false);
    expect(mainWords()).not.toMatch(/cancel|didn’t|did not|not signed|failed|disconnect|lost|almost ready/iu);
  }

  it('while the window shows a request, Sign out is clickable and the other actions wait their turn; a request with no window keeps it disabled', async () => {
    await signedIn();
    const signing = deferred<unknown>();
    fake.ethereum.request.mockImplementationOnce(() => signing.promise);
    click('sign-personal');
    expect(enabled('logout')).toBe(true);
    for (const id of [...ACTIONS.filter((x) => x !== 'sign-personal'), 'revoke', 'export-evm', 'identity-token', 'email-share']) expect(enabled(id)).toBe(false);
    signing.resolve(SIGNATURE);
    await settle();
    expect($('results').textContent).toContain('EVM personal_sign: signed');
    // The identity token and Sign out other devices open no window: Sign out waits for them, as before.
    const token = deferred<string | null>();
    fake.getIdentityToken.mockImplementationOnce(() => token.promise);
    click('identity-token');
    expect(enabled('logout')).toBe(false);
    click('logout');
    expect(fake.logout).not.toHaveBeenCalled();
    token.resolve(IDENTITY_TOKEN);
    await settle();
    const revoked = deferred<{ revoked: number }>();
    fake.revokeOtherDevices.mockImplementationOnce(() => revoked.promise);
    click('revoke');
    expect(enabled('logout')).toBe(false);
    revoked.resolve({ revoked: 0 });
    await settle();
    expect(enabled('logout')).toBe(true);
  });

  it('Sign out while the window shows a request: the vault ends it (4900) with no words and no “not signed” entry; the signed-out look, the usual toast, focus on Sign in', async () => {
    await signedIn();
    const signing = deferred<unknown>();
    fake.ethereum.request.mockImplementationOnce(() => signing.promise);
    click('sign-personal');
    const out = heldLogout();
    click('logout');
    expect(fake.logout).toHaveBeenCalledTimes(1);
    // While the sign-out runs nothing else starts, Sign out included.
    for (const id of ['logout', ...ACTIONS]) expect(enabled(id)).toBe(false);
    click('logout');
    expect(fake.logout).toHaveBeenCalledTimes(1);
    // The vault's session ends first: its window closes and the request is refused.
    signing.reject(sessionEnded());
    await settle();
    expect(visible('error')).toBe(false);
    out.answer();
    await settle();
    expectSignedOutQuietly();
    expect(toastTexts()).toEqual([SIGNED_OUT_TOAST]);
    expect(document.activeElement).toBe($('login'));
    for (const id of ['login', 'login-email']) expect(enabled(id)).toBe(true);
    // Signing in again works, and so do the actions.
    click('login');
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
    await settle();
    for (const id of ['logout', ...ACTIONS]) expect(enabled(id)).toBe(true);
    click('sign-personal');
    await settle();
    expect($('results').textContent).toContain('EVM personal_sign: signed');
  });

  it('a signature that comes back after Sign out was pressed (approved at that moment), or after the sign-out ended, lands nowhere', async () => {
    await signedIn();
    for (const lateAfterSignOut of [false, true]) {
      const signing = deferred<{ signedMessage: string; signerAddress: string }>();
      fake.stellar.signMessage.mockImplementationOnce(() => signing.promise);
      click('sign-stellar');
      const out = heldLogout();
      click('logout');
      if (lateAfterSignOut) {
        out.answer();
        await settle();
      }
      signing.resolve({ signedMessage: 'c2lnbmVk', signerAddress: ADDRESSES.stellar });
      await settle();
      out.answer();
      await settle();
      expectSignedOutQuietly();
      expect(toastTexts()).toEqual([SIGNED_OUT_TOAST]);
      // Its button is not back on a signed-out page.
      expect(visible('sign-stellar')).toBe(false);
      for (const id of ['login', 'login-email']) expect(enabled(id)).toBe(true);
      click('login');
      fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
      await settle();
      $('toasts').replaceChildren();
    }
  });

  it('a sign-out that fails while the window shows a request says so; the request’s signature arriving after it lands nowhere; the page is usable again', async () => {
    await signedIn();
    const signing = deferred<unknown>();
    fake.ethereum.request.mockImplementationOnce(() => signing.promise);
    click('sign-personal');
    fake.logout.mockImplementationOnce(async () => {
      throw hanaError('storage_unavailable', { reason: 'logout_incomplete' });
    });
    click('logout');
    await settle();
    expect(visible('error')).toBe(true);
    const said = $('error-text').textContent;
    signing.resolve(SIGNATURE);
    await settle();
    expect($('results').children).toHaveLength(0);
    expect($('error-text').textContent).toBe(said);
    for (const id of ['logout', ...ACTIONS]) expect(enabled(id)).toBe(true);
    click('sign-personal');
    await settle();
    expect($('results').textContent).toContain('EVM personal_sign: signed');
  });

  it('the export window and the email sheet: Sign out is clickable while they are up; after it, no toast of theirs and no identity token asked for', async () => {
    await signedIn();
    const exporting = deferred<null>();
    fake.exportKey.mockImplementationOnce(() => exporting.promise);
    click('export-evm');
    expect(enabled('logout')).toBe(true);
    click('logout');
    await settle();
    exporting.resolve(null);
    await settle();
    expectSignedOutQuietly();
    expect(toastTexts()).toEqual([SIGNED_OUT_TOAST]);

    $('toasts').replaceChildren();
    click('login');
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
    await settle();
    const sheet = deferred<'granted' | 'declined' | 'dismissed'>();
    Object.assign(fake, { requestEmailSharing: vi.fn(() => sheet.promise) });
    click('email-share');
    expect(enabled('logout')).toBe(true);
    const tokens = fake.getIdentityToken.mock.calls.length;
    click('logout');
    await settle();
    // The vault cancels the sheet with the session: it answers "dismissed".
    sheet.resolve('dismissed');
    await settle();
    expectSignedOutQuietly();
    expect(toastTexts()).toEqual([SIGNED_OUT_TOAST]);
    expect(fake.getIdentityToken.mock.calls.length).toBe(tokens);
  });

  it('guestbook write: Sign out is clickable while the window asks, and a signature back after it is never relayed; once relaying, Sign out waits for the relay', async () => {
    await signedIn();
    type('gm then sign out');
    const sign = deferred<{ signature: string; signedDelegateAction: string }>();
    fake.near.signDelegateAction.mockImplementationOnce(() => sign.promise);
    click('near-write-button');
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(1);
    expect(enabled('logout')).toBe(true);
    click('logout');
    await settle();
    sign.resolve({ signature: 'c2ln', signedDelegateAction: 'U0RB' });
    await settle();
    expect(fake.near.relay).not.toHaveBeenCalled();
    expectSignedOutQuietly();
    for (const id of ['near-stage', 'near-done', 'near-pending']) expect(visible(id)).toBe(false);

    // Signed in again: approved before any sign-out, the relay runs, and Sign out waits for it (the window answered).
    click('login');
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
    await settle();
    type('gm and stay');
    const relay = deferred<{ transactionHash: string; status: string }>();
    fake.near.relay.mockImplementationOnce(() => relay.promise);
    click('near-write-button');
    await settle();
    expect(fake.near.relay).toHaveBeenCalledTimes(1);
    expect($('near-stage').textContent).toBe('Sending it. Journear pays the network fee…');
    expect(enabled('logout')).toBe(false);
    click('logout');
    expect(fake.logout).toHaveBeenCalledTimes(1);
    relay.resolve({ transactionHash: TX_HASH, status: 'executed' });
    await settle();
    expect(visible('near-done')).toBe(true);
    expect(enabled('logout')).toBe(true);
  });

  it('a guestbook write’s second approval (the relayer was ahead): Sign out is clickable again while the window asks once more', async () => {
    await signedIn();
    rpc.key = { nonce: 5_000_000 };
    type('gm twice');
    fake.near.relay.mockImplementationOnce(async () => {
      throw hanaError(4100, { reason: 'delegate_nonce_used', accessKeyNonce: '7000000' });
    });
    const second = deferred<{ signature: string; signedDelegateAction: string }>();
    fake.near.signDelegateAction.mockImplementationOnce(async () => ({ signature: 'c2ln', signedDelegateAction: 'U0RB' })).mockImplementationOnce(() => second.promise);
    click('near-write-button');
    await settle();
    expect(fake.near.signDelegateAction).toHaveBeenCalledTimes(2);
    expect(enabled('logout')).toBe(true);
    click('logout');
    await settle();
    second.resolve({ signature: 'c2ln', signedDelegateAction: 'U0RC' });
    await settle();
    expect(fake.near.relay).toHaveBeenCalledTimes(1);
    expectSignedOutQuietly();
  });

  it('a NEAR transaction signed after Sign out was pressed is never sent, and no entry is shown', async () => {
    await signedIn(CONFIG, undefined, true);
    const sign = deferred<{ signature: string; signedTransaction: string; hash: string }>();
    fake.near.signTransaction.mockImplementationOnce(() => sign.promise);
    click('sign-near-tx');
    expect(enabled('logout')).toBe(true);
    click('logout');
    await settle();
    sign.resolve({ signature: 'c2ln', signedTransaction: 'U0lHTkVE', hash: TX_HASH });
    await settle();
    expect(rpc.sent).toEqual([]);
    expectSignedOutQuietly();
  });

  it('once the relay or the send has returned, Sign out is clickable again while the list is read', async () => {
    await signedIn(CONFIG, undefined, true);
    for (const id of ['near-write-button', 'sign-near-tx']) {
      type(`gm ${id}`);
      const list = holdRpc(isListRead);
      click(id);
      await settle();
      expect(fake.near.relay.mock.calls.length + rpc.sent.length).toBeGreaterThan(0);
      expect(enabled('logout')).toBe(true);
      list.open();
      await settle();
    }
    expect(visible('near-done')).toBe(true);
    expect($('near-results').textContent).toContain('signed and sent');
  });

  it(`Sign out waits for a send at most SEND_WAIT_MS (${SEND_WAIT_MS / 1000} s); a relay that then went through is said after “Signed out”, one that may have is said in the page’s box`, async () => {
    const timers = handTimers();
    await signedIn(CONFIG, timers);
    type('gm slow relay');
    const relay = deferred<{ transactionHash: string; status: string }>();
    fake.near.relay.mockImplementationOnce(() => relay.promise);
    click('near-write-button');
    await settle();
    expect(fake.near.relay).toHaveBeenCalledTimes(1);
    expect(enabled('logout')).toBe(false);
    timers.fire(SEND_WAIT_MS);
    expect(enabled('logout')).toBe(true);
    for (const id of ACTIONS) expect(enabled(id)).toBe(false);
    click('logout');
    await settle();
    relay.resolve({ transactionHash: TX_HASH, status: 'executed' });
    await settle();
    expect(toastTexts()).toEqual([SIGNED_OUT_TOAST, 'Written to the guestbook on NEAR’s test network. Journear paid the network fee, so it cost you nothing.']);
    expect(visible('error')).toBe(false);

    // Signed in again; this time the relay times out with its transaction sent after the sign-out.
    click('login');
    fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
    await settle();
    type('gm slower relay');
    const slower = deferred<{ transactionHash: string; status: string }>();
    fake.near.relay.mockImplementationOnce(() => slower.promise);
    click('near-write-button');
    await settle();
    timers.fire(SEND_WAIT_MS);
    click('logout');
    await settle();
    // The relayer's 504: sent, not confirmed yet.
    slower.reject(hanaError('api_unavailable', { status: 504, reason: 'timeout', transactionHash: TX_HASH }));
    await settle();
    expect(visible('error')).toBe(true);
    expect($('error-text').textContent).toBe('NEAR’s test network hasn’t confirmed your message yet: it may still arrive. Click Refresh on the guestbook list in a moment to see, before you try again.');
    expect($('status').textContent).toBe('Signed out.');
  });

  it('a request’s timer never reaches the next one: a send that ended before SEND_WAIT_MS leaves no timer behind', async () => {
    const timers = handTimers();
    await signedIn(CONFIG, timers);
    click('sign-personal');
    await settle();
    // The next request's window: Sign out clickable; a stray timer of the last one changes nothing.
    const token = deferred<string | null>();
    fake.getIdentityToken.mockImplementationOnce(() => token.promise);
    click('identity-token');
    timers.fire(SEND_WAIT_MS);
    expect(enabled('logout')).toBe(false);
    token.resolve(IDENTITY_TOKEN);
    await settle();
  });

  it('signed out while the account is read before the approval: the vault is asked nothing and the window opened for it closes', async () => {
    await signedIn(CONFIG, undefined, true);
    for (const [id, sign] of [
      ['near-write-button', fake.near.signDelegateAction],
      ['sign-near-tx', fake.near.signTransaction],
    ] as const) {
      type(`gm ${id}`);
      await settle();
      // An old read: the click opens the window first, then reads the key again.
      wall += 61_000;
      const reads = holdRpc(isKeyRead);
      click(id);
      await settle();
      const ticket = fake.prepareApproval.mock.results.at(-1)!.value;
      expect(enabled('logout')).toBe(true);
      click('logout');
      await settle();
      reads.open();
      await settle();
      expect(sign).not.toHaveBeenCalled();
      expect(ticket.cancel).toHaveBeenCalled();
      expectSignedOutQuietly();
      click('login');
      fake.finishLogin!({ addresses: ADDRESSES, expiresAtMs: Date.UTC(2026, 9, 29, 23), persistence: 'session', timings: TIMINGS });
      await settle();
    }
  });

  it('the email sheet answered, then signed out while the identity token is fetched (after SEND_WAIT_MS): no token is shown', async () => {
    const timers = handTimers();
    await signedIn(CONFIG, timers);
    Object.assign(fake, { requestEmailSharing: vi.fn(async () => 'granted' as const) });
    const token = deferred<string | null>();
    fake.getIdentityToken.mockImplementationOnce(() => token.promise);
    click('email-share');
    await settle();
    expect(enabled('logout')).toBe(false);
    timers.fire(SEND_WAIT_MS);
    expect(enabled('logout')).toBe(true);
    // Signed out, but the sign-out fails: the page stays signed in and the identity part stays on show.
    fake.logout.mockImplementationOnce(async () => {
      throw hanaError('storage_unavailable', { reason: 'logout_incomplete' });
    });
    click('logout');
    await settle();
    token.resolve(IDENTITY_TOKEN);
    await settle();
    expect(visible('identity')).toBe(true);
    expect(visible('identity-result')).toBe(false);
    expect($('identity-claims').textContent).toBe('');
  });

  it('a request ended by Sign out is kept in diagnostics, with no words on the page', async () => {
    await signedIn();
    const signing = deferred<unknown>();
    fake.ethereum.request.mockImplementationOnce(() => signing.promise);
    click('sign-personal');
    click('logout');
    signing.reject(sessionEnded());
    await settle();
    expectSignedOutQuietly();
    click('copy-diagnostics');
    await flush();
    const d = JSON.parse(copied.at(-1)!) as { errors: { action: string; code: unknown }[] };
    expect(d.errors.map((e) => [e.action, e.code])).toEqual([['sign', 4900]]);
  });

  it('mayHaveGoneThrough: a sent transaction, the vault’s unknown_outcome and the API’s outcome_unknown; nothing else', () => {
    const hash = `0x${'ef'.repeat(32)}`;
    expect(mayHaveGoneThrough(hanaError('api_unavailable', { transactionHash: hash }))).toBe(true);
    expect(mayHaveGoneThrough(hanaError('api_unavailable', { reason: 'unknown_outcome' }))).toBe(true);
    expect(mayHaveGoneThrough(hanaError('api_unavailable', { reason: 'outcome_unknown' }))).toBe(true);
    expect(mayHaveGoneThrough(hanaError('outcome_unknown'))).toBe(true);
    for (const e of [sessionEnded(), hanaError(4001), hanaError(4100, { reason: 'budget_exhausted' }), hanaError('api_unavailable', { transactionHash: 'nope' }), new Error('x')]) expect(mayHaveGoneThrough(e)).toBe(false);
  });

  describe('the gas-free check-in: approve and send are one call', () => {
    const SPONSORED = { ...CONFIG, environment: 'local-e2e', evm: { id: 31337, name: 'Local test chain', rpcUrl: 'http://127.0.0.1:4460', explorer: null }, evmSponsor: { chainIds: [31337] } };
    const DONE = 'Done. You checked in. Journear paid the network fee, so it cost you nothing.';

    async function checkingIn(): Promise<ReturnType<typeof deferred<{ transactionHash: `0x${string}`; status: 'executed' }>>> {
      await signedIn(SPONSORED);
      const send = deferred<{ transactionHash: `0x${string}`; status: 'executed' }>();
      fake.fakeEvm.sendSponsored.mockImplementationOnce(() => send.promise);
      click('gas-free-check-in');
      expect(enabled('logout')).toBe(true);
      click('logout');
      await settle();
      expect($('gas-free')!.hidden).toBe(true);
      return send;
    }

    it('refused by the vault after the sign-out (never approved): no words, as any request', async () => {
      const send = await checkingIn();
      send.reject(sessionEnded());
      await settle();
      expectSignedOutQuietly();
      expect(toastTexts()).toEqual([SIGNED_OUT_TOAST]);
    });

    it('approved, then signed out while Journear sent it: it went through, and the page says so in the card’s own words after “Signed out”', async () => {
      const send = await checkingIn();
      send.resolve({ transactionHash: `0x${'cd'.repeat(32)}`, status: 'executed' });
      await settle();
      expect(toastTexts()).toEqual([SIGNED_OUT_TOAST, DONE]);
      expect(visible('error')).toBe(false);
      expect($('status').textContent).toBe('Signed out.');
    });

    it('approved, then signed out, and the API says the relayer may have broadcast it (`outcome_unknown`, no hash): the SDK’s sentence, in the page’s box', async () => {
      const send = await checkingIn();
      send.reject(hanaError('api_unavailable', { reason: 'outcome_unknown' }));
      await settle();
      expect(visible('error')).toBe(true);
      expect($('error-text').textContent).toBe('Journear couldn’t tell whether your action went through. Check before you try again.');
      expect($('status').textContent).toBe('Signed out.');
    });

    it('a check-in that goes through while the sign-out still runs is said after “Signed out”, never before', async () => {
      await signedIn(SPONSORED);
      const send = deferred<{ transactionHash: `0x${string}`; status: 'executed' }>();
      fake.fakeEvm.sendSponsored.mockImplementationOnce(() => send.promise);
      click('gas-free-check-in');
      const out = heldLogout();
      click('logout');
      send.resolve({ transactionHash: `0x${'cd'.repeat(32)}`, status: 'executed' });
      await settle();
      expect(toastTexts()).toEqual([]);
      out.answer();
      await settle();
      expect(toastTexts()).toEqual([SIGNED_OUT_TOAST, DONE]);
    });

    it('approved, then signed out, and Journear can’t tell whether it went through: the SDK’s sentence, in the page’s box (never hidden)', async () => {
      const send = await checkingIn();
      send.reject(hanaError('api_unavailable', { reason: 'timeout', transactionHash: `0x${'ef'.repeat(32)}` }));
      await settle();
      expect(visible('error')).toBe(true);
      expect($('error-text').textContent).toBe('Your action was sent but isn’t confirmed yet. Check again in a minute before you try again.');
      expect($('status').textContent).toBe('Signed out.');
    });
  });
});
