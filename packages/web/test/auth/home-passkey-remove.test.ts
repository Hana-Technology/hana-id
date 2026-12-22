// @vitest-environment happy-dom
// Passport Home's "Remove this passkey" for a backup (home-passkey-remove.ts in home-sign-ins.ts; the Tech Lead's
// decision of 2026-12-11, D1042): which rows offer it and which don't; the confirmation in the chosen words and Go
// back; the child in the click and its parameters (the `retire-root` nonce over the fresh root, this sign-in and the
// fresh epoch); the fresh read and the route on NEAR before Google; every check of Google's answer before anything is
// sent; the one request; and every result, shown only where both NEAR providers agree with it (never on the API's
// word alone).
import { ApiError, type RelayPayload, type RelayReadResponse, encryptRelayPayload, fromHex, identityKeyHex, linkChangeNonce, parseWindowMessage } from '@hana-id/core';
import { jargonIn } from '@hana-id/brand/plain-words';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerClock } from '../../src/auth/clock.ts';
import { dom } from '../../src/auth/dom.ts';
import { type HomeConfig, type HomeIdentity, type HomeRetireBody, type HomeScope, homeApi } from '../../src/auth/home-api.ts';
import { CANCEL_TEXT, HOME_GATE_401_CODES } from '../../src/auth/home-link-cancel.ts';
import { HOME_REMOVE_TEXT, type RemoveAnswer, type RemoveRead, removeAnswer, removeChecked, removeReason, removeTakesText } from '../../src/auth/home-passkey-remove.ts';
import { type HomeSignIns, type HomeSignInsWho, SIGN_IN_TEXT, startHomeSignIns } from '../../src/auth/home-sign-ins.ts';
import { HOME_CANCEL_SIGN_IN_TITLE } from '../../src/auth/login-page.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import { CLIENT_ID, ENV, FakeWindow, type RemoteWindow, type TokenSigner, pageText, remoteWindow, resetDom, tokenSigner } from './helpers.ts';

const T0 = 1_800_000_000_000; // 2027-01-15T08:00:00Z
const WEEK = 7 * 86_400_000;
const S = 'scope1';
const P = { provider: 'passkey', sub: 'c'.repeat(64) };
const G = { provider: 'google', sub: '104857600000000000001' };
const G2 = { provider: 'google', sub: '104857600000000000002' };
const E = { provider: 'email', sub: `e1.${'A'.repeat(43)}` };
const key = (i: { provider: string; sub: string }): string => identityKeyHex(S, i.provider, i.sub);
const asGoogle: HomeSignInsWho = { provider: 'google', sub: G.sub, address: null };
const asEmail: HomeSignInsWho = { provider: 'email', sub: E.sub, address: 'pat@mail.example' };

interface Member {
  who: { provider: string; sub: string };
  effectiveAtMs: number;
  active: boolean;
}
interface Removal {
  by: { provider: string; sub: string };
  requestedAtMs: number;
  effectiveAtMs: number;
  inForce: boolean;
}
interface Chain {
  root: { provider: string; sub: string };
  members: Member[];
  epoch: number;
  removal: Removal | null;
  /** `get_config.retire_delay_ms`; undefined: a contract before layout v7. */
  retireDelayMs: number | undefined;
}

function views(chain: Chain, scopeId: string, who: { provider: string; sub: string }): { identity: unknown; account: unknown } {
  const ik = (x: { provider: string; sub: string }): string => identityKeyHex(scopeId, x.provider, x.sub);
  const k = ik(who);
  const r = chain.removal;
  const retirement = r ? { requested_by: ik(r.by), requested_at_ms: r.requestedAtMs, effective_at_ms: r.effectiveAtMs, in_force: r.inForce, in_force_at_ms: r.inForce ? r.effectiveAtMs : null, recorded: false } : null;
  const inAccount = ik(chain.root) === k || chain.members.some((m) => ik(m.who) === k);
  if (!inAccount) return { identity: { key: k, status: 'own', opened: false, root: null, effective_at_ms: null, account_epoch: 0 }, account: null };
  const m = chain.members.find((x) => ik(x.who) === k);
  const identity = m
    ? { key: k, status: m.active ? 'member' : 'pending', opened: false, root: chain.root, effective_at_ms: m.effectiveAtMs, account_epoch: chain.epoch, retirement }
    : { key: k, status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: chain.epoch, retirement };
  const account = { root: chain.root, members: chain.members.map((x) => ({ key: ik(x.who), provider: x.who.provider, effective_at_ms: x.effectiveAtMs, active: x.active, auto: false })), epoch: chain.epoch, unlinked: [], retirement };
  return { identity, account };
}

/** A wallet made with the passkey P, which the Google account G and the email E open too, at `epoch`. */
const wallet = (epoch = 4, o: Partial<Chain> = {}): Chain => ({
  root: P,
  members: [
    { who: G, effectiveAtMs: T0 - 5 * 86_400_000, active: true },
    { who: E, effectiveAtMs: T0 - 4 * 86_400_000, active: true },
  ],
  epoch,
  removal: null,
  retireDelayMs: WEEK,
  ...o,
});
const waitingBy = (by: { provider: string; sub: string }, o: Partial<Removal> = {}): Removal => ({ by, requestedAtMs: T0, effectiveAtMs: T0 + WEEK, inForce: false, ...o });
const DATE = '22 January';

const scopeOf = (o: Partial<HomeScope> = {}): HomeScope => ({ scopeId: S, mine: true, coverage: 'shared', googleClientId: CLIENT_ID, supportId: null, addresses: [], sharedScope: false, apps: [{ appId: 'app_sodax1', name: 'Sodax', status: 'active', environment: 'live', origins: ['https://sodax.example'], logoUrl: null }], appsTotal: 1, appsOpen: 1, ...o });

interface Opts {
  who?: HomeSignInsWho | null;
  scope?: Partial<HomeScope>;
  chain?: Chain;
  /** No remove deps at all (the section as before D1042). */
  noRemove?: boolean;
  signingIn?: boolean;
  registry?: { allowShared?: boolean; shared?: string[]; fail?: boolean };
}

interface H {
  section: HomeSignIns;
  chain: Chain;
  /** What the second provider sees when it differs. */
  chain2: Chain | null;
  win: FakeWindow;
  child: RemoteWindow | null;
  calls: { method: string; args: unknown }[];
  sent: { identity: HomeIdentity; body: HomeRetireBody }[];
  /** What `retire` does (resolves by default, and the chain then shows G's removal waiting). */
  reply: () => Promise<{ nearTx: string | null; effectiveAtMs: number; sharesRevoked: boolean }>;
  signedOut: number;
  identity: HomeIdentity;
  signer: TokenSigner;
  click(id: string): void;
  idle(): Promise<void>;
  show(): Promise<void>;
  hello(): ReturnType<typeof parseParams>;
  google(claims?: Record<string, unknown>, payload?: RelayPayload): Promise<void>;
  /** Presses Remove this passkey, then Start removal, and waits for the parameters to be ready. */
  start(): Promise<void>;
}

const parseParams = (m: unknown) => parseWindowMessage(m, ['hana:home-retire-params']);

const fakeIdentity = (): HomeIdentity =>
  ({ publicKey: new Uint8Array(32), salt: new Uint8Array(32), expiresAtMs: T0 + 900_000, nonce: 'n', usable: true, endsAtMs: T0 + 900_000, token: 't', attach() {}, header: async () => 'h', end() {} }) as HomeIdentity;

async function harness(o: Opts = {}): Promise<H> {
  const running = new Set<Promise<unknown>>();
  let relayResolve: ((v: RelayReadResponse) => void) | null = null;
  const signer = await tokenSigner();
  const win = new FakeWindow('/home', '');
  const h = { chain: o.chain ?? wallet(), chain2: null, win, child: null, calls: [], sent: [], signedOut: 0, signer, identity: fakeIdentity() } as unknown as H;
  // The API's yes, and the chain as it then is: G's removal waiting.
  h.reply = async () => {
    h.chain = { ...h.chain, removal: waitingBy(G), epoch: h.chain.epoch + 1 };
    return { nearTx: 'tx1', effectiveAtMs: T0 + WEEK, sharesRevoked: true };
  };
  const at = (second: boolean) => async (method: string, args: unknown): Promise<unknown> => {
    h.calls.push({ method: `${second ? 'second' : 'primary'}:${method}`, args });
    const chain = second && h.chain2 ? h.chain2 : h.chain;
    if (method === 'get_config') return { shared_clients: [['google', CLIENT_ID]], ...(chain.retireDelayMs !== undefined ? { retire_delay_ms: chain.retireDelayMs, pending_retire_delay: null } : {}) };
    const a = args as Record<string, string>;
    const v = views(chain, a.scope_id as string, { provider: a.provider as string, sub: a.sub as string });
    return method === 'get_identity' ? v.identity : v.account;
  };
  const near: NearReader = {
    getSession: () => Promise.reject(new Error('not used')),
    txOutcome: () => Promise.reject(new Error('not used')),
    view: async (_s, method, args) => {
      h.calls.push({ method, args });
      if (o.registry?.fail) throw new Error('rpc down');
      if (method === 'get_scope') return { id: S, allow_shared: o.registry?.allowShared ?? true, clients: [] };
      if (method === 'get_config') return { shared_clients: (o.registry?.shared ?? [CLIENT_ID]).map((c) => ['google', c]) };
      throw new Error(`unexpected view ${method}`);
    },
    independent: () => ({ primary: at(false), second: at(true) }),
  };
  const config: HomeConfig = { serverTimeMs: T0, signer: ENV.signer, sharedGoogleClientId: CLIENT_ID, exitGoogleClientId: null, emailSignIn: false, passkeySignIn: false };
  const clock = new ServerClock(() => T0);
  const who = o.who === undefined ? asGoogle : o.who;
  h.section = startHomeSignIns({
    win,
    d: dom(document),
    near,
    signer: ENV.signer,
    isGesture: () => true,
    session: () => who,
    ended: () => false,
    track: (p) => {
      running.add(p);
      void p.finally(() => running.delete(p));
    },
    now: () => T0,
    ...(o.noRemove
      ? {}
      : {
          remove: {
            authOrigin: ENV.authOrigin,
            api: {
              retire: async (identity, body) => {
                h.sent.push({ identity, body: structuredClone(body) });
                return h.reply();
              },
            },
            relay: {
              readRelay: () =>
                new Promise<RelayReadResponse>((resolve) => {
                  relayResolve = resolve;
                }),
            },
            jwks: async (kid) => (kid === signer.jwk.kid ? signer.jwk : null),
            clock,
            sleep: async () => {},
            config: () => config,
            signingIn: () => o.signingIn === true,
            onSignedOut: () => void (h.signedOut += 1),
            session: () => (who?.provider === 'google' ? { identity: h.identity, sub: who.sub } : null),
          },
        }),
  });
  win.addEventListener('message', (e) => void h.section.onMessage(e as MessageEvent));
  h.click = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id} on the page: ${pageText()}`);
    (el as HTMLElement).click();
  };
  // As home-link-cancel.test.ts: until the tracked work is done, WebCrypto calls awaited, never counted in turns (D924).
  h.idle = async () => {
    for (let quiet = 0; quiet < 300; ) {
      await new Promise((r) => setImmediate(r));
      if (running.size === 0) return;
      quiet = (await cryptoSettled()) ? 0 : quiet + 1;
    }
  };
  h.show = async () => {
    document.getElementById('app')!.replaceChildren(h.section.appView(scopeOf(o.scope)));
    h.click('home-sign-ins-show');
    await h.idle();
  };
  h.hello = () => {
    win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, h.child);
    return parseParams(h.child!.received.at(-1));
  };
  h.google = async (claims = {}, payload) => {
    const p = parseParams(h.child!.received.at(-1));
    if (!p) throw new Error('no parameters were posted');
    for (const until = Date.now() + 5_000; relayResolve === null && Date.now() < until; ) {
      await new Promise((r) => setImmediate(r));
      await cryptoSettled();
    }
    if (!relayResolve) throw new Error('no relay read');
    const body: RelayPayload = payload ?? { idToken: await signer.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: G.sub, nonce: p.nonce, iat: Math.floor(T0 / 1000), exp: Math.floor(T0 / 1000) + 3600, ...claims }) };
    const value = await encryptRelayPayload(p.relayKey, p.relayId, body);
    const resolve = relayResolve as (v: RelayReadResponse) => void;
    relayResolve = null;
    resolve({ ...value, serverTimeMs: T0 });
    await h.idle();
  };
  h.start = async () => {
    await h.show();
    h.click(openId());
    h.child = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    win.openResult = h.child;
    h.click('home-passkey-remove-go');
    await h.idle();
  };
  return h;
}

/** The passkey's row (the wallet's own sign-in), and the button on it. */
const passkeyRow = (): HTMLElement => document.querySelector('#home-sign-ins-list > li[data-role="first"]') as HTMLElement;
const openButton = (): HTMLButtonElement | null => document.querySelector('[id^="home-passkey-remove-open-"]');
const openId = (): string => {
  const b = openButton();
  if (!b) throw new Error(`No “Remove this passkey” on the page: ${pageText()}`);
  return b.id;
};
const stageOf = (): string | null => document.getElementById('home-passkey-remove')?.getAttribute('data-stage') ?? null;
const outcomeOf = (): string | null => document.getElementById('home-passkey-remove')?.getAttribute('data-outcome') ?? null;
const titleOf = (): string | null => document.getElementById('home-passkey-remove-title')?.textContent ?? null;
const panelText = (): string => document.getElementById('home-passkey-remove')?.textContent ?? '';
const panelLines = (): string[] => [...document.querySelectorAll('#home-passkey-remove p')].map((p) => p.textContent ?? '');

const cryptoInFlight = new Set<Promise<unknown>>();
const SUBTLE_METHODS = ['sign', 'verify', 'encrypt', 'decrypt', 'digest', 'importKey', 'exportKey', 'deriveKey', 'deriveBits', 'generateKey', 'wrapKey', 'unwrapKey'] as const;
async function cryptoSettled(): Promise<boolean> {
  if (cryptoInFlight.size === 0) return false;
  await Promise.allSettled([...cryptoInFlight]);
  return true;
}

beforeEach(() => {
  resetDom();
  const subtle = globalThis.crypto.subtle;
  for (const m of SUBTLE_METHODS) {
    const original = (subtle[m] as (...a: unknown[]) => Promise<unknown>).bind(subtle);
    vi.spyOn(subtle, m).mockImplementation(((...a: unknown[]) => {
      const p = original(...a);
      cryptoInFlight.add(p);
      const done = () => void cryptoInFlight.delete(p);
      p.then(done, done);
      return p;
    }) as never);
  }
});
afterEach(() => vi.restoreAllMocks());

const apiError = (status: number, code: string, details: Record<string, unknown> = {}): ApiError => new ApiError(status, code, 'refused', null, 'req1', details);

describe('which rows offer “Remove this passkey” in Home', () => {
  it('the passkey’s row of a shared-client wallet made with a passkey, viewed by a Google sign-in that opens it: a small outlined button, nothing read or opened by showing it', async () => {
    const h = await harness();
    await h.show();
    const row = passkeyRow();
    expect(row.getAttribute('data-you')).toBe('false');
    expect(row.textContent).toContain(SIGN_IN_TEXT.passkeyName);
    expect(row.textContent).toContain(SIGN_IN_TEXT.passkeyFirst);
    const b = openButton()!;
    expect(row.contains(b)).toBe(true);
    expect(b.textContent).toBe('Remove this passkey');
    expect(b.className).toBe('jp-btn jp-btn-secondary jp-btn-sm');
    expect(b.disabled).toBe(false);
    // Only one such button, on the passkey's row.
    expect(document.querySelectorAll('[id^="home-passkey-remove-open-"]')).toHaveLength(1);
    // Neither read-only sentence is said next to it (both would be untrue); the privacy line stays.
    const foot = document.getElementById('home-sign-ins-read-only')?.textContent ?? '';
    expect(foot).not.toContain(SIGN_IN_TEXT.readOnly);
    expect(foot).not.toContain(SIGN_IN_TEXT.readOnlyCancel);
    expect(foot).toContain(SIGN_IN_TEXT.privacy);
    // The wait was read from both providers with the list; nothing else, and no window.
    expect(h.calls.map((c) => c.method).sort()).toEqual(['primary:get_account', 'primary:get_config', 'primary:get_identity', 'second:get_account', 'second:get_config', 'second:get_identity']);
    expect(h.win.opened).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it.each([
    ['an email sign-in views it (the email issuer has no Home code for a removal)', { who: asEmail } as Opts],
    ['the wallet isn’t on the shared client (its own client)', { scope: { coverage: 'hana_client', googleClientId: 'own.apps.googleusercontent.com' } } as Opts],
    ['the wallet’s route is the exit client', { scope: { coverage: 'exit', googleClientId: null } } as Opts],
    ['the page has no remove at all', { noRemove: true } as Opts],
    ['the contract is before layout v7 (no retire_delay_ms)', { chain: wallet(4, { retireDelayMs: undefined }) } as Opts],
    ['the contract’s wait is not a whole positive number', { chain: wallet(4, { retireDelayMs: 0 }) } as Opts],
    ['a removal is already waiting', { chain: wallet(4, { removal: waitingBy(E) }) } as Opts],
    ['this Google account is still waiting to open the wallet', { chain: wallet(4, { members: [{ who: G, effectiveAtMs: T0 + 3_600_000, active: false }, { who: E, effectiveAtMs: T0 - 1, active: true }] }) } as Opts],
    ['the wallet was made with a Google account, not a passkey', { chain: wallet(4, { root: G2 }) } as Opts],
  ])('not when %s: the section is as before', async (_, o) => {
    const h = await harness(o);
    await h.show();
    expect(document.querySelectorAll('#home-sign-ins-list > li').length).toBeGreaterThan(1);
    expect(openButton()).toBeNull();
    expect(document.getElementById('home-passkey-remove')).toBeNull();
    expect(document.getElementById('home-sign-ins-read-only')?.textContent).toContain(SIGN_IN_TEXT.readOnly);
    expect(h.win.opened).toEqual([]);
  });

  it('not when the two providers disagree about the contract’s wait', async () => {
    const h = await harness();
    h.chain2 = wallet(4, { retireDelayMs: 600_000 });
    await h.show();
    expect(document.querySelectorAll('#home-sign-ins-list > li')).toHaveLength(3);
    expect(openButton()).toBeNull();
  });

  it('the wait is read only for a list that could offer the button: not for an email viewer, a wallet without a passkey, or one whose removal waits', async () => {
    for (const o of [{ who: asEmail }, { chain: wallet(4, { root: G2 }) }, { chain: wallet(4, { removal: waitingBy(E) }) }, { noRemove: true }] as Opts[]) {
      resetDom();
      const h = await harness(o);
      await h.show();
      expect(h.calls.map((c) => c.method).filter((m) => m.endsWith('get_config'))).toEqual([]);
    }
  });

  it('a waiting removal shows its date on the passkey’s row, as before, with no button', async () => {
    const h = await harness({ chain: wallet(4, { removal: waitingBy(G) }) });
    await h.show();
    expect(passkeyRow().textContent).toContain(`This passkey stops working on ${DATE}.`);
    expect(openButton()).toBeNull();
  });
});

describe('the confirmation', () => {
  it('asks first, in the chosen words: the title, the contract’s wait, the “move your money” line, the Google check, Start removal and Go back', async () => {
    const h = await harness();
    await h.show();
    const id = openId();
    h.click(id);
    expect(stageOf()).toBe('confirm');
    expect(titleOf()).toBe('Remove this passkey');
    expect(panelLines()).toEqual(['Takes 7 days. You can stop it until then.', 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.', 'Google will ask you to sign in again to check it’s you.']);
    const go = document.getElementById('home-passkey-remove-go') as HTMLElement;
    expect(go.textContent).toBe('Start removal');
    expect(go.className).toContain('jp-btn-danger');
    expect((document.getElementById('home-passkey-remove-back') as HTMLElement).textContent).toBe('Go back');
    // The focus is on the panel's title, which names the group.
    expect(document.activeElement?.id).toBe('home-passkey-remove-title');
    expect(document.getElementById('home-passkey-remove')?.getAttribute('aria-labelledby')).toBe('home-passkey-remove-title');
    h.click('home-passkey-remove-back');
    expect(stageOf()).toBeNull();
    expect(openButton()?.id).toBe(id);
    expect(document.activeElement?.id).toBe(id);
    expect(h.win.opened).toEqual([]);
    expect(h.sent).toEqual([]);
    // Nothing was read from the chain or the registry for it.
    expect(h.calls.filter((c) => !c.method.includes(':'))).toEqual([]);
  });

  it('the wait is the contract’s own, never a fixed “7 days”', async () => {
    const h = await harness({ chain: wallet(4, { retireDelayMs: 600_000 }) });
    await h.show();
    h.click(openId());
    expect(panelLines()[0]).toBe('Takes 10 minutes. You can stop it until then.');
    expect(removeTakesText(86_400_000)).toBe('Takes 1 day. You can stop it until then.');
    expect(removeTakesText(7_200_000)).toBe('Takes 2 hours. You can stop it until then.');
  });

  it('the “move your money” line is the decided one, word for word, and every line is plain', () => {
    expect(HOME_REMOVE_TEXT.money).toBe(SIGN_IN_TEXT.passkeyRemovedMoney);
    expect(HOME_REMOVE_TEXT.confirmTitle).toBe(HOME_REMOVE_TEXT.button);
    for (const t of Object.values(HOME_REMOVE_TEXT)) expect(jargonIn(t), t).toEqual([]);
  });
});

describe('the request', () => {
  it('the child in the click; the fresh read and the route on NEAR; the retire-root nonce over the fresh root, this sign-in and the fresh epoch; one request; Removal started only once both providers show it waiting', async () => {
    const h = await harness();
    await h.show();
    // The page's list was read at epoch 4; the account moved to epoch 5 since: the fresh read wins.
    h.chain = wallet(5);
    h.calls.length = 0;
    h.click(openId());
    h.child = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    h.win.openResult = h.child;
    h.click('home-passkey-remove-go');
    expect(h.win.opened).toHaveLength(1);
    expect(h.win.opened[0]?.url).toBe(`${ENV.authOrigin}/login?mode=home`);
    expect(h.win.opened[0]?.target).toMatch(/^hana-home-remove-[0-9a-f]{32}$/u);
    expect(stageOf()).toBe('signing_in');
    expect(titleOf()).toBe(HOME_CANCEL_SIGN_IN_TITLE);
    expect(panelText()).toContain(CANCEL_TEXT.signInHint);
    await h.idle();
    expect(h.calls.map((c) => c.method).sort()).toEqual(['get_config', 'get_scope', 'primary:get_account', 'primary:get_identity', 'second:get_account', 'second:get_identity']);
    // A hello from another origin or window is not answered.
    h.win.message({ v: 1, t: 'hana:auth-hello' }, 'https://evil.example', h.child);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, remoteWindow());
    expect(h.child?.received).toEqual([]);
    const p = h.hello();
    if (!p) throw new Error('no parameters');
    // The cancel's message is never what this flow posts.
    expect(parseWindowMessage(h.child!.received.at(-1), ['hana:home-cancel-params'])).toBeNull();
    expect([p.signer, p.clientId, p.scopeId, p.rootKey, p.actorKey, p.epoch]).toEqual([ENV.signer, CLIENT_ID, S, key(P), key(G), 5]);
    expect(p.nonce).toBe(linkChangeNonce(ENV.signer, S, 'retire-root', fromHex(key(P)), fromHex(key(G)), 5, p.salt));
    expect(p.salt).toHaveLength(32);
    // Answered once.
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, h.child);
    expect(h.child?.received).toHaveLength(1);
    const readsBefore = h.section.reads;
    await h.google();
    expect(h.child?.closed).toBe(true);
    expect(h.sent).toHaveLength(1);
    const sent = h.sent[0]!;
    expect(sent.identity).toBe(h.identity);
    expect(sent.body).toEqual({ jwt: expect.stringMatching(/^ey/u), epoch: 5, salt: Array.from(p.salt), scopeId: S });
    expect(Object.keys(sent.body)).toEqual(['jwt', 'epoch', 'salt', 'scopeId']);
    expect([stageOf(), outcomeOf()]).toEqual(['result', 'done']);
    expect(titleOf()).toBe('Removal started');
    expect(panelLines()).toEqual([`This passkey stops working on ${DATE}.`, CANCEL_TEXT.devices]);
    // Close reads the list again: the row now says when the passkey stops, and offers nothing.
    h.click('home-passkey-remove-close');
    await h.idle();
    expect(h.section.reads).toBe(readsBefore + 1);
    expect(passkeyRow().textContent).toContain(`This passkey stops working on ${DATE}.`);
    expect(openButton()).toBeNull();
    expect(document.getElementById('home-passkey-remove')).toBeNull();
    // Nothing more was sent, and nothing went to storage.
    expect(h.sent).toHaveLength(1);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.localStorage.length).toBe(0);
  });

  it('while the request is sent: “Starting the removal”', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    let release: (() => void) | null = null;
    const base = h.reply;
    h.reply = () => new Promise((resolve) => void (release = () => void base().then(resolve)));
    const going = h.google();
    await vi.waitFor(() => expect(stageOf()).toBe('working'), { timeout: 5000 });
    expect(titleOf()).toBe('Starting the removal');
    expect(panelLines()).toEqual([CANCEL_TEXT.working]);
    // Leaving the app's page now does not drop it: the request runs on.
    h.section.leaveApp();
    await vi.waitFor(() => expect(release).not.toBeNull(), { timeout: 5000 });
    release!();
    await going;
    await h.idle();
    await vi.waitFor(() => expect(h.section.removeStage).toBe('result'), { timeout: 5000 });
    expect(h.section.removeOutcome).toBe('done');
  });

  it('when Journear couldn’t sign the devices out, the other devices line is said', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    const base = h.reply;
    h.reply = async () => ({ ...(await base()), sharesRevoked: false });
    await h.google();
    expect(titleOf()).toBe('Removal started');
    expect(panelLines()).toEqual([`This passkey stops working on ${DATE}.`, CANCEL_TEXT.devicesStay]);
  });

  it('where the wait is under a day the date carries the time, in UTC', async () => {
    const h = await harness({ chain: wallet(4, { retireDelayMs: 600_000 }) });
    await h.start();
    h.hello();
    h.reply = async () => {
      h.chain = { ...h.chain, removal: waitingBy(G, { effectiveAtMs: T0 + 600_000 }) };
      return { nearTx: 'tx1', effectiveAtMs: T0 + 600_000, sharesRevoked: true };
    };
    await h.google();
    expect(panelLines()[0]).toBe('This passkey stops working on 15 January, 08:10 UTC.');
  });
});

describe('never on the API’s word alone: the result is shown only where both providers agree with it', () => {
  it.each([
    ['the chain shows no removal', (h: H) => void (h.chain = wallet(5))],
    ['one provider shows it waiting and the other doesn’t', (h: H) => void ((h.chain = wallet(5, { removal: waitingBy(G) })), (h.chain2 = wallet(5)))],
    ['the removal that waits was asked by another sign-in', (h: H) => void (h.chain = wallet(5, { removal: waitingBy(E) }))],
    ['a removal is already in force', (h: H) => void (h.chain = wallet(5, { removal: waitingBy(G, { inForce: true, effectiveAtMs: T0 - 1000, requestedAtMs: T0 - WEEK }) }))],
  ] as [string, (h: H) => void][])('the API says yes but %s: “We couldn’t check the removal”, with Show again', async (_, after) => {
    const h = await harness();
    await h.start();
    h.hello();
    h.reply = async () => {
      after(h);
      return { nearTx: 'tx1', effectiveAtMs: T0 + WEEK, sharesRevoked: true };
    };
    await h.google();
    expect([stageOf(), outcomeOf()]).toEqual(['result', 'unknown']);
    expect(titleOf()).toBe('We couldn’t check the removal');
    expect(panelText()).toContain('Something went wrong, so we can’t tell whether the removal started. Sign in again to check.');
    expect(panelText()).toContain('Error code (for support): unchecked');
    expect(panelText()).not.toContain('Removal started');
    expect(h.sent).toHaveLength(1);
    const reads = h.section.reads;
    h.click('home-passkey-remove-again');
    await h.idle();
    expect(h.section.reads).toBe(reads + 1);
    // Never sent a second time by the page.
    expect(h.sent).toHaveLength(1);
  });

  it('no answer at all: unknown while nothing shows on chain; if this sign-in’s removal does wait, that is what is said', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    h.reply = async () => {
      throw new TypeError('network');
    };
    await h.google();
    expect(outcomeOf()).toBe('unknown');
    expect(panelText()).toContain('Error code (for support): api_unavailable');

    resetDom();
    const landed = await harness();
    await landed.start();
    landed.hello();
    landed.reply = async () => {
      landed.chain = wallet(5, { removal: waitingBy(G) });
      throw new TypeError('network');
    };
    await landed.google();
    expect(outcomeOf()).toBe('waiting');
    expect(titleOf()).toBe(`You asked to remove this passkey. It stops working on ${DATE}.`);
    expect(panelText()).not.toContain('Removal started');
  });

  it('a removal already waiting (the API’s removal_waiting): who asked and when it stops, from the chain; none on chain after all is unknown', async () => {
    for (const [by, title] of [
      [E, `Another sign-in asked to remove the passkey. It stops working on ${DATE}.`],
      [G, `You asked to remove this passkey. It stops working on ${DATE}.`],
    ] as [typeof E, string][]) {
      for (const err of [apiError(422, 'link_refused', { reason: 'removal_waiting' }), apiError(422, 'contract_rejected', { reason: 'removal_waiting' })]) {
        resetDom();
        const h = await harness();
        await h.start();
        h.hello();
        h.reply = async () => {
          h.chain = wallet(5, { removal: waitingBy(by) });
          throw err;
        };
        await h.google();
        expect(outcomeOf()).toBe('waiting');
        expect(titleOf()).toBe(title);
        expect(panelLines()).toEqual([]);
        h.click('home-passkey-remove-close');
        await h.idle();
        expect(passkeyRow().textContent).toContain(`This passkey stops working on ${DATE}.`);
      }
    }
    resetDom();
    const none = await harness();
    await none.start();
    none.hello();
    none.reply = async () => {
      throw apiError(422, 'link_refused', { reason: 'removal_waiting' });
    };
    await none.google();
    expect(outcomeOf()).toBe('unknown');
    expect(panelText()).toContain('Error code (for support): removal_waiting');
  });

  it('the removal already in force (sign_in_removed): “Too late. Passkey removed on …”, only when the chain says so', async () => {
    const inForce = waitingBy(E, { inForce: true, effectiveAtMs: T0 - 86_400_000, requestedAtMs: T0 - 86_400_000 - WEEK });
    for (const err of [apiError(409, 'sign_in_removed'), apiError(409, 'contract_rejected', { reason: 'sign_in_removed' })]) {
      resetDom();
      const h = await harness();
      await h.start();
      h.hello();
      h.reply = async () => {
        h.chain = wallet(5, { removal: inForce });
        throw err;
      };
      await h.google();
      expect(outcomeOf()).toBe('too_late');
      expect(titleOf()).toBe('Too late. Passkey removed on 14 January');
    }
    resetDom();
    const not = await harness();
    await not.start();
    not.hello();
    not.reply = async () => {
      throw apiError(409, 'sign_in_removed');
    };
    await not.google();
    expect(outcomeOf()).toBe('unknown');
  });

  // One test per refusal: each opens its own page.
  const REFUSED: [ApiError, string[]][] = [
    [apiError(403, 'home_account_mismatch'), [CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle]],
    [apiError(403, 'invalid_token'), [CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle]],
    [apiError(403, 'not_shared_client'), [CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle]],
    [apiError(403, 'backup_only'), [CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle]],
    [apiError(422, 'link_refused', { reason: 'stale_epoch' }), [CANCEL_TEXT.changed, CANCEL_TEXT.changedNext]],
    [apiError(422, 'link_refused', { reason: 'not_in_account' }), [CANCEL_TEXT.changed, CANCEL_TEXT.changedNext]],
    [apiError(422, 'contract_rejected', { reason: 'last_sign_in' }), [CANCEL_TEXT.changed, CANCEL_TEXT.changedNext]],
    [apiError(409, 'link_pending'), [CANCEL_TEXT.changed, CANCEL_TEXT.changedNext]],
    [apiError(429, 'rate_limited'), [CANCEL_TEXT.notNow]],
    [apiError(503, 'paused'), [CANCEL_TEXT.notNow]],
    [apiError(502, 'near_unavailable'), [CANCEL_TEXT.notNow]],
    [apiError(404, 'not_found'), [CANCEL_TEXT.notNow]],
    [apiError(401, 'some_other_401'), [CANCEL_TEXT.notNow]],
  ];
  it.each(REFUSED.map(([err, lines]) => [`${err.status} ${err.code}${typeof err.details.reason === 'string' ? ` (${err.details.reason})` : ''}`, err, lines] as const))('refused before anything ran: “Removal not started” with the reason: %s', async (_name, err, lines) => {
    const h = await harness();
    await h.start();
    h.hello();
    h.reply = async () => {
      throw err;
    };
    await h.google();
    expect(outcomeOf(), err.code).toBe('not_started');
    expect(titleOf()).toBe('Removal not started');
    expect(panelLines(), err.code).toEqual([...lines, `Error code (for support): ${err.code}`]);
    expect(h.signedOut).toBe(0);
    // Close: the row is as it was, with its button; the list is not read again.
    const reads = h.section.reads;
    h.click('home-passkey-remove-close');
    expect(openButton()).not.toBeNull();
    expect(h.section.reads).toBe(reads);
  });

  it('refused before anything ran, while a removal does wait on chain: what the chain shows is said instead', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    h.reply = async () => {
      h.chain = wallet(5, { removal: waitingBy(E) });
      throw apiError(429, 'rate_limited');
    };
    await h.google();
    expect(outcomeOf()).toBe('waiting');
    expect(titleOf()).toBe(`Another sign-in asked to remove the passkey. It stops working on ${DATE}.`);
  });

  it('Home’s own sign-in refused (the gate’s 401s): Home is told, and the row says to sign in again', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    h.reply = async () => {
      throw apiError(401, 'home_identity_expired');
    };
    await h.google();
    expect(h.signedOut).toBe(1);
    expect(titleOf()).toBe('Removal not started');
    expect(panelText()).toContain('Your sign-in to Passport Home has ended.');
  });

  it('an unknown answer, a timeout or a relayer fault is never “not started”', async () => {
    for (const err of [apiError(409, 'link_in_flight'), apiError(504, 'timeout'), apiError(502, 'relayer_unavailable'), apiError(500, 'internal'), apiError(502, 'bad_response'), apiError(422, 'contract_rejected')]) {
      resetDom();
      const h = await harness();
      await h.start();
      h.hello();
      h.reply = async () => {
        throw err;
      };
      await h.google();
      expect(outcomeOf(), err.code).toBe('unknown');
      expect(titleOf()).toBe('We couldn’t check the removal');
    }
  });
});

describe('nothing is sent unless every check before it passes', () => {
  it('a Google answer for another account, another nonce, another client, or with too many details is never sent', async () => {
    for (const claims of [{ sub: G2.sub }, { nonce: 'X'.repeat(43) }, { aud: 'other.apps.googleusercontent.com' }, { email: 'a@example.com' }] as Record<string, unknown>[]) {
      resetDom();
      const h = await harness();
      await h.start();
      const p = h.hello()!;
      // A token over the CANCEL nonce of the same keys is another nonce too.
      await h.google(claims.nonce ? { nonce: linkChangeNonce(ENV.signer, S, 'cancel-retire-root', fromHex(key(P)), fromHex(key(G)), 4, p.salt) } : claims);
      expect(outcomeOf(), JSON.stringify(claims)).toBe('not_started');
      expect(titleOf()).toBe('Removal not started');
      expect(panelLines().slice(0, 2)).toEqual([CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle]);
      expect(h.sent).toEqual([]);
      h.click('home-passkey-remove-close');
      expect(openButton()).not.toBeNull();
    }
  });

  it('Google’s screen cancelled, a child closed before it connected, a blocked window: “Removal not started”, nothing sent', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    await h.google({}, { error: 'access_denied' });
    expect(titleOf()).toBe('Removal not started');
    expect(panelLines()).toEqual([CANCEL_TEXT.notChecked, 'Error code (for support): login_cancelled']);
    expect(h.sent).toEqual([]);

    resetDom();
    const closed = await harness();
    await closed.start();
    closed.child!.closed = true;
    await vi.waitFor(() => expect(stageOf()).toBe('result'), { timeout: 3000 });
    expect(panelText()).toContain('Error code (for support): login_cancelled');
    expect(closed.child?.received).toEqual([]);

    resetDom();
    const blocked = await harness();
    await blocked.show();
    blocked.click(openId());
    blocked.win.openResult = null;
    blocked.click('home-passkey-remove-go');
    expect(titleOf()).toBe('Removal not started');
    expect(panelText()).toContain('Your browser blocked the sign-in window.');
    expect(blocked.sent).toEqual([]);
  });

  it('Go back while Google’s window is open closes it; a late answer is thrown away', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    h.click('home-passkey-remove-back');
    expect(h.child?.closed).toBe(true);
    expect(stageOf()).toBeNull();
    expect(openButton()).not.toBeNull();
    await h.google().catch(() => undefined);
    expect(h.sent).toEqual([]);
    expect(stageOf()).toBeNull();
  });

  const freshReads: [string, (h: H) => void, Opts, string, string][] = [
    ['a removal another sign-in asked for is waiting', (h) => void (h.chain = wallet(5, { removal: waitingBy(E) })), {}, 'waiting', `Another sign-in asked to remove the passkey. It stops working on ${DATE}.`],
    ['a removal this sign-in asked for is waiting', (h) => void (h.chain = wallet(5, { removal: waitingBy(G) })), {}, 'waiting', `You asked to remove this passkey. It stops working on ${DATE}.`],
    ['a removal is in force', (h) => void (h.chain = wallet(5, { removal: waitingBy(E, { inForce: true, effectiveAtMs: T0 - 86_400_000, requestedAtMs: T0 - 86_400_000 - WEEK }) })), {}, 'too_late', 'Too late. Passkey removed on 14 January'],
    ['this sign-in’s link is not active yet', (h) => void (h.chain = wallet(5, { members: [{ who: G, effectiveAtMs: T0 + 1, active: false }, { who: E, effectiveAtMs: T0 - 1, active: true }] })), {}, 'not_started', 'Removal not started'],
    ['this sign-in no longer opens the wallet', (h) => void (h.chain = wallet(5, { members: [{ who: E, effectiveAtMs: T0 - 1, active: true }] })), {}, 'not_started', 'Removal not started'],
    ['the second provider has another epoch', (h) => void (h.chain2 = wallet(6)), {}, 'not_started', 'Removal not started'],
    ['the shared client is not allowed', () => undefined, { registry: { allowShared: false } }, 'not_started', 'Removal not started'],
    ['the shared client is another one', () => undefined, { registry: { shared: ['another.apps.googleusercontent.com'] } }, 'not_started', 'Removal not started'],
    ['the registry read failed', () => undefined, { registry: { fail: true } }, 'not_started', 'Removal not started'],
  ];
  it.each(freshReads)('the fresh read decides, said as the chain has it, nothing posted to the child: %s', async (_name, change, o, outcome, title) => {
    const h = await harness(o);
    await h.show();
    change(h);
    h.click(openId());
    h.child = remoteWindow({ location: { pathname: '/login', search: '?mode=home' } as never });
    h.win.openResult = h.child;
    h.click('home-passkey-remove-go');
    await h.idle();
    expect([outcomeOf(), titleOf()]).toEqual([outcome, title]);
    expect(h.child.closed).toBe(true);
    h.win.message({ v: 1, t: 'hana:auth-hello' }, ENV.authOrigin, h.child);
    expect(h.child.received).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('Home’s own sign-in under way, or ended: nothing opens', async () => {
    const busy = await harness({ signingIn: true });
    await busy.show();
    busy.click(openId());
    busy.click('home-passkey-remove-go');
    expect(titleOf()).toBe('Removal not started');
    expect(panelText()).toContain('Finish signing in to Passport Home in the other window first, then try again.');
    expect(busy.win.opened).toEqual([]);
  });

  it('Home’s sign-in changed while Google was asked: nothing is sent', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    h.identity = fakeIdentity();
    await h.google();
    expect(h.sent).toEqual([]);
    expect(titleOf()).toBe('Removal not started');
    expect(panelText()).toContain('Your sign-in to Passport Home has ended.');
  });

  it('signing out of Home drops everything: the child closes and nothing is sent', async () => {
    const h = await harness();
    await h.start();
    h.hello();
    h.section.reset();
    expect(h.child?.closed).toBe(true);
    expect(h.section.removeStage).toBeNull();
    await h.google().catch(() => undefined);
    expect(h.sent).toEqual([]);
  });
});

describe('removeAnswer and removeChecked (fail closed)', () => {
  const none: RemoveRead = { ok: true, rootKey: key(P), epoch: 5, viewerKey: key(G), viewerActive: true, rootPasskey: true, removal: null };
  const mine: RemoveRead = { ...none, removal: { inForce: false, atMs: T0 + WEEK, waitMs: WEEK, requestedAtMs: T0, byViewer: true } };
  const theirs: RemoveRead = { ...none, removal: { inForce: false, atMs: T0 + WEEK, waitMs: WEEK, requestedAtMs: T0, byViewer: false } };
  const inForce: RemoveRead = { ...none, removal: { inForce: true, atMs: T0, waitMs: WEEK } };
  const failed: RemoveRead = { ok: false, code: 'sign_ins_disputed' };
  const notPasskey: RemoveRead = { ...mine, rootPasskey: false };
  const done: RemoveAnswer = { kind: 'done', sharesRevoked: true };

  it('“done” needs this sign-in’s own removal waiting on chain; everything else is unknown', () => {
    expect(removeChecked(done, mine)).toEqual({ kind: 'done', atMs: T0 + WEEK, waitMs: WEEK, sharesRevoked: true });
    for (const read of [none, theirs, inForce, failed, notPasskey]) expect(removeChecked(done, read)).toEqual({ kind: 'unknown', code: 'unchecked' });
  });

  it('a failed read is always unknown, whatever the API said', () => {
    const answers: RemoveAnswer[] = [done, { kind: 'waiting', code: 'removal_waiting' }, { kind: 'too_late', code: 'sign_in_removed' }, { kind: 'not_started', group: 'now', code: 'rate_limited' }, { kind: 'unknown', code: 'timeout' }];
    for (const a of answers) expect(removeChecked(a, failed).kind).toBe('unknown');
  });

  it('“not started” is said only while nothing waits; the chain’s own state otherwise', () => {
    const a: RemoveAnswer = { kind: 'not_started', group: 'you', code: 'home_account_mismatch' };
    expect(removeChecked(a, none)).toEqual(a);
    expect(removeChecked(a, theirs)).toEqual({ kind: 'waiting', byViewer: false, atMs: T0 + WEEK, waitMs: WEEK });
    expect(removeChecked(a, inForce)).toEqual({ kind: 'too_late', atMs: T0, waitMs: WEEK });
  });

  it('the API’s codes: only what certainly relayed nothing is “not started”', () => {
    expect(removeAnswer(new Error('x'))).toEqual({ kind: 'unknown', code: 'api_unavailable' });
    expect(removeAnswer(apiError(422, 'link_refused', { reason: 'removal_waiting' }))).toEqual({ kind: 'waiting', code: 'removal_waiting' });
    expect(removeAnswer(apiError(409, 'sign_in_removed'))).toEqual({ kind: 'too_late', code: 'sign_in_removed' });
    expect(removeAnswer(apiError(403, 'home_account_mismatch'))).toEqual({ kind: 'not_started', group: 'you', code: 'home_account_mismatch' });
    for (const code of HOME_GATE_401_CODES) expect(removeAnswer(apiError(401, code))).toEqual({ kind: 'not_started', group: 'signed_out', code });
    expect(removeAnswer(apiError(404, 'not_found'))).toEqual({ kind: 'not_started', group: 'now', code: 'not_found' });
    expect(removeAnswer(apiError(404, 'unknown_thing')).kind).toBe('unknown');
    expect(removeAnswer(apiError(422, 'contract_rejected')).kind).toBe('unknown');
    expect(removeAnswer(apiError(422, 'contract_rejected', { reason: 'stale_epoch' }))).toEqual({ kind: 'not_started', group: 'changed', code: 'contract_rejected' });
    expect(removeAnswer(apiError(500, 'Bad Code!')).kind).toBe('unknown');
  });

  it('the reason lines are Home’s existing ones', () => {
    expect(removeReason('you', 'x')).toEqual(['We couldn’t check it was you.', 'If you picked a different Google account, try again with the one you signed in with here.']);
    expect(removeReason('changed', 'x')).toEqual(['The ways to sign in to this wallet may have changed since this page showed them.', 'Close this, then choose “Show again” to see them as they are now.']);
    expect(removeReason('now', 'x')).toEqual(['Journear couldn’t do this just now. Try again later.']);
    expect(removeReason('check', 'x')).toEqual(['Google didn’t finish checking it’s you.']);
  });
});

describe('the Home API’s retire call', () => {
  const answering = (answer: unknown, status = 200) => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { sent, api: homeApi(ENV.apiUrl, fetchFn) };
  };
  const identity = { header: async () => 'h' } as unknown as HomeIdentity;
  const body = { jwt: 'eyJ.x.y', epoch: 3, salt: Array.from(new Uint8Array(32).fill(1)), scopeId: S };

  it('sends exactly its four fields to /v1/home/link/retire, signed by the Home key, once', async () => {
    const a = answering({ result: { effectiveAtMs: T0 + WEEK }, nearTx: 'tx9', sharesRevoked: true });
    expect(await a.api.retire(identity, { ...body, extra: 1 } as never)).toEqual({ nearTx: 'tx9', effectiveAtMs: T0 + WEEK, sharesRevoked: true });
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]!.url).toBe(`${new URL(ENV.apiUrl).origin}/v1/home/link/retire`);
    expect(a.sent[0]!.init.method).toBe('POST');
    expect(new Headers(a.sent[0]!.init.headers).get('x-hana-home')).toBe('h');
    expect(JSON.parse(new TextDecoder().decode(a.sent[0]!.init.body as Uint8Array))).toEqual(body);
  });

  it('believes only {result: {effectiveAtMs}}: a cancel’s answer, a missing or odd time, or extra fields in the result are not a start', async () => {
    expect((await answering({ result: { effectiveAtMs: 5 }, nearTx: 'tx9' }).api.retire(identity, body)).sharesRevoked).toBe(false);
    for (const answer of [{ result: null, nearTx: 'tx9' }, { nearTx: 'tx9' }, { result: {} }, { result: { effectiveAtMs: '5' } }, { result: { effectiveAtMs: 0 } }, { result: { effectiveAtMs: 1.5 } }, { result: { effectiveAtMs: 5, more: 1 } }, { result: [5] }, { result: { effectiveAtMs: 5 }, nearTx: 7 }]) {
      await expect(answering(answer).api.retire(identity, body), JSON.stringify(answer)).rejects.toMatchObject({ code: 'bad_response' });
    }
    await expect(answering({ error: 'x', code: 'home_account_mismatch' }, 403).api.retire(identity, body)).rejects.toMatchObject({ status: 403, code: 'home_account_mismatch' });
  });
});
