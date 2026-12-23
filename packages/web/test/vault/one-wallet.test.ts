// The check before a new wallet ("one wallet per person"), the wallet page's side (vault/one-wallet.ts, login.ts): what a
// first sign-in sends and in which order, what every refusal of POST /v1/login leads to, when the window may leave, and
// that a sign-in without the check, or by a person whose wallet is open, is the one it was before it.
import {
  ApiError,
  type FollowNotice,
  type RelayPayload,
  autoLinkNonce,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  identityKey,
  isFollowNotice,
  passkeySwitchLeg,
  sessionHashOf,
} from '@hana-id/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { oneWalletOn } from '../../src/vault/early-wire.ts';
import { API_FAILED_MESSAGE, apiErrorToVault } from '../../src/vault/errors.ts';
import { parseGoogleMatch } from '../../src/vault/issuer.ts';
import { NEW_WALLET_CODES, NEW_WALLET_MARKS, WALLET_CHECK_WAIT_MS, refusalOf } from '../../src/vault/one-wallet.ts';
import {
  Browser,
  EMAIL_ENV,
  EMAIL_SUB,
  ENV,
  type EmailIssuer,
  type Google,
  type LoginRun,
  RPC_FALLBACK,
  SCOPE,
  SUB,
  type Tab,
  apiError,
  emailClaims,
  emailIssuer,
  enableEmail,
  google,
  popupHello,
  readyTab,
  sleepReal,
  tokenClaims,
} from './harness.ts';

let g: Google;
let issuer: EmailIssuer;
const tabs: Tab[] = [];
beforeAll(async () => {
  [g, issuer] = await Promise.all([google(), emailIssuer()]);
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.close();
    t.browser.timers.dispose();
  }
});

const G = { provider: 'google', sub: SUB };
const E = { provider: 'email', sub: EMAIL_SUB };
const ik = (r: { provider: string; sub: string }) => identityKey(SCOPE, r.provider, r.sub);
const hex = (r: { provider: string; sub: string }) => Buffer.from(ik(r)).toString('hex');
const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;
const ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });
const ACCESS = 'ya29.test';
const SEALED = `se1.${'A'.repeat(60)}`;
const CHALLENGE = { challengeId: 'C'.repeat(43), expiresAtMs: 1_800_000_600_000, to: 'm…@example.com' };
const base = { decision: 'none', googleHosted: true, linkable: true, check: 'clear', address: 'known' };
const caseA = { decision: 'case_a', googleHosted: false, linkable: true, check: 'match', address: 'known' };

/** What the page hears of a sign-in its person cancelled: the same for every end the check brings. */
const CANCELLED = { code: 'login_cancelled', message: 'The sign-in was cancelled' };

type Answer = Response | undefined;
type LoginBodyOf = Record<string, unknown>;
interface Opts {
  on?: boolean;
  /** Without email login (the issuer's record only). */
  emailOff?: boolean;
  googleOff?: boolean;
  /** The API's answer to the n-th /v1/login (from 1); undefined: the fake API opens the wallet. */
  login?: (body: LoginBodyOf, n: number) => Answer | Promise<Answer>;
}

function browser(o: Opts = {}): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.app = {
    ...b.backend.app,
    ...(o.on === false ? {} : { oneWallet: true }),
    ...(o.emailOff ? { loginMethods: ['google'], email: undefined } : {}),
    ...(o.googleOff ? { google: null, loginMethods: ['email'] } : {}),
  };
  b.backend.googleMatch = () => base;
  let n = 0;
  b.backend.overrides.set('/v1/login', (c) => o.login?.(c.body as LoginBodyOf, ++n));
  return b;
}

async function tab(b: Browser, marks: string[] = []): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env: ENV2, sdk: '0.6.0', options: { googleEmailFlow: 'token_first', popupWatch: { pollMs: 5, graceMs: 20 }, earlyMark: (n) => void marks.push(n) } });
  tabs.push(t);
  return t;
}

const logins = (b: Browser): LoginBodyOf[] => b.backend.calls.filter((c) => c.path === '/v1/login').map((c) => c.body as LoginBodyOf);
const refuse = (code: string, more: Record<string, unknown> = {}) => apiError(409, code, more);
const until = async (ok: () => boolean, what: string): Promise<void> => {
  const end = Date.now() + 4_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleepReal(2);
  }
};

/** The window's side of one leg: its first slot, its follow-up key, and what it writes and reads there. */
class Leg {
  constructor(
    readonly t: Tab,
    readonly run: LoginRun,
    readonly first: string,
    readonly followKey: Uint8Array,
  ) {}
  /** The notice slots read so far. */
  readonly read: number[] = [];
  private get relayKey(): Uint8Array {
    return this.run.params.relayKey as Uint8Array;
  }
  private async put(id: string, value: unknown): Promise<void> {
    await this.t.browser.backend.writeRelayRaw(id, await encryptRelayPayload(this.relayKey, id, value as RelayPayload));
  }
  slot1(value: unknown = { accessToken: ACCESS }): Promise<void> {
    return this.put(followSlot(this.followKey, 1).id, value);
  }
  /** Google's answer as the window relays it (`slot1: false`: the access token comes later, or never). */
  async google(o: { slot1?: boolean } = {}): Promise<string> {
    if (o.slot1 !== false) await this.slot1();
    const token = await g.token(tokenClaims(this.run.params, {}, this.t.browser.timers.now));
    await this.put(this.first, { idToken: token, access: 'follow' });
    return token;
  }
  emailToken(over: Record<string, unknown> = {}): Promise<string> {
    return issuer.token(emailClaims(this.run.params, over, this.t.browser.timers.now));
  }
  /** The issuer's link token for this very sign-in: Google joins the email's wallet. */
  linkToken(): Promise<string> {
    const p = this.run.params;
    const session = { signer: ENV.signer, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: 0, maxUses: p.maxUses as number, salt: p.salt as Uint8Array };
    return this.emailToken({ nonce: autoLinkNonce({ signer: ENV.signer, scopeId: SCOPE, sessionHash: sessionHashOf(session), sessionIk: ik(G), join: 1, joinerIk: ik(G), targetRootIk: ik(E), targetEpoch: 0, immediate: true }) });
  }
  async email(): Promise<string> {
    const token = await this.emailToken();
    await this.put(this.first, { idToken: token });
    return token;
  }
  written(n: number): boolean {
    return this.t.browser.backend.relay.has(followSlot(this.followKey, n).id);
  }
  async notice(n: number): Promise<FollowNotice> {
    await until(() => this.written(n), `slot ${n}`);
    const { id } = followSlot(this.followKey, n);
    this.read.push(n);
    return decryptRelayValue(this.relayKey, id, await this.t.browser.backend.takeRelay(id), isFollowNotice);
  }
  answer(n: number, value: unknown): Promise<void> {
    return this.put(followSlot(this.followKey, n + 1).id, value);
  }
  /** The leg the window goes on with after answering the notice in slot `n`. */
  next(n: number): Leg {
    const leg = passkeySwitchLeg(this.followKey, n);
    return new Leg(this.t, this.run, leg.id, leg.followKey);
  }
}

async function start(t: Tab, method?: 'google' | 'email'): Promise<{ leg: Leg; pending: ReturnType<Tab['request']>; run: LoginRun }> {
  const pending = t.request('hana_login', method ? { method } : {});
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { leg: new Leg(t, run, run.params.relayId as string, run.params.followKey as Uint8Array), pending, run };
}
const pathNow = (t: Tab) => (t.vault as unknown as { session: { path: string; sealedEmail: string | null } | null }).session;
/** The session every login of a sign-in used, and its token: the same ones each time it is sent again. */
const sameSession = (bodies: LoginBodyOf[]) => bodies.map((x) => JSON.stringify([x.jwt, x.sessionPublicKey, x.salt, x.expiresAtMs, x.maxUses, x.keyIndex]));

/** The order of everything a sign-in asks of the API's login, the issuer and the relay's notices. */
function record(b: Browser): string[] {
  const out: string[] = [];
  const login = b.backend.overrides.get('/v1/login');
  b.backend.overrides.set('/v1/login', (c) => {
    out.push(`login${(c.body as LoginBodyOf).ahead ? ' ahead' : ''}`);
    return login?.(c);
  });
  const match = b.backend.googleMatch!;
  b.backend.googleMatch = (body) => {
    out.push(`match link:${String(body.link)}${body.confirmed ? ' confirmed' : ''}`);
    return match(body);
  };
  const rec = b.backend.googleRecord;
  b.backend.googleRecord = (body) => {
    out.push('record');
    return rec(body);
  };
  return out;
}

describe('the marks of a new person’s sign-in, for measuring with the browser’s tools', () => {
  const ours = (marks: readonly string[]): string[] => marks.filter((m) => m.startsWith('hana-wallet:'));
  const { sent, refused, clear } = NEW_WALLET_MARKS;
  const run = async (o: Opts, match: () => unknown, marks: string[] = []): Promise<{ marks: string[]; timings: Record<string, number> }> => {
    const b = browser(o);
    b.backend.googleMatch = match as typeof b.backend.googleMatch;
    const t = await tab(b, marks);
    const { leg, pending } = await start(t);
    await leg.google();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    return { marks: ours(marks), timings: (reply.result as { timings: Record<string, number> }).timings };
  };

  it('every login sent, a refusal between two, and the match that lets the window go; fixed names only', async () => {
    expect(Object.isFrozen(NEW_WALLET_MARKS)).toBe(true);
    // The login is answered once the match has been.
    const marks: string[] = [];
    const plain = await run({ login: () => until(() => marks.includes(clear), 'the match').then(() => undefined) }, () => base, marks);
    expect(plain.marks).toEqual([sent, clear]);
    // The match ran beside the login, not in `verify`, and its round trip is still reported.
    expect(plain.timings.matchRtt).toBeGreaterThanOrEqual(0);
    const late = await run({ login: (_b, n) => (n === 1 ? refuse('google_address_needed') : undefined) }, () => ({ ...base, check: 'unsure' }));
    expect(late.marks).toEqual([sent, refused, sent]);
  });

  it('none without the check, nor for a person whose wallet is open', async () => {
    expect((await run({ on: false }, () => base)).marks).toEqual([]);
    const b = browser();
    b.backend.opened.add(hex(G));
    const marks: string[] = [];
    const { leg, pending } = await start(await tab(b, marks));
    await leg.google();
    expect((await pending).error).toBeUndefined();
    expect(ours(marks)).toEqual([]);
  });
});

describe('without the check (`oneWallet` not true): exactly the sign-in before it', () => {
  it('a first Google sign-in, with email login: google-match is waited for, then one login, no new field', async () => {
    const b = browser({ on: false });
    const order = record(b);
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const match = b.backend.googleMatch!;
    b.backend.googleMatch = async (body) => {
      const a = await match(body);
      await gate;
      return a;
    };
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    await until(() => order.length === 1, 'the match');
    await sleepReal(30);
    // Nothing goes to the API before the match answered.
    expect(order).toEqual(['match link:true']);
    answer();
    expect((await pending).error).toBeUndefined();
    expect(order).toEqual(['match link:true', 'login']);
    expect(Object.keys(logins(b)[0]!).sort()).toEqual(['expiresAtMs', 'jwt', 'keyIndex', 'maxUses', 'pk1', 'pk2', 'salt', 'sessionPublicKey', 'signature']);
  });

  it('a first Google sign-in, without email login: the login, then google-record; never google-match', async () => {
    const b = browser({ on: false, emailOff: true });
    const order = record(b);
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toBeUndefined();
    await until(() => order.length === 2, 'the record');
    expect(order).toEqual(['login', 'record']);
    expect(logins(b)[0]).not.toHaveProperty('ahead');
  });

  it('a first sign-in lets its window go at the chain step, as before', async () => {
    let open!: () => void;
    const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
    const b = browser({ on: false, login: () => gate });
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    expect((await leg.notice(2)).t).toBe('leave');
    open();
    expect((await pending).error).toBeUndefined();
  });

  it('is off for anything but an exact true', () => {
    expect([{ oneWallet: true }, {}, { oneWallet: false }, { oneWallet: 'true' }, { oneWallet: 1 }, null].map(oneWalletOn)).toEqual([true, false, false, false, false, false]);
  });
});

describe('a returning person waits for nothing more with the check on', () => {
  it.each([
    ['google', G],
    ['email', E],
  ] as const)('%s: the same order, no `ahead`, and the window leaves at the chain step', async (method, who) => {
    const seen: { on: boolean; order: string[]; keys: string[] }[] = [];
    for (const on of [false, true]) {
      let open!: () => void;
      const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
      const b = browser({ on, login: () => gate });
      b.backend.opened.add(hex(who));
      const order = record(b);
      const t = await tab(b);
      const { leg, pending } = await start(t, method);
      await (method === 'google' ? leg.google() : leg.email());
      expect((await leg.notice(2)).t).toBe('leave');
      open();
      expect((await pending).error).toBeUndefined();
      await until(() => method === 'email' || order.length === 2, 'the match');
      seen.push({ on, order: [...order].sort(), keys: Object.keys(logins(b)[0]!).sort() });
    }
    expect(seen[1]!.order).toEqual(seen[0]!.order);
    expect(seen[1]!.keys).toEqual(seen[0]!.keys);
    expect(seen[1]!.keys).not.toContain('ahead');
  });

  it('one who waits for google-match today (a NEAR provider is down) still does: no login before its answer, and no `ahead`', async () => {
    for (const on of [false, true]) {
      let match!: (v: Record<string, unknown>) => void;
      const b = browser({ on });
      b.backend.opened.add(hex(G));
      b.backend.rpcDown.add(RPC_FALLBACK);
      b.backend.googleMatch = () => new Promise((r) => (match = r));
      const t = await tab(b);
      const { leg, pending } = await start(t);
      await leg.google();
      await until(() => match !== undefined, 'the match');
      await sleepReal(150);
      expect(logins(b), `on: ${on}`).toEqual([]);
      match(base);
      expect((await pending).error).toBeUndefined();
      expect(logins(b).map((x) => x.ahead)).toEqual([undefined]);
    }
  });

  it('without email login: the login, then the record, never google-match', async () => {
    const b = browser({ emailOff: true });
    b.backend.opened.add(hex(G));
    const order = record(b);
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toBeUndefined();
    await until(() => order.length === 2, 'the record');
    expect(order).toEqual(['login', 'record']);
  });
});

describe('a first Google sign-in', () => {
  it('goes ahead of google-match, saying so, and stays open until the login succeeded when the match says nothing', async () => {
    let match!: (v: Record<string, unknown>) => void;
    const b = browser();
    b.backend.googleMatch = () => new Promise((r) => (match = r));
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toBeUndefined();
    expect(logins(b).map((x) => x.ahead)).toEqual([true]);
    // The window's only notice is the last word: it never left early.
    expect((await leg.notice(2)).t).toBe('done');
    // The late answer still brings the sealed address.
    match({ ...base, sealedEmail: SEALED });
    await until(() => pathNow(t)?.sealedEmail === SEALED, 'the sealed address');
  });

  it.each([
    ['clear', 'leave'],
    ['match', 'done'],
    ['in_use', 'done'],
    ['pending', 'done'],
    ['unsure', 'done'],
    [undefined, 'done'],
    ['fine', 'done'],
  ])('check %s while the login runs: the window’s next word is `%s`', async (check, word) => {
    let open!: () => void;
    const gate = new Promise<undefined>((r) => (open = () => r(undefined)));
    const b = browser({ login: () => gate });
    b.backend.googleMatch = () => ({ ...base, check });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    if (word === 'leave') expect((await leg.notice(2)).t).toBe('leave');
    else {
      await until(() => logins(b).length === 1, 'the login');
      await sleepReal(40);
      expect(leg.written(2)).toBe(false);
    }
    open();
    expect((await pending).error).toBeUndefined();
    if (word === 'done') expect((await leg.notice(2)).t).toBe('done');
  });

  it('`clear` is never permission: a login refused after it is not let through', async () => {
    const b = browser({ login: () => refuse('other_sign_in_in_use', { method: 'email' }) });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    const reply = await Promise.race([pending, leg.notice(2)]);
    expect(reply).not.toHaveProperty('result');
    expect(pathNow(t)).toBeNull();
    expect(logins(b)).toHaveLength(1);
  });

  it('google_address_needed: waits for google-match, then the same login once more, without `ahead`', async () => {
    let match!: (v: Record<string, unknown>) => void;
    const b = browser({ login: (_b, n) => (n === 1 ? refuse('google_address_needed') : undefined) });
    b.backend.googleMatch = () => new Promise((r) => (match = r));
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    await until(() => logins(b).length === 1, 'the first login');
    await sleepReal(30);
    expect(logins(b)).toHaveLength(1);
    match(base);
    expect((await pending).error).toBeUndefined();
    const sent = logins(b);
    expect(sent.map((x) => x.ahead)).toEqual([true, undefined]);
    expect(new Set(sameSession(sent)).size).toBe(1);
    // One match for the whole sign-in.
    expect(b.backend.matchCalls).toHaveLength(1);
  });

  it('google_address_needed a second time ends the sign-in: never asked a third time', async () => {
    const b = browser({ login: () => refuse('google_address_needed') });
    b.backend.googleMatch = () => ({ ...base, check: 'unsure' });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toMatchObject({ code: 'api_unavailable' });
    expect(logins(b)).toHaveLength(2);
    expect(await leg.notice(2)).toEqual({ t: 'stop', code: 'api_unavailable' });
  });

  it('an address Google hasn’t confirmed: the window says so, the page gets a plain error', async () => {
    const b = browser({ login: () => refuse('google_address_needed') });
    b.backend.googleMatch = () => ({ decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_verified' });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    const { error } = await pending;
    expect(error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
    expect(JSON.stringify(error)).not.toMatch(/google_|verified|other_/u);
    expect(await leg.notice(2)).toEqual({ t: 'stop', code: 'google_email_unverified' });
    expect(logins(b)).toHaveLength(1);
  });

  it.each([[false], [true]])('an address not shared (without email login: %s): the permission screen, then the new access token', async (emailOff) => {
    let known = false;
    const b = browser({ emailOff, login: () => (known ? undefined : refuse('google_address_needed')) });
    b.backend.googleMatch = (body) => {
      if (body.accessToken === 'ya29.again') known = true;
      return known ? base : { decision: 'none', googleHosted: false, linkable: false, check: 'unsure', address: 'not_shared' };
    };
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect(await leg.notice(2)).toEqual({ t: 'email_consent', reason: 'declined', loginHint: SUB });
    await leg.answer(2, { accessToken: 'ya29.again' });
    expect((await pending).error).toBeUndefined();
    expect(pathNow(t)?.path).toBe(pathOf(G));
  });

  it('match_first: waits for google-match, then again without `ahead`; to a login that wasn’t ahead it ends the sign-in', async () => {
    for (const again of [undefined, refuse('match_first')]) {
      let match!: (v: Record<string, unknown>) => void;
      const b = browser({ login: (body) => (body.ahead ? refuse('match_first') : again) });
      b.backend.googleMatch = () => new Promise((r) => (match = r));
      const t = await tab(b);
      const { leg, pending } = await start(t);
      await leg.google();
      await until(() => logins(b).length === 1, 'the first login');
      await sleepReal(20);
      expect(logins(b)).toHaveLength(1);
      match(base);
      const { error } = await pending;
      if (again) expect(error).toMatchObject({ code: 'api_unavailable' });
      else expect(error).toBeUndefined();
      expect(logins(b).map((x) => x.ahead)).toEqual([true, undefined]);
    }
  });

  it('the email issuer down, the address already known (the head start): the wallet opens', async () => {
    const b = browser();
    b.backend.googleMatch = () => apiError(500, 'internal');
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toBeUndefined();
  });

  it('the email issuer down and no head start: "try again", and no wallet', async () => {
    const b = browser({ login: () => refuse('google_address_needed') });
    b.backend.googleMatch = () => apiError(500, 'internal');
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toMatchObject({ code: 'api_unavailable' });
    expect(logins(b)).toHaveLength(1);
  });

  it('other_sign_in_has_wallet (email), Google-hosted: the silent link goes with the same login', async () => {
    const b = browser({ login: (body) => (body.linkJwt ? undefined : refuse('other_sign_in_has_wallet', { method: 'email' })) });
    b.backend.opened.add(hex(E));
    const t = await tab(b);
    const { leg, pending } = await start(t);
        const token = await leg.linkToken();
    b.backend.googleMatch = () => ({ ...caseA, googleHosted: true, emailToken: token, linkImmediate: true });
    await leg.google();
    expect((await pending).error).toBeUndefined();
    expect(logins(b).map((x) => typeof x.linkJwt)).toEqual(['undefined', 'string']);
    // The wallet is the email's own, not a second one.
    expect(pathNow(t)?.path).toBe(pathOf(E));
    expect(b.backend.opened.has(hex(G))).toBe(false);
  });

  it('other_sign_in_has_wallet (email), not Google-hosted: today’s code screen; nothing is sent until its answer', async () => {
    const b = browser({ login: () => refuse('other_sign_in_has_wallet', { method: 'email' }) });
    b.backend.opened.add(hex(E));
    b.backend.googleMatch = () => ({ ...caseA, challenge: CHALLENGE });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect(await leg.notice(2)).toEqual({ t: 'link_code', ...CHALLENGE });
    expect(logins(b)).toHaveLength(1);
    await leg.answer(2, { error: 'email_cancelled' });
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(b.backend.opened.has(hex(G))).toBe(false);
  });

  it('a login that never got through the window’s closing: no screen can be shown, so "try again" and no wallet', async () => {
    let open!: (r: Answer) => void;
    const gate = new Promise<Answer>((r) => (open = r));
    const b = browser({ login: () => gate });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await leg.notice(2)).t).toBe('leave');
    open(refuse('other_sign_in_in_use', { method: 'email' }));
    expect((await pending).error).toMatchObject({ code: 'api_unavailable' });
    expect(logins(b)).toHaveLength(1);
  });
});

describe('without email login', () => {
  it('a new wallet: google-match beside the login, and no record after it', async () => {
    const b = browser({ emailOff: true });
    const order = record(b);
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toBeUndefined();
    await sleepReal(30);
    expect([...order].sort()).toEqual(['login ahead', 'match link:true']);
  });

  it('an issuer that has no match for it (403): the address goes to google-record, and the login is sent once more', async () => {
    const b = browser({ emailOff: true, login: (_b, n) => (n === 1 ? refuse('google_address_needed') : undefined) });
    b.backend.googleMatch = () => apiError(403, 'email_not_enabled');
    b.backend.googleRecord = () => ({ accepted: true, sealedEmail: SEALED });
    const order = record(b);
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error).toBeUndefined();
    expect(order.filter((x) => x !== 'login' && x !== 'login ahead')).toEqual(['match link:true', 'record']);
    expect(logins(b)).toHaveLength(2);
    expect(pathNow(t)?.sealedEmail).toBe(SEALED);
  });

  it('the email has a wallet: "Link and continue" first, and only then the link', async () => {
    const b = browser({ emailOff: true, login: (body) => (body.linkJwt ? undefined : refuse('other_sign_in_has_wallet', { method: 'email' })) });
    b.backend.opened.add(hex(E));
    const t = await tab(b);
    const { leg, pending } = await start(t);
        const token = await leg.linkToken();
    b.backend.googleMatch = (body) => (body.confirmed ? { ...caseA, googleHosted: true, emailToken: token, linkImmediate: true } : { ...caseA, googleHosted: true });
    await leg.google();
    expect(await leg.notice(2)).toEqual({ t: 'link_ask', canLink: true });
    expect(b.backend.matchCalls.map((c) => c.confirmed)).toEqual([undefined]);
    await leg.answer(2, { choice: 'link' });
    expect((await pending).error).toBeUndefined();
    expect(b.backend.matchCalls.map((c) => c.confirmed)).toEqual([undefined, true]);
    expect(pathNow(t)?.path).toBe(pathOf(E));
  });

  it('not Google-hosted: after "Link and continue" the code, in the same window', async () => {
    const b = browser({ emailOff: true, login: (body) => (body.linkJwt ? undefined : refuse('other_sign_in_has_wallet', { method: 'email' })) });
    b.backend.opened.add(hex(E));
    b.backend.googleMatch = (body) => (body.confirmed ? { ...caseA, challenge: CHALLENGE } : caseA);
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect(await leg.notice(2)).toEqual({ t: 'link_ask', canLink: true });
    await leg.answer(2, { choice: 'link' });
    expect(await leg.notice(4)).toEqual({ t: 'link_ask', canLink: true, challenge: CHALLENGE });
        await leg.answer(4, { idToken: await leg.linkToken(), as: 'link' });
    expect((await pending).error).toBeUndefined();
    expect(pathNow(t)?.path).toBe(pathOf(E));
  });

  it('"No": no wallet, no link; the window goes back to the choices and a Google sign-in there starts afresh', async () => {
    const b = browser({ emailOff: true, login: () => refuse('other_sign_in_has_wallet', { method: 'email' }) });
    b.backend.googleMatch = () => caseA;
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await leg.notice(2)).t).toBe('link_ask');
    await leg.answer(2, { choice: 'no' });
    const again = leg.next(2);
    await again.google();
    expect((await again.notice(2)).t).toBe('link_ask');
    await again.answer(2, { error: 'email_cancelled' });
    expect((await pending).error).toMatchObject({ code: 'login_cancelled' });
    expect(b.backend.matchCalls.every((c) => c.confirmed === undefined)).toBe(true);
    expect(b.backend.opened.size).toBe(0);
  });

  it('it can’t be linked: the window points to the wallet page and the sign-in ends', async () => {
    const b = browser({ emailOff: true, login: () => refuse('other_sign_in_has_wallet', { method: 'email' }) });
    b.backend.googleMatch = () => ({ ...caseA, linkable: false });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect(await leg.notice(2)).toEqual({ t: 'link_ask', canLink: false });
    // "Link and continue" isn't on that screen: an answer that says so links nothing.
    await leg.answer(2, { choice: 'link' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.matchCalls).toHaveLength(1);
  });

  it('the email was just used here: never offered, the window says this app can’t', async () => {
    const b = browser({ emailOff: true, login: () => refuse('other_sign_in_in_use', { method: 'email' }) });
    b.backend.googleMatch = () => ({ ...base, check: 'in_use' });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(await leg.notice(2)).toEqual({ t: 'stop', code: 'sign_in_not_offered' });
  });
});

describe('a first email sign-in', () => {
  it('stays open until the login succeeded; the body has no new field', async () => {
    const b = browser();
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    expect((await pending).error).toBeUndefined();
    expect((await leg.notice(2)).t).toBe('done');
    expect(logins(b)[0]).not.toHaveProperty('ahead');
    expect(logins(b)[0]).not.toHaveProperty('noGoogleHere');
  });

  it.each([
    ['other_sign_in_has_wallet', { method: 'google' }, { t: 'use_other', method: 'google', why: 'has_wallet' }],
    ['other_sign_in_has_wallet', { method: 'google', root: 'passkey' }, { t: 'use_other', method: 'google', why: 'has_wallet', root: 'passkey' }],
    ['other_sign_in_in_use', { method: 'google' }, { t: 'use_other', method: 'google', why: 'in_use' }],
  ])('%s %o: the Google screen, then Google in the same window opens the wallet', async (code, more, want) => {
    const b = browser({ login: (_b, n) => (n === 1 ? refuse(code, more) : undefined) });
    b.backend.opened.add(hex(G));
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    expect(await leg.notice(2)).toEqual(want);
    await leg.answer(2, { choice: 'other' });
    const next = leg.next(2);
    await next.google();
    expect((await pending).error).toBeUndefined();
    expect(pathNow(t)?.path).toBe(pathOf(G));
    expect(b.backend.opened.has(hex(E))).toBe(false);
  });

  it('google_wallet_unknown, "No": the same login says so and opens the wallet', async () => {
    const b = browser({ login: (body) => (body.noGoogleHere ? undefined : refuse('google_wallet_unknown')) });
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    expect(await leg.notice(2)).toEqual({ t: 'google_before' });
    await leg.answer(2, { choice: 'no' });
    expect((await pending).error).toBeUndefined();
    const sent = logins(b);
    expect(sent.map((x) => x.noGoogleHere)).toEqual([undefined, true]);
    expect(new Set(sameSession(sent)).size).toBe(1);
  });

  it('google_wallet_unknown, "Yes": Google in the same window; the "No" is never said', async () => {
    const b = browser({ login: (_b, n) => (n === 1 ? refuse('google_wallet_unknown') : undefined) });
    b.backend.opened.add(hex(G));
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    await leg.notice(2);
    await leg.answer(2, { choice: 'yes' });
    await leg.next(2).google();
    expect((await pending).error).toBeUndefined();
    expect(logins(b).some((x) => 'noGoogleHere' in x)).toBe(false);
  });

  it('google_wallet_unknown after a "No" ends the sign-in: the question is asked once', async () => {
    const b = browser({ login: () => refuse('google_wallet_unknown') });
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    await leg.notice(2);
    await leg.answer(2, { choice: 'no' });
    expect((await pending).error?.code).toBe('api_unavailable');
    expect(logins(b)).toHaveLength(2);
  });

  it('an app without Google: "Yes" points to the wallet page, and Google is never named', async () => {
    const b = browser({ googleOff: true, login: () => refuse('google_wallet_unknown') });
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    expect(await leg.notice(2)).toEqual({ t: 'google_before' });
    await leg.answer(2, { choice: 'yes' });
    expect(await leg.notice(4)).toEqual({ t: 'link_ask', canLink: false });
    await leg.answer(4, { error: 'email_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
  });

  it.each(['other_sign_in_has_wallet', 'other_sign_in_in_use'])('an app without Google, %s: the window says this app can’t', async (code) => {
    const b = browser({ googleOff: true, login: () => refuse(code, { method: 'google' }) });
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    const { error } = await pending;
    expect(error?.code).toBe('login_cancelled');
    expect(JSON.stringify(error)).not.toMatch(/google/iu);
    expect(await leg.notice(2)).toEqual({ t: 'stop', code: 'sign_in_not_offered' });
    expect(b.backend.matchCalls).toEqual([]);
  });
});

describe('every sign-in', () => {
  it.each([
    [1, 'opens the wallet'],
    [9, '"try again", with nothing of the check in the error'],
  ])('wallet_check_unavailable %d time(s): asked once more after 2 s, then %s', async (answers) => {
    const b = browser({ login: (_b, n) => (n <= answers ? apiError(503, 'wallet_check_unavailable') : undefined) });
    const t = await tab(b);
    const waits: number[] = [];
    const real = t.browser.timers.setTimeout.bind(t.browser.timers);
    t.browser.timers.setTimeout = (fn, ms) => {
      if (logins(b).length === 1) waits.push(ms);
      return real(fn, ms);
    };
    const { leg, pending } = await start(t, 'email');
    await leg.email();
    const { error } = await pending;
    if (answers === 1) expect(error).toBeUndefined();
    else expect(error).toMatchObject({ code: 'api_unavailable' });
    expect(waits).toContain(WALLET_CHECK_WAIT_MS);
    expect(JSON.stringify(error ?? {})).not.toContain('wallet_check');
    expect(logins(b)).toHaveLength(2);
  });

  it('a session used for a refused login was never sent to NEAR: no revocation, no recovery', async () => {
    const b = browser({ login: () => refuse('google_address_needed') });
    const t = await tab(b);
    const { leg, pending } = await start(t);
    await leg.google();
    await pending;
    const paths = new Set(b.backend.calls.map((c) => c.path));
    for (const p of ['/v1/sessions', '/v1/derive', '/v1/sessions/revoke', '/v1/revoke']) expect(paths.has(p)).toBe(false);
  });

  it('a person who goes to and fro ends: at most three changes, and the window hears it on the leg it is on', async () => {
    const b = browser({ login: (body) => refuse('other_sign_in_in_use', { method: String(body.jwt).startsWith('{') ? 'google' : 'email' }) });
    b.backend.googleMatch = () => ({ ...base, check: 'in_use' });
    const t = await tab(b);
    const { leg, pending } = await start(t, 'email');
    let now = leg;
    let last = leg;
    for (let i = 0; i < 4; i++) {
      await (i % 2 === 0 ? now.email() : now.google());
      expect((await now.notice(2)).t).toBe('use_other');
      await now.answer(2, { choice: 'other' });
      last = now;
      now = now.next(2);
    }
    // Nothing is written while the person is still away (it would be gone after two minutes).
    await sleepReal(40);
    expect([last.written(4), now.written(2)]).toEqual([false, false]);
    await now.email();
    expect(await now.notice(2)).toEqual({ t: 'stop', code: 'api_unavailable' });
    expect(last.written(4)).toBe(false);
    expect((await pending).error).toEqual(CANCELLED);
    expect(logins(b)).toHaveLength(4);
  });

  it('without email login, "No" again and again with the same Google account: it ends, and the window says to start again', async () => {
    const b = browser({ emailOff: true, login: () => refuse('other_sign_in_has_wallet', { method: 'email' }) });
    b.backend.googleMatch = () => caseA;
    const t = await tab(b);
    const { leg, pending } = await start(t);
    let now = leg;
    for (let i = 0; i < 4; i++) {
      await now.google();
      expect((await now.notice(2)).t).toBe('link_ask');
      await now.answer(2, { choice: 'no' });
      now = now.next(2);
    }
    await now.google();
    expect(await now.notice(2)).toEqual({ t: 'stop', code: 'api_unavailable' });
    expect((await pending).error).toEqual(CANCELLED);
  });

  it.each(['fails', 'goes on with email'] as const)('a sign-in that %s while google-match runs: nothing records it afterwards', async (how) => {
    let free!: () => void;
    const hold = new Promise<void>((r) => (free = r));
    let done = false;
    const b = browser(
      how === 'fails'
        ? { emailOff: true, login: () => ((done = true), apiError(403, 'app_suspended')) }
        : { login: (body) => (String(body.jwt).startsWith('{') ? undefined : refuse('other_sign_in_in_use', { method: 'email' })) },
    );
    b.backend.googleMatch = async () => {
      await hold;
      return apiError(403, 'email_not_enabled');
    };
    const signals: AbortSignal[] = [];
    const order = record(b);
    const t = await tab(b);
    const issuerApi = (t.vault as unknown as { issuer?: { googleMatch: (b: unknown, s: AbortSignal) => Promise<unknown> } }).issuer;
    if (issuerApi) {
      const real = issuerApi.googleMatch.bind(issuerApi);
      issuerApi.googleMatch = (body, s) => (signals.push(s), real(body, s));
    }
    const { leg, pending } = await start(t);
    await leg.google();
    if (how === 'fails') {
      expect((await pending).error?.code).toBe('app_suspended');
      expect(done).toBe(true);
    } else {
      expect((await leg.notice(2)).t).toBe('use_other');
      await leg.answer(2, { choice: 'other' });
      await leg.next(2).email();
      expect((await pending).error).toBeUndefined();
    }
    free();
    await sleepReal(80);
    expect(order.filter((x) => x === 'record')).toEqual([]);
    expect(signals.map((s) => s.aborted)).toEqual([true]);
  });

  describe('what ends a sign-in never tells the partner’s page how else its person signs in', () => {
    const link = async (l: Leg) => {
      expect((await l.notice(2)).t).toBe('link_ask');
      await l.answer(2, { choice: 'link' });
    };
    const hasEmail = (body: LoginBodyOf) => (body.linkJwt ? undefined : refuse('other_sign_in_has_wallet', { method: 'email' }));
    const code = (error: string) => async (l: Leg) => {
      await link(l);
      expect(await l.notice(4)).toMatchObject({ t: 'link_ask', challenge: CHALLENGE });
      await l.answer(4, { error });
    };
    type Row = [string, Opts & { match?: (body: Record<string, unknown>, l: Leg) => unknown; method?: 'email' }, (l: Leg) => Promise<unknown>, string | null, 'cancelled' | 'unavailable'];
    const codeFirst = (body: Record<string, unknown>) => (body.confirmed ? { ...caseA, challenge: CHALLENGE } : caseA);
    const rows: Row[] = [
      ['Google hasn’t confirmed the address', { login: () => refuse('google_address_needed'), match: () => ({ ...base, check: 'unsure', address: 'not_verified' }) }, async () => undefined, 'google_email_unverified', 'unavailable'],
      ['the address asked for twice', { login: () => refuse('google_address_needed'), match: () => ({ ...base, check: 'unsure' }) }, async () => undefined, 'api_unavailable', 'unavailable'],
      ['the other sign-in, refused with a link too', { login: () => refuse('other_sign_in_has_wallet', { method: 'email' }), match: async (_b, l) => ({ ...caseA, googleHosted: true, emailToken: await l.linkToken(), linkImmediate: true }) }, async () => undefined, 'link_refused', 'cancelled'],
      ['Google-only: email was just used', { emailOff: true, login: () => refuse('other_sign_in_in_use', { method: 'email' }), match: () => ({ ...base, check: 'in_use' }) }, async () => undefined, 'sign_in_not_offered', 'cancelled'],
      ['Google-only: the email can’t be linked', { emailOff: true, login: hasEmail, match: () => ({ ...caseA, linkable: false }) }, async (l) => (await l.notice(2), l.answer(2, { error: 'email_cancelled' })), 'login_cancelled', 'cancelled'],
      ['Google-only: linked, but the issuer is gone', { emailOff: true, login: hasEmail, match: (body) => (body.confirmed ? apiError(500, 'internal') : caseA) }, link, 'api_unavailable', 'unavailable'],
      ['Google-only: linked, refused by the chain', { emailOff: true, login: (b) => (b.linkJwt ? apiError(422, 'link_refused', { reason: 'both_wallets' }) : hasEmail(b)), match: async (body, l) => (body.confirmed ? { ...caseA, googleHosted: true, emailToken: await l.linkToken(), linkImmediate: true } : caseA) }, link, 'link_refused', 'cancelled'],
      ['Google-only: a link token for something else', { emailOff: true, login: hasEmail, match: async (body, l) => (body.confirmed ? { ...caseA, googleHosted: true, emailToken: await l.emailToken(), linkImmediate: true } : caseA) }, link, null, 'cancelled'],
      ...(['email_code_invalid', 'email_challenge_expired', 'email_rate_limited', 'email_other_wallet', 'email_cancelled'] as const).map((e): Row => [`Google-only: ${e}`, { emailOff: true, login: hasEmail, match: codeFirst }, code(e), null, 'cancelled']),
      ['the other sign-in waits to be linked', { login: () => refuse('link_pending'), match: () => ({ ...base, decision: 'pending', check: 'pending' }) }, async () => undefined, 'link_pending', 'cancelled'],
      ['Google-only: the email waits to be linked', { emailOff: true, login: () => refuse('link_pending'), match: () => ({ ...base, decision: 'pending', check: 'pending' }) }, async () => undefined, 'link_pending', 'cancelled'],
      ['email-only: a Google wallet', { googleOff: true, method: 'email', login: () => refuse('other_sign_in_has_wallet', { method: 'google' }) }, async () => undefined, 'sign_in_not_offered', 'cancelled'],
      ['email-only: Google was just used', { googleOff: true, method: 'email', login: () => refuse('other_sign_in_in_use', { method: 'google' }) }, async () => undefined, 'sign_in_not_offered', 'cancelled'],
      ['email-only: "Yes" to the Google question', { googleOff: true, method: 'email', login: () => refuse('google_wallet_unknown') }, async (l) => (await l.notice(2), await l.answer(2, { choice: 'yes' }), await l.notice(4), l.answer(4, { error: 'email_cancelled' })), 'login_cancelled', 'cancelled'],
    ];
    it.each(rows)('%s', async (name, o, person, stop, page) => {
      const b = browser(o);
      if (o.method !== 'email') b.backend.opened.add(hex(E));
      let leg!: Leg;
      if (o.match) b.backend.googleMatch = (body) => o.match!(body as unknown as Record<string, unknown>, leg) as never;
      const t = await tab(b);
      const s = await start(t, o.method);
      leg = s.leg;
      await (o.method === 'email' ? leg.email() : leg.google());
      await person(leg);
      const { error } = await s.pending;
      if (name === 'Google-only: linked, refused by the chain') expect(logins(b).at(-1)).toHaveProperty('linkJwt');
      if (page === 'cancelled') expect(error).toEqual(CANCELLED);
      else {
        expect(error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
        expect(Object.keys((error as { data?: object }).data ?? {}).filter((k) => k !== 'requestId')).toEqual([]);
      }
      // The window keeps the reason (or the plain word where it has none of its own).
      const last = await leg.notice(Math.max(0, ...leg.read) + 2);
      expect(last).toMatchObject(stop ? { t: 'stop', code: stop } : { t: 'stop' });
    });

    /** "Link and continue" in a Google-only app, whose linked login `answer` answers. */
    const linked = async (answer?: () => Answer) => {
      let leg!: Leg;
      const b = browser({ emailOff: true, login: (body) => (body.linkJwt ? answer?.() : refuse('other_sign_in_has_wallet', { method: 'email' })) });
      b.backend.opened.add(hex(E));
      b.backend.googleMatch = (async (body: { confirmed?: true }) => (body.confirmed ? { ...caseA, googleHosted: true, emailToken: await leg.linkToken(), linkImmediate: true } : caseA)) as never;
      const t = await tab(b);
      const s = await start(t);
      leg = s.leg;
      await leg.google();
      await link(leg);
      const { error } = await s.pending;
      expect(logins(b).at(-1)).toHaveProperty('linkJwt');
      return { error, t };
    };
    const stages = (t: Tab) => t.events.filter((e) => e.event === 'loginProgress').map((e) => (e.data as { stage: string }).stage);

    it('Google-only: a linked sign-in that was cut off says only that the key could not be made', async () => {
      const { error } = await linked(() => apiError(504, 'timeout'));
      expect(error).toEqual({ code: 'derive_failed', message: 'The key derivation did not complete' });
    });

    it.each([
      ['a token the API refused', 401, 'invalid_token', 'token_invalid'],
      ['a sign-in method the app turned off', 403, 'login_method_disabled', 'login_method_unavailable'],
    ] as const)('Google-only: %s is the API’s own answer, not hidden', async (_what, status, code, page) => {
      expect((await linked(() => apiError(status, code, { requestId: 'req-0001-abcd' }))).error?.code).toBe(page);
    });

    it('`linking`, and `chain` after it, are told only to an app with email login', async () => {
      const only = await linked();
      expect(only.error).toBeUndefined();
      expect(stages(only.t).filter((x) => x === 'linking' || x === 'chain')).toEqual(['chain']);
      let leg!: Leg;
      const b = browser({ login: (body) => (body.linkJwt ? undefined : refuse('other_sign_in_has_wallet', { method: 'email' })) });
      b.backend.opened.add(hex(E));
      b.backend.googleMatch = async () => ({ ...caseA, googleHosted: true, emailToken: await leg.linkToken(), linkImmediate: true });
      const t = await tab(b);
      const s = await start(t);
      leg = s.leg;
      await leg.google();
      expect((await s.pending).error).toBeUndefined();
      expect(stages(t).filter((x) => x === 'linking' || x === 'chain')).toEqual(['chain', 'linking', 'chain']);
    });

    it.each(['google_address_needed', 'match_first'] as const)('%s says nothing about another sign-in: a failure after it is as it was', async (code) => {
      const b = browser({ login: (_body, n) => (n === 1 ? refuse(code) : apiError(409, 'identity_linked')) });
      const t = await tab(b);
      const { leg, pending } = await start(t);
      // The access token comes later, so the login goes out ahead of google-match.
      await leg.google({ slot1: false });
      await until(() => logins(b).length === 1, 'the first login');
      await leg.slot1();
      expect((await pending).error).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'identity_linked' } });
      expect(logins(b)).toHaveLength(2);
    });

    it.each([
      ['the other sign-in was just used', { emailOff: true }, 'other_sign_in_in_use', { method: 'email' }, base],
      ['the other sign-in waits to be linked', {}, 'link_pending', {}, base],
      ['Google hasn’t confirmed the address', {}, 'google_address_needed', {}, { ...base, address: 'not_verified' }],
    ] as const)('refused once the window had left (%s): the page and the card get a failure, never a cancel nobody made', async (_what, o, code, more, m) => {
      const b = browser({ ...o, login: async () => (await gate, refuse(code, more)) });
      let free!: () => void;
      const gate = new Promise<void>((r) => (free = r));
      b.backend.googleMatch = () => ({ ...m, check: 'clear' });
      const t = await tab(b);
      const { leg, pending } = await start(t);
      const v = t.vault as unknown as { signinCards: { get(k: unknown): { failed: (c: string, r?: unknown) => void } | undefined }; pending: { windowReleased: boolean } };
      const card = v.signinCards.get(v.pending)!;
      const cards: string[] = [];
      const real = card.failed.bind(card);
      card.failed = (c, r) => (cards.push(c), real(c, r));
      const signIn = v.pending;
      await leg.google();
      expect((await leg.notice(2)).t).toBe('leave');
      expect(signIn.windowReleased).toBe(true);
      free();
      expect((await pending).error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
      expect(cards).toEqual(['api_unavailable']);
    });

    it('with the check off, a refused link keeps its code and reason, as before', async () => {
      let leg!: Leg;
      const b = browser({ on: false, login: () => apiError(422, 'link_refused', { reason: 'both_wallets' }) });
      b.backend.opened.add(hex(E));
      b.backend.googleMatch = async () => ({ ...caseA, googleHosted: true, emailToken: await leg.linkToken(), linkImmediate: true });
      const t = await tab(b);
      const s = await start(t);
      leg = s.leg;
      await leg.google();
      expect((await s.pending).error).toMatchObject({ code: 'link_refused', data: { reason: 'both_wallets' } });
      expect(logins(b)).toHaveLength(1);
    });

    it('with the check off, a waiting link keeps its code, as before', async () => {
      const b = browser({ on: false, login: () => refuse('link_pending') });
      const t = await tab(b);
      const { leg, pending } = await start(t);
      await leg.google();
      expect((await pending).error).toMatchObject({ code: 'link_pending' });
    });
  });

  it('none of the new answers reaches the partner’s page by name', () => {
    for (const code of NEW_WALLET_CODES) {
      const e = apiErrorToVault(new ApiError(code === 'wallet_check_unavailable' ? 503 : 409, code, 'x', null, null));
      expect(e.code).toBe('api_unavailable');
      expect(JSON.stringify([e.message, e.data ?? null])).not.toContain(code);
    }
  });

  it('reads a refusal strictly, and google-match’s two new fields tolerantly', () => {
    const at = (status: number, code: string, details = {}) => refusalOf(new ApiError(status, code, 'x', null, null, details));
    expect(at(409, 'other_sign_in_in_use', { method: 'apple', root: 'google' })).toMatchObject({ method: null, root: null });
    expect(at(503, 'match_first')).toBeNull();
    expect(at(409, 'link_pending')).toBeNull();
    expect(refusalOf(new Error('x'))).toBeNull();
    const m = { decision: 'none', googleHosted: false, linkable: false };
    expect(parseGoogleMatch({ ...m, check: 'soon', address: 7 })).toMatchObject({ check: null, address: null });
    expect(parseGoogleMatch({ ...m, check: 'in_use', address: 'not_shared' })).toMatchObject({ check: 'in_use', address: 'not_shared' });
  });
});
