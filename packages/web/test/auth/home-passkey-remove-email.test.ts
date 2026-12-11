// @vitest-environment happy-dom
// Passport Home's "Remove this passkey" for an EMAIL backup (D1046; home-passkey-remove.ts in home-sign-ins.ts): which
// rows offer it; the confirmation's code line; "Start removal" opens no window, reads the wallet again and the scope's
// email client on NEAR, and only then asks the issuer's Home route for a removal code (the root, the epoch and a fresh
// salt: no action, no actor); the code's screens in the row; every check of the token before the one request; and the
// results, the same as a Google backup's. Nothing is sent to the API unless every check before it passed.
import { ApiError, base64UrlEncode, fromHex, identityKeyHex, linkChangeNonce } from '@hana-id/core';
import { jargonIn } from '@hana-id/brand/plain-words';
import { beforeEach, describe, expect, it } from 'vitest';
import { ServerClock } from '../../src/auth/clock.ts';
import { dom } from '../../src/auth/dom.ts';
import { CHANGE_TEXT } from '../../src/auth/email-page.ts';
import type { HomeConfig, HomeIdentity, HomeRetireBody, HomeScope } from '../../src/auth/home-api.ts';
import { type HomeChallenge, type HomeRetireCommitment, homeEmailApi, homeEmailStep } from '../../src/auth/home-email.ts';
import { CANCEL_TEXT } from '../../src/auth/home-link-cancel.ts';
import { HOME_REMOVE_TEXT, removeReason } from '../../src/auth/home-passkey-remove.ts';
import { type HomeSignIns, type HomeSignInsWho, startHomeSignIns } from '../../src/auth/home-sign-ins.ts';
import type { NearReader } from '../../src/auth/near-rpc.ts';
import { CLIENT_ID, ENV, FakeWindow, pageText, resetDom } from './helpers.ts';

const T0 = 1_800_000_000_000; // 2027-01-15T08:00:00Z
const WEEK = 7 * 86_400_000;
const S = 'scope1';
const ISS = 'https://issuer.hana.test/v1/email';
const P = { provider: 'passkey', sub: 'c'.repeat(64) };
const G = { provider: 'google', sub: '104857600000000000001' };
const E = { provider: 'email', sub: `e1.${'A'.repeat(43)}` };
const E2 = { provider: 'email', sub: `e1.${'B'.repeat(43)}` };
const ADDRESS = 'pat@mail.example';
const key = (i: { provider: string; sub: string }): string => identityKeyHex(S, i.provider, i.sub);
const asEmail: HomeSignInsWho = { provider: 'email', sub: E.sub, address: ADDRESS };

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

const scopeOf = (o: Partial<HomeScope> = {}): HomeScope => ({ scopeId: S, mine: true, coverage: 'email', googleClientId: null, supportId: null, addresses: [], sharedScope: false, apps: [{ appId: 'app_sodax1', name: 'Sodax', status: 'active', environment: 'live', origins: ['https://sodax.example'], logoUrl: null }], appsTotal: 1, appsOpen: 1, ...o });

/** An email token in the issuer's JWS JSON form; the page reads its claims only (the API checks the signature). */
const emailJws = (claims: Record<string, unknown>): string => JSON.stringify({ payload: base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims))), signatures: [{ protected: 'e30', signature: 'c2ln' }] });

interface Opts {
  who?: HomeSignInsWho | null;
  scope?: Partial<HomeScope>;
  chain?: Chain;
  /** The env has no issuer Home route. */
  noIssuer?: boolean;
  /** What NEAR lists as the scope's clients (default: its own email client). */
  clients?: [string, string][] | null;
  nearFails?: boolean;
  signingIn?: boolean;
}

interface H {
  section: HomeSignIns;
  chain: Chain;
  win: FakeWindow;
  calls: string[];
  /** What the issuer's Home route was asked. */
  starts: { email: string; commitment: HomeRetireCommitment; identity: string }[];
  verifies: { challengeId: string; code: string }[];
  /** What `startRetire` throws, when set. */
  startError: Error | null;
  /** Changes the next token's claims. */
  claims: Record<string, unknown>;
  tokens: string[];
  sent: { identity: HomeIdentity; body: HomeRetireBody }[];
  reply: () => Promise<{ nearTx: string | null; effectiveAtMs: number; sharesRevoked: boolean }>;
  signedOut: number;
  identity: HomeIdentity;
  /** Who Home's remove flow sees signed in (changed by a test to act a sign-out or another account). */
  live: { identity: HomeIdentity; sub: string; email?: string } | null;
  click(id: string): void;
  idle(): Promise<void>;
  show(): Promise<void>;
  /** Remove this passkey, then Start removal, and waits. */
  start(): Promise<void>;
  /** Types the code and presses Continue. */
  code(code?: string): Promise<void>;
}

const fakeIdentity = (): HomeIdentity =>
  ({ publicKey: new Uint8Array(32), salt: new Uint8Array(32), expiresAtMs: T0 + 900_000, nonce: 'n', usable: true, endsAtMs: T0 + 900_000, token: 'home-identity-token', attach() {}, header: async () => 'h', end() {} }) as HomeIdentity;

async function harness(o: Opts = {}): Promise<H> {
  const running = new Set<Promise<unknown>>();
  const win = new FakeWindow('/home', '');
  const who = o.who === undefined ? asEmail : o.who;
  const identity = fakeIdentity();
  const h = { chain: o.chain ?? wallet(), win, calls: [], starts: [], verifies: [], startError: null, claims: {}, tokens: [], sent: [], signedOut: 0, identity } as unknown as H;
  h.live = who?.provider === 'email' && who.address ? { identity, sub: who.sub, email: who.address } : who?.provider === 'google' ? { identity, sub: who.sub } : null;
  // The API's yes, and the chain as it then is: E's removal waiting.
  h.reply = async () => {
    h.chain = { ...h.chain, removal: waitingBy(E), epoch: h.chain.epoch + 1 };
    return { nearTx: 'tx1', effectiveAtMs: T0 + WEEK, sharesRevoked: true };
  };
  const at = (second: boolean) => async (method: string, args: unknown): Promise<unknown> => {
    h.calls.push(`${second ? 'second' : 'primary'}:${method}`);
    if (method === 'get_config') return { shared_clients: [['google', CLIENT_ID]], ...(h.chain.retireDelayMs !== undefined ? { retire_delay_ms: h.chain.retireDelayMs, pending_retire_delay: null } : {}) };
    const a = args as Record<string, string>;
    const v = views(h.chain, a.scope_id as string, { provider: a.provider as string, sub: a.sub as string });
    return method === 'get_identity' ? v.identity : v.account;
  };
  const near: NearReader = {
    getSession: () => Promise.reject(new Error('not used')),
    txOutcome: () => Promise.reject(new Error('not used')),
    view: async (_s, method) => {
      h.calls.push(method);
      if (o.nearFails) throw new Error('rpc down');
      if (method === 'get_scope') return o.clients === null ? null : { id: S, allow_shared: false, clients: o.clients ?? [['email', `email:${S}`]] };
      throw new Error(`unexpected view ${method}`);
    },
    independent: () => ({ primary: at(false), second: at(true) }),
  };
  const config: HomeConfig = { serverTimeMs: T0, signer: ENV.signer, sharedGoogleClientId: CLIENT_ID, exitGoogleClientId: null, emailSignIn: true, passkeySignIn: false };
  const challenge = (): HomeChallenge => ({ challengeId: 'C'.repeat(43), expiresAtMs: T0 + 600_000, resendAfterMs: T0 + 30_000 });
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
    remove: {
      authOrigin: ENV.authOrigin,
      api: {
        retire: async (id, body) => {
          h.sent.push({ identity: id, body: structuredClone(body) });
          return h.reply();
        },
      },
      relay: { readRelay: () => Promise.reject(new Error('an email request reads no relay')) },
      jwks: async () => null,
      clock: new ServerClock(() => T0),
      sleep: async () => {},
      config: () => config,
      signingIn: () => o.signingIn === true,
      onSignedOut: () => void (h.signedOut += 1),
      session: () => h.live,
      emailIss: ISS,
      email: o.noIssuer
        ? null
        : {
            startRetire: async (email, commitment, id) => {
              h.starts.push({ email, commitment: { ...commitment, salt: Uint8Array.from(commitment.salt) }, identity: id });
              if (h.startError) throw h.startError;
              return challenge();
            },
            resend: async () => challenge(),
            verify: async (challengeId, code) => {
              h.verifies.push({ challengeId, code });
              const c = h.starts.at(-1)!.commitment;
              const nonce = linkChangeNonce(ENV.signer, c.scopeId, 'retire-root', fromHex(c.rootIk), fromHex(key(E)), c.epoch, c.salt);
              const token = emailJws({ iss: ISS, aud: `email:${c.scopeId}`, sub: E.sub, iat: Math.floor(T0 / 1000), exp: Math.floor(T0 / 1000) + 600, nonce, jti: `home-retire.${'A'.repeat(22)}`, ...h.claims });
              h.tokens.push(token);
              return token;
            },
          },
    },
  });
  h.click = (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id} on the page: ${pageText()}`);
    (el as HTMLElement).click();
  };
  h.idle = async () => {
    for (let quiet = 0; quiet < 50; quiet++) {
      await new Promise((r) => setImmediate(r));
      if (running.size === 0 && quiet > 3) return;
    }
  };
  h.show = async () => {
    document.getElementById('app')!.replaceChildren(h.section.appView(scopeOf(o.scope)));
    h.click('home-sign-ins-show');
    await h.idle();
  };
  h.start = async () => {
    await h.show();
    h.click(openId());
    h.click('home-passkey-remove-go');
    await h.idle();
  };
  h.code = async (code = '123456') => {
    const input = document.getElementById('home-passkey-remove-email-code') as HTMLInputElement | null;
    if (!input) throw new Error(`No code field on the page: ${pageText()}`);
    input.value = code;
    input.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await h.idle();
  };
  return h;
}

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

beforeEach(() => resetDom());

describe('which rows offer “Remove this passkey” to an email sign-in', () => {
  it('the passkey’s row of a wallet made with a passkey, whose scope lists an email client, viewed by an email sign-in that opens it; showing it asks nothing of the issuer', async () => {
    const h = await harness();
    await h.show();
    const b = openButton();
    expect(b?.textContent).toBe('Remove this passkey');
    expect(b?.closest('li')?.getAttribute('data-role')).toBe('first');
    expect(h.starts).toEqual([]);
    expect(h.win.opened).toEqual([]);
    // The contract's wait was read on both providers.
    expect(h.calls).toContain('primary:get_config');
    expect(h.calls).toContain('second:get_config');
    // Where the button is offered neither read-only sentence is said (as for a Google sign-in, D1042).
    expect(document.getElementById('home-sign-ins-read-only')?.textContent ?? '').not.toContain('can’t');
  });

  it('not without the issuer’s Home route, on another route, while this email’s link still waits, on a contract without removals, or while a removal waits', async () => {
    for (const o of [
      { noIssuer: true },
      { scope: { coverage: 'exit' as const } },
      { scope: { coverage: 'none' as const } },
      { scope: { coverage: 'shared' as const, googleClientId: CLIENT_ID } },
      { chain: wallet(4, { members: [{ who: E, effectiveAtMs: T0 + 86_400_000, active: false }] }) },
      { chain: wallet(4, { retireDelayMs: undefined }) },
      { chain: wallet(5, { removal: waitingBy(G) }) },
      // A wallet made with Google, which this email opens too.
      { chain: wallet(4, { root: G, members: [{ who: E, effectiveAtMs: T0 - 1, active: true }] }) },
    ] as Opts[]) {
      resetDom();
      const h = await harness(o);
      await h.show();
      expect(openButton(), JSON.stringify(o)).toBeNull();
      expect(h.starts).toEqual([]);
    }
  });

  it('the wait is not even read where an email sign-in could not ask', async () => {
    const h = await harness({ noIssuer: true });
    await h.show();
    expect(h.calls.filter((c) => c.endsWith('get_config'))).toEqual([]);
  });
});

describe('the confirmation for an email sign-in', () => {
  it('the same chosen words, with the code line in place of Google’s; nothing is sent by asking, and Go back changes nothing', async () => {
    const h = await harness();
    await h.show();
    h.click(openId());
    expect(stageOf()).toBe('confirm');
    expect(titleOf()).toBe('Remove this passkey');
    expect(panelLines()).toEqual(['Takes 7 days. You can stop it until then.', 'Removing this passkey won’t make this wallet safe. If someone else may have it, move your money to a new wallet.', 'We’ll send one more code to your email address to check it’s you.']);
    expect(panelText()).not.toContain('Google');
    expect([...document.querySelectorAll('#home-passkey-remove button')].map((b) => b.textContent)).toEqual(['Start removal', 'Go back']);
    expect(h.starts).toEqual([]);
    h.click('home-passkey-remove-back');
    expect(document.getElementById('home-passkey-remove')).toBeNull();
    expect(openButton()).not.toBeNull();
    expect(h.starts).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('the code line is D881’s own, word for word, and plain', () => {
    expect(HOME_REMOVE_TEXT.checkEmail).toBe(CHANGE_TEXT.checkEmail);
    expect(jargonIn(HOME_REMOVE_TEXT.checkEmail)).toEqual([]);
  });
});

describe('an email backup’s request', () => {
  it('no window; the fresh read and the email client on NEAR; a code asked for the root, the fresh epoch and a fresh salt, with Home’s own sign-in; the code’s screens; one request; Removal started only once both providers show it waiting', async () => {
    const h = await harness({ chain: wallet(7) });
    await h.start();
    expect(h.win.opened).toEqual([]);
    expect(h.calls).toContain('get_scope');
    // Exactly what the issuer needs and nothing it must decide itself: no action, no actor, no nonce.
    expect(h.starts).toHaveLength(1);
    const s = h.starts[0]!;
    expect(s.email).toBe(ADDRESS);
    expect(s.identity).toBe('home-identity-token');
    expect(Object.keys(s.commitment).sort()).toEqual(['epoch', 'rootIk', 'salt', 'scopeId']);
    expect({ scopeId: s.commitment.scopeId, rootIk: s.commitment.rootIk, epoch: s.commitment.epoch }).toEqual({ scopeId: S, rootIk: key(P), epoch: 7 });
    expect(s.commitment.salt).toHaveLength(32);
    // The code's own screens, in the row.
    expect(stageOf()).toBe('code');
    expect(document.getElementById('home-passkey-remove-email-title')?.textContent).toBe('Check your email');
    expect(document.getElementById('home-passkey-remove-email-to')?.textContent).toBe(ADDRESS);
    expect(document.getElementById('home-passkey-remove')?.getAttribute('aria-labelledby')).toBe('home-passkey-remove-email-title');
    expect(h.sent).toEqual([]);

    await h.code('654321');
    expect(h.verifies).toEqual([{ challengeId: 'C'.repeat(43), code: '654321' }]);
    // One request: the issuer's token as it came, the epoch and the salt the code was asked for, this one wallet.
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.identity).toBe(h.identity);
    expect(h.sent[0]!.body).toEqual({ jwt: h.tokens[0], epoch: 7, salt: Array.from(s.commitment.salt), scopeId: S });
    expect(stageOf()).toBe('result');
    expect(outcomeOf()).toBe('done');
    expect(titleOf()).toBe('Removal started');
    expect(panelLines()).toEqual([`This passkey stops working on ${DATE}.`, CANCEL_TEXT.devices]);
    // Close reads the list again: the passkey's row now carries the date.
    h.click('home-passkey-remove-close');
    await h.idle();
    expect(pageText()).toContain(`This passkey stops working on ${DATE}.`);
    expect(openButton()).toBeNull();
    expect(h.sent).toHaveLength(1);
  });

  it('while the wallet is read again: “Starting the removal”, and nothing asked of the issuer yet', async () => {
    const h = await harness();
    await h.show();
    h.click(openId());
    h.click('home-passkey-remove-go');
    expect(stageOf()).toBe('checking');
    expect(titleOf()).toBe('Starting the removal');
    expect(h.starts).toEqual([]);
    // Another press on the row's button does nothing while one request is under way.
    expect(openButton()).toBeNull();
    await h.idle();
    expect(stageOf()).toBe('code');
  });

  it('never on the API’s word alone: a yes with nothing waiting on chain is “We couldn’t check the removal”', async () => {
    const h = await harness();
    h.reply = async () => ({ nearTx: 'tx1', effectiveAtMs: T0 + WEEK, sharesRevoked: true });
    await h.start();
    await h.code();
    expect(h.sent).toHaveLength(1);
    expect(outcomeOf()).toBe('unknown');
    expect(titleOf()).toBe(HOME_REMOVE_TEXT.unknownTitle);
  });

  it('the API’s refusals are shown as for a Google backup: one already waiting, and a proof it won’t take', async () => {
    const h = await harness();
    h.reply = async () => {
      h.chain = { ...h.chain, removal: waitingBy(G), epoch: h.chain.epoch + 1 };
      throw new ApiError(422, 'link_refused', 'refused', null, 'req1', { reason: 'removal_waiting' });
    };
    await h.start();
    await h.code();
    expect(outcomeOf()).toBe('waiting');
    expect(titleOf()).toBe(`Another sign-in asked to remove the passkey. It stops working on ${DATE}.`);

    resetDom();
    const h2 = await harness();
    h2.reply = async () => {
      throw new ApiError(403, 'not_home_proof', 'refused', null, 'req1', {});
    };
    await h2.start();
    await h2.code();
    expect(outcomeOf()).toBe('not_started');
    // The reason is the code check's: no line about picking a Google account.
    expect(panelLines().slice(0, 1)).toEqual([CANCEL_TEXT.notYou]);
    expect(panelText()).not.toContain('Google');
  });
});

describe('nothing is sent unless every check before it passes', () => {
  it('a token for another nonce, Home’s own audience, another scope, another issuer, an expired one or another address’s is never sent', async () => {
    for (const claims of [
      { nonce: 'A'.repeat(43) },
      { aud: 'hana-home' },
      { aud: 'email:scope2' },
      { iss: 'https://evil.example/v1/email' },
      { exp: Math.floor(T0 / 1000) - 1 },
      { sub: E2.sub },
    ]) {
      resetDom();
      const h = await harness();
      h.claims = claims;
      await h.start();
      await h.code();
      expect(h.sent, JSON.stringify(claims)).toEqual([]);
      expect(outcomeOf()).toBe('not_started');
      expect(titleOf()).toBe('Removal not started');
      expect(panelLines()[0]).toBe(CANCEL_TEXT.notYou);
      expect(panelText()).not.toContain('Google');
    }
  });

  it('the fresh read decides: a removal now waiting or in force is said as the chain has it; an email that no longer opens the wallet, a scope without its email client, a failed read: no code is asked for', async () => {
    const cases: { o: Opts; change?: (h: H) => void; outcome: string; says?: string }[] = [
      { o: {}, change: (h) => void (h.chain = wallet(5, { removal: waitingBy(G) })), outcome: 'waiting', says: `Another sign-in asked to remove the passkey. It stops working on ${DATE}.` },
      { o: {}, change: (h) => void (h.chain = wallet(5, { removal: waitingBy(E) })), outcome: 'waiting', says: `You asked to remove this passkey. It stops working on ${DATE}.` },
      { o: {}, change: (h) => void (h.chain = wallet(5, { removal: waitingBy(G, { inForce: true, effectiveAtMs: T0 }) })), outcome: 'too_late' },
      { o: {}, change: (h) => void (h.chain = wallet(5, { members: [{ who: E, effectiveAtMs: T0 + 1, active: false }] })), outcome: 'not_started' },
      { o: { clients: [] }, outcome: 'not_started' },
      { o: { clients: [['email', 'hana-home']] }, outcome: 'not_started' },
      { o: { clients: [['email', 'email:scope2']] }, outcome: 'not_started' },
      { o: { clients: null }, outcome: 'not_started' },
      { o: { nearFails: true }, outcome: 'not_started' },
    ];
    for (const c of cases) {
      resetDom();
      const h = await harness(c.o);
      await h.show();
      h.click(openId());
      c.change?.(h);
      h.click('home-passkey-remove-go');
      await h.idle();
      expect(h.starts, JSON.stringify(c.o)).toEqual([]);
      expect(h.sent).toEqual([]);
      expect(outcomeOf(), JSON.stringify(c.o)).toBe(c.outcome);
      if (c.says) expect(titleOf()).toBe(c.says);
    }
  });

  it('the issuer’s refusals end it with nothing sent: the wallet changed, Home’s sign-in ended, a route that isn’t there', async () => {
    const stop = async (code: string, status: number) => {
      resetDom();
      const h = await harness();
      h.startError = new ApiError(status, code, 'refused', null, null, {});
      await h.start();
      expect(h.starts).toHaveLength(1);
      expect(h.sent).toEqual([]);
      expect(outcomeOf()).toBe('not_started');
      return h;
    };
    await stop('retire_refused', 409);
    expect(panelLines().slice(0, 2)).toEqual([CANCEL_TEXT.changed, CANCEL_TEXT.changedNext]);
    const out = await stop('home_identity_invalid', 401);
    expect(out.signedOut).toBe(1);
    // An issuer from before this route (or a contract before layout v7) answers an unknown kind.
    await stop('bad_request', 400);
    expect(panelLines()[0]).toBe(CANCEL_TEXT.notNow);
    await stop('origin_not_allowed', 403);
    expect(panelLines()[0]).toBe(CANCEL_TEXT.notNow);
  });

  it('a limit or an outage at the issuer stays on the code’s own screen, with nothing sent', async () => {
    const h = await harness();
    h.startError = new ApiError(429, 'rate_limited', 'slow down', null, null, {});
    await h.start();
    expect(stageOf()).toBe('code');
    expect(panelText()).toContain('Too many attempts. Try again later.');
    // The first screen: what the code is for, where it goes, and its own Send code.
    expect(document.getElementById('home-passkey-remove-email-title')?.textContent).toBe('Remove this passkey');
    expect(panelText()).toContain(HOME_REMOVE_TEXT.checkEmail);
    expect(document.getElementById('home-passkey-remove-email-send')).not.toBeNull();
    expect(h.sent).toEqual([]);
  });

  it('Cancel on the code’s screen puts the row back as it was; a wrong code stays on the screen; nothing is sent', async () => {
    const h = await harness();
    await h.start();
    await h.code('12');
    expect(stageOf()).toBe('code');
    expect(h.verifies).toEqual([]);
    h.click('home-passkey-remove-email-cancel');
    expect(document.getElementById('home-passkey-remove')).toBeNull();
    expect(openButton()).not.toBeNull();
    expect(h.sent).toEqual([]);
    expect(h.section.removeStage).toBeNull();
  });

  it('Home’s own sign-in under way, ended, or changed while the code was typed: nothing is sent', async () => {
    const busy = await harness({ signingIn: true });
    await busy.start();
    expect(busy.starts).toEqual([]);
    expect(outcomeOf()).toBe('not_started');

    resetDom();
    const ended = await harness();
    await ended.show();
    ended.click(openId());
    ended.live = null;
    ended.click('home-passkey-remove-go');
    await ended.idle();
    expect(ended.starts).toEqual([]);
    expect(outcomeOf()).toBe('not_started');

    resetDom();
    const changed = await harness();
    await changed.start();
    changed.live = { identity: fakeIdentity(), sub: E.sub, email: ADDRESS };
    await changed.code();
    expect(changed.sent).toEqual([]);
    expect(outcomeOf()).toBe('not_started');
  });

  it('signing out of Home drops everything: the code’s screens end and a late token is thrown away', async () => {
    const h = await harness();
    await h.start();
    expect(stageOf()).toBe('code');
    h.section.reset();
    expect(h.section.removeStage).toBeNull();
    expect(h.sent).toEqual([]);
  });

  it('a Google sign-in is asked nothing of the issuer (its request is Google’s window, as before)', async () => {
    const h = await harness({ who: { provider: 'google', sub: G.sub, address: null }, scope: { coverage: 'shared', googleClientId: CLIENT_ID } });
    await h.show();
    h.click(openId());
    expect(panelLines().at(-1)).toBe(HOME_REMOVE_TEXT.checkGoogle);
    expect(h.starts).toEqual([]);
  });
});

describe('the reason lines and the issuer call', () => {
  it('a code check’s “We couldn’t check it was you.” has no Google line; a Google check’s keeps it', () => {
    expect(removeReason('you', 'email_token_invalid', false)).toEqual([CANCEL_TEXT.notYou]);
    expect(removeReason('you', 'token_invalid')).toEqual([CANCEL_TEXT.notYou, CANCEL_TEXT.notYouGoogle]);
    expect(removeReason('changed', 'retire_refused', false)).toEqual([CANCEL_TEXT.changed, CANCEL_TEXT.changedNext]);
  });

  it('startRetire posts exactly {email, kind, commitment{scopeId, rootIk, epoch, salt}, identity} to the issuer’s Home route', async () => {
    const seen: { url: string; body: unknown; init: RequestInit }[] = [];
    const api = homeEmailApi('https://issuer.hana.test/anything', async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body)), init: init as RequestInit });
      return new Response(JSON.stringify({ challengeId: 'C'.repeat(43), expiresAtMs: T0 + 600_000, resendAfterMs: T0 + 30_000 }), { status: 202, headers: { 'content-type': 'application/json' } });
    });
    const c = await api.startRetire(ADDRESS, { scopeId: S, rootIk: key(P), epoch: 4, salt: new Uint8Array(32).fill(7) }, 'tok');
    expect(c.challengeId).toBe('C'.repeat(43));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://issuer.hana.test/v1/email/home/start');
    expect(seen[0]!.body).toEqual({ email: ADDRESS, kind: 'retire', commitment: { scopeId: S, rootIk: key(P), epoch: 4, salt: Array(32).fill(7) }, identity: 'tok' });
    expect(seen[0]!.init.credentials).toBe('omit');
  });

  it('sendAtOnce sends the first code with no press, only for a fixed address; without it nothing is sent until “Send code”', async () => {
    const make = (o: { sendAtOnce?: boolean; address: string | null }) => {
      const root = document.createElement('div');
      document.getElementById('app')!.append(root);
      let starts = 0;
      const step = homeEmailStep({
        d: dom(document),
        root,
        isGesture: () => true,
        now: () => T0,
        title: 'T',
        intro: 'I',
        address: o.address,
        ...(o.sendAtOnce ? { sendAtOnce: true } : {}),
        start: async () => {
          starts += 1;
          return { challengeId: 'C'.repeat(43), expiresAtMs: T0 + 600_000, resendAfterMs: T0 + 30_000 };
        },
        api: { resend: async () => Promise.reject(new Error('unused')), verify: async () => Promise.reject(new Error('unused')) },
        onToken: () => {},
        onStop: () => {},
        onCancel: () => {},
        ids: `s${Math.random().toString(36).slice(2)}`,
      });
      return { step, starts: () => starts };
    };
    const at = make({ sendAtOnce: true, address: ADDRESS });
    const plain = make({ address: ADDRESS });
    const typed = make({ sendAtOnce: true, address: null });
    await new Promise((r) => setImmediate(r));
    expect(at.starts()).toBe(1);
    expect(at.step.stage).toBe('code');
    expect(plain.starts()).toBe(0);
    expect(plain.step.stage).toBe('address');
    expect(typed.starts()).toBe(0);
  });
});
