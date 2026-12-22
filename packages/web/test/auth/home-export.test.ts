// @vitest-environment happy-dom
// Hana Home's "Move this wallet to another wallet app" (home-export.ts, on /home): the address Home opens is the
// vault's (the frozen derivation vectors, for an identity's own path and for a linked member's root); the secret is
// erased at 5 minutes and on leaving; a path only one NEAR provider gives is refused; each refusal reads as its own
// sentence; the guard and the 60 s auto-hide; and nothing is opened, relayed or derived from the page's address alone.
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import {
  ApiError,
  type RelayPayload,
  type RelayReadResponse,
  addressOfExport,
  chainAddress,
  chainPrivateKey,
  ckdAppId,
  deriveAddresses,
  HOME_EMAIL_AUDIENCE,
  base64UrlEncode,
  decodeHomeIdentity,
  encryptRelayPayload,
  homeNonce,
  extractPrk,
  homeMessage,
  identityKeyHex,
  newAppKey,
  parseWindowMessage,
  sessionNonce,
  deriveWalletAddresses,
  sha256,
  utf8,
} from '@hana-id/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mpcNetwork, readJson, simulateMpc } from '../../../core/test/helpers.ts';
import { maskedAddress } from '../../src/auth/dom.ts';
import { homeApi } from '../../src/auth/home-api.ts';
import type { HomeEmailApi, HomeIdentityCommitment, HomeSessionCommitment } from '../../src/auth/home-email.ts';
import { HOME_EXPORT_COPY_HINT, HOME_EXPORT_MISMATCH_TEXT, HOME_EXPORT_NEAR_NOTES_TITLE, HOME_SHOW_TEXT, HOME_EXPORT_ABOUT, HOME_EXPORT_END_TEXT, HOME_EXPORT_OFF_TEXT, HOME_EXPORT_OPEN, HOME_EXPORT_SESSION_TTL_MS, HOME_EXPORT_TITLE, HOME_PRK_LIFETIME_MS, homeExportNearNotes, homeExportRoute } from '../../src/auth/home-export.ts';
import { HOME_TEXT, type HomePage, coverageText, startHomePage } from '../../src/auth/home-page.ts';
import { EXPORT_CLIPBOARD_CLEAR_MS, EXPORT_CONFIRMATION, EXPORT_SHOW_MS, EXPORT_WARNING } from '../../src/auth/key-reveal.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import { CLIENT_ID, ENV, FakeWindow, type RemoteWindow, type TokenSigner, flush, pageText, remoteWindow, resetDom, tokenSigner } from './helpers.ts';

/**
 * The chain keys home-export.ts hands to `exportString` (each Show or Copy), kept by reference so a test can check the
 * very buffer was zeroed after the call (a value check can't tell: the HKDF step zeroes a block holding the same bytes).
 */
const keyBuffers = vi.hoisted(() => [] as Uint8Array[]);
vi.mock('../../src/auth/key-reveal.ts', async (load) => {
  const real = await load<typeof import('../../src/auth/key-reveal.ts')>();
  return {
    ...real,
    exportString: (chain: Parameters<typeof real.exportString>[0], key: Uint8Array) => {
      keyBuffers.push(key);
      return real.exportString(chain, key);
    },
  };
});

/** The frozen derivation vectors: the same paths, secrets, addresses and export strings the vault is held to. */
interface Vector {
  path: string;
  sHex: string;
  prkHex: string;
  accounts: { account: number; stellar: { address: string; export: string; seedHex: string }; evm: { address: string; export: string } }[];
}
const V = readJson<{ mpc: { signer: string; mskPreimage: string; networkKey: string }; vectors: Partial<Vector>[] }>('vectors/derivation-v1.json');
const vector = (path: string): Vector => {
  const v = V.vectors.find((x) => x.path === path);
  if (!v) throw new Error(`No vector for ${path}`);
  return v as Vector;
};
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
/** The frozen NEAR vectors (derivation-v1-near.json, D720), found by the path vector's PRK: its account 0. */
const NV = readJson<{ vectors: { prkHex: string; accounts: { account: number; near: { seedHex: string; accountId: string; exportBase58: string } }[] }[] }>('vectors/derivation-v1-near.json');
const nearVector = (path: string): { seedHex: string; accountId: string; export: string } => {
  const v = NV.vectors.find((x) => x.prkHex === vector(path).prkHex)?.accounts.find((a) => a.account === 0)?.near;
  if (!v) throw new Error(`No NEAR vector for ${path}`);
  return { seedHex: v.seedHex, accountId: v.accountId, export: `ed25519:${v.exportBase58}` };
};
/** The vectors' MPC network: its master key comes from their own preimage, so its answers are the vectors' secrets. */
const NET = mpcNetwork(BigInt(`0x${hex(sha256(utf8(V.mpc.mskPreimage)))}`) % bls.fields.Fr.ORDER);

const SCOPE = 's1';
const SUB = '110248495921238986420';
const OWN = `${SCOPE}#google#${SUB}#0`;
/** Another identity of the vectors: the account root a linked member's sign-in opens. */
const ROOT_SUB = '987654321';
const ROOT = `${SCOPE}#google#${ROOT_SUB}#0`;
const OWN_CLIENT = 'own-client.apps.googleusercontent.com';
const HOME_ENV = { ...ENV, signer: V.mpc.signer, ckdNetworkKey: V.mpc.networkKey, filesOrigin: 'https://files.hana.test' };
const T0 = 1_800_000_000_000;

const json = (status: number, body: unknown, requestId = 'req_1'): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-request-id': requestId } });
const refusal = (status: number, code: string): Response => json(status, { error: 'internal words', code, requestId: 'req_9' }, 'req_9');
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
/**
 * Waits for `cond` by real time, not by a count of ticks: keys, nonces and the decrypt are real WebCrypto work, which on
 * a busy machine (verify runs four packages at once) can take more than a few hundred ticks. `Date` isn't faked here.
 */
const UNTIL_MS = 10_000;
/** The section collapsed: its heading, its sentence and the one button that opens it, nothing else. */
function expectCollapsed(): void {
  const root = document.getElementById('home-export')!;
  expect(root.querySelector('#home-export-title')?.textContent).toBe(HOME_EXPORT_TITLE);
  expect(root.querySelector('#home-export-about')?.textContent).toBe(HOME_EXPORT_ABOUT);
  expect([...root.querySelectorAll('button')].map((b) => [b.id, b.textContent])).toEqual([['home-export-open', HOME_EXPORT_OPEN]]);
  expect(root.textContent).toBe(`${HOME_EXPORT_TITLE}${HOME_EXPORT_ABOUT}${HOME_EXPORT_OPEN}`);
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + UNTIL_MS;
  while (Date.now() < deadline) {
    if (cond()) return;
    await tick();
  }
  if (cond()) return;
  throw new Error(`Timed out waiting for ${what}: ${pageText()}`);
}

type View = Record<string, unknown> | undefined;
type IdentityFn = (provider: string, sub: string) => View;
const member: IdentityFn = (p, s) => (p === 'google' && s === SUB ? { key: identityKeyHex(SCOPE, p, s), status: 'member', opened: false, root: { provider: 'google', sub: ROOT_SUB }, effective_at_ms: 1, account_epoch: 1 } : undefined);

interface Opts {
  search?: string;
  /** What `GET /v1/home/apps` lists. */
  scopes?: Record<string, unknown>[];
  /** The path the chain derives for the request (the contract's own resolution): the identity's, or its root's. */
  chainPath?: string;
  identity?: IdentityFn;
  /** The second provider's `get_identity`; null: the env has no second provider. */
  second?: IdentityFn | null;
  /** `scope_for_client`, `get_scope` and `get_config` answers. */
  registry?: { scopeForClient?: unknown; scope?: unknown; config?: unknown; fail?: boolean };
  login?: (body: Record<string, unknown>) => Response | Promise<Response>;
  /** `get_session` and the transaction's outcome, as the page reads them from NEAR after an answer it never got. */
  session?: () => unknown;
  tx?: (hash: string) => unknown;
  clipboard?: null;
  /** H10: Hana Home's exit Google client in `/v1/home/config`; `shared: false` names no shared client. */
  exit?: string;
  shared?: false;
  /** H10: email sign-in open, with this fake issuer's answers (`EmailIssuer`). */
  email?: EmailIssuer;
  /** D967: the API's answer to an address mismatch report (200 by default). */
  report?: () => Response | Promise<Response>;
  /** D982: the API's answer to a fingerprint withdrawal (200 by default). */
  withdraw?: () => Response | Promise<Response>;
  /** D1099: the build's Solana switch on. */
  solana?: boolean;
  /** The build's Sui switch on. */
  sui?: boolean;
}

/** A fake issuer Home route (home-email.ts's API): it records the starts and answers tokens of its `sub` for their nonces. */
interface EmailIssuer extends HomeEmailApi {
  starts: { email: string; kind: 'identity' | 'derive'; commitment: HomeIdentityCommitment | HomeSessionCommitment; identity?: string }[];
  /** The tokens `verify` answered, in order. */
  tokens: string[];
  /** The `sub` the next token carries. */
  sub: string;
  /** The audience the next derive token carries (the scope's email client by default). */
  deriveAud?: string;
  /** Answers `verify` with this instead of a token. */
  refuse?: Error;
}

const ESUB = `e1.${'A'.repeat(43)}`;
const EMAIL_ISS = 'https://issuer.hana.test/v1/email';
/** An email token in the issuer's JWS JSON form; the page reads its claims only (the API checks the signature). */
const emailJws = (claims: Record<string, unknown>): string => JSON.stringify({ payload: base64UrlEncode(utf8(JSON.stringify(claims))), signatures: [{ protected: 'e30', signature: 'c2ln' }] });

function emailIssuer(sub = ESUB): EmailIssuer {
  const issuer: EmailIssuer = {
    starts: [],
    tokens: [],
    sub,
    async start(email: string, kind: 'identity' | 'derive', commitment: HomeIdentityCommitment | HomeSessionCommitment, identity?: string) {
      issuer.starts.push({ email, kind, commitment, ...(identity !== undefined ? { identity } : {}) });
      return { challengeId: 'C'.repeat(43), expiresAtMs: now + 600_000, resendAfterMs: now + 30_000 };
    },
    async startRetire() {
      throw new Error('opening a wallet never asks for a removal code');
    },
    async resend() {
      return { challengeId: 'C'.repeat(43), expiresAtMs: now + 600_000, resendAfterMs: now + 30_000 };
    },
    async verify() {
      if (issuer.refuse) throw issuer.refuse;
      const last = issuer.starts.at(-1)!;
      const exp = Math.floor(now / 1000) + 600;
      if (last.kind === 'identity') {
        const c = last.commitment as HomeIdentityCommitment;
        const t = emailJws({ iss: EMAIL_ISS, aud: HOME_EMAIL_AUDIENCE, sub: issuer.sub, iat: exp - 600, exp, nonce: homeNonce({ signer: HOME_ENV.signer, homePublicKey: c.homePublicKey, expiresAtMs: c.expiresAtMs, salt: c.salt }), jti: 'j' });
        issuer.tokens.push(t);
        return t;
      }
      const c = last.commitment as HomeSessionCommitment;
      const nonce = sessionNonce({ signer: HOME_ENV.signer, scopeId: c.scopeId, sessionPublicKey: c.sessionPublicKey, expiresAtMs: c.expiresAtMs, keyIndex: 0, maxUses: 1, salt: c.salt });
      return emailJws({ iss: EMAIL_ISS, aud: issuer.deriveAud ?? `email:${c.scopeId}`, sub: issuer.sub, iat: exp - 600, exp, nonce, jti: 'j' });
    },
  } as EmailIssuer;
  return issuer;
}

interface H {
  win: FakeWindow;
  page: HomePage;
  children: RemoteWindow[];
  /** The window the next sign-in opens (a fresh child). */
  nextChild(): RemoteWindow;
  /** D967: the address mismatch reports sent, their bodies parsed. */
  reports(): Record<string, unknown>[];
  /** D982: the fingerprint withdrawals sent, their bodies parsed. */
  withdrawals(): Record<string, unknown>[];
  fetches: { url: URL; method: string; header: string | null; body: Uint8Array | null }[];
  logins(): H['fetches'];
  nearCalls: { method: string; args: unknown; on: 'any' | 'primary' | 'second' }[];
  clipboardWrites: string[];
  setFocus(v: boolean): void;
  /** Hana Home's own sign-in, then the app's page (through the list's "View", unless the page opened it itself). */
  toApp(): Promise<void>;
  /** Expand, "Sign in again", the child's hello, and Google's answer for `sub`: false when it was refused before Google. */
  begin(sub?: string, claims?: Record<string, unknown>): Promise<boolean>;
  /** The same, waiting until the wallet is open or refused. */
  open(sub?: string, claims?: Record<string, unknown>): Promise<void>;
  /** The same, up to the wallet being open. */
  unlock(): Promise<void>;
  /** H10: Hana Home's own sign-in with an email code, then the app's page. */
  toAppByEmail(address?: string): Promise<void>;
  /** H10: expand, "Continue with a code", "Send code", the code: waiting until the wallet is open or refused. */
  openByEmail(): Promise<void>;
  /** Submits the form that holds element `id` (a real user's Enter or button press). */
  submit(id: string): void;
  /** Answers the newest child's hello and relays Google's answer, a token of `aud` for the nonce the page sent. */
  answer(claims: Record<string, unknown>, aud: string): Promise<void>;
  click(id: string): void;
  /** A user's click: the pointer moves (arming the guard), then presses and clicks. */
  press(id: string): void;
  /** A click with no pointer movement before it. */
  still(id: string): void;
  type(text: string): void;
  reveal(chain: 'stellar' | 'evm' | 'near' | 'solana' | 'sui'): { secret: HTMLElement; toggle: HTMLButtonElement; copy: HTMLButtonElement };
}

let now = T0;
let guardTime = 0;
let pointerX = 0;
let signer: TokenSigner;
let consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
/** The contents of every buffer at the moment it was overwritten with zeros (hex). */
let zeroed: Set<string>;

const mineScope = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  scopeId: SCOPE,
  mine: true,
  coverage: 'shared',
  googleClientId: CLIENT_ID,
  supportId: 'HANA-AB12-CD34',
  addresses: [
    { chain: 'stellar', address: vector(OWN).accounts[0]!.stellar.address },
    { chain: 'evm', address: vector(OWN).accounts[0]!.evm.address },
  ],
  apps: [{ appId: 'app_one', name: 'Partner App', status: 'active', environment: 'live', origins: ['https://app.example'], logoUrl: null }],
  ...over,
});

function start(o: Opts = {}): H {
  const win = new FakeWindow('/home', o.search ?? '');
  const children: RemoteWindow[] = [];
  const nextChild = () => {
    const c = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    children.push(c);
    win.openResult = c;
    return c;
  };
  nextChild();
  const fetches: H['fetches'] = [];
  const nearCalls: H['nearCalls'] = [];
  const clipboardWrites: string[] = [];
  let focus = true;
  let relayResolve: ((v: RelayReadResponse) => void) | null = null;
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body instanceof Uint8Array ? Uint8Array.from(init.body) : null;
    fetches.push({ url, method: init?.method ?? 'GET', header: new Headers(init?.headers).get('x-hana-home'), body });
    if (url.pathname === '/v1/home/config') return json(200, { serverTimeMs: now, signer: HOME_ENV.signer, sharedGoogleClientId: o.shared === false ? null : CLIENT_ID, exitGoogleClientId: o.exit ?? null, emailSignIn: o.email !== undefined });
    if (url.pathname === '/v1/home/apps') return json(200, { scopes: o.scopes ?? [mineScope()], nextCursor: null });
    if (url.pathname === '/v1/home/login') {
      const sent = JSON.parse(new TextDecoder().decode(body as Uint8Array)) as Record<string, unknown>;
      if (o.login) return o.login(sent);
      // The contract's answer: the MPC's key for the path the chain resolves, whatever the page thinks it is.
      const { response } = simulateMpc(sent.pk1 as string, ckdAppId(HOME_ENV.signer, o.chainPath ?? OWN), NET);
      return json(200, { result: response, session: { scope_id: SCOPE, expires_at_ms: sent.expiresAtMs, max_uses: 1, used: 1 }, nearTx: 'tx', requestId: 'req_1' });
    }
    if (url.pathname === '/v1/home/address-mismatch') return o.report ? o.report() : json(200, { reported: true, requestId: 'req_r' });
    if (url.pathname === '/v1/home/fingerprint-withdraw') return o.withdraw ? o.withdraw() : json(200, { reported: true, requestId: 'req_w' });
    throw new Error(`Unexpected fetch ${url.pathname}`);
  });
  const views = (identity: IdentityFn | undefined, on: 'any' | 'primary' | 'second') => async (method: string, args: unknown): Promise<unknown> => {
    nearCalls.push({ method, args, on });
    const a = args as { provider: string; sub: string; scope_id: string };
    if (o.registry?.fail && method !== 'get_identity') throw new Error('rpc down');
    if (method === 'get_identity') return identity?.(a.provider, a.sub) ?? { key: identityKeyHex(a.scope_id, a.provider, a.sub), status: 'own', opened: true, account_epoch: 0 };
    if (method === 'scope_for_client') return o.registry && 'scopeForClient' in o.registry ? o.registry.scopeForClient : SCOPE;
    if (method === 'get_scope') return o.registry && 'scope' in o.registry ? o.registry.scope : { id: SCOPE, allow_shared: true, clients: [] };
    if (method === 'get_config') return o.registry && 'config' in o.registry ? o.registry.config : { shared_clients: [['google', CLIENT_ID]] };
    return null;
  };
  const first = views(o.identity, 'any');
  const near: NearReader = {
    getSession: vi.fn(async () => (o.session?.() ?? null) as never),
    txOutcome: vi.fn(async (hash: string) => (o.tx?.(hash) ?? { status: 'pending' as const }) as never),
    view: vi.fn(async (_signer: string, method: string, args: unknown) => first(method, args)),
    independent: vi.fn(() => (o.second === null ? null : { primary: views(o.identity, 'primary'), second: views(o.second ?? o.identity, 'second') })),
  };
  const page = startHomePage({
    win,
    env: { ...(o.email ? { ...HOME_ENV, emailIssuerUrl: 'https://issuer.hana.test', emailIss: EMAIL_ISS } : HOME_ENV), ...(o.solana ? { solana: { network: 'devnet' as const, rpc: 'https://api.devnet.solana.com' } } : {}), ...(o.sui ? { sui: { network: 'testnet' as const, graphql: 'https://graphql.testnet.sui.io/graphql' } } : {}) },
    email: o.email ?? null,
    api: homeApi(ENV.apiUrl, fetchFn as unknown as typeof fetch),
    relay: {
      readRelay: () =>
        new Promise<RelayReadResponse>((resolve) => {
          relayResolve = resolve;
        }),
    },
    near,
    jwks: async (kid) => (kid === signer.jwk.kid ? signer.jwk : null),
    deviceNow: () => now,
    sleep: async () => {},
    isGesture: () => true,
    clipboard: o.clipboard === null ? null : { writeText: async (t: string) => void clipboardWrites.push(t) },
    hasFocus: () => focus,
    // The guard's clock: 2 s on per read, so its 1 s waits are always over; the arming gesture is still needed.
    guardNow: () => (guardTime += 2000),
  });
  const el = (id: string): HTMLElement => {
    const e = document.getElementById(id);
    if (!e) throw new Error(`No #${id} on the page: ${pageText()}`);
    return e;
  };
  /** Answers the child's hello and relays Google's answer for the nonce the page sent it. */
  const answer = async (claims: Record<string, unknown>, aud: string): Promise<void> => {
    const child = children.at(-1) as RemoteWindow;
    win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, child);
    const p = child.received.at(-1) as { nonce: string; relayKey: Uint8Array; relayId: string } | undefined;
    if (!p) throw new Error('Nothing was posted to the child');
    await until(() => relayResolve !== null, 'a relay read');
    const payload: RelayPayload = { idToken: await signer.sign({ iss: 'https://accounts.google.com', aud, sub: SUB, nonce: p.nonce, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600, ...claims }) };
    const value = await encryptRelayPayload(p.relayKey, p.relayId, payload);
    const resolve = relayResolve as unknown as (v: RelayReadResponse) => void;
    relayResolve = null;
    resolve({ ...value, serverTimeMs: now });
  };
  const h: H = {
    win,
    page,
    children,
    nextChild,
    reports: () => fetches.filter((f) => f.url.pathname === '/v1/home/address-mismatch').map((f) => JSON.parse(new TextDecoder().decode(f.body as Uint8Array)) as Record<string, unknown>),
    withdrawals: () => fetches.filter((f) => f.url.pathname === '/v1/home/fingerprint-withdraw').map((f) => JSON.parse(new TextDecoder().decode(f.body as Uint8Array)) as Record<string, unknown>),
    fetches,
    logins: () => fetches.filter((f) => f.url.pathname === '/v1/home/login'),
    nearCalls,
    clipboardWrites,
    setFocus(v) {
      focus = v;
    },
    click: (id) => el(id).click(),
    press(id) {
      pointerX += 7;
      win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1, clientX: pointerX, clientY: 10 });
      win.dispatch('pointerdown', { pointerType: 'mouse', clientX: pointerX, clientY: 10 });
      el(id).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    },
    still: (id) => void el(id).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })),
    type(text) {
      const input = el('home-export-confirm') as HTMLInputElement;
      input.value = text;
      input.dispatchEvent(new Event('input'));
    },
    async toApp() {
      await page.idle();
      h.click('home-sign-in');
      await until(() => page.awaitingChild, 'the Home sign-in to be prepared');
      await answer({}, CLIENT_ID);
      await page.idle();
      if (page.openScope === null) (document.querySelector('.home-row[data-scope]') as HTMLElement).click();
      expect(page.openScope).toBe(SCOPE);
      // D895: the move flow is on the wallet's "Move wallet" tab.
      document.getElementById('home-tab-move')?.click();
    },
    async begin(sub = SUB, claims = {}) {
      // Not there when the person came by the Addresses tab's "Show my addresses" (D967): the section is already open.
      if (document.getElementById('home-export-open')) h.click('home-export-open');
      nextChild();
      h.click('home-export-start');
      await until(() => page.moving.awaitingChild || page.moving.state === 'refused', 'the per-app sign-in to be prepared');
      if (page.moving.state === 'refused') return false;
      await answer({ sub, ...claims }, (o.scopes?.[0]?.googleClientId as string | undefined) ?? CLIENT_ID);
      return true;
    },
    async open(sub = SUB, claims = {}) {
      if (!(await h.begin(sub, claims))) return;
      await until(() => page.moving.state === 'unlocked' || page.moving.state === 'refused', 'the wallet to open or be refused');
      await page.idle();
    },
    async unlock() {
      await h.toApp();
      await h.open();
      expect(page.moving.state, pageText()).toBe('unlocked');
    },
    answer: (claims, aud) => answer(claims, aud),
    submit(id) {
      const form = el(id).closest('form');
      if (!form) throw new Error(`#${id} is in no form`);
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    },
    async toAppByEmail(address = 'user@example.com') {
      await page.idle();
      h.click('home-sign-in-email');
      (el('home-email-address') as HTMLInputElement).value = address;
      h.submit('home-email-address');
      await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
      (el('home-email-code') as HTMLInputElement).value = '123456';
      h.submit('home-email-code');
      await until(() => page.stage === 'signed_in', 'the email sign-in');
      await page.idle();
      if (page.openScope === null) (document.querySelector('.home-row[data-scope]') as HTMLElement).click();
      expect(page.openScope).toBe(SCOPE);
      document.getElementById('home-tab-move')?.click();
    },
    async openByEmail() {
      // Read through a function: the state changes under the awaits below.
      const refused = (): boolean => (page.moving.state as string) === 'refused';
      h.click('home-export-open');
      h.click('home-export-start');
      await until(() => document.getElementById('home-export-email-send') !== null || refused(), 'the code screen');
      if (refused()) return;
      h.click('home-export-email-send');
      await until(() => document.getElementById('home-export-email-code') !== null || refused(), 'the code to be sent');
      if (refused()) return;
      (el('home-export-email-code') as HTMLInputElement).value = '654321';
      h.submit('home-export-email-code');
      await until(() => page.moving.state === 'unlocked' || page.moving.state === 'refused', 'the wallet to open or be refused');
      await page.idle();
    },
    reveal(chain) {
      h.click(`home-export-${chain}`);
      h.type(EXPORT_CONFIRMATION);
      h.press('home-export-continue');
      expect(page.moving.state).toBe('reveal');
      const section = el('home-export');
      // The export pattern's checkbox (D765): the user ticks it before Show key and Copy key act.
      const box = section.querySelector('.reveal-ack input[type="checkbox"]') as HTMLInputElement;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      return {
        secret: section.querySelector('.secret') as HTMLElement,
        toggle: [...section.querySelectorAll('button')].find((b) => /^(Show|Hide) key$/u.test(b.textContent ?? '')) as HTMLButtonElement,
        copy: [...section.querySelectorAll('button')].find((b) => /^(Copy key|Copied)$/u.test(b.textContent ?? '')) as HTMLButtonElement,
      };
    },
  };
  return h;
}

/** Presses a button that has no id (the reveal's own). */
function pressEl(h: H, b: HTMLElement): void {
  pointerX += 7;
  h.win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1, clientX: pointerX, clientY: 10 });
  h.win.dispatch('pointerdown', { pointerType: 'mouse', clientX: pointerX, clientY: 10 });
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
}

function advance(ms: number): void {
  now += ms;
  vi.advanceTimersByTime(ms);
}

beforeEach(async () => {
  resetDom();
  window.localStorage.clear();
  now = T0;
  signer ??= await tokenSigner();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  zeroed = new Set();
  const fill = Uint8Array.prototype.fill;
  vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (this: Uint8Array, ...args: unknown[]) {
    if (args[0] === 0 && args.length === 1 && this.length >= 32 && this.length <= 64) zeroed.add(hex(this));
    return (fill as (...a: unknown[]) => Uint8Array).apply(this, args);
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the vectors’ network', () => {
  it('is the one the frozen vectors were made with, so the addresses below are the vault’s', () => {
    expect(NET.networkKey).toBe(V.mpc.networkKey);
    for (const path of [OWN, ROOT]) {
      const { expected } = simulateMpc(newAppKey().publicKey.AppPublicKeyPV.pk1, ckdAppId(V.mpc.signer, path), NET);
      expect(hex(expected)).toBe(vector(path).sHex);
      expect(chainAddress(extractPrk(expected), 'stellar', 0)).toBe(vector(path).accounts[0]!.stellar.address);
    }
  });
});

describe('golden: Hana Home opens the vault’s address', () => {
  it('for an identity’s own path: the vectors’ addresses and export strings, from one derive with key index 0 and one use', async () => {
    const h = start();
    await h.unlock();
    const want = vector(OWN).accounts[0]!;
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(want.stellar.address);
    expect(document.getElementById('home-export-address-evm')?.textContent).toBe(want.evm.address);
    expect(document.getElementById('home-export-mismatch')).toBeNull();

    // The one request: /v1/login's fields and the scope, key index 0, one use, at most 15 minutes, no link or label.
    expect(h.logins()).toHaveLength(1);
    const call = h.logins()[0]!;
    const body = JSON.parse(new TextDecoder().decode(call.body as Uint8Array)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['expiresAtMs', 'jwt', 'keyIndex', 'maxUses', 'pk1', 'pk2', 'salt', 'scopeId', 'sessionPublicKey', 'signature']);
    expect([body.keyIndex, body.maxUses, body.scopeId]).toEqual([0, 1, SCOPE]);
    expect(body.expiresAtMs).toBe(T0 + HOME_EXPORT_SESSION_TTL_MS);
    // Signed by the Home key over exactly the bytes sent.
    const header = decodeHomeIdentity(call.header as string);
    if (!header) throw new Error('x-hana-home did not parse');
    const key = await crypto.subtle.importKey('raw', header.key as BufferSource, { name: 'Ed25519' }, false, ['verify']);
    const message = homeMessage({ signer: HOME_ENV.signer, counter: header.counter, method: 'POST', path: '/v1/home/login', body: call.body as Uint8Array });
    expect(await crypto.subtle.verify({ name: 'Ed25519' }, key, header.sig as BufferSource, message as BufferSource)).toBe(true);
    // The own path needs no second provider.
    expect(h.nearCalls.filter((c) => c.on !== 'any')).toEqual([]);

    // The keys: the vectors' export strings, each importing as the address shown.
    const s = h.reveal('stellar');
    pressEl(h, s.toggle);
    expect(s.secret.textContent).toBe(want.stellar.export);
    expect(addressOfExport('stellar', s.secret.textContent as string)).toBe(want.stellar.address);
    h.click('home-export-back');
    const e = h.reveal('evm');
    pressEl(h, e.toggle);
    expect(e.secret.textContent).toBe(want.evm.export);
    expect(addressOfExport('evm', e.secret.textContent as string)).toBe(want.evm.address);
  });

  it('for a linked member: the account root’s address (the vectors’), once both providers confirm the root', async () => {
    const h = start({ identity: member, chainPath: ROOT, scopes: [mineScope({ addresses: [{ chain: 'stellar', address: vector(ROOT).accounts[0]!.stellar.address }] })] });
    await h.unlock();
    const want = vector(ROOT).accounts[0]!;
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(want.stellar.address);
    expect(document.getElementById('home-export-address-evm')?.textContent).toBe(want.evm.address);
    expect(want.stellar.address).not.toBe(vector(OWN).accounts[0]!.stellar.address);
    // Both providers were asked about the member and about the root, each on its own.
    for (const on of ['primary', 'second'] as const) {
      expect(h.nearCalls.filter((c) => c.on === on && c.method === 'get_identity').map((c) => (c.args as { sub: string }).sub).sort()).toEqual([SUB, ROOT_SUB].sort());
    }
    const s = h.reveal('stellar');
    pressEl(h, s.toggle);
    expect(s.secret.textContent).toBe(want.stellar.export);
  });

  it('never uses an answer for another path: a page told "own" while the chain derived the root shows nothing', async () => {
    // A lying first provider hides the link; the chain (the API's relay) still derives the root's key.
    const h = start({ chainPath: ROOT });
    await h.toApp();
    await h.open();
    expect(h.page.moving.state).toBe('refused');
    expect(h.page.moving.errorCode).toBe('pairing_failed');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(document.querySelector('.secret')).toBeNull();
  });

  it('says so when the address on record differs from the wallet’s own, and shows the wallet’s', async () => {
    const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: vector(ROOT).accounts[0]!.stellar.address }] })] });
    await h.unlock();
    expect(document.getElementById('home-export-mismatch')?.textContent).toContain('records show a different address for this wallet');
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(vector(OWN).accounts[0]!.stellar.address);
  });

  it('a NEAR account on record is checked against the wallet’s own NEAR account, never its EVM address (D755)', async () => {
    const own = vector(OWN);
    const near = deriveWalletAddresses(Uint8Array.from(Buffer.from(own.prkHex, 'hex'))).near;
    const records = [
      { chain: 'stellar', address: own.accounts[0]!.stellar.address },
      { chain: 'evm', address: own.accounts[0]!.evm.address },
    ];
    // The record's NEAR account is the wallet's: the move goes on, no mismatch.
    const same = start({ scopes: [mineScope({ addresses: [...records, { chain: 'near', address: near }] })] });
    await same.unlock();
    expect(same.page.moving.state).not.toBe('refused');
    expect(document.getElementById('home-export-mismatch')).toBeNull();
    // Another NEAR account on record is a difference, said as for the other chains.
    resetDom();
    const other = start({ scopes: [mineScope({ addresses: [...records, { chain: 'near', address: 'ab'.repeat(32) }] })] });
    await other.unlock();
    expect(document.getElementById('home-export-mismatch')?.textContent).toContain('records show a different address for this wallet');
    // What is shown is the wallet's own NEAR account and key, never the record's.
    expect(document.getElementById('home-export-address-near')?.textContent).toBe(near);
    // The app's page above lists the record (the API's word); the section never shows it.
    expect(document.getElementById('home-export')?.textContent).not.toContain('ab'.repeat(32));
    const r = other.reveal('near');
    expect(document.querySelector('#home-export .account code')?.textContent).toBe(near);
    pressEl(other, r.toggle);
    expect(r.secret.textContent).toBe(nearVector(OWN).export);
    expect(addressOfExport('near', r.secret.textContent as string)).toBe(near);
  });

  it('on a linked member’s path a NEAR record alone that differs stops the move: nothing is shown or kept (D601, D758)', async () => {
    const root = vector(ROOT).accounts[0]!;
    const h = start({
      identity: member,
      chainPath: ROOT,
      scopes: [mineScope({ addresses: [{ chain: 'stellar', address: root.stellar.address }, { chain: 'evm', address: root.evm.address }, { chain: 'near', address: 'ab'.repeat(32) }] })],
    });
    await h.toApp();
    await h.open();
    expect(h.page.moving.state).toBe('refused');
    expect(h.page.moving.errorCode).toBe('address_mismatch');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(vector(ROOT).prkHex)).toBe(true);
    expect(document.getElementById('home-export-addresses')).toBeNull();
    expect(pageText()).not.toContain(nearVector(ROOT).accountId);
  });

  it('on a linked member’s path a different address on record stops the move: nothing is shown or kept', async () => {
    // Two lying providers could name a root whose owner can forge an answer for it; the record is the last check.
    const h = start({ identity: member, chainPath: ROOT });
    await h.toApp();
    await h.open();
    expect(h.page.moving.state).toBe('refused');
    expect(h.page.moving.errorCode).toBe('address_mismatch');
    expect(document.getElementById('home-export-problem')?.textContent).toContain('Journear opened a different wallet from the one it has on record for you in this app, so it stopped. Nothing was shown or changed.');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(vector(ROOT).prkHex)).toBe(true);
    expect(document.getElementById('home-export-addresses')).toBeNull();
    expect(pageText()).not.toContain(vector(ROOT).accounts[0]!.stellar.address);
  });

  // An answer the API never delivered, read back from NEAR by its transaction: the RPC's word, not the API's.
  const recovered = (record: string) => {
    let pk1 = '';
    return start({
      scopes: [mineScope({ addresses: [{ chain: 'stellar', address: record }] })],
      login: (body) => {
        pk1 = body.pk1 as string;
        return json(504, { error: 'internal words', code: 'timeout', nearTx: '4'.repeat(44), requestId: 'req_9' }, 'req_9');
      },
      tx: () => ({ status: 'success', result: simulateMpc(pk1, ckdAppId(HOME_ENV.signer, OWN), NET).response }),
    });
  };

  it('an outcome recovered from NEAR by its transaction opens the wallet when it is the one on record', async () => {
    const h = recovered(vector(OWN).accounts[0]!.stellar.address);
    await h.unlock();
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(vector(OWN).accounts[0]!.stellar.address);
    expect(h.logins()).toHaveLength(1);
  });

  it('an outcome recovered from NEAR that differs from the record stops the move, even on the own path', async () => {
    const h = recovered(vector(ROOT).accounts[0]!.stellar.address);
    await h.toApp();
    await h.open();
    expect(h.page.moving.errorCode).toBe('address_mismatch');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(vector(OWN).prkHex)).toBe(true);
    expect(h.logins()).toHaveLength(1);
  });

  it('shows the opened wallet’s addresses on the app’s page when Hana had none on record', async () => {
    const h = start({ scopes: [mineScope({ addresses: [] })] });
    await h.toApp();
    expect(document.getElementById('home-no-address')).not.toBeNull();
    // Nothing on record: nothing hidden, nothing to explain (D967).
    expect(document.getElementById('home-addresses-closed')).toBeNull();
    await h.open();
    expect(document.getElementById('home-address-stellar')?.textContent).toBe(vector(OWN).accounts[0]!.stellar.address);
    expect(document.getElementById('home-opened-note')).not.toBeNull();
    // The wallet's own addresses, all three, in full with Copy (D967), and nothing hidden.
    document.getElementById('home-tab-addresses')?.click();
    expect([...document.querySelectorAll('#home-panel-addresses .home-address-value')].map((e) => e.id)).toEqual(['home-address-stellar', 'home-address-evm', 'home-address-near']);
    expect(document.getElementById('home-addresses-closed')).toBeNull();
    h.click('home-copy-evm');
    await h.page.idle();
    expect(h.clipboardWrites).toEqual([vector(OWN).accounts[0]!.evm.address]);
  });
});

describe('D967: an address is hidden until the wallet is opened here; “Show my addresses” opens it for them alone', () => {
  const want = (): { stellar: string; evm: string; near: string } => {
    const v = vector(OWN).accounts[0]!;
    return { stellar: v.stellar.address, evm: v.evm.address, near: nearVector(OWN).accountId };
  };
  const all = (w: { stellar: string; evm: string; near: string }) => [
    { chain: 'stellar', address: w.stellar },
    { chain: 'evm', address: w.evm },
    { chain: 'near', address: w.near },
  ];
  /** Every run of 4 characters of `address` (the decision's bound: nothing of it, not even a start or an end). */
  const runs = (address: string): string[] => Array.from({ length: address.length - 3 }, (_, i) => address.slice(i, i + 4));
  /** The page's whole markup, attributes and accessible names included, holds no run of 4 characters of any address. */
  function expectNothingOf(...addresses: string[]): void {
    const html = document.documentElement.outerHTML;
    for (const a of addresses) for (const r of runs(a)) expect(html.includes(r), `“${r}” of ${a.slice(0, 2)}… is in the page`).toBe(false);
  }
  /** The wallet's Addresses tab, then “Show my addresses”: the opening's first screen, on that tab. */
  function showFromAddresses(h: H): void {
    document.getElementById('home-tab-addresses')?.click();
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe(HOME_TEXT.addressesHidden);
    h.click('home-show-addresses');
    expect(h.page.tab).toBe('addresses');
    expect(h.page.moving.purpose).toBe('addresses');
    expect(h.page.moving.state).toBe('intro');
  }
  /** The same, then “Sign in again” and Google's answer: waits until the addresses are shown or the opening refused. */
  async function openForAddresses(h: H, sub = SUB): Promise<void> {
    showFromAddresses(h);
    if (!(await h.begin(sub))) return;
    await until(() => h.page.moving.state === 'refused' || document.getElementById('home-address-stellar') !== null, 'the addresses or a refusal');
    await h.page.idle();
  }
  const fullRows = (): string[][] => [...document.querySelectorAll('#home-panel-addresses .home-address-value')].map((e) => [e.id, e.textContent ?? '']);
  const hiddenRows = (): string[][] => [...document.querySelectorAll('#home-panel-addresses .home-address-hidden')].map((e) => [e.id, e.textContent ?? '']);
  const links = (): (string | null)[] => [...document.querySelectorAll('#home-panel-addresses a')].map((a) => a.getAttribute('href'));
  const panelText = (which: string): string => document.getElementById(`home-panel-${which}`)?.textContent ?? '';

  it('before opening: each chain on record named and hidden, the line and the button; nothing of any address anywhere in the page', async () => {
    const w = want();
    const h = start({ scopes: [mineScope({ addresses: all(w) })] });
    await h.toApp();
    document.getElementById('home-tab-addresses')?.click();
    expect(hiddenRows()).toEqual([
      ['home-address-hidden-stellar', 'Stellar: hidden'],
      ['home-address-hidden-evm', 'Ethereum-style (Ethereum and similar networks): hidden'],
      ['home-address-hidden-near', 'NEAR: hidden'],
    ]);
    expect(fullRows()).toEqual([]);
    expect(links()).toEqual([]);
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe('Your addresses stay hidden until you press “Show my addresses”. You’ll sign in again so Journear can check they’re really yours.');
    expect(document.getElementById('home-show-addresses')?.textContent).toContain('Show my addresses');
    expect([...document.querySelectorAll('#app button')].filter((b) => b.textContent === 'Copy').map((b) => b.id)).toEqual(['home-copy-support']);
    expectNothingOf(w.stellar, w.evm, w.near);
    expect(h.reports()).toEqual([]);
  });

  it('the addresses-only path: no key words, one sign-in and derive, then the wallet’s own addresses in full with Copy and links; the key zeroed at once, never kept, no timer', async () => {
    const w = want();
    const h = start({ scopes: [mineScope({ addresses: all(w) })] });
    await h.toApp();
    showFromAddresses(h);
    // Its first screen is on the Addresses tab, in plain words: no key, no move, no warning about keys.
    expect(document.querySelector('#home-panel-addresses #home-export-title')?.textContent).toBe(HOME_SHOW_TEXT.title);
    expect(document.getElementById('home-export-intro')?.textContent).toBe('To show your addresses, sign in again. This checks that they really are yours.');
    expect(document.getElementById('home-export-start')?.textContent).toContain('Sign in again');
    expect(panelText('addresses')).not.toMatch(/\bkey|export|move|EXPORT|5 minutes/iu);
    expect(document.getElementById('home-panel-move')?.querySelector('#home-export')).toBeNull();
    expect(await h.begin()).toBe(true);
    expect(panelText('addresses')).not.toMatch(/\bkey|export|move/iu);
    await until(() => document.getElementById('home-address-stellar') !== null, 'the addresses');
    await h.page.idle();
    expect(h.logins()).toHaveLength(1);
    // The secret, the wallet's key and every chain key it made were zeroed; nothing of the key is held or on screen.
    expect(zeroed.has(vector(OWN).sHex)).toBe(true);
    expect(zeroed.has(vector(OWN).prkHex)).toBe(true);
    expect(zeroed.has(vector(OWN).accounts[0]!.stellar.seedHex)).toBe(true);
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(h.page.moving.state).toBe('closed');
    expect(h.page.moving.purpose).toBe('move');
    const html = document.documentElement.outerHTML;
    for (const secret of [vector(OWN).prkHex, vector(OWN).sHex, vector(OWN).accounts[0]!.stellar.seedHex, nearVector(OWN).seedHex]) expect(html).not.toContain(secret);
    expect(JSON.stringify(h.win.history.entries)).not.toContain(vector(OWN).prkHex);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    // No key screen, no key word, no timer: five minutes later nothing has changed and nothing ended.
    expect(document.querySelector('#home-export .secret')).toBeNull();
    expect([...document.querySelectorAll('#app button')].map((b) => b.textContent ?? '').filter((t) => /key/iu.test(t))).toEqual([]);
    expect(fullRows()).toEqual([
      ['home-address-stellar', w.stellar],
      ['home-address-evm', w.evm],
      ['home-address-near', w.near],
    ]);
    expect(hiddenRows()).toEqual([]);
    expect(document.getElementById('home-addresses-closed')).toBeNull();
    expect(document.getElementById('home-address-mismatch')).toBeNull();
    expect(links()).toEqual([`https://stellar.expert/explorer/testnet/account/${w.stellar}`, `https://testnet.nearblocks.io/address/${w.near}`]);
    for (const a of document.querySelectorAll('#home-panel-addresses a')) expect([a.getAttribute('target'), a.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
    // Focus is on the addresses' heading.
    expect(document.activeElement?.id).toBe('home-addresses-title');
    advance(HOME_PRK_LIFETIME_MS + 1000);
    expect(h.page.moving.state).toBe('closed');
    expect(fullRows()).toHaveLength(3);
    for (const chain of ['stellar', 'evm', 'near'] as const) {
      h.click(`home-copy-${chain}`);
      await h.page.idle();
    }
    expect(h.clipboardWrites).toEqual([w.stellar, w.evm, w.near]);
    expect(h.reports()).toEqual([]);
  });

  it('afterwards any key takes a fresh sign-in: “Move wallet” starts closed, Back and Forward open nothing, and its Sign in again opens a new window and a new derive', async () => {
    const w = want();
    const h = start({ scopes: [mineScope({ addresses: all(w) })] });
    await h.toApp();
    await openForAddresses(h);
    expect(h.logins()).toHaveLength(1);
    // Back and Forward through the wallet's entries: nothing opens, nothing of a key appears.
    h.win.history.back();
    await flush();
    h.win.history.forward();
    await flush();
    await h.page.idle();
    expect(h.page.moving.holdsSecret).toBe(false);
    document.getElementById('home-tab-move')?.click();
    expect(h.page.tab).toBe('move');
    expect(h.page.moving.state).toBe('closed');
    expect(document.getElementById('home-export-stellar')).toBeNull();
    h.win.history.back();
    await flush();
    h.win.history.forward();
    await flush();
    expect(h.page.moving.state).toBe('closed');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(h.logins()).toHaveLength(1);
    // The move: its own intro (a key named), and only a new sign-in opens the wallet again.
    if (h.page.tab !== 'move') document.getElementById('home-tab-move')?.click();
    const windows = h.win.opened.length;
    await h.open();
    expect(h.win.opened.length).toBe(windows + 1);
    expect(h.logins()).toHaveLength(2);
    expect(h.page.moving.state).toBe('unlocked');
  });

  it('a different address on record (own path, the API’s own answer): the wallet’s own shown with the warning; exactly one report, with no address in it', async () => {
    const w = want();
    const planted = vector(ROOT).accounts[0]!.stellar.address;
    const plantedNear = 'ab'.repeat(32);
    const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: planted }, { chain: 'evm', address: w.evm }, { chain: 'near', address: plantedNear }] })] });
    await h.toApp();
    document.getElementById('home-tab-addresses')?.click();
    expectNothingOf(planted, w.evm);
    await openForAddresses(h);
    // "Check before you send" in bold, then the networks that differ (Stellar and NEAR here; EVM is the same).
    expect(document.getElementById('home-address-mismatch-title')?.textContent).toBe('Check before you send');
    expect(document.getElementById('home-address-mismatch-title')?.tagName).toBe('B');
    expect(document.getElementById('home-address-mismatch-text')?.textContent).toBe('Journear’s records show a different address for this wallet on Stellar and NEAR. The addresses below come from your wallet itself: use these. If you’re unsure, contact the app’s support team with your Support ID.');
    expect(document.getElementById('home-address-mismatch')?.getAttribute('role')).toBe('alert');
    expect(fullRows()).toEqual([
      ['home-address-stellar', w.stellar],
      ['home-address-evm', w.evm],
      ['home-address-near', w.near],
    ]);
    // The record's addresses are nowhere: not in full, not in part, not in a link.
    expect(document.documentElement.outerHTML).not.toContain(planted.slice(0, 8));
    expect(document.documentElement.outerHTML).not.toContain(plantedNear);
    await until(() => h.reports().length > 0, 'the report');
    expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['stellar', 'near'], outcome: 'shown', path: 'own', source: 'api' }]);
    const sent = new TextDecoder().decode(h.fetches.find((f) => f.url.pathname === '/v1/home/address-mismatch')!.body!);
    for (const a of [planted, plantedNear, w.stellar, w.evm, w.near, vector(OWN).prkHex]) expect(sent).not.toContain(a);
    expect(h.fetches.find((f) => f.url.pathname === '/v1/home/address-mismatch')!.header).not.toBeNull();
    h.click('home-copy-stellar');
    await h.page.idle();
    expect(h.clipboardWrites).toEqual([w.stellar]);
    expect(zeroed.has(vector(OWN).prkHex)).toBe(true);
  });

  describe('D1099: Solana, only in a build with its switch on', () => {
    const solana = (): string => chainAddress(Uint8Array.from(Buffer.from(vector(OWN).prkHex, 'hex')), 'solana', 0);

    it('the wallet’s own Solana address is shown after the other three, with Copy and a devnet explorer link; a Solana record that matches is no difference', async () => {
      const w = want();
      const h = start({ solana: true, scopes: [mineScope({ addresses: [...all(w), { chain: 'solana', address: solana() }] })] });
      await h.toApp();
      document.getElementById('home-tab-addresses')?.click();
      // Hidden until opened, as every chain on record.
      expect(hiddenRows().map(([id]) => id)).toEqual(['home-address-hidden-stellar', 'home-address-hidden-evm', 'home-address-hidden-near', 'home-address-hidden-solana']);
      expectNothingOf(solana());
      await openForAddresses(h);
      expect(fullRows()).toEqual([
        ['home-address-stellar', w.stellar],
        ['home-address-evm', w.evm],
        ['home-address-near', w.near],
        ['home-address-solana', solana()],
      ]);
      expect(document.getElementById('home-address-mismatch')).toBeNull();
      expect(links()).toContain(`https://solscan.io/account/${solana()}?cluster=devnet`);
      expect(h.reports()).toEqual([]);
      h.click('home-copy-solana');
      await h.page.idle();
      expect(h.clipboardWrites).toEqual([solana()]);
    });

    it('a different Solana address on record: said, reported with the chain, the wallet’s own shown; no fingerprint withdrawal for Solana', async () => {
      const w = want();
      const planted = chainAddress(new Uint8Array(32).fill(9), 'solana', 0);
      const h = start({ solana: true, scopes: [mineScope({ addresses: [...all(w), { chain: 'solana', address: planted }] })] });
      await h.toApp();
      await openForAddresses(h);
      expect(document.getElementById('home-address-mismatch-text')?.textContent).toContain('a different address for this wallet on Solana.');
      expect(fullRows().at(-1)).toEqual(['home-address-solana', solana()]);
      expect(document.documentElement.outerHTML).not.toContain(planted.slice(0, 8));
      await until(() => h.reports().length > 0, 'the report');
      expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['solana'], outcome: 'shown', path: 'own', source: 'api' }]);
      await flush();
      expect(h.withdrawals()).toEqual([]);
    });

    it('moves the Solana key: base58(seed ‖ public key), importing as the address shown', async () => {
      const h = start({ solana: true });
      await h.unlock();
      expect(document.getElementById('home-export-address-solana')?.textContent).toBe(solana());
      const r = h.reveal('solana');
      expect(document.querySelector('#home-export .account code')?.textContent).toBe(solana());
      pressEl(h, r.toggle);
      expect(addressOfExport('solana', r.secret.textContent as string)).toBe(solana());
    });

    it('a build without the switch: no Solana row, button or key; a Solana address on record is neither shown, hidden, compared nor reported', async () => {
      const w = want();
      const planted = chainAddress(new Uint8Array(32).fill(9), 'solana', 0);
      const h = start({ scopes: [mineScope({ addresses: [...all(w), { chain: 'solana', address: planted }] })] });
      await h.toApp();
      document.getElementById('home-tab-addresses')?.click();
      expect(hiddenRows().map(([id]) => id)).toEqual(['home-address-hidden-stellar', 'home-address-hidden-evm', 'home-address-hidden-near']);
      await openForAddresses(h);
      expect(fullRows().map(([id]) => id)).toEqual(['home-address-stellar', 'home-address-evm', 'home-address-near']);
      expect(document.getElementById('home-address-mismatch')).toBeNull();
      await flush();
      expect(h.reports()).toEqual([]);
      const m = start();
      await m.unlock();
      expect(document.getElementById('home-export-address-solana')).toBeNull();
      expect(document.getElementById('home-export-solana')).toBeNull();
    });
  });

  describe('Sui, only in a build with its switch on', () => {
    const sui = (): string => chainAddress(Uint8Array.from(Buffer.from(vector(OWN).prkHex, 'hex')), 'sui', 0);

    it('the wallet’s own Sui address is shown after the others, with Copy and a Suiscan testnet link; a Sui record that matches is no difference', async () => {
      const w = want();
      const h = start({ sui: true, scopes: [mineScope({ addresses: [...all(w), { chain: 'sui', address: sui() }] })] });
      await h.toApp();
      document.getElementById('home-tab-addresses')?.click();
      expect(hiddenRows().map(([id]) => id)).toEqual(['home-address-hidden-stellar', 'home-address-hidden-evm', 'home-address-hidden-near', 'home-address-hidden-sui']);
      expectNothingOf(sui());
      await openForAddresses(h);
      expect(fullRows()).toEqual([
        ['home-address-stellar', w.stellar],
        ['home-address-evm', w.evm],
        ['home-address-near', w.near],
        ['home-address-sui', sui()],
      ]);
      expect(document.getElementById('home-address-mismatch')).toBeNull();
      expect(links()).toContain(`https://suiscan.xyz/testnet/account/${sui()}`);
      expect(h.reports()).toEqual([]);
      h.click('home-copy-sui');
      await h.page.idle();
      expect(h.clipboardWrites).toEqual([sui()]);
    });

    it('beside Solana: both rows, Solana first', async () => {
      const w = want();
      const solana = chainAddress(Uint8Array.from(Buffer.from(vector(OWN).prkHex, 'hex')), 'solana', 0);
      const h = start({ solana: true, sui: true, scopes: [mineScope({ addresses: [...all(w), { chain: 'sui', address: sui() }, { chain: 'solana', address: solana }] })] });
      await h.toApp();
      await openForAddresses(h);
      expect(fullRows().map(([id]) => id)).toEqual(['home-address-stellar', 'home-address-evm', 'home-address-near', 'home-address-solana', 'home-address-sui']);
    });

    it('a different Sui address on record: said, reported with the chain, the wallet’s own shown; no fingerprint withdrawal for Sui', async () => {
      const w = want();
      const planted = chainAddress(new Uint8Array(32).fill(9), 'sui', 0);
      const h = start({ sui: true, scopes: [mineScope({ addresses: [...all(w), { chain: 'sui', address: planted }] })] });
      await h.toApp();
      await openForAddresses(h);
      expect(document.getElementById('home-address-mismatch-text')?.textContent).toContain('a different address for this wallet on Sui.');
      expect(fullRows().at(-1)).toEqual(['home-address-sui', sui()]);
      expect(document.documentElement.outerHTML).not.toContain(planted.slice(2, 10));
      await until(() => h.reports().length > 0, 'the report');
      expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['sui'], outcome: 'shown', path: 'own', source: 'api' }]);
      await flush();
      expect(h.withdrawals()).toEqual([]);
    });

    it('moves the Sui key: suiprivkey1…, importing as the address shown', async () => {
      const h = start({ sui: true });
      await h.unlock();
      expect(document.getElementById('home-export-address-sui')?.textContent).toBe(sui());
      const r = h.reveal('sui');
      expect(document.querySelector('#home-export .account code')?.textContent).toBe(sui());
      pressEl(h, r.toggle);
      expect(addressOfExport('sui', r.secret.textContent as string)).toBe(sui());
    });

    it('a build without the switch: no Sui row, button or key; a Sui address on record is neither shown, hidden, compared nor reported', async () => {
      const w = want();
      const planted = chainAddress(new Uint8Array(32).fill(9), 'sui', 0);
      const h = start({ scopes: [mineScope({ addresses: [...all(w), { chain: 'sui', address: planted }] })] });
      await h.toApp();
      document.getElementById('home-tab-addresses')?.click();
      expect(hiddenRows().map(([id]) => id)).toEqual(['home-address-hidden-stellar', 'home-address-hidden-evm', 'home-address-hidden-near']);
      await openForAddresses(h);
      expect(fullRows().map(([id]) => id)).toEqual(['home-address-stellar', 'home-address-evm', 'home-address-near']);
      expect(document.getElementById('home-address-mismatch')).toBeNull();
      await flush();
      expect(h.reports()).toEqual([]);
      const m = start({ solana: true });
      await m.unlock();
      expect(document.getElementById('home-export-address-sui')).toBeNull();
      expect(document.getElementById('home-export-sui')).toBeNull();
    });
  });

  describe('D982: the same difference withdraws the chain’s fingerprint (instant sign-in spec, “Passport Home” item 3)', () => {
    it('one withdrawal per differing chain, naming the wallet’s own address there; signed; nothing for a chain that matches', async () => {
      const w = want();
      const planted = vector(ROOT).accounts[0]!.stellar.address;
      const plantedNear = 'ab'.repeat(32);
      const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: planted }, { chain: 'evm', address: w.evm }, { chain: 'near', address: plantedNear }] })] });
      await h.toApp();
      await openForAddresses(h);
      await until(() => h.withdrawals().length === 2, 'the withdrawals');
      await h.page.idle();
      // The two calls are sent side by side (each signs on its own), so they may arrive in either order: both are
      // checked, each body byte for byte, without assuming which came first.
      // Exactly the three fields, in this order (the key signs these bytes), and never the record's address.
      const bodies = h.fetches.filter((f) => f.url.pathname === '/v1/home/fingerprint-withdraw');
      expect(bodies).toHaveLength(2);
      expect(bodies.map((b) => new TextDecoder().decode(b.body!)).sort()).toEqual(
        [JSON.stringify({ scopeId: SCOPE, chain: 'stellar', address: w.stellar }), JSON.stringify({ scopeId: SCOPE, chain: 'near', address: w.near })].sort(),
      );
      for (const b of bodies) {
        expect(b.method).toBe('POST');
        expect(b.header).not.toBeNull();
        const text = new TextDecoder().decode(b.body!);
        for (const a of [planted, plantedNear, vector(OWN).prkHex]) expect(text).not.toContain(a);
      }
      expect(h.reports()).toHaveLength(1);
    });

    it('no difference: no withdrawal (an EVM address in another letter case is the same address)', async () => {
      const w = want();
      const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: w.stellar }, { chain: 'evm', address: w.evm.toLowerCase() }] })] });
      await h.toApp();
      await openForAddresses(h);
      await h.page.idle();
      await flush();
      expect(h.withdrawals()).toEqual([]);
    });

    it('a difference that stops (a linked member’s path): no withdrawal (the derived address may be the wrong one); the report still goes', async () => {
      const h = start({ identity: member, chainPath: ROOT });
      await h.toApp();
      await openForAddresses(h);
      expect(h.page.moving.errorCode).toBe('address_mismatch');
      await until(() => h.reports().length > 0, 'the report');
      await h.page.idle();
      await flush();
      expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['stellar', 'evm'], outcome: 'stopped', path: 'root', source: 'api' }]);
      expect(h.withdrawals()).toEqual([]);
      expect(document.getElementById('home-address-stellar')).toBeNull();
    });

    it('a difference that stops (an answer looked up on NEAR, own path): no withdrawal; the report still goes', async () => {
      // An answer the API never delivered, read back from NEAR by its transaction (as "an outcome recovered from NEAR").
      let pk1 = '';
      const h = start({
        scopes: [mineScope({ addresses: [{ chain: 'stellar', address: vector(ROOT).accounts[0]!.stellar.address }] })],
        login: (body) => {
          pk1 = body.pk1 as string;
          return json(504, { error: 'internal words', code: 'timeout', nearTx: '4'.repeat(44), requestId: 'req_9' }, 'req_9');
        },
        tx: () => ({ status: 'success', result: simulateMpc(pk1, ckdAppId(HOME_ENV.signer, OWN), NET).response }),
      });
      await h.toApp();
      await h.open();
      expect(h.page.moving.errorCode).toBe('address_mismatch');
      await until(() => h.reports().length > 0, 'the report');
      await h.page.idle();
      await flush();
      expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['stellar'], outcome: 'stopped', path: 'own', source: 'near' }]);
      expect(h.withdrawals()).toEqual([]);
    });

    it('the move flow: withdrawn once with its report; the same record again in the same flow sends nothing more', async () => {
      const planted = vector(ROOT).accounts[0]!.stellar.address;
      const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: planted }] })] });
      await h.unlock();
      await until(() => h.withdrawals().length > 0, 'the withdrawal');
      expect(h.withdrawals()).toEqual([{ scopeId: SCOPE, chain: 'stellar', address: want().stellar }]);
      advance(1000);
      await h.page.idle();
      expect(h.withdrawals()).toHaveLength(1);
    });

    it.each<[string, () => Promise<Response> | Response]>([
      ['failing (503)', () => json(503, { error: 'x', code: 'home_directory_unavailable' })],
      ['refused (429)', () => json(429, { error: 'x', code: 'rate_limited' })],
      ['offline', () => Promise.reject(new Error('offline'))],
      ['never answering', () => new Promise<Response>(() => {})],
    ])('a withdrawal %s changes nothing on the page: the same screen, words and addresses', async (_name, failing) => {
      const w = want();
      const planted = vector(ROOT).accounts[0]!.stellar.address;
      const seen: string[] = [];
      for (const withdraw of [undefined, failing]) {
        resetDom();
        const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: planted }, { chain: 'evm', address: w.evm }] })], ...(withdraw ? { withdraw } : {}) });
        await h.toApp();
        showFromAddresses(h);
        expect(await h.begin()).toBe(true);
        await until(() => document.getElementById('home-address-stellar') !== null, 'the addresses');
        await until(() => h.withdrawals().length === 1, 'the withdrawal');
        await h.page.idle();
        expect(h.withdrawals()).toHaveLength(1);
        expect(h.page.moving.state).toBe('closed');
        expect(document.getElementById('home-address-stellar')?.textContent).toBe(w.stellar);
        seen.push(document.body.textContent ?? '');
      }
      // Passport Home looks the same whatever the withdrawal's answer (and as before it existed: no word of it anywhere).
      expect(seen[1]).toBe(seen[0]);
      expect(seen[0]).not.toMatch(/fingerprint|withdraw/iu);
    });
  });

  it('the report failing or never answering changes nothing on the page', async () => {
    const w = want();
    const planted = vector(ROOT).accounts[0]!.stellar.address;
    for (const report of [() => json(503, { error: 'x', code: 'home_directory_unavailable' }), () => Promise.reject(new Error('offline')), () => new Promise<Response>(() => {})]) {
      resetDom();
      const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: planted }, { chain: 'evm', address: w.evm }] })], report });
      await h.toApp();
      showFromAddresses(h);
      expect(await h.begin()).toBe(true);
      await until(() => document.getElementById('home-address-stellar') !== null, 'the addresses');
      expect(document.getElementById('home-address-mismatch')).not.toBeNull();
      expect(document.getElementById('home-address-stellar')?.textContent).toBe(w.stellar);
      await until(() => h.reports().length === 1, 'the report');
      await h.page.idle();
      expect(h.reports()).toHaveLength(1);
      expect(h.page.moving.state).toBe('closed');
    }
  });

  it('a difference that stops (a linked member’s path): refused on the Addresses tab, nothing shown; one report saying it stopped', async () => {
    const recorded = vector(OWN).accounts[0]!.stellar.address;
    const h = start({ identity: member, chainPath: ROOT });
    await h.toApp();
    await openForAddresses(h);
    expect(h.page.moving.errorCode).toBe('address_mismatch');
    expect(document.querySelector('#home-panel-addresses #home-export-problem')).not.toBeNull();
    expect(document.querySelector('#home-panel-addresses #home-export-title')?.textContent).toBe(HOME_SHOW_TEXT.title);
    expect(document.getElementById('home-address-stellar')).toBeNull();
    expect(document.querySelectorAll('#home-panel-addresses a')).toHaveLength(0);
    expect(zeroed.has(vector(ROOT).prkHex)).toBe(true);
    expect(h.page.moving.holdsSecret).toBe(false);
    // Its own words: it stopped, nothing was shown, contact the app’s support team; no "Try again" (it would find the same).
    expect(document.querySelector('#home-export-problem p')?.textContent).toBe('Journear stopped because your wallet doesn’t match its records. Nothing was shown. Contact the app’s support team with your Support ID.');
    expect(document.getElementById('home-export-again')).toBeNull();
    expectNothingOf(recorded, vector(ROOT).accounts[0]!.stellar.address);
    await until(() => h.reports().length > 0, 'the report');
    expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['stellar', 'evm'], outcome: 'stopped', path: 'root', source: 'api' }]);
    // Close: back to the hidden addresses and the button.
    h.click('home-export-close');
    expect(h.page.moving.purpose).toBe('move');
    expect(document.getElementById('home-show-addresses')).not.toBeNull();
    expect(document.activeElement?.id).toBe('home-show-addresses');
  });

  it('D970 (the Tech Lead, 2026-12-07): on a wallet several partners’ apps share, both warnings send the person to Journear support with the Journear Support ID, as its Support ID box does', async () => {
    const w = want();
    const planted = vector(ROOT).accounts[0]!.stellar.address;
    // Shown (own path, the API's own answer).
    const shown = start({ scopes: [mineScope({ sharedScope: true, addresses: [{ chain: 'stellar', address: planted }, { chain: 'evm', address: w.evm }] })] });
    await shown.toApp();
    document.getElementById('home-tab-addresses')?.click();
    await openForAddresses(shown);
    expect(document.getElementById('home-address-mismatch-text')?.textContent).toBe('Journear’s records show a different address for this wallet on Stellar. The addresses below come from your wallet itself: use these. If you’re unsure, contact Journear support with your Journear Support ID.');
    expect(document.getElementById('home-support-line')?.textContent).toMatch(/^Give this only to Journear support/u);
    // Stopped (a linked member's path).
    resetDom();
    const stopped = start({ identity: member, chainPath: ROOT, scopes: [mineScope({ sharedScope: true })] });
    await stopped.toApp();
    await openForAddresses(stopped);
    expect(stopped.page.moving.errorCode).toBe('address_mismatch');
    expect(document.querySelector('#home-export-problem p')?.textContent).toBe('Journear stopped because your wallet doesn’t match its records. Nothing was shown. Contact Journear support with your Journear Support ID.');
    expect(HOME_SHOW_TEXT.mismatchStoppedShared).toBe('Journear stopped because your wallet doesn’t match its records. Nothing was shown. Contact Journear support with your Journear Support ID.');
  });

  it('D970: every other wallet keeps “the app’s support team” in both warnings', () => {
    expect(HOME_TEXT.addressesMismatch('Stellar')).toBe('Journear’s records show a different address for this wallet on Stellar. The addresses below come from your wallet itself: use these. If you’re unsure, contact the app’s support team with your Support ID.');
    expect(HOME_TEXT.addressesMismatch('Stellar', false)).toBe(HOME_TEXT.addressesMismatch('Stellar'));
    expect(HOME_TEXT.addressesMismatch('Stellar', true)).toBe('Journear’s records show a different address for this wallet on Stellar. The addresses below come from your wallet itself: use these. If you’re unsure, contact Journear support with your Journear Support ID.');
    expect(HOME_SHOW_TEXT.mismatchStopped).toBe('Journear stopped because your wallet doesn’t match its records. Nothing was shown. Contact the app’s support team with your Support ID.');
  });

  it('a difference in the move flow is reported too, once; the same record again in the same flow sends nothing more', async () => {
    const planted = vector(ROOT).accounts[0]!.stellar.address;
    const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: planted }] })] });
    await h.unlock();
    expect(document.getElementById('home-export-mismatch')?.textContent).toBe(HOME_EXPORT_MISMATCH_TEXT);
    await until(() => h.reports().length > 0, 'the report');
    expect(h.reports()).toEqual([{ scopeId: SCOPE, chains: ['stellar'], outcome: 'shown', path: 'own', source: 'api' }]);
    advance(1000);
    await h.page.idle();
    expect(h.reports()).toHaveLength(1);
  });

  it('an EVM address on record in another letter case is the same address: no warning, no report, the wallet’s own form shown', async () => {
    const w = want();
    const h = start({ scopes: [mineScope({ addresses: [{ chain: 'stellar', address: w.stellar }, { chain: 'evm', address: w.evm.toLowerCase() }] })] });
    await h.toApp();
    await openForAddresses(h);
    expect(document.getElementById('home-address-mismatch')).toBeNull();
    expect(document.getElementById('home-address-evm')?.textContent).toBe(w.evm);
    await flush();
    expect(h.reports()).toEqual([]);
  });

  it('a record without NEAR: after opening, the wallet’s own NEAR account is shown in full too, and the “not on record” note is gone', async () => {
    const w = want();
    const h = start();
    await h.toApp();
    document.getElementById('home-tab-addresses')?.click();
    expect(document.getElementById('home-no-near')).not.toBeNull();
    await openForAddresses(h);
    expect(fullRows()).toEqual([
      ['home-address-stellar', w.stellar],
      ['home-address-evm', w.evm],
      ['home-address-near', w.near],
    ]);
    expect(document.getElementById('home-no-near')).toBeNull();
    expect(document.getElementById('home-address-mismatch')).toBeNull();
  });

  it('Cancel, and leaving the tab while signing in, stop the opening: nothing derived, the button back', async () => {
    const h = start();
    await h.toApp();
    showFromAddresses(h);
    h.click('home-export-close');
    expect(h.page.moving.state).toBe('closed');
    expect(document.activeElement?.id).toBe('home-show-addresses');
    h.click('home-show-addresses');
    h.nextChild();
    h.click('home-export-start');
    expect(h.page.moving.state).toBe('signing_in');
    const child = h.win.opened.at(-1);
    document.getElementById('home-tab-security')?.click();
    expect(h.page.moving.state).toBe('closed');
    expect(h.page.moving.purpose).toBe('move');
    expect((child as unknown as { closed?: boolean } | undefined)?.closed ?? true).toBe(true);
    document.getElementById('home-tab-addresses')?.click();
    expect(document.getElementById('home-show-addresses')).not.toBeNull();
    expect(h.logins()).toEqual([]);
  });

  it.each([
    ['its first screen', false],
    ['its sign-in', true],
  ] as const)('the page hidden (pagehide) during the opening’s %s: “Show my addresses” is back on Addresses, no part of the move flow is drawn there, and leaving the tab holds nothing', async (_what, signingIn) => {
    const h = start();
    await h.toApp();
    showFromAddresses(h);
    if (signingIn) {
      h.nextChild();
      h.click('home-export-start');
      expect(h.page.moving.state).toBe('signing_in');
    }
    h.win.dispatch('pagehide');
    expect(h.page.moving.state).toBe('closed');
    expect(h.page.moving.purpose).toBe('move');
    expect(h.page.tab).toBe('addresses');
    expect(document.getElementById('home-show-addresses')).not.toBeNull();
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe(HOME_TEXT.addressesHidden);
    const addresses = document.getElementById('home-panel-addresses')!;
    expect(addresses.querySelector('#home-export')).toBeNull();
    expect(addresses.querySelector('#home-export-open')).toBeNull();
    // The move flow is where it belongs, collapsed.
    expect(document.getElementById('home-panel-move')?.querySelector('#home-export-open')).not.toBeNull();
    document.getElementById('home-tab-security')?.click();
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(h.logins()).toEqual([]);
  });

  it.each([
    ['Move wallet’s first screen', 'move', 'intro'],
    ['Move wallet’s sign-in', 'move', 'signing_in'],
    ['the addresses’ first screen', 'addresses', 'intro'],
    ['the addresses’ sign-in', 'addresses', 'signing_in'],
  ] as const)('a flow in any state stops when the tab it is drawn in is left: %s', async (_what, tab, state) => {
    for (const to of ['security', tab === 'move' ? 'addresses' : 'move'] as const) {
      resetDom();
      const h = start();
      await h.toApp();
      if (tab === 'addresses') showFromAddresses(h);
      else {
        document.getElementById('home-tab-move')?.click();
        h.click('home-export-open');
      }
      if (state === 'signing_in') {
        h.nextChild();
        h.click('home-export-start');
      }
      expect(h.page.moving.state).toBe(state);
      expect(document.getElementById(`home-panel-${tab}`)?.querySelector('#home-export')).not.toBeNull();
      document.getElementById(`home-tab-${to}`)?.click();
      expect(h.page.moving.state, `${tab} → ${to}`).toBe('closed');
      expect(h.page.moving.purpose).toBe('move');
      expect(h.page.moving.holdsSecret).toBe(false);
    }
  });

  it('coverage not checked yet: its own line, pointing at “Check now”, and no button; a wallet this page can’t open: its line, no button', async () => {
    const h = start({ scopes: [mineScope({ coverage: 'unknown' })] });
    await h.toApp();
    document.getElementById('home-tab-addresses')?.click();
    // "Check now" is on the page above, and the line points at it; while the page reads coverage (no button then) the
    // line doesn't.
    await h.page.idle();
    expect(document.getElementById('home-check')?.textContent).toContain('Check now');
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe(HOME_SHOW_TEXT.off.unknown);
    expect(HOME_SHOW_TEXT.off.unknown).toBe('Your addresses stay hidden until Journear checks whether it can open this wallet here. Press “Check now” above first.');
    expect(document.getElementById('home-show-addresses')).toBeNull();
    h.click('home-check');
    expect(document.getElementById('home-check')).toBeNull();
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe(HOME_SHOW_TEXT.checking);
    await h.page.idle();
    resetDom();
    const g = start({ scopes: [mineScope({ coverage: 'none' })] });
    await g.toApp();
    document.getElementById('home-tab-addresses')?.click();
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe('Journear can’t open this wallet here, so its addresses stay hidden. To copy an address, use the app itself.');
    expect(document.getElementById('home-show-addresses')).toBeNull();
  });

  it('several wallets: opening one shows only that one; the others stay hidden', async () => {
    const w = want();
    const other = { stellar: vector(ROOT).accounts[0]!.stellar.address, evm: vector(ROOT).accounts[0]!.evm.address };
    const h = start({
      scopes: [mineScope(), mineScope({ scopeId: 's2', supportId: 'HANA-EF56-GH78', addresses: [{ chain: 'stellar', address: other.stellar }, { chain: 'evm', address: other.evm }], apps: [{ appId: 'app_two', name: 'Second App', status: 'active', environment: 'live', origins: ['https://two.example'], logoUrl: null }] })],
    });
    await h.toApp();
    await openForAddresses(h);
    expect(document.getElementById('home-address-stellar')?.textContent).toBe(w.stellar);
    h.click('home-back');
    (document.querySelector('.home-row[data-scope="s2"]') as HTMLElement).click();
    expect(hiddenRows().map(([id]) => id)).toEqual(['home-address-hidden-stellar', 'home-address-hidden-evm']);
    expect(document.getElementById('home-show-addresses')).not.toBeNull();
    expectNothingOf(other.stellar, other.evm);
  });

  it('another account signing in on the same page (no sign-out between) forgets every wallet opened before', async () => {
    const w = want();
    const h = start({ scopes: [mineScope({ addresses: all(w) })] });
    await h.toApp();
    await openForAddresses(h);
    expect(document.getElementById('home-address-stellar')?.textContent).toBe(w.stellar);
    // The sign-in ends; “Sign in again” with another Google account.
    advance(13 * 60_000 + 1);
    h.nextChild();
    h.click('home-sign-in-again');
    await until(() => h.page.awaitingChild, 'the sign-in again to be prepared');
    await h.answer({ sub: 'another-account' }, CLIENT_ID);
    await h.page.idle();
    expect(h.page.stage).toBe('signed_in');
    expect(h.page.openScope).toBeNull();
    (document.querySelector('.home-row[data-scope]') as HTMLElement).click();
    document.getElementById('home-tab-addresses')?.click();
    expect(document.getElementById('home-address-stellar')).toBeNull();
    expect(hiddenRows()).toHaveLength(3);
    expectNothingOf(w.stellar, w.evm, w.near);
  });
});

describe('nothing starts from the page’s address', () => {
  it('?appId= of the user’s own app opens its page with the section collapsed: no window, no derive, no chain read', async () => {
    const g = start({ search: '?appId=app_one' });
    // toApp presses "View" only when the page didn't open the app itself; here it must have.
    await g.toApp();
    expect(document.getElementById('home-back')).not.toBeNull();
    expect(g.page.openScope).toBe(SCOPE);
    expect(g.page.moving.state).toBe('closed');
    expectCollapsed();
    expect(document.getElementById('home-export-start')).toBeNull();
    expect(pageText()).not.toContain(EXPORT_WARNING);
    expect(g.win.opened).toHaveLength(1);
    expect(g.logins()).toEqual([]);
    expect(g.nearCalls).toEqual([]);
    expect(g.page.moving.holdsSecret).toBe(false);
    // A link can come from anyone: the wallet of the app it named, the user's own included, isn't opened in this page
    // load. The addresses stay hidden (D967), with the line saying why and no button; the section says to come back
    // without the link.
    expect(document.getElementById('home-address-hidden-stellar')?.textContent).toBe(HOME_TEXT.addressHidden('Stellar'));
    expect(document.getElementById('home-address-stellar')).toBeNull();
    expect(document.getElementById('home-addresses-closed-line')?.textContent).toBe(HOME_SHOW_TEXT.off.link);
    expect(document.getElementById('home-show-addresses')).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(vector(OWN).accounts[0]!.stellar.address.slice(0, 6));
    expect(document.getElementById('home-coverage')?.textContent).not.toMatch(/move/u);
    g.click('home-export-open');
    expect(document.getElementById('home-export-off')?.textContent).toBe(HOME_EXPORT_OFF_TEXT.link);
    expect(HOME_EXPORT_OFF_TEXT.link).toContain('open Passport Home yourself, without the link');
    expect(document.getElementById('home-export-start')).toBeNull();
    expect(pageText()).not.toContain(EXPORT_WARNING);
    // Going back to the list and opening the same app again changes nothing, nor does signing in again.
    g.click('home-back');
    (document.querySelector('.home-row[data-scope]') as HTMLElement).click();
    g.click('home-export-open');
    expect(document.getElementById('home-export-start')).toBeNull();
    expect(g.win.opened).toHaveLength(1);
    expect(g.logins()).toEqual([]);
    expect(g.nearCalls).toEqual([]);
  });

  it.each(['?appId=app_one&export=1', '?appId=app_one&chain=stellar', '?export=stellar', '?scopeId=s1', '?move=1'])('%s starts nothing either', async (search) => {
    const h = start({ search });
    await h.toApp();
    expect(h.page.moving.state).toBe('closed');
    expect(h.win.opened).toHaveLength(1);
    expect(h.logins()).toEqual([]);
    expect(h.nearCalls).toEqual([]);
  });

  it('an app reached by a link, with no wallet on record, is never offered: no button starts anything', async () => {
    const other = mineScope({ mine: false, supportId: undefined, addresses: [] });
    const h = start({ search: '?appId=app_one', scopes: [other] });
    await h.toApp();
    h.click('home-export-open');
    expect(document.getElementById('home-export-off')?.textContent).toBe(HOME_EXPORT_OFF_TEXT.link);
    expect(document.getElementById('home-export-start')).toBeNull();
    expect(h.win.opened).toHaveLength(1);
    expect(h.logins()).toEqual([]);
  });

  it('expanding shows the warning and still starts nothing; only "Sign in again" opens the child, in the click', async () => {
    const h = start();
    await h.toApp();
    h.click('home-export-open');
    expect(h.page.moving.state).toBe('intro');
    expect(pageText()).toContain(EXPORT_WARNING);
    expect(h.win.opened).toHaveLength(1);
    expect(h.nearCalls).toEqual([]);
    h.click('home-export-close');
    expect(h.page.moving.state).toBe('closed');
    h.click('home-export-open');
    h.click('home-export-start');
    expect(h.win.opened).toHaveLength(2);
    expect(h.win.opened[1]?.url).toBe(`${ENV.authOrigin}/login?mode=home`);
    expect(h.win.opened[1]?.target).toMatch(/^hana-home-open-[0-9a-f]{32}$/u);
    expect(h.win.opened[1]?.target).not.toBe(h.win.opened[0]?.target);
  });
});

describe('the per-app sign-in', () => {
  it('sends its child a one-use, key-index-0 session for this app and this client, and nothing else', async () => {
    const h = start();
    await h.toApp();
    h.click('home-export-open');
    const child = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    h.win.openResult = child;
    h.click('home-export-start');
    await until(() => h.page.moving.awaitingChild, 'the session');
    // A hello from anything but its own child at the sign-in address is not answered.
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, h.children[0]);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, 'https://evil.example', child);
    expect(child.received).toEqual([]);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, child);
    expect(child.postMessage.mock.calls[0]?.[1]).toBe(ENV.authOrigin);
    const p = parseWindowMessage(child.received[0], ['hana:home-derive-params']);
    if (!p) throw new Error('not home-derive-params');
    expect([p.signer, p.clientId, p.scopeId]).toEqual([HOME_ENV.signer, CLIENT_ID, SCOPE]);
    expect(p.nonce).toBe(sessionNonce({ signer: HOME_ENV.signer, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey, expiresAtMs: p.expiresAtMs, keyIndex: 0, maxUses: 1, salt: p.salt }));
    expect(p.expiresAtMs).toBe(T0 + HOME_EXPORT_SESSION_TTL_MS);
    // The registry was read by the page itself before the child was answered.
    expect(h.nearCalls.map((c) => c.method).sort()).toEqual(['get_config', 'get_scope']);
    h.click('home-export-cancel');
    expect(child.closed).toBe(true);
    expect(h.page.moving.state).toBe('intro');
  });

  it('uses the app’s own Google client where that is its route, checked on NEAR', async () => {
    const h = start({ scopes: [mineScope({ coverage: 'hana_client', googleClientId: OWN_CLIENT })] });
    await h.toApp();
    h.click('home-export-open');
    const child = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    h.win.openResult = child;
    h.click('home-export-start');
    await until(() => h.page.moving.awaitingChild, 'the session');
    expect(h.nearCalls).toEqual([{ method: 'scope_for_client', args: { provider: 'google', aud: OWN_CLIENT }, on: 'any' }]);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, child);
    expect((child.received[0] as { clientId: string }).clientId).toBe(OWN_CLIENT);
  });

  it.each([
    ['the client is another app’s on NEAR', { scopes: [mineScope({ coverage: 'hana_client', googleClientId: OWN_CLIENT })], registry: { scopeForClient: 's2' } }, 'not_covered'],
    ['shared login is off on NEAR', { registry: { scope: { id: SCOPE, allow_shared: false } } }, 'not_covered'],
    ['the shared client isn’t in force on NEAR', { registry: { config: { shared_clients: [['google', 'other']] } } }, 'not_covered'],
    ['NEAR doesn’t know the app', { registry: { scope: null } }, 'not_covered'],
    ['NEAR can’t be read', { registry: { fail: true } }, 'near_unreadable'],
  ] as [string, Opts, string][])('stops before Google when %s: the child is closed and gets no parameters', async (_, opts, code) => {
    const h = start(opts);
    await h.toApp();
    await h.open();
    expect(h.page.moving.errorCode).toBe(code);
    const child = h.children.at(-1) as RemoteWindow;
    expect(child.closed).toBe(true);
    expect(child.received).toEqual([]);
    expect(h.logins()).toEqual([]);
  });

  it.each([
    // No exit client in Hana Home's settings, and an email coverage for a Google account: nothing to sign in with.
    ['exit', 'none'],
    ['email', 'none'],
    ['none', 'none'],
    ['unknown', 'unknown'],
  ] as const)('coverage %s offers no sign-in and says why', async (coverage, off) => {
    const h = start({ scopes: [mineScope({ coverage, googleClientId: null })] });
    await h.toApp();
    await h.page.idle();
    h.click('home-export-open');
    expect(document.getElementById('home-export-off')?.textContent).toBe(HOME_EXPORT_OFF_TEXT[off]);
    expect(document.getElementById('home-export-start')).toBeNull();
  });

  it('Hana Home’s own sign-in takes the child’s place: a per-app sign-in that hasn’t finished is dropped', async () => {
    const h = start();
    await h.toApp();
    h.click('home-export-open');
    const child = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    h.win.openResult = child;
    h.click('home-export-start');
    await until(() => h.page.moving.awaitingChild, 'the session');
    advance(13 * 60_000 + 1);
    h.click('home-sign-in-again');
    expect(child.closed).toBe(true);
    expect(h.page.moving.state).toBe('intro');
    expect(h.page.moving.awaitingChild).toBe(false);
  });
});

describe('the two NEAR providers (a path that isn’t the identity’s own)', () => {
  it.each([
    ['only the first provider says "member" (a lying RPC)', { identity: member, second: () => undefined } as Opts, 'path_disputed', 'Journear’s checks disagree about which wallet this sign-in opens'],
    ['the env has no second provider', { identity: member, second: null } as Opts, 'path_unconfirmed', 'couldn’t confirm which wallet this sign-in opens'],
    [
      'the providers name different roots',
      { identity: member, second: ((p, s) => (s === SUB ? { ...member(p, s), root: { provider: 'google', sub: '555' } } : undefined)) as IdentityFn } as Opts,
      'path_disputed',
      'Journear’s checks disagree',
    ],
  ])('refuses when %s: nothing relayed, nothing derived', async (_, opts, code, words) => {
    const h = start({ ...opts, chainPath: ROOT });
    await h.toApp();
    await h.open();
    expect(h.page.moving.state).toBe('refused');
    expect(h.page.moving.errorCode).toBe(code);
    expect(document.getElementById('home-export-problem')?.textContent).toContain(words);
    expect(document.getElementById('home-export-problem')?.textContent).toContain(`Error code (for support): ${code}`);
    expect(h.logins()).toEqual([]);
    expect(h.page.moving.holdsSecret).toBe(false);
  });

  it('a pending link opens nothing', async () => {
    const h = start({ identity: (p, s) => ({ key: identityKeyHex(SCOPE, p, s), status: 'pending', opened: false, root: { provider: 'google', sub: ROOT_SUB }, effective_at_ms: T0 + 86_400_000, account_epoch: 1 }) });
    await h.toApp();
    await h.open();
    expect(h.page.moving.errorCode).toBe('link_pending');
    expect(h.logins()).toEqual([]);
  });
});

describe('refusals read as Hana’s own sentences', () => {
  it.each([
    [404, 'home_no_wallet', 'There is no wallet for this sign-in in that app.'],
    [429, 'home_busy', 'Passport Home has reached its limit for today. Try again tomorrow.'],
    [429, 'rate_limited', 'This wallet was opened too many times. Try again later.'],
    [403, 'home_account_mismatch', 'Sign in as the same account you used in Passport Home.'],
    [409, 'link_pending', 'A sign-in method is still being added to this wallet. Try again once that has finished.'],
    [403, 'shared_login_disabled', 'Journear can’t open this wallet from here. If the app still runs, use the app itself.'],
    [403, 'unregistered_client', 'Journear can’t open this wallet from here. If the app still runs, use the app itself.'],
    [403, 'unknown_scope', 'Journear doesn’t know that app.'],
    [502, 'near_unavailable', 'Passport Home is not reachable right now. Nothing on screen was lost. Try again in a moment.'],
    [503, 'home_directory_unavailable', 'Passport Home is not reachable right now.'],
    [503, 'rate_limiter_unavailable', 'Passport Home is not reachable right now.'],
    [422, 'ckd_failed', 'Journear couldn’t open your wallet this time. Nothing was shown. Sign in again to retry.'],
    [400, 'nonce_mismatch', 'Journear couldn’t check your sign-in. Sign in again.'],
    [400, 'some_new_code', 'Something went wrong. Try again.'],
  ])('%i %s', async (status, code, sentence) => {
    const h = start({ login: () => refusal(status, code) });
    await h.toApp();
    await h.open();
    expect(h.page.moving.state).toBe('refused');
    expect(h.page.moving.errorCode).toBe(code);
    const text = document.getElementById('home-export-problem')?.textContent ?? '';
    expect(text).toContain(sentence);
    expect(text).toContain(`Error code (for support): ${code}`);
    expect(text).toContain('Request ID (for support): req_9');
    expect(pageText()).not.toContain('internal words');
    // One request, never sent again by the page; nothing held; "Try again" goes back to the start, not to Google.
    expect(h.logins()).toHaveLength(1);
    expect(h.page.moving.holdsSecret).toBe(false);
    const windows = h.win.opened.length;
    h.click('home-export-again');
    expect(h.page.moving.state).toBe('intro');
    expect(h.win.opened).toHaveLength(windows);
  });

  it.each([
    [59, 'Try again in about 1 minute.'],
    [1800, 'Try again in about 30 minutes.'],
    [3600, 'Try again in about 60 minutes.'],
    [3601, 'Try again in about 2 hours.'],
    [50_000, 'Try again in about 14 hours.'],
  ])('a limit says how long the API asked to wait (retry-after %i s), hourly or daily', async (seconds, words) => {
    const h = start({ login: () => new Response(JSON.stringify({ error: 'internal words', code: 'rate_limited', requestId: 'req_9' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': String(seconds) } }) });
    await h.toApp();
    await h.open();
    expect(document.getElementById('home-export-problem')?.textContent).toContain(`This wallet was opened too many times. ${words}`);
  });

  it('a 401 ends Hana Home’s sign-in and says so', async () => {
    const h = start({ login: () => refusal(401, 'invalid_home_identity') });
    await h.toApp();
    await h.open();
    expect(h.page.session).toBe('ended');
    expect(h.page.moving.errorCode).toBe('home_signed_out');
    expect(document.getElementById('home-ended')).not.toBeNull();
    expect(h.logins()).toHaveLength(1);
  });

  it('a request that never got an answer is not sent again: NEAR is asked what happened, then it says unreachable', async () => {
    const h = start({
      login: () => {
        throw new TypeError('network');
      },
    });
    await h.toApp();
    await h.open();
    expect(h.page.moving.errorCode).toBe('api_unavailable');
    expect(h.logins()).toHaveLength(1);
  });

  it('a derive that ran but whose answer was lost: the one-use session is spent, nothing is shown, and it says so', async () => {
    const h = start({
      login: () => {
        throw new TypeError('network');
      },
      session: () => ({ scope_id: SCOPE, path: OWN, expires_at_ms: T0 + HOME_EXPORT_SESSION_TTL_MS, max_uses: 1, used: 1 }),
    });
    await h.toApp();
    await h.open();
    expect(h.page.moving.errorCode).toBe('derive_failed');
    expect(document.getElementById('home-export-problem')?.textContent).toContain('Nothing was shown. Sign in again to retry.');
    expect(h.logins()).toHaveLength(1);
    expect(h.page.moving.holdsSecret).toBe(false);
  });

  it('Google signed in as another account: said here, and nothing is sent', async () => {
    const h = start();
    await h.toApp();
    await h.open('another-sub');
    expect(h.page.moving.errorCode).toBe('home_account_mismatch');
    expect(document.getElementById('home-export-problem')?.textContent).toContain('Sign in as the same account you used in Passport Home.');
    expect(h.logins()).toEqual([]);
    expect(h.nearCalls.filter((c) => c.method === 'get_identity')).toEqual([]);
  });

  it('a sign-in Google didn’t freshly ask for is refused', async () => {
    const h = start();
    await h.toApp();
    await h.open(SUB, { auth_time: Math.floor(T0 / 1000) - 3600 });
    expect(h.page.moving.errorCode).toBe('stale_sign_in');
    expect(h.logins()).toEqual([]);
  });

  it('while Hana Home’s own sign-in window is open, a per-app sign-in waits for it: no second window', async () => {
    const h = start();
    await h.toApp();
    advance(13 * 60_000 + 1);
    h.win.openResult = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    h.click('home-sign-in-again');
    expect(h.page.renewing).toBe(true);
    const windows = h.win.opened.length;
    h.click('home-export-open');
    h.click('home-export-start');
    expect(h.page.moving.errorCode).toBe('home_signing_in');
    expect(h.win.opened).toHaveLength(windows);
    expect(h.page.renewing).toBe(true);
  });

  it('a blocked pop-up says so', async () => {
    const h = start();
    await h.toApp();
    h.click('home-export-open');
    h.win.openResult = null;
    h.click('home-export-start');
    expect(h.page.moving.errorCode).toBe('popup_blocked');
  });
});

describe('the secret’s life', () => {
  const prkOf = (path: string): string => vector(path).prkHex;

  it('is erased 5 minutes after the derive: zeroed, off the screen, and Show does nothing', async () => {
    const h = start();
    await h.unlock();
    expect(h.page.moving.holdsSecret).toBe(true);
    // The CKD answer's secret was zeroed as soon as the wallet's secret was taken from it.
    expect(zeroed.has(vector(OWN).sHex)).toBe(true);
    expect(zeroed.has(prkOf(OWN))).toBe(false);
    const r = h.reveal('stellar');
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(vector(OWN).accounts[0]!.stellar.export);
    // The chain key lived only inside that Show.
    expect(zeroed.has(vector(OWN).accounts[0]!.stellar.seedHex)).toBe(true);
    advance(HOME_PRK_LIFETIME_MS - 1000);
    expect(h.page.moving.holdsSecret).toBe(true);
    expect(zeroed.has(prkOf(OWN))).toBe(false);
    advance(1000);
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(prkOf(OWN))).toBe(true);
    expect(h.page.moving.state).toBe('ended');
    expect(document.getElementById('home-export-ended')?.textContent).toBe(HOME_EXPORT_END_TEXT.expired);
    expect(pageText()).not.toContain(vector(OWN).accounts[0]!.stellar.export);
    expect(document.querySelector('.secret')).toBeNull();
    // The old reveal's button is dead, and starting again needs a new sign-in.
    pressEl(h, r.toggle);
    expect(r.secret.textContent).not.toContain('S');
    h.click('home-export-again');
    expect(h.page.moving.state).toBe('intro');
    expect(h.logins()).toHaveLength(1);
  });

  it('is erased by the server clock when the device’s timers ran late (a sleeping laptop)', async () => {
    const h = start();
    await h.unlock();
    now += HOME_PRK_LIFETIME_MS + 1;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(prkOf(OWN))).toBe(true);
    expect(h.page.moving.state).toBe('ended');
  });

  it('is erased when the tab is frozen (a frozen tab runs no timers, so the 5 minutes could pass unseen)', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('stellar');
    pressEl(h, r.toggle);
    document.dispatchEvent(new Event('freeze'));
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(prkOf(OWN))).toBe(true);
    expect(h.page.moving.state).toBe('ended');
    expect(r.secret.textContent).toBe('••••••••');
  });

  it.each([
    ['going back to the list', (h: H) => h.click('home-back'), 'closed'],
    ['signing out', (h: H) => h.click('home-sign-out'), 'closed'],
    ['the page going away (pagehide)', (h: H) => h.win.dispatch('pagehide'), 'closed'],
    ['Lock now', (h: H) => h.click('home-export-lock'), 'ended'],
  ] as const)('is erased on %s', async (_, leave, state) => {
    const h = start();
    await h.unlock();
    const r = h.reveal('evm');
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(vector(OWN).accounts[0]!.evm.export);
    leave(h);
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(prkOf(OWN))).toBe(true);
    expect(h.page.moving.state).toBe(state);
    expect(r.secret.textContent).toBe('••••••••');
    expect(pageText()).not.toContain(vector(OWN).accounts[0]!.evm.export);
    // No timer of the old wallet is left to fire.
    advance(HOME_PRK_LIFETIME_MS + 1000);
    expect(h.page.moving.state).toBe(state);
  });

  it('D893: is erased on the browser’s Back, as on the way back; Forward shows the wallet’s page with the move closed, never the key', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('evm');
    pressEl(h, r.toggle);
    const key = vector(OWN).accounts[0]!.evm.export;
    expect(r.secret.textContent).toBe(key);
    h.win.history.back();
    await flush();
    // D895: "Move wallet" is a tab with its own entry: Back returns to Addresses, and leaving the tab locks the wallet.
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).toBe('addresses');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(prkOf(OWN))).toBe(true);
    expect(h.page.moving.state).toBe('closed');
    expect(r.secret.textContent).toBe('••••••••');
    expect(document.documentElement.outerHTML).not.toContain(key);
    // Forward: the wallet's page again, from memory, with the move flow collapsed; nothing is derived or read.
    h.win.history.forward();
    await flush();
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).toBe('move');
    expect(h.page.openScope).toBe(SCOPE);
    expect(h.page.moving.state).toBe('closed');
    expect(h.page.moving.holdsSecret).toBe(false);
    expectCollapsed();
    expect(document.documentElement.outerHTML).not.toContain(key);
    // No timer of the old wallet is left to fire, and the history entries hold nothing of it.
    advance(HOME_PRK_LIFETIME_MS + 1000);
    expect(h.page.moving.state).toBe('closed');
    for (const e of h.win.history.entries) expect(JSON.stringify(e.state ?? null)).toMatch(/^(null|"home:[A-Za-z0-9_-]{16}:[12]")$/u);
  });

  it('D893: the browser’s Back while the per-app sign-in is on its way drops it; an answer that comes after opens nothing', async () => {
    let release: (r: Response) => void = () => {};
    let pk1: string | null = null;
    const h = start({
      login: (body) => {
        pk1 = body.pk1 as string;
        return new Promise<Response>((r) => {
          release = r;
        });
      },
    });
    await h.toApp();
    await h.begin();
    await until(() => pk1 !== null, 'the derive to be sent');
    expect(h.page.moving.state).toBe('opening');
    h.win.history.back();
    await flush();
    expect(h.page.tab).toBe('addresses');
    const { response } = simulateMpc(pk1 as unknown as string, ckdAppId(HOME_ENV.signer, OWN), NET);
    release(json(200, { result: response, session: { scope_id: SCOPE, expires_at_ms: T0 + 1, max_uses: 1, used: 1 }, nearTx: 'tx', requestId: 'req_1' }));
    await h.page.idle();
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(h.page.moving.state).toBe('closed');
    // Forward after the answer: the page, collapsed, with nothing opened.
    h.win.history.forward();
    await flush();
    expect(h.page.view).toBe('wallet');
    expect(h.page.tab).toBe('move');
    expect(h.page.moving.holdsSecret).toBe(false);
    expectCollapsed();
  });

  it.each([
    // D901: another tab sends the browser back to the entry "Move wallet" was entered from (its popstate is the page's own).
    ['another tab (Addresses)', async (h: H) => {
      h.click('home-tab-addresses');
      await flush();
    }],
    ['another tab (Security)', async (h: H) => {
      h.click('home-tab-security');
      await flush();
    }],
    ['the browser’s Back', async (h: H) => {
      h.win.history.back();
      await flush();
    }],
    ['“Your wallets”', async (h: H) => {
      h.click('home-back');
      await flush();
    }],
    ['another tab, where the browser refused “Move wallet” its own entry', async (h: H) => {
      h.click('home-tab-security');
      await flush();
    }],
    // PR 130's review: the page can't send the browser back (`history.go` throws); the tab still opens, and locks.
    ['another tab, where the browser can’t go back', async (h: H) => {
      h.click('home-tab-addresses');
      await flush();
    }],
  ] as const)('D895, D901: leaving “Move wallet” by %s erases the opened key, from the page and from memory', async (name, leave) => {
    const h = start();
    if (name.includes('refused')) {
      // A browser that refuses the entry "Move wallet" would add (Safari's limit on calls): the tab still opens.
      const real = h.win.history.pushState.getMockImplementation()!;
      h.win.history.pushState.mockImplementation((data: unknown, unused: string, url?: string | null) => {
        if (typeof data === 'string' && data.endsWith(':2')) throw new Error('refused');
        return real(data, unused, url);
      });
    }
    if (name.includes('can’t go back'))
      h.win.history.go.mockImplementation(() => {
        throw new Error('refused');
      });
    await h.unlock();
    expect(h.page.tab).toBe('move');
    const r = h.reveal('evm');
    pressEl(h, r.toggle);
    const key = vector(OWN).accounts[0]!.evm.export;
    expect(r.secret.textContent).toBe(key);
    await leave(h);
    expect(h.page.tab).not.toBe('move');
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(prkOf(OWN))).toBe(true);
    expect(h.page.moving.state).toBe('closed');
    expect(r.secret.textContent).toBe('••••••••');
    expect(document.documentElement.outerHTML).not.toContain(key);
    expect(document.querySelector('#home-export .secret')).toBeNull();
    if (name.startsWith('another tab (')) {
      // D901: the tab chosen is on the entry "Move wallet" was entered from; Forward reaches "Move wallet" again,
      // collapsed, never the key; Back from there returns to the tab chosen.
      expect(h.win.history.index).toBe(1);
      h.win.history.forward();
      await flush();
      expect(h.page.tab).toBe('move');
      expect(h.page.moving.state).toBe('closed');
      expect(h.page.moving.holdsSecret).toBe(false);
      expectCollapsed();
      expect(document.documentElement.outerHTML).not.toContain(key);
      h.win.history.back();
      await flush();
      expect(h.page.tab).toBe(name.includes('Addresses') ? 'addresses' : 'security');
    }
    if (name.includes('can’t go back')) {
      // "Move wallet"'s entry now shows Addresses; entering "Move wallet" again takes it back, adding nothing.
      expect(h.win.history.entries).toHaveLength(3);
      h.click('home-tab-move');
      expect(h.win.history.entries).toHaveLength(3);
      expect(h.page.moving.state).toBe('closed');
      expectCollapsed();
      expect(document.documentElement.outerHTML).not.toContain(key);
    }
    if (name.includes('refused')) {
      // No entry of its own: nothing was added for "Move wallet" or the tab, and Back from the tab leaves the wallet.
      expect(h.win.history.entries).toHaveLength(2);
      h.win.history.back();
      await flush();
      expect(h.page.view).toBe('front');
    }
  });

  it('collapsed, the section has the devices section’s shape; Close collapses it and gives focus back to its button', async () => {
    const h = start();
    await h.toApp();
    expectCollapsed();
    const root = document.getElementById('home-export')!;
    expect(root.getAttribute('aria-labelledby')).toBe('home-export-title');
    // A secondary button, not the primary (the devices section's shape).
    expect(root.querySelector('#home-export-open')?.className).toBe('jp-btn jp-btn-secondary');
    expect(document.getElementById('home-export-start')).toBeNull();
    h.click('home-export-open');
    expect(document.activeElement?.id).toBe('home-export-title');
    expect(document.getElementById('home-export-start')).not.toBeNull();
    h.click('home-export-close');
    expectCollapsed();
    expect(document.activeElement?.id).toBe('home-export-open');
  });

  it('coming back to the app’s page starts collapsed again, with nothing kept', async () => {
    const h = start();
    await h.unlock();
    h.click('home-back');
    (document.querySelector('.home-row[data-scope]') as HTMLElement).click();
    expect(h.page.moving.state).toBe('closed');
    expectCollapsed();
  });

  it('an answer that arrives after the user left opens nothing', async () => {
    let release: (r: Response) => void = () => {};
    let pk1: string | null = null;
    const h = start({
      login: (body) => {
        pk1 = body.pk1 as string;
        return new Promise<Response>((r) => {
          release = r;
        });
      },
    });
    await h.toApp();
    await h.begin();
    await until(() => pk1 !== null, 'the derive to be sent');
    expect(h.page.moving.state).toBe('opening');
    h.click('home-back');
    const { response } = simulateMpc(pk1 as unknown as string, ckdAppId(HOME_ENV.signer, OWN), NET);
    release(json(200, { result: response, session: { scope_id: SCOPE, expires_at_ms: T0 + 1, max_uses: 1, used: 1 }, nearTx: 'tx', requestId: 'req_1' }));
    await h.page.idle();
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(h.page.moving.state).toBe('closed');
    expect(document.getElementById('home-export')).toBeNull();
    // And the same if the user comes back to the app before the answer does.
  });

  it('writes nothing to storage, the address or the console, and its messages carry no secret', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('stellar');
    pressEl(h, r.toggle);
    pressEl(h, r.copy);
    await tick();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(h.win.replaced).toEqual([]);
    expect(h.win.location.assigned).toEqual([]);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    const want = vector(OWN);
    const secrets = [want.accounts[0]!.stellar.export, want.accounts[0]!.evm.export, want.prkHex, want.sHex, want.accounts[0]!.stellar.seedHex];
    const posted = JSON.stringify(h.children.flatMap((c) => c.received), (_k, v) => (v instanceof Uint8Array ? hex(v) : v));
    const requests = h.fetches.map((f) => `${f.url.href} ${f.header ?? ''} ${f.body ? new TextDecoder().decode(f.body) : ''}`).join('\n');
    for (const s of secrets) {
      expect(posted).not.toContain(s);
      expect(requests).not.toContain(s);
    }
    // The chain key the page derives is the vault's own function of the secret.
    expect(hex(chainPrivateKey(Uint8Array.from(Buffer.from(want.prkHex, 'hex')), 'stellar', 0))).toBe(want.accounts[0]!.stellar.seedHex);
  });
});

/** A stand-in ResizeObserver: tests set an element's height and say it changed. */
class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(private readonly cb: ResizeObserverCallback) {
    FakeResizeObserver.all.push(this);
  }
  observe(el: Element): void {
    this.targets.add(el);
    this.cb([{ target: el } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(el: Element): void {
    this.targets.delete(el);
  }
  disconnect(): void {
    this.targets.clear();
  }
}

/** `el` is now `height` px tall, and every observer watching it hears so. */
function resize(el: Element, height: number): void {
  el.getBoundingClientRect = () => ({ height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  for (const ro of FakeResizeObserver.all) if (ro.targets.has(el)) (ro as unknown as { cb: ResizeObserverCallback }).cb([{ target: el } as ResizeObserverEntry], ro as unknown as ResizeObserver);
}

describe('D888: a change of layout around the move flow starts the guard over', () => {
  const realRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  beforeEach(() => {
    FakeResizeObserver.all = [];
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  });
  afterEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = realRO;
  });

  /** The pointer moves (the guard arms) and nothing more. */
  const arm = (h: H): void => {
    pointerX += 7;
    h.win.dispatch('pointermove', { pointerType: 'mouse', movementX: 3, movementY: 1, clientX: pointerX, clientY: 10 });
  };
  /** A press that lands where the pointer already is: no new movement before it. */
  const land = (h: H, id: string): void => {
    h.win.dispatch('pointerdown', { pointerType: 'mouse', clientX: pointerX, clientY: 10 });
    document.getElementById(id)?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  };
  /** At Continue, the word typed and the guard armed. */
  const armedAtContinue = (h: H): void => {
    h.click('home-export-stellar');
    h.type(EXPORT_CONFIRMATION);
    arm(h);
    expect((document.getElementById('home-export-continue') as HTMLButtonElement).disabled).toBe(false);
  };

  it('with nothing changed, a press after the arming acts (the baseline)', async () => {
    const h = start();
    await h.unlock();
    armedAtContinue(h);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });

  it('the top bar’s height changes: Continue is off again and a press that lands does nothing; a new arming gesture works', async () => {
    const h = start();
    await h.unlock();
    armedAtContinue(h);
    resize(document.querySelector('header.home-top') as HTMLElement, 140);
    expect((document.getElementById('home-export-continue') as HTMLButtonElement).disabled).toBe(true);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
    // The bar's height is written to the root, for focus scrolling and a phone's toasts.
    expect(document.documentElement.style.getPropertyValue('--home-bar-h')).toBe('140px');
  });

  it('a part above the move flow changes height (D895: the wallet’s tabs, the head above them): the same', async () => {
    const h = start();
    await h.unlock();
    armedAtContinue(h);
    resize(document.querySelector('.home-tabs') as HTMLElement, 96);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });

  it('D893: a resize of another height than the page’s change noted is handled by step 1’s rule, never with the note', async () => {
    const h = start();
    await h.unlock();
    const header = document.querySelector('header.home-top') as HTMLElement;
    resize(header, 125);
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 });
    window.dispatchEvent(new Event('scroll'));
    header.getBoundingClientRect = () => ({ height: 281, width: 0, top: 0, left: 0, right: 0, bottom: 281, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    advance(13 * 60_000 + 1000);
    // The browser anchored (+156) and reported it; the resize then reports another height (a font swap meanwhile).
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 756 });
    window.dispatchEvent(new Event('scroll'));
    resize(header, 290);
    expect(scrollBy).toHaveBeenCalledWith(0, 165);
  });

  it('D893: everything above the move flow is watched, whatever it is (the way back, the details, a part added later)', async () => {
    const h = start();
    await h.unlock();
    armedAtContinue(h);
    resize(document.getElementById('home-back') as HTMLElement, 60);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    arm(h);
    resize(document.querySelector('.home-app-details') as HTMLElement, 900);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    // The move flow's own section isn't watched (its screens start the guard themselves).
    arm(h);
    resize(document.getElementById('home-export') as HTMLElement, 700);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });

  it.each([
    ['a browser that anchors (Chromium, Firefox): its own scroll event comes before the resize, and the page adds nothing', true, null],
    ['a browser that doesn’t (WebKit): the page scrolls by the whole change', false, 156],
    ['a person who scrolled before a late resize (PR 116’s review): the page never undoes their scroll', 'person', null],
  ] as const)('D893: the notice grows a bar that scrolls with the page, with %s', async (_, anchors, scrolled) => {
    const h = start();
    await h.unlock();
    const header = document.querySelector('header.home-top') as HTMLElement;
    resize(header, 125);
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    const scrollTo = (y: number): void => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
      window.dispatchEvent(new Event('scroll'));
    };
    scrollTo(600);
    // The notice comes; laid out, the bar is 281 px.
    header.getBoundingClientRect = () => ({ height: 281, width: 0, top: 0, left: 0, right: 0, bottom: 281, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    advance(13 * 60_000 + 1000);
    expect(document.getElementById('home-ending')).not.toBeNull();
    if (anchors === true) scrollTo(756);
    if (anchors === 'person') scrollTo(700);
    resize(header, 281);
    if (scrolled === null) expect(scrollBy).not.toHaveBeenCalled();
    else expect(scrollBy).toHaveBeenCalledWith(0, scrolled);
  });

  /** Puts `el` at `top` in the window (with the page scrolled `scrollY`), as layout would. */
  const placeAt = (el: Element, top: number, scrollY = 0): void => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: scrollY });
    el.getBoundingClientRect = () => ({ top, left: 20, right: 120, bottom: top + 40, width: 100, height: 40, x: 20, y: top, toJSON: () => ({}) }) as DOMRect;
  };
  afterEach(() => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  });

  it('the catch-all: Continue moved in the page by something nobody watches, between the arming and the press: the press does nothing; a fresh gesture works', async () => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    const h = start();
    await h.unlock();
    const go = () => document.getElementById('home-export-continue') as HTMLButtonElement;
    h.click('home-export-stellar');
    placeAt(go(), 600);
    h.type(EXPORT_CONFIRMATION);
    arm(h);
    expect(go().disabled).toBe(false);
    // Something above it (no observer sees it) pushes it 50 px down.
    placeAt(go(), 650);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    expect(go().disabled).toBe(true);
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });

  it('the catch-all ignores plain scrolling: the same place in the page, another place in the window, and the press acts', async () => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    const h = start();
    await h.unlock();
    const go = () => document.getElementById('home-export-continue') as HTMLButtonElement;
    h.click('home-export-stellar');
    placeAt(go(), 600, 0);
    h.type(EXPORT_CONFIRMATION);
    arm(h);
    // The page scrolled 250 px: Continue is 250 px higher in the window, at the same place in the page.
    placeAt(go(), 350, 250);
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });

  it('a bar that scrolls with the page grows above what is in view: the page scrolls by what the browser’s anchoring didn’t; not when scrolled above the bar’s end, and never with a stuck bar', async () => {
    const h = start();
    await h.toApp();
    const header = document.querySelector('header.home-top') as HTMLElement;
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    /** The page scrolled to `y` (the browser says so with a scroll event). */
    const scrolled = (y: number): void => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
      window.dispatchEvent(new Event('scroll'));
    };
    scrolled(900);
    resize(header, 100);
    scrollBy.mockClear();
    // No anchoring (WebKit): the page hasn't moved, so it scrolls by the bar's whole change.
    resize(header, 140);
    expect(scrollBy).toHaveBeenCalledWith(0, 40);
    resize(header, 120);
    expect(scrollBy).toHaveBeenLastCalledWith(0, -20);
    // Anchoring that did its part (Chromium, Firefox): the browser already scrolled by the change; nothing more.
    scrollBy.mockClear();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 960 });
    resize(header, 180);
    expect(scrollBy).not.toHaveBeenCalled();
    // Scrolled to the top: the bar is in view, nothing to keep in place.
    scrolled(30);
    resize(header, 200);
    expect(scrollBy).not.toHaveBeenCalled();
    // A stuck bar (a desktop): content must move out from under it.
    scrolled(900);
    const real = window.getComputedStyle;
    window.getComputedStyle = ((el: Element) => (el === header ? ({ position: 'sticky' } as CSSStyleDeclaration) : real(el))) as typeof window.getComputedStyle;
    try {
      resize(header, 260);
      expect(scrollBy).not.toHaveBeenCalled();
    } finally {
      window.getComputedStyle = real;
    }
    expect(h.page.stage).toBe('signed_in');
  });

  it('the warning and the end keep the same space in the bar (the longest of their sentences)', async () => {
    const h = start();
    await h.toApp();
    advance(13 * 60_000);
    const sizes = (id: string) => [...(document.getElementById(id)?.querySelectorAll('.home-banner-text > .sizer') ?? [])].map((x) => x.textContent);
    const ending = sizes('home-ending');
    expect(ending).toHaveLength(3);
    advance(2 * 60_000);
    expect(sizes('home-ended')).toEqual(ending);
    expect(document.querySelector('#home-ended .home-banner-text > p')?.textContent).toBe('Your sign-in to Passport Home has ended. Everything on screen stays. To load anything new, sign in again.');
  });

  /** Signed in to Home with a Google token that ends in 2.5 minutes (its notice in 30 s), on the app's page. */
  const toAppShort = async (h: H): Promise<void> => {
    await h.page.idle();
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild, 'the Home sign-in to be prepared');
    await h.answer({ exp: Math.floor(now / 1000) + 150 }, CLIENT_ID);
    await h.page.idle();
    (document.querySelector('.home-row[data-scope]') as HTMLElement).click();
  };

  it('the sign-in’s notice appears while Show key is armed (no ResizeObserver: the page’s own trigger): a press that lands shows nothing', async () => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    const h = start();
    await toAppShort(h);
    await h.open();
    expect(h.page.moving.state).toBe('unlocked');
    const { toggle, secret } = h.reveal('stellar');
    arm(h);
    expect(toggle.disabled).toBe(false);
    expect(h.page.session).toBe('active');
    advance(31_000);
    expect(h.page.session).toBe('ending');
    expect(document.getElementById('home-ending')).not.toBeNull();
    expect(toggle.disabled).toBe(true);
    h.win.dispatch('pointerdown', { pointerType: 'mouse', clientX: pointerX, clientY: 10 });
    toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(secret.hasAttribute('data-shown')).toBe(false);
    // A new arming gesture, then the press: it shows.
    pressEl(h, toggle);
    expect(secret.hasAttribute('data-shown')).toBe(true);
  });

  it('a sign-in again refused at once (the browser blocks its window) is said in the bar and starts it over', async () => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
    const h = start();
    await toAppShort(h);
    await h.open();
    advance(31_000);
    armedAtContinue(h);
    h.win.openResult = null;
    h.click('home-sign-in-again');
    expect(document.getElementById('home-renew-problem')?.closest('#home-banner')).not.toBeNull();
    land(h, 'home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });
});

describe('the guard and the auto-hide', () => {
  it('Continue needs the typed word and a guarded click; a click carried over does nothing', async () => {
    const h = start();
    await h.unlock();
    h.click('home-export-stellar');
    expect(h.page.moving.state).toBe('confirm');
    expect(pageText()).toContain(EXPORT_WARNING);
    const go = document.getElementById('home-export-continue') as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    // D878: the line under Continue, empty until the word is typed, then what to do while the guard holds it.
    const hint = () => document.querySelector('#home-export p.guard-hint') ?? document.querySelector('p.guard-hint');
    expect(hint()?.closest('.guard-hint-box')?.previousElementSibling?.contains(go)).toBe(true);
    expect(hint()?.textContent).toBe('');
    h.type(EXPORT_CONFIRMATION);
    expect(go.disabled).toBe(true);
    expect(hint()?.textContent).toBe('Continue turns on when you move your mouse.');
    // Typed, but no arming gesture yet: a click in place doesn't act.
    h.still('home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.type('export');
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.type(EXPORT_CONFIRMATION);
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
  });

  it('the export pattern (D765): three steps, and Show key (the only danger button) waits for the user to tick the box', async () => {
    const h = start();
    await h.toApp();
    const steps = () => [...document.querySelectorAll('#home-export .export-steps > [role="listitem"]')].map((s) => `${s.textContent}:${s.className || '-'}`);
    // Collapsed: no steps yet; expanded, the first step.
    expect(steps()).toEqual([]);
    h.click('home-export-open');
    expect(steps()).toEqual(['Verify:now', 'Understand:-', 'Export:-']);
    h.click('home-export-close');
    await h.open();
    expect(h.page.moving.state).toBe('unlocked');
    expect(steps()).toEqual(['Verify:done', 'Understand:now', 'Export:-']);
    h.click('home-export-stellar');
    expect(steps()).toEqual(['Verify:done', 'Understand:now', 'Export:-']);
    expect(document.querySelector('#home-export .reveal-ack')).toBeNull();
    expect(document.querySelector('#home-export .jp-btn-danger')).toBeNull();
    h.type(EXPORT_CONFIRMATION);
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
    expect(steps()).toEqual(['Verify:done', 'Understand:done', 'Export:now']);
    const section = document.getElementById('home-export')!;
    expect(section.querySelector('[aria-current="step"]')?.textContent).toBe('Export');
    const toggle = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Show key') as HTMLButtonElement;
    const box = section.querySelector('.reveal-ack input[type="checkbox"]') as HTMLInputElement;
    const secret = section.querySelector('.secret') as HTMLElement;
    expect([...section.querySelectorAll('.jp-btn-danger')]).toEqual([toggle]);
    // Unticked: even a guarded click shows nothing.
    pressEl(h, toggle);
    expect(secret.textContent).toBe('••••••••');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    pressEl(h, toggle);
    expect(secret.textContent).toBe(vector(OWN).accounts[0]!.stellar.export);
    // Unticking hides it again.
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(secret.textContent).toBe('••••••••');
    expect(toggle.disabled).toBe(true);
  });

  it('Show key and Copy key need a guarded click each; the key hides after 60 s, on blur, and before printing', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('stellar');
    const key = vector(OWN).accounts[0]!.stellar.export;
    expect(r.secret.textContent).toBe('••••••••');
    expect(r.secret.getAttribute('translate')).toBe('no');
    expect(r.secret.closest('[aria-live]')).toBeNull();
    r.toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(r.secret.textContent).toBe('••••••••');
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(key);
    expect(r.toggle.textContent).toBe('Hide key');
    advance(EXPORT_SHOW_MS - 1);
    expect(r.secret.textContent).toBe(key);
    advance(1);
    expect(r.secret.textContent).toBe('••••••••');
    expect(r.toggle.textContent).toBe('Show key');
    expect(h.page.moving.holdsSecret).toBe(true);
    for (const event of ['blur', 'beforeprint']) {
      pressEl(h, r.toggle);
      expect(r.secret.textContent, event).toBe(key);
      h.win.dispatch(event);
      expect(r.secret.textContent, event).toBe('••••••••');
      h.win.dispatch('focus');
    }
    // Hide never waits for the guard.
    pressEl(h, r.toggle);
    r.toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(r.secret.textContent).toBe('••••••••');
  });

  it('Copy key writes the key to the clipboard without putting it in the page, and blanks it 60 s later', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('evm');
    const key = vector(OWN).accounts[0]!.evm.export;
    r.copy.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(h.clipboardWrites).toEqual([]);
    pressEl(h, r.copy);
    await tick();
    expect(h.clipboardWrites).toEqual([key]);
    expect(pageText()).not.toContain(key);
    expect(r.copy.textContent).toBe('Copied');
    advance(EXPORT_CLIPBOARD_CLEAR_MS);
    await tick();
    expect(h.clipboardWrites).toEqual([key, '']);
  });

  it('a copied key is blanked when the wallet locks, and the page says so when it can’t copy', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('stellar');
    pressEl(h, r.copy);
    await tick();
    h.click('home-export-lock');
    await tick();
    expect(h.clipboardWrites.at(-1)).toBe('');

    resetDom();
    const g = start({ clipboard: null });
    await g.unlock();
    const s = g.reveal('stellar');
    pressEl(g, s.copy);
    expect(document.querySelector('#home-export .copy-status')?.textContent).toContain('Copy isn’t available here');
  });
});

describe('words and source', () => {
  it('the availability sentence mentions the move only where the page offers it', () => {
    expect(coverageText('shared', true, true).detail).toContain('You can also move it to another wallet app');
    expect(coverageText('partner_client', true, true).detail).toContain('To avoid that, you can move it to another wallet app, under “Move wallet”.');
    for (const [coverage, mine, canMove] of [['shared', true, false], ['exit', true, false], ['shared', false, true], ['none', true, true], ['unknown', true, true]] as const) {
      expect(coverageText(coverage, mine, canMove).detail, `${coverage} ${mine} ${canMove}`).not.toMatch(/move/u);
    }
    expect(coverageText('shared', true, true).badge).toBe('Safe if the app closes');
  });

  it('the route: shared and the app’s own clients; never for a linked app that isn’t the user’s', () => {
    const s = (over: Record<string, unknown>) => ({ scopeId: SCOPE, mine: true, coverage: 'shared', googleClientId: 'c', supportId: null, addresses: [], apps: [], ...over }) as never;
    expect(homeExportRoute(s({}), null, false)).toEqual({ clientId: 'c', kind: 'shared' });
    expect(homeExportRoute(s({ coverage: 'partner_client' }), null, false)).toEqual({ clientId: 'c', kind: 'own' });
    expect(homeExportRoute(s({ coverage: 'hana_client', googleClientId: null }), null, false)).toBe('none');
    expect(homeExportRoute(s({ mine: false }), null, true)).toBe('link');
    expect(homeExportRoute(s({ mine: true }), null, true)).toBe('link');
  });

  it('home-export.ts stores nothing, logs nothing, never touches the URL or the network directly, and posts only its parameters', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'auth', 'home-export.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '');
    for (const banned of [/localStorage/u, /sessionStorage/u, /indexedDB/u, /document\.cookie/u, /\bconsole\./u, /\bfetch\(/u, /XMLHttpRequest/u, /sendBeacon/u, /location\.(?:href|hash|assign|replace)/u, /history\./u, /WebSocket/u, /innerHTML/u]) {
      expect(source, String(banned)).not.toMatch(banned);
    }
    expect([...source.matchAll(/\.postMessage\(([\s\S]*?), env\.authOrigin\)/gu)].map((m) => m[1]!.trim())).toEqual(['r.params']);
    // The export string is made in one place, from a key zeroed in the same call, and handed only to the reveal.
    expect([...source.matchAll(/^.*exportString\(.*$/gmu)].map((m) => m[0].trim())).toEqual(['return exportString(c, key);']);
    expect(source).toMatch(/const key = chainPrivateKey\(prk, c, 0\);\s+try \{\s+return exportString\(c, key\);\s+\} finally \{\s+key\.fill\(0\);/u);
  });
});

// ---- NEAR (D779–D782) ----

describe('NEAR: the third key of the opened wallet (D779)', () => {
  const notes = homeExportNearNotes('testnet');
  const notesShown = (): string[] => [...document.querySelectorAll('#home-export-near-notes li')].map((li) => li.textContent ?? '');

  it('for an identity’s own path: the frozen NEAR vector’s account and key, from the same one derive', async () => {
    const h = start();
    await h.unlock();
    const want = nearVector(OWN);
    expect(document.getElementById('home-export-address-near')?.textContent).toBe(want.accountId);
    // Stellar, EVM, then NEAR, as the app's page lists them.
    expect([...document.querySelectorAll('#home-export-addresses .home-address-label')].map((x) => x.textContent)).toEqual(['Stellar', 'Ethereum-style (Ethereum and similar networks)', 'NEAR']);
    expect([...document.querySelectorAll('#home-export .actions button')].map((b) => [b.id, b.textContent])).toEqual([
      ['home-export-stellar', 'Stellar key'],
      ['home-export-evm', 'Ethereum-style key'],
      ['home-export-near', 'NEAR key'],
      ['home-export-lock', 'Lock now'],
    ]);
    expect(pageText()).toContain('the NEAR key for a NEAR wallet app');
    const r = h.reveal('near');
    expect(h.page.moving.chain).toBe('near');
    expect(document.getElementById('home-export-title')?.textContent).toBe('Your NEAR key');
    expect(document.querySelector('#home-export .account code')?.textContent).toBe(want.accountId);
    // Watched from here: opening the wallet already zeroed the seed it worked the address out with.
    zeroed.clear();
    keyBuffers.length = 0;
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(want.export);
    expect(addressOfExport('near', r.secret.textContent as string)).toBe(want.accountId);
    // The very buffer the key was made from is all zeros once Show returned.
    expect(keyBuffers).toHaveLength(1);
    expect(keyBuffers[0]!.length).toBe(32);
    expect(keyBuffers[0]!.every((b) => b === 0)).toBe(true);
    // The NEAR seed lived only inside that Show (the 64-byte seed ‖ public key buffer too).
    expect(zeroed.has(want.seedHex)).toBe(true);
    expect([...zeroed].some((z) => z.startsWith(want.seedHex) && z.length === 128)).toBe(true);
    expect(h.logins()).toHaveLength(1);
  });

  it('for a linked member: the account root’s NEAR account and key, never the member’s own', async () => {
    const h = start({ identity: member, chainPath: ROOT, scopes: [mineScope({ addresses: [{ chain: 'stellar', address: vector(ROOT).accounts[0]!.stellar.address }] })] });
    await h.unlock();
    const want = nearVector(ROOT);
    expect(want.accountId).not.toBe(nearVector(OWN).accountId);
    expect(document.getElementById('home-export-address-near')?.textContent).toBe(want.accountId);
    const r = h.reveal('near');
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(want.export);
  });

  it('an account Hana has no NEAR record of (an SDK before 0.4.0) still opens, with no mismatch, and the page lists it as the wallet’s', async () => {
    const h = start();
    await h.unlock();
    expect(document.getElementById('home-export-mismatch')).toBeNull();
    expect(document.getElementById('home-export-address-near')?.textContent).toBe(nearVector(OWN).accountId);
  });

  it('the NEAR screens say what is true of NEAR alone, after the shared warning; the Stellar and EVM screens don’t', async () => {
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain('This key is the NEAR account itself');
    expect(notes[0]).toContain('full control of the account');
    expect(notes[1]).toContain('Choose NEAR’s test network (“testnet”) in the other wallet app');
    expect(notes[1]).toContain('doesn’t exist on NEAR yet');
    expect(notes[2]).toContain('Journear pays NEAR network fees only for a few actions it has approved');
    expect(notes[2]).toContain('only in apps that use Journear Passport');
    expect(notes.join(' ')).not.toMatch(/\bHana\b/u);
    const h = start();
    await h.unlock();
    for (const c of ['stellar', 'evm'] as const) {
      h.click(`home-export-${c}`);
      expect(document.getElementById('home-export-near-notes'), c).toBeNull();
      expect(pageText(), c).not.toContain('NEAR account itself');
      h.click('home-export-back');
    }
    h.click('home-export-near');
    expect(h.page.moving.state).toBe('confirm');
    expect(notesShown()).toEqual([...notes]);
    // The warning every chain gets comes first, then NEAR's notes, then the typed word.
    const section = document.getElementById('home-export')!;
    const order = [...section.querySelectorAll('.warn, #home-export-near-notes, label')].map((x) => (x.id === 'home-export-near-notes' ? 'notes' : x.tagName === 'LABEL' ? 'label' : 'warn'));
    expect(order).toEqual(['warn', 'notes', 'label']);
    expect(section.querySelector('.warn')?.textContent).toBe(EXPORT_WARNING);
    // And on the reveal, beside the key.
    h.type(EXPORT_CONFIRMATION);
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
    expect(notesShown()).toEqual([...notes]);
    // The notes are fixed words: no link, no markup, no address of anyone's.
    expect(document.querySelectorAll('#home-export-near-notes a, #home-export-near-notes code')).toHaveLength(0);
  });

  it('the export pattern for NEAR: the three steps, the notes as an info alert on steps 2 and 3, and Show key and Copy key wait for the box', async () => {
    const h = start();
    await h.unlock();
    const section = document.getElementById('home-export')!;
    const steps = () => [...section.querySelectorAll('.export-steps > [role="listitem"]')].map((x) => `${x.textContent}:${x.className || '-'}`);
    // Step 2, the choice: no notes yet (they belong to NEAR's own screens).
    expect(steps()).toEqual(['Verify:done', 'Understand:now', 'Export:-']);
    expect(document.getElementById('home-export-near-notes')).toBeNull();
    h.click('home-export-near');
    // Step 2, NEAR's confirmation: the danger alert, then NEAR's info alert, no checkbox or danger button yet.
    expect(steps()).toEqual(['Verify:done', 'Understand:now', 'Export:-']);
    const notesEl = () => document.getElementById('home-export-near-notes')!;
    expect(notesEl().className).toContain('jp-alert-info');
    expect(notesEl().querySelector('b')?.textContent).toBe(HOME_EXPORT_NEAR_NOTES_TITLE);
    expect(section.querySelectorAll('.jp-alert-danger')).toHaveLength(1);
    expect(section.querySelector('.reveal-ack')).toBeNull();
    expect(section.querySelector('.jp-btn-danger')).toBeNull();
    expect(section.querySelector('.jp-kv.account code')?.textContent).toBe(nearVector(OWN).accountId);
    h.type(EXPORT_CONFIRMATION);
    h.press('home-export-continue');
    // Step 3: the notes again, the box, and Show key the only danger button.
    expect(steps()).toEqual(['Verify:done', 'Understand:done', 'Export:now']);
    expect(notesEl().querySelectorAll('li')).toHaveLength(3);
    const toggle = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Show key') as HTMLButtonElement;
    const copy = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Copy key') as HTMLButtonElement;
    const box = section.querySelector('.reveal-ack input[type="checkbox"]') as HTMLInputElement;
    const secret = section.querySelector('.secret') as HTMLElement;
    expect([...section.querySelectorAll('.jp-btn-danger')]).toEqual([toggle]);
    // Unticked: even guarded clicks show and copy nothing.
    pressEl(h, toggle);
    pressEl(h, copy);
    await tick();
    expect(secret.textContent).toBe('••••••••');
    expect(h.clipboardWrites).toEqual([]);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    pressEl(h, toggle);
    expect(secret.textContent).toBe(nearVector(OWN).export);
    // Unticking hides it, and the buttons wait again.
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(secret.textContent).toBe('••••••••');
    expect(toggle.disabled).toBe(true);
    expect(copy.disabled).toBe(true);
    // Locking ends the reveal: the box is unticked and disabled.
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    h.click('home-export-lock');
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
  });

  it('Continue needs the typed word and a guarded click, as for the other chains', async () => {
    const h = start();
    await h.unlock();
    h.click('home-export-near');
    const go = document.getElementById('home-export-continue') as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    h.type(EXPORT_CONFIRMATION);
    h.still('home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.type('export');
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('confirm');
    h.type(EXPORT_CONFIRMATION);
    h.press('home-export-continue');
    expect(h.page.moving.state).toBe('reveal');
    expect(document.querySelector('.secret')?.textContent).toBe('••••••••');
  });

  it('the key hides after 60 s and on blur; Copy writes it without putting it in the page and blanks it', async () => {
    const h = start();
    await h.unlock();
    const key = nearVector(OWN).export;
    const r = h.reveal('near');
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(key);
    advance(EXPORT_SHOW_MS);
    expect(r.secret.textContent).toBe('••••••••');
    pressEl(h, r.toggle);
    h.win.dispatch('blur');
    expect(r.secret.textContent).toBe('••••••••');
    h.win.dispatch('focus');
    pressEl(h, r.copy);
    await tick();
    expect(h.clipboardWrites).toEqual([key]);
    expect(pageText()).not.toContain(key);
    advance(EXPORT_CLIPBOARD_CLEAR_MS);
    await tick();
    expect(h.clipboardWrites).toEqual([key, '']);
  });

  it.each([
    ['Lock now', (h: H) => h.click('home-export-lock'), 'ended'],
    ['going back to the list', (h: H) => h.click('home-back'), 'closed'],
    ['the page going away (pagehide)', (h: H) => h.win.dispatch('pagehide'), 'closed'],
  ] as const)('is erased on %s with the NEAR key shown', async (_, leave, state) => {
    const h = start();
    await h.unlock();
    const r = h.reveal('near');
    pressEl(h, r.toggle);
    leave(h);
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(vector(OWN).prkHex)).toBe(true);
    expect(h.page.moving.state).toBe(state);
    expect(h.page.moving.chain).toBeNull();
    expect(r.secret.textContent).toBe('••••••••');
    expect(pageText()).not.toContain(nearVector(OWN).export);
  });

  it('is erased 5 minutes after the derive; the NEAR button then does nothing', async () => {
    const h = start();
    await h.unlock();
    const near = document.getElementById('home-export-near') as HTMLButtonElement;
    advance(HOME_PRK_LIFETIME_MS);
    expect(h.page.moving.state).toBe('ended');
    near.click();
    expect(h.page.moving.state).toBe('ended');
    expect(document.querySelector('.secret')).toBeNull();
  });

  it('a deadline passed while the timers ran late: pressing NEAR key erases the wallet and shows nothing (expired())', async () => {
    const h = start();
    await h.unlock();
    // The server clock passes the 5 minutes; no timer has fired yet (a sleeping laptop, a throttled tab).
    now += HOME_PRK_LIFETIME_MS;
    expect(h.page.moving.holdsSecret).toBe(true);
    h.click('home-export-near');
    expect(h.page.moving.state).toBe('ended');
    expect(h.page.moving.chain).toBeNull();
    expect(h.page.moving.holdsSecret).toBe(false);
    expect(zeroed.has(vector(OWN).prkHex)).toBe(true);
    expect(document.getElementById('home-export-ended')?.textContent).toBe(HOME_EXPORT_END_TEXT.expired);
    expect(document.getElementById('home-export-confirm')).toBeNull();
    expect(document.getElementById('home-export-near-notes')).toBeNull();
    expect(document.querySelector('.secret')).toBeNull();
  });

  it('Show key and Copy key on the NEAR key do nothing on a click the guard didn’t arm', async () => {
    const h = start();
    await h.unlock();
    const r = h.reveal('near');
    // A click with no arming gesture on this screen (a carried-over or scripted click).
    r.toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    r.copy.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await tick();
    expect(r.secret.textContent).toBe('••••••••');
    expect(r.toggle.textContent).toBe('Show key');
    expect(h.clipboardWrites).toEqual([]);
    expect(pageText()).not.toContain(nearVector(OWN).export);
    // The same buttons, armed, do act (so the clicks above were refused, not lost).
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe(nearVector(OWN).export);
    pressEl(h, r.toggle);
    expect(r.secret.textContent).toBe('••••••••');
    // Armed and enabled now, a keyboard click (detail 0) with no keydown of its own after the arming gesture, and no
    // dwell on the button, still does nothing: the guard is checked at the click, not only through `disabled`.
    expect(r.toggle.disabled).toBe(false);
    r.toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    r.copy.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    await tick();
    expect(r.secret.textContent).toBe('••••••••');
    expect(h.clipboardWrites).toEqual([]);
  });

  it('writes nothing to storage, the address or the console; no message or request carries the NEAR key or its seed', async () => {
    const h = start();
    await h.unlock();
    const selfPost = vi.spyOn(window, 'postMessage');
    const parentPost = window.parent === window ? selfPost : vi.spyOn(window.parent, 'postMessage');
    const opener = remoteWindow();
    (h.win as { opener: Window | null }).opener = opener as unknown as Window;
    const r = h.reveal('near');
    pressEl(h, r.toggle);
    pressEl(h, r.copy);
    await tick();
    // No attribute anywhere in the document carries it (only the box's text node does, while shown).
    const want0 = nearVector(OWN);
    const attrs = [...document.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((a) => `${a.name}=${a.value}`)).join('\n');
    for (const s of [want0.export, want0.export.slice('ed25519:'.length), want0.seedHex]) expect(attrs).not.toContain(s);
    expect(r.secret.textContent).toBe(want0.export);
    // Nothing is posted to the page itself, its parent or an opener.
    expect(selfPost).not.toHaveBeenCalled();
    expect(parentPost).not.toHaveBeenCalled();
    expect(opener.postMessage).not.toHaveBeenCalled();
    // And in the source: the one postMessage is the sign-in child's parameters (no window.postMessage, parent, opener
    // or top), and no attribute is set from anything but fixed words and ids.
    const source = readFileSync(join(process.cwd(), 'src', 'auth', 'home-export.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '');
    expect([...source.matchAll(/postMessage\(/gu)]).toHaveLength(1);
    expect(source).toMatch(/child\.postMessage\(r\.params, env\.authOrigin\)/u);
    expect(source).not.toMatch(/\b(?:parent|opener|top)\b\s*[?.]/u);
    expect(source).not.toMatch(/setAttribute|\.dataset/u);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(h.win.replaced).toEqual([]);
    expect(h.win.location.assigned).toEqual([]);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    const want = nearVector(OWN);
    const base58 = want.export.slice('ed25519:'.length);
    const posted = JSON.stringify(h.children.flatMap((c) => c.received), (_k, v) => (v instanceof Uint8Array ? hex(v) : v));
    const requests = h.fetches.map((f) => `${f.url.href} ${f.header ?? ''} ${f.body ? new TextDecoder().decode(f.body) : ''}`).join('\n');
    for (const s of [want.export, base58, want.seedHex]) {
      expect(posted).not.toContain(s);
      expect(requests).not.toContain(s);
    }
    // The Home derive is the same request whichever key is shown: no chain label is sent (its event's chain stays null).
    const body = JSON.parse(new TextDecoder().decode(h.logins()[0]!.body as Uint8Array)) as Record<string, unknown>;
    expect('exportChain' in body).toBe(false);
    // The NEAR key the page derives is the vault's own function of the secret.
    expect(hex(chainPrivateKey(Uint8Array.from(Buffer.from(vector(OWN).prkHex, 'hex')), 'near', 0))).toBe(want.seedHex);
  });
});

// ---- H10: the exit client and email ----

const EXIT = 'hana-exit.apps.googleusercontent.com';
/** A wallet's addresses for `path`, as the vault works them out from the MPC's answer (core's own derivation). */
const addressesOf = (path: string) => deriveAddresses(extractPrk(simulateMpc(newAppKey().publicKey.AppPublicKeyPV.pk1, ckdAppId(HOME_ENV.signer, path), NET).expected), 0);

describe('H10: Google through the exit client (D490, D491)', () => {
  it('Hana Home’s own sign-in uses the exit client when no shared client is in force (D550’s open point)', async () => {
    const h = start({ shared: false, exit: EXIT });
    await h.page.idle();
    expect(h.page.stage).toBe('signed_out');
    h.click('home-sign-in');
    await until(() => h.page.awaitingChild, 'the Home sign-in to be prepared');
    await h.answer({}, EXIT);
    const sent = h.children.at(-1)!.received.at(-1) as Record<string, unknown>;
    expect(parseWindowMessage(sent, ['hana:home-params'])).not.toBeNull();
    expect(sent).toMatchObject({ clientId: EXIT, exit: true });
    await h.page.idle();
    expect(h.page.stage).toBe('signed_in');
  });

  it('with a shared client in force, the shared client: no exit flag', async () => {
    const h = start({ exit: EXIT });
    await h.toApp();
    const sent = h.children[0]!.received.at(-1) as Record<string, unknown>;
    expect(sent.clientId).toBe(CLIENT_ID);
    expect('exit' in sent).toBe(false);
  });

  it('coverage exit: the per-app sign-in names the exit client, checks it on NEAR, and opens the vectors’ address', async () => {
    const h = start({ exit: EXIT, scopes: [mineScope({ coverage: 'exit', googleClientId: EXIT })], registry: { config: { shared_clients: [['google', CLIENT_ID]], exit_clients: [['google', EXIT]], pending_exit_clients: [] } } });
    await h.unlock();
    const sent = h.children.at(-1)!.received.at(-1) as Record<string, unknown>;
    expect(parseWindowMessage(sent, ['hana:home-derive-params'])).not.toBeNull();
    expect(sent).toMatchObject({ clientId: EXIT, exit: true, scopeId: SCOPE });
    const want = vector(OWN).accounts[0]!;
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(want.stellar.address);
    expect(document.getElementById('home-export-address-evm')?.textContent).toBe(want.evm.address);
    expect(h.logins()).toHaveLength(1);
  });

  it.each([
    ['not on the exit list', { shared_clients: [], exit_clients: [] }],
    ['still pending', { shared_clients: [], exit_clients: [], pending_exit_clients: [{ provider: 'google', aud: EXIT, effective_at_ms: T0 + 60_000 }] }],
    ['on an older contract', { shared_clients: [] }],
  ])('coverage exit with the exit client %s on NEAR: refused before Google, nothing posted', async (_, config) => {
    const h = start({ exit: EXIT, scopes: [mineScope({ coverage: 'exit', googleClientId: EXIT })], registry: { config } });
    await h.toApp();
    await h.open();
    expect(h.page.moving.errorCode).toBe('not_covered');
    expect(h.children.at(-1)!.received).toEqual([]);
    expect(h.logins()).toEqual([]);
  });

  it('coverage exit with no exit client in Hana Home’s settings, or another client named: no sign-in offered', async () => {
    for (const [exit, named] of [
      [undefined, EXIT],
      [EXIT, 'other.apps.googleusercontent.com'],
    ] as const) {
      resetDom();
      const h = start({ ...(exit ? { exit } : {}), scopes: [mineScope({ coverage: 'exit', googleClientId: named })] });
      await h.toApp();
      h.click('home-export-open');
      expect(document.getElementById('home-export-off')?.textContent).toBe(HOME_EXPORT_OFF_TEXT.none);
    }
  });
});

describe('H10: email users (D463)', () => {
  it('signs in with an email code: no child window, a token for this key, “Signed in with email”, nothing stored', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.page.idle();
    // Both methods offered.
    expect(document.getElementById('home-sign-in')?.textContent).toBe('Continue with Google');
    expect(document.getElementById('home-sign-in-email')?.textContent).toBe('Continue with email');
    // Two equal buttons, Google then email: the same look, neither the main one, and none focused for the person.
    const buttons = [...document.querySelectorAll('button[id^="home-sign-in"]')];
    expect(buttons.map((b) => [b.id, b.className])).toEqual([['home-sign-in', 'jp-provider'], ['home-sign-in-email', 'jp-provider']]);
    expect(buttons).not.toContain(document.activeElement);
    expect(document.getElementById('home-signed-out-how')?.textContent).toContain('Sign in the way you do in those apps.');
    await h.toAppByEmail('User@Example.com');
    expect(h.win.opened).toEqual([]);
    expect(issuer.starts).toHaveLength(1);
    expect(issuer.starts[0]).toMatchObject({ email: 'User@Example.com', kind: 'identity' });
    expect(document.getElementById('home-who')?.textContent).toBe('Signed in as User@Example.com');
    // The listing request carries the email token as the Home identity.
    const apps = h.fetches.find((f) => f.url.pathname === '/v1/home/apps')!;
    const header = decodeHomeIdentity(apps.header as string)!;
    expect(header.jwt.startsWith('{')).toBe(true);
    const c = issuer.starts[0]!.commitment as HomeIdentityCommitment;
    expect(header.key).toEqual(c.homePublicKey);
    expect(header.expiresAtMs).toBe(c.expiresAtMs);
    // Memory only.
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('the header names the address signed in with: as text, in memory only, gone on sign-out and replaced on another account', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.toAppByEmail('ada.lovelace@mail.example.com');
    const who = () => document.getElementById('home-who');
    expect(who()?.textContent).toBe('Signed in as ada.lovelace@mail.example.com');
    // The address wraps at its own break points: before `@` and each `.`, its text the address exactly.
    const addr = document.getElementById('home-who-address')!;
    expect(addr.tagName).toBe('STRONG');
    expect(addr.querySelectorAll('wbr')).toHaveLength(4);
    expect(addr.textContent).toBe('ada.lovelace@mail.example.com');
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain('lovelace');
    // Sign out: the header and the address are gone.
    h.click('home-sign-out');
    expect(h.page.stage).toBe('signed_out');
    expect(who()).toBeNull();
    expect(pageText()).not.toContain('lovelace');
    // Another account: only its own address.
    issuer.sub = `e1.${'B'.repeat(43)}`;
    await h.toAppByEmail('grace@example.org');
    expect(who()?.textContent).toBe('Signed in as grace@example.org');
    expect(pageText()).not.toContain('lovelace');
  });

  it('once the sign-in ends the header masks the address; signing in again shows it in full; the code still goes to it', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.toAppByEmail('ada.lovelace@mail.example.com');
    const who = () => document.getElementById('home-who')?.textContent;
    advance(8 * 60_000 + 1);
    // Ending: still the full address.
    expect(h.page.session).toBe('ending');
    expect(who()).toBe('Signed in as ada.lovelace@mail.example.com');
    advance(2 * 60_000);
    expect(h.page.session).toBe('ended');
    expect(who()).toBe('Signed in as a•••@mail.example.com');
    expect(pageText()).not.toContain('lovelace');
    // "Sign in again" still sends the code to the full address, kept in memory.
    h.click('home-sign-in-again');
    expect(document.getElementById('home-email-to')?.textContent).toBe('ada.lovelace@mail.example.com');
    h.click('home-email-send');
    await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
    expect(issuer.starts.at(-1)!.email).toBe('ada.lovelace@mail.example.com');
    (document.getElementById('home-email-code') as HTMLInputElement).value = '123456';
    h.submit('home-email-code');
    await until(() => h.page.session === 'active', 'the new sign-in');
    expect(who()).toBe('Signed in as ada.lovelace@mail.example.com');
    // Ended again, then signed out: nothing of it is left.
    advance(10 * 60_000 + 1);
    expect(who()).toBe('Signed in as a•••@mail.example.com');
    h.click('home-sign-out');
    expect(document.getElementById('home-who')).toBeNull();
    expect(pageText()).not.toContain('mail.example.com');
    // Another account after an ended one: its own address, in full.
    issuer.sub = `e1.${'C'.repeat(43)}`;
    await h.toAppByEmail('grace@example.org');
    expect(who()).toBe('Signed in as grace@example.org');
  });

  it('maskedAddress: first character, •••, the domain in full; never markup, never a hidden character', () => {
    expect(maskedAddress('ada@example.com')).toBe('a•••@example.com');
    expect(maskedAddress('a@example.com')).toBe('a•••@example.com');
    expect(maskedAddress('@example.com')).toBe('•••@example.com');
    expect(maskedAddress('no-at-sign')).toBe('•••');
    // The last `@` splits (a quoted local part may hold one).
    expect(maskedAddress('"a@b"@example.com')).toBe('"•••@example.com');
    // A whole code point, never half a surrogate pair; a bidi, format or space first character is hidden too.
    expect(maskedAddress('\u{1F600}x@example.com')).toBe('\u{1F600}•••@example.com');
    expect(maskedAddress('‮moc@example.com')).toBe('•••@example.com');
    expect(maskedAddress('​x@example.com')).toBe('•••@example.com');
    expect(maskedAddress(' x@example.com')).toBe('•••@example.com');
    const long = `${'l'.repeat(64)}@${'sub.'.repeat(40)}example.com`;
    expect(maskedAddress(long)).toBe(`l•••@${'sub.'.repeat(40)}example.com`);
    // Text only: what it returns is placed as a text node; tags stay characters.
    expect(maskedAddress('<img src=x onerror=1>@x.com')).toBe('<•••@x.com');
  });

  it('a hostile-looking address renders as text: no markup, no link, bidi isolated', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    const hostile = '<img/src=x/onerror=alert(1)>"\u202emoc.live@x"<a/href=javascript:1>@example.com';
    await h.toAppByEmail(hostile);
    const addr = document.getElementById('home-who-address')!;
    expect(addr.textContent).toBe(hostile);
    expect(addr.querySelectorAll('*:not(wbr)')).toHaveLength(0);
    expect(document.querySelector('#home-account img, #home-account a')).toBeNull();
    // auth.css isolates `.mail-address` (bidi), so the override can't reorder the text around it.
    expect(addr.className).toBe('mail-address');
  });

  it('a Google account keeps “Signed in with Google”: the page has no address for it', async () => {
    const h = start({ email: emailIssuer() });
    await h.toApp();
    expect(document.getElementById('home-who')?.textContent).toBe('Signed in with Google');
    expect(document.getElementById('home-who-address')).toBeNull();
  });

  it('the code screen’s parts sit in one form whose gaps set the rhythm: field, buttons, then the links line', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.page.idle();
    h.click('home-sign-in-email');
    const step = document.getElementById('home-email')!;
    expect(step.classList.contains('email-step')).toBe(true);
    expect(step.classList.contains('home-email-step')).toBe(true);
    expect(document.getElementById('home-email-address')!.closest('form')?.classList.contains('email-form')).toBe(true);
    (document.getElementById('home-email-address') as HTMLInputElement).value = 'user@example.com';
    h.submit('home-email-address');
    await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
    const form = document.getElementById('home-email-code')!.closest('form')!;
    expect(form.classList.contains('email-form')).toBe(true);
    expect([...form.children].map((c) => `${c.tagName.toLowerCase()}${c.className ? `.${c.className.replace(/ /gu, '.')}` : ''}`)).toEqual(['p', 'div.jp-field', 'div.actions.start', 'p.muted.links']);
  });

  it.each([
    ['another key’s nonce', { nonce: 'N'.repeat(43) }],
    ['a scope’s audience', { aud: 'email:s1' }],
    ['another issuer', { iss: 'https://evil.example/v1/email' }],
    ['an expired token', { exp: Math.floor(T0 / 1000) - 1 }],
    ['a sub not of the issuer’s form', { sub: '110248495921238986420' }],
  ])('refuses the sign-in for %s: no request is sent', async (_, over) => {
    const issuer = emailIssuer();
    const verify = issuer.verify.bind(issuer);
    issuer.verify = async (id, code) => {
      const t = JSON.parse(await verify(id, code)) as { payload: string };
      const claims = JSON.parse(Buffer.from(t.payload, 'base64url').toString('utf8')) as Record<string, unknown>;
      return emailJws({ ...claims, ...over });
    };
    const h = start({ email: issuer });
    await h.page.idle();
    h.click('home-sign-in-email');
    (document.getElementById('home-email-address') as HTMLInputElement).value = 'user@example.com';
    h.submit('home-email-address');
    await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
    (document.getElementById('home-email-code') as HTMLInputElement).value = '123456';
    h.submit('home-email-code');
    await until(() => h.page.errorCode !== null, 'the refusal');
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.errorCode).toBe('email_token_invalid');
    expect(h.fetches.filter((f) => f.url.pathname === '/v1/home/apps')).toEqual([]);
  });

  it('the issuer’s limits and refusals read as the email step’s sentences; the email route off ends the attempt', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.page.idle();
    h.click('home-sign-in-email');
    const send = async (fn: () => Promise<never>) => {
      // The page makes the sign-in's key (real WebCrypto) before it calls the issuer: wait for the call, not for ticks.
      let called = false;
      issuer.start = (async () => {
        called = true;
        return fn();
      }) as unknown as HomeEmailApi['start'];
      (document.getElementById('home-email-address') as HTMLInputElement).value = 'user@example.com';
      h.submit('home-email-address');
      await until(() => called, 'the issuer call');
      for (let i = 0; i < 5; i++) await tick();
    };
    await send(async () => {
      throw new ApiError(429, 'rate_limited', 'x', null, null);
    });
    expect(document.getElementById('home-email-notice')?.textContent).toContain('Too many attempts. Try again later.');
    await send(async () => {
      throw new ApiError(400, 'email_domain_not_allowed', 'x', null, null);
    });
    expect(document.getElementById('home-email-notice')?.textContent).toContain('Addresses on this domain can’t be used to sign in.');
    await send(async () => {
      throw new TypeError('network');
    });
    expect(document.getElementById('home-email-notice')?.textContent).toContain('A code may already be on its way');
    expect(document.getElementById('home-email-retry')).not.toBeNull();
    await send(async () => {
      throw new ApiError(409, 'home_email_unavailable', 'x', null, null);
    });
    expect(h.page.stage).toBe('signed_out');
    expect(h.page.errorCode).toBe('home_email_unavailable');
  });

  it('a wrong code says how many tries are left; none left goes back to the address', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.page.idle();
    h.click('home-sign-in-email');
    (document.getElementById('home-email-address') as HTMLInputElement).value = 'user@example.com';
    h.submit('home-email-address');
    await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
    let left = 1;
    issuer.verify = async () => {
      throw new ApiError(400, 'code_invalid', 'x', null, null, { data: { attemptsLeft: left-- } });
    };
    (document.getElementById('home-email-code') as HTMLInputElement).value = '111111';
    h.submit('home-email-code');
    await until(() => document.getElementById('home-email-notice') !== null, 'the notice');
    expect(document.getElementById('home-email-notice')?.textContent).toContain('That code is wrong. 1 try left.');
    (document.getElementById('home-email-code') as HTMLInputElement).value = '111111';
    h.submit('home-email-code');
    await until(() => document.getElementById('home-email-address') !== null, 'the address screen');
    expect(document.getElementById('home-email-notice')?.textContent).toContain('no tries left');
  });

  it('signing in again with email: a new code to the same address and a new key; the same account keeps the screen', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.toAppByEmail();
    advance(13 * 60_000 + 1);
    h.click('home-sign-in-again');
    // The address is the sign-in's own: no field, one button.
    expect(document.getElementById('home-email-address')).toBeNull();
    expect(document.getElementById('home-email-to')?.textContent).toBe('user@example.com');
    const listed = h.fetches.filter((f) => f.url.pathname === '/v1/home/apps').length;
    h.click('home-email-send');
    await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
    (document.getElementById('home-email-code') as HTMLInputElement).value = '123456';
    h.submit('home-email-code');
    await until(() => h.page.session === 'active', 'the new sign-in');
    expect(issuer.starts).toHaveLength(2);
    expect(issuer.starts[1]!.email).toBe('user@example.com');
    expect((issuer.starts[1]!.commitment as HomeIdentityCommitment).homePublicKey).not.toEqual((issuer.starts[0]!.commitment as HomeIdentityCommitment).homePublicKey);
    // The same method and id: the screen stays, nothing fetched.
    expect(h.page.openScope).toBe(SCOPE);
    expect(h.fetches.filter((f) => f.url.pathname === '/v1/home/apps').length).toBe(listed);
  });

  it('signing in again as another email account clears the screen and loads that account’s list', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer });
    await h.toAppByEmail();
    advance(13 * 60_000 + 1);
    h.click('home-sign-in-again');
    issuer.sub = `e1.${'Z'.repeat(43)}`;
    h.click('home-email-send');
    await until(() => document.getElementById('home-email-code') !== null, 'the code screen');
    (document.getElementById('home-email-code') as HTMLInputElement).value = '123456';
    h.submit('home-email-code');
    await until(() => h.page.openScope === null, 'the screen to start over');
    await h.page.idle();
    expect(h.fetches.filter((f) => f.url.pathname === '/v1/home/apps')).toHaveLength(2);
  });

  it('opening a wallet by email: the code goes to the sign-in’s address; a linked member reaches its root (the vectors’ address)', async () => {
    const issuer = emailIssuer();
    const emailMember: IdentityFn = (p, s) => (p === 'email' && s === ESUB ? { key: identityKeyHex(SCOPE, p, s), status: 'member', opened: false, root: { provider: 'google', sub: ROOT_SUB }, effective_at_ms: 1, account_epoch: 1 } : undefined);
    const h = start({
      email: issuer,
      identity: emailMember,
      chainPath: ROOT,
      scopes: [mineScope({ coverage: 'email', googleClientId: null, addresses: [{ chain: 'stellar', address: vector(ROOT).accounts[0]!.stellar.address }] })],
      registry: { scope: { id: SCOPE, allow_shared: false, clients: [['email', `email:${SCOPE}`]] }, config: { shared_clients: [], exit_clients: [] } },
    });
    await h.toAppByEmail();
    await h.openByEmail();
    expect(h.page.moving.state, pageText()).toBe('unlocked');
    expect(h.win.opened).toEqual([]);
    expect(issuer.starts.map((x) => [x.kind, x.email])).toEqual([
      ['identity', 'user@example.com'],
      ['derive', 'user@example.com'],
    ]);
    const c = issuer.starts[1]!.commitment as HomeSessionCommitment;
    expect(c.scopeId).toBe(SCOPE);
    // The per-app code is asked for with Hana Home's own sign-in token; the sign-in's own code with none.
    expect(issuer.starts[1]!.identity).toBe(issuer.tokens[0]);
    expect(issuer.starts[0]!.identity).toBeUndefined();
    const want = vector(ROOT).accounts[0]!;
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(want.stellar.address);
    expect(document.getElementById('home-export-address-evm')?.textContent).toBe(want.evm.address);
    // One derive, key index 0, one use, the email token of this session.
    const body = JSON.parse(new TextDecoder().decode(h.logins()[0]!.body as Uint8Array)) as Record<string, unknown>;
    expect([body.keyIndex, body.maxUses, body.scopeId]).toEqual([0, 1, SCOPE]);
    expect((body.jwt as string).startsWith('{')).toBe(true);
    // The root's path was confirmed on both providers.
    for (const on of ['primary', 'second'] as const) expect(h.nearCalls.some((x) => x.on === on && x.method === 'get_identity')).toBe(true);
  });

  it('the email exit: a scope that dropped its email client opens the identity’s own path with the exit token', async () => {
    const issuer = emailIssuer();
    issuer.deriveAud = HOME_EMAIL_AUDIENCE;
    const path = `${SCOPE}#email#${ESUB}#0`;
    const h = start({
      email: issuer,
      chainPath: path,
      scopes: [mineScope({ coverage: 'exit', googleClientId: null, addresses: [] })],
      registry: { scope: { id: SCOPE, allow_shared: false, clients: [['google', OWN_CLIENT]] }, config: { shared_clients: [], exit_clients: [['email', HOME_EMAIL_AUDIENCE]] } },
    });
    await h.toAppByEmail();
    await h.openByEmail();
    expect(h.page.moving.state, pageText()).toBe('unlocked');
    const want = addressesOf(path);
    expect(document.getElementById('home-export-address-stellar')?.textContent).toBe(want.stellar);
    expect(document.getElementById('home-export-address-evm')?.textContent).toBe(want.evm);
  });

  it.each([
    ['the scope has neither its email client nor the email exit on NEAR', { scope: { id: SCOPE, allow_shared: true, clients: [] }, config: { shared_clients: [], exit_clients: [] } }],
    ['the scope isn’t registered', { scope: null, config: { shared_clients: [] } }],
  ])('refuses before a code is sent when %s', async (_, registry) => {
    const issuer = emailIssuer();
    const h = start({ email: issuer, scopes: [mineScope({ coverage: 'email', googleClientId: null })], registry });
    await h.toAppByEmail();
    await h.openByEmail();
    expect(h.page.moving.errorCode).toBe('not_covered');
    expect(issuer.starts).toHaveLength(1);
    expect(h.logins()).toEqual([]);
  });

  it('D967: “Show my addresses” by email: its own words, “Getting ready…” while the code is asked for, then the code box', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer, scopes: [mineScope({ coverage: 'email', googleClientId: null })], registry: { scope: { id: SCOPE, allow_shared: false, clients: [['email', `email:${SCOPE}`]] }, config: { shared_clients: [] } } });
    await h.toAppByEmail();
    document.getElementById('home-tab-addresses')?.click();
    h.click('home-show-addresses');
    expect(document.getElementById('home-export-intro')?.textContent).toBe(HOME_SHOW_TEXT.intro);
    expect(document.querySelector('#home-panel-addresses #home-export p.muted')?.textContent).toBe(HOME_SHOW_TEXT.email);
    expect(document.getElementById('home-export-start')?.textContent).toContain(HOME_SHOW_TEXT.startEmail);
    h.click('home-export-start');
    expect(h.page.moving.state).toBe('signing_in');
    const wait = document.querySelector('#home-panel-addresses #home-export [role="status"]');
    expect(wait?.textContent).toBe('Getting ready…');
    expect(document.getElementById('home-panel-addresses')?.textContent).not.toMatch(/Checking this app|\bkey\b|5 minutes/iu);
    await h.page.idle();
    expect(document.querySelector('#home-panel-addresses #home-export')?.textContent).toContain(HOME_SHOW_TEXT.emailTitle);
    expect(document.querySelector('#home-panel-addresses #home-export')?.textContent).not.toMatch(/\bkey\b|5 minutes/iu);
  });

  it('a per-app token that isn’t this session’s, or is another account’s, is refused before anything is sent', async () => {
    for (const [over, code] of [
      [{ deriveAud: 'email:other' }, 'email_token_invalid'],
      [{ sub: `e1.${'B'.repeat(43)}` }, 'home_account_mismatch'],
    ] as const) {
      resetDom();
      const issuer = emailIssuer();
      const h = start({ email: issuer, scopes: [mineScope({ coverage: 'email', googleClientId: null })], registry: { scope: { id: SCOPE, allow_shared: false, clients: [['email', `email:${SCOPE}`]] }, config: { shared_clients: [] } } });
      await h.toAppByEmail();
      Object.assign(issuer, over);
      await h.openByEmail();
      expect(h.page.moving.errorCode).toBe(code);
      expect(h.logins()).toEqual([]);
    }
  });

  it('the route for an email account: the email codes for coverage email or exit, nothing else', () => {
    expect(homeExportRoute(mineScope({ coverage: 'email' }) as never, null, false, 'email', false)).toBe('none');
    expect(homeExportRoute(mineScope({ coverage: 'exit' }) as never, null, false, 'email', true)).toEqual({ kind: 'email' });
    expect(homeExportRoute(mineScope({ coverage: 'email' }) as never, null, false, 'email', true)).toEqual({ kind: 'email' });
    expect(homeExportRoute(mineScope({ coverage: 'shared' }) as never, null, false, 'email', true)).toBe('none');
    expect(homeExportRoute(mineScope({ coverage: 'email' }) as never, null, true, 'email', true)).toBe('link');
  });
});

describe('H10 review: the issuer refuses the Home sign-in behind a per-app code', () => {
  it('home_identity_invalid ends Hana Home’s sign-in and says so; nothing is derived', async () => {
    const issuer = emailIssuer();
    const h = start({ email: issuer, scopes: [mineScope({ coverage: 'email', googleClientId: null })], registry: { scope: { id: SCOPE, allow_shared: false, clients: [['email', `email:${SCOPE}`]] }, config: { shared_clients: [] } } });
    await h.toAppByEmail();
    issuer.start = (async () => {
      throw new ApiError(401, 'home_identity_invalid', 'x', null, null);
    }) as unknown as HomeEmailApi['start'];
    await h.openByEmail();
    expect(h.page.moving.errorCode).toBe('home_signed_out');
    expect(h.page.session).toBe('ended');
    expect(h.logins()).toEqual([]);
  });
});

describe('H10: an email sign-in ends with its token', () => {
  it('the warning and the end follow the email token’s 10 minutes, not the identity’s 15', async () => {
    const h = start({ email: emailIssuer() });
    await h.page.idle();
    // The first screen promises no number of minutes: the methods differ.
    expect(pageText()).toContain('You stay signed in for a short time');
    expect(pageText()).not.toContain('15 minutes');
    await h.toAppByEmail();
    expect(h.page.session).toBe('active');
    advance(8 * 60_000 + 1);
    expect(h.page.session).toBe('ending');
    expect(document.getElementById('home-ending')?.textContent).toContain('ends in about 2 minutes');
    advance(2 * 60_000);
    expect(h.page.session).toBe('ended');
    expect(document.getElementById('home-ended')).not.toBeNull();
  });

  it('a Google sign-in still lasts its 15 minutes (its token outlives them)', async () => {
    const h = start();
    await h.toApp();
    advance(10 * 60_000 + 1);
    expect(h.page.session).toBe('active');
    advance(3 * 60_000);
    expect(h.page.session).toBe('ending');
  });
});
