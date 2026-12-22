// Path resolution and linking, vault side (build plan batches 7 and 8b): the path through `get_identity` (golden for an
// unlinked Google identity, the root's for a member, refused while pending), google-match before any chain call and
// the four cases, the D133 checks before the linked CKD payload is signed, D139 (case B only after this popup's email
// step), D137's recovery, the follow-up notices, hana.account(), linkChanged, hana.linkAccount() and a banner's Cancel.
import {
  API_REQUEST_ID_SDK_MIN,
  type FollowNotice,
  MAX_MEMBERS,
  type RelayPayload,
  addressesFromCkdSecret,
  autoLinkNonce,
  base64Decode,
  ckdAppId,
  decryptCkd,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  fromHex,
  fromUtf8,
  identityKey,
  isFollowNotice,
  linkAccountNonce,
  linkChangeNonce,
  linkNewNonce,
  linkedCkdPayload,
  newAppKey,
  sessionHashOf,
  sessionMessage,
  verifyEd25519,
} from '@hana-id/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { openRecordStore } from '../../src/vault/record.ts';
import { AFTERWORD_MS, EMAIL_CONSENT_ROUNDS, LOGIN_PENDING_MS, PIN_READ_TIMEOUT_MS, RECENT_LINK_MS } from '../../src/vault/login.ts';
import { ACCOUNT_CACHE_MS } from '../../src/vault/vault.ts';
import {
  APP_ID,
  Browser,
  EMAIL_ENV,
  EMAIL_SUB,
  ENV,
  type EmailIssuer,
  RPC_FALLBACK,
  type Google,
  type LoginRun,
  SCOPE,
  ABORTED_READS_CAP,
  START_MS,
  SUB,
  type Tab,
  apiError,
  deliverToken,
  emailClaims,
  emailIssuer,
  enableEmail,
  google,
  isRelayCall,
  login,
  mpcAnswer,
  persisted,
  popupHello,
  readyTab,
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
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;

/** The envs of these tests, with a second RPC provider: a member's path is confirmed on both (D263). */
const ENV2: HanaEnv = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK });
const EMAIL_ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });

async function tab(browser: Browser, env: HanaEnv = EMAIL_ENV2): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env });
  tabs.push(t);
  return t;
}

function emailBrowser(): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  return b;
}

function addressesOf(path: string) {
  const key = newAppKey();
  return addressesFromCkdSecret(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey));
}

/** The session this popup's auth-params commit to (the `auto_link` nonce's session hash). */
const sessionOf = (run: LoginRun) => ({
  signer: ENV.signer,
  scopeId: SCOPE,
  sessionPublicKey: run.params.sessionPublicKey as Uint8Array,
  expiresAtMs: run.params.expiresAtMs as number,
  keyIndex: run.params.keyIndex as number,
  maxUses: run.params.maxUses as number,
  salt: run.params.salt as Uint8Array,
});

/** The `auto_link` token the issuer would mint for this login. */
async function linkToken(t: Tab, run: LoginRun, o: { join: 1 | 2; immediate: boolean; epoch?: number; sub?: string }) {
  const eRef = { provider: 'email', sub: o.sub ?? EMAIL_SUB };
  const nonce = autoLinkNonce({
    signer: ENV.signer,
    scopeId: SCOPE,
    sessionHash: sessionHashOf(sessionOf(run)),
    sessionIk: ik(G),
    join: o.join,
    joinerIk: o.join === 1 ? ik(G) : ik(eRef),
    targetRootIk: o.join === 1 ? ik(eRef) : ik(G),
    targetEpoch: o.epoch ?? 0,
    immediate: o.immediate,
  });
  return issuer.token(emailClaims(run.params, { nonce, sub: eRef.sub }, t.browser.timers.now));
}

/** The vault's notice in follow-up slot `n`, read as the popup reads it. */
async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

/** The popup's answer to the notice in slot `n`. */
async function answer(t: Tab, run: LoginRun, n: number, payload: RelayPayload): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  t.browser.backend.writeRelayValue(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, payload));
}

/** Google's token in the first slot, with the access token (one-request mode) and optionally case B's proof. */
async function googleAnswer(t: Tab, run: LoginRun, extra: Partial<RelayPayload> = {}, claims: Record<string, unknown> = {}): Promise<string> {
  const token = await g.token(tokenClaims(run.params, claims, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test', ...extra } as RelayPayload);
  return token;
}

const loginBody = (t: Tab) => t.browser.backend.calls.filter((c) => c.path === '/v1/login').at(-1)?.body as Record<string, unknown> | undefined;
const linkEvents = (t: Tab) => t.events.filter((e) => e.event === 'linkChanged').map((e) => e.data);

const GOOGLE_ROOT = { provider: 'google', status: 'active', effectiveAtMs: null, root: true };
const EMAIL_PENDING = { provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number), root: false };

/**
 * Holds each of the vault's own `get_account` reads (hana_account's): each reads the chain when it starts, and answers
 * when the test settles it (with its own answer, or another). `open()` lets later reads through; `partnerCalls` counts
 * hana_account calls that aren't the vault's own fresh reads.
 */
function holdAccountReads(t: Tab) {
  const v = t.vault as unknown as { readAccount(path: string): Promise<unknown>; account(fresh?: boolean): Promise<unknown> };
  const realRead = v.readAccount.bind(v);
  const realAccount = v.account.bind(v);
  const held: { settle(answer?: Promise<unknown>): void }[] = [];
  let path = '';
  let open = false;
  let partner = 0;
  vi.spyOn(v, 'readAccount').mockImplementation((p: string) => {
    path = p;
    const own = realRead(p);
    if (open) return own;
    own.catch(() => undefined);
    return new Promise((resolve, reject) => held.push({ settle: (answer = own) => void answer.then(resolve, reject) }));
  });
  vi.spyOn(v, 'account').mockImplementation((fresh?: boolean) => {
    if (!fresh) partner += 1;
    return realAccount(fresh);
  });
  return {
    held,
    partnerCalls: () => partner,
    /** A read of the chain as it is now (the last read's path). */
    readNow: () => {
      const r = realRead(path);
      r.catch(() => undefined);
      return r;
    },
    open: () => {
      open = true;
    },
  };
}

/** hana.linkAccount({method: 'email'}) through its popup (as in the test below): the reply. */
async function linkEmailByHand(t: Tab, b: Browser) {
  const pending = t.request('hana_linkAccount', { method: 'email' });
  const run = await popupHello(t);
  const task = run.params.task as { prove: { commitment: { salt: number[] } } };
  const salt = Uint8Array.from(task.prove.commitment.salt);
  await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, { nonce: linkNewNonce(ENV.signer, SCOPE, ik(G), 'email', 0, salt) }, t.browser.timers.now)) });
  const n2 = await notice(t, run, 2);
  await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: (n2 as { prove: { nonce: string } }).prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
  return pending;
}

/** The login body's session signature is over the linked CKD payload for its link token (D133). */
async function signedLinked(body: Record<string, unknown>): Promise<boolean> {
  const payload = linkedCkdPayload(body.pk1 as string, body.pk2 as string, body.linkJwt as string, body.linkImmediate === true);
  return verifyEd25519(Uint8Array.from(body.sessionPublicKey as number[]), Uint8Array.from(body.signature as number[]), sessionMessage(1, payload));
}

describe('the path through get_identity (batch 7)', () => {
  it('golden: an unlinked Google identity opens batch B’s path byte for byte, read from get_identity', async () => {
    const t = await tab(new Browser(), ENV);
    const { reply } = await login(t, g);
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(`${SCOPE}#google#${SUB}#0`));
    expect([...t.browser.backend.sessions.values()][0]!.path).toBe(`s1#google#110248495921238986420#0`);
    expect(t.browser.backend.rpcCalls.map((c) => c.params.method_name)).toContain('get_identity');
    // A Google-only app's popup gets no follow-up key, and nothing is written to the relay by the vault.
    expect(t.browser.backend.relayWrites).toHaveLength(0);
  });

  it('an active member opens its account root’s path (a Google member of an email wallet)', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect([...b.backend.sessions.values()][0]!.path).toBe(pathOf(E));
  });

  it('an active member’s login records its account root’s wallet: the record’s path is the root’s (D317)', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    await t.waitUntil(() => b.backend.count('/v1/wallets/record') === 1, 'the record');
    const body = b.backend.calls.find((c) => c.path === '/v1/wallets/record')!.body as { path: string; wallets: { stellar: { address: string } } };
    expect(body.path).toBe(pathOf(E));
    expect(body.wallets.stellar.address).toBe((reply.result as { addresses: { stellar: string } }).addresses.stellar);
  });

  it('a pending member is refused before any chain call, with when it activates', async () => {
    const b = new Browser();
    b.backend.link(E, G, { active: false, effectiveAtMs: 1_900_000_000_000 });
    const t = await tab(b, ENV);
    const { reply } = await login(t, g);
    expect(reply.error).toMatchObject({ code: 'link_pending', data: { effectiveAtMs: 1_900_000_000_000 } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('a view whose key isn’t this identity’s is refused (never another path)', async () => {
    const b = new Browser();
    const t = await tab(b, ENV);
    const real = b.backend.identityView.bind(b.backend);
    b.backend.identityView = (p, s) => ({ ...real(p, s), key: '00'.repeat(32) });
    expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });
});

describe('google-match and the four cases (batch 8b)', () => {
  it('sends google-match the access token, the Google token and the session commitment, from the vault only', async () => {
    const b = emailBrowser();
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    expect(run.params.followKey).toBeInstanceOf(Uint8Array);
    const token = await googleAnswer(t, run);
    expect((await pending).error).toBeUndefined();
    const m = b.backend.matchCalls[0]!;
    expect(m).toMatchObject({ pk: 'pk_test_1111111111111111111111', accessToken: 'ya29.test', googleIdToken: token, link: true });
    expect(m.commitment).toMatchObject({ scopeId: SCOPE, keyIndex: 0, maxUses: run.params.maxUses });
    expect(m).not.toHaveProperty('linkTicket');
    // D990: the window may leave at the chain step (no banner), then the vault's last word: done, no banner.
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [] });
  });

  it('case A, Google-hosted: links silently; the session key signs the linked payload; the login opens the email wallet', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 1, immediate: true });
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
    await googleAnswer(t, run);
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    const body = loginBody(t)!;
    expect(body.linkJwt).toBe(emailToken);
    expect(body.linkImmediate).toBe(true);
    expect(await signedLinked(body)).toBe(true);
    expect(linkEvents(t)).toContainEqual({ provider: 'google', status: 'active', effectiveAtMs: expect.any(Number) });
    expect(t.events.map((e) => e.event === 'loginProgress' && (e.data as { stage: string }).stage)).toContain('linking');
    // D990: a link attached: no `leave` notice, the window stays for this banner (slot 2 is the last word).
    const done = await notice(t, run, 2);
    expect(done).toMatchObject({ t: 'done', banners: [{ provider: 'google', status: 'active', fresh: true }] });
  });

  it('case A, Google-hosted: a link token whose nonce doesn’t match the vault’s own reads is refused (D133), nothing relayed', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const stale = await linkToken(t, run, { join: 1, immediate: true, epoch: 7 });
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken: stale, linkImmediate: true });
    await googleAnswer(t, run);
    expect((await pending).error?.code).toBe('token_invalid');
    expect(b.backend.count('/v1/login')).toBe(0);
    expect(await notice(t, run, 2)).toEqual({ t: 'stop', code: 'token_invalid' });
  });

  it('case A minted at google-match for an address Google doesn’t host is refused (only after this popup’s code, D139)', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 1, immediate: true });
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: false, linkable: true, emailToken, linkImmediate: true });
    await googleAnswer(t, run);
    expect((await pending).error).toMatchObject({ code: 'token_invalid', data: { reason: 'link_mismatch' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('case A, not hosted: “Link and continue” in the popup; the code step’s token links, at once', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const challenge = { challengeId: 'C'.repeat(43), expiresAtMs: 1_800_000_600_000, to: 'a…@example.com' };
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: false, linkable: true, challenge });
    await googleAnswer(t, run);
    expect(await notice(t, run, 2)).toEqual({ t: 'link_code', ...challenge });
    await answer(t, run, 2, { idToken: await linkToken(t, run, { join: 1, immediate: true }), as: 'link' });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(await signedLinked(loginBody(t)!)).toBe(true);
    expect((await notice(t, run, 4)).t).toBe('done');
  });

  it('case A, not hosted: “Sign in with email” is an email login to that wallet (Google’s token unused, no link)', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: false, linkable: true, challenge: { challengeId: 'C'.repeat(43), expiresAtMs: 1, to: 'a…@example.com' } });
    await googleAnswer(t, run);
    expect((await notice(t, run, 2)).t).toBe('link_code');
    await answer(t, run, 2, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)), as: 'session' });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(loginBody(t)).not.toHaveProperty('linkJwt');
    expect((loginBody(t)!.jwt as string).startsWith('{')).toBe(true);
  });

  it('case A that can’t link: only “Sign in with email”; a cancel ends the login, Google’s identity opens nothing', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: false });
    await googleAnswer(t, run);
    expect(await notice(t, run, 2)).toEqual({ t: 'use_email', reason: 'provider_taken' });
    await answer(t, run, 2, { error: 'email_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('case B: with this popup’s email step (caseB), the email joins the Google wallet pending 24 h; linkChanged pending', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = (body) => (body.linkTicket === 'T'.repeat(43) ? { decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false } : { decision: 'case_b', googleHosted: false, linkable: true });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
    expect(b.backend.matchCalls[0]).toMatchObject({ linkTicket: 'T'.repeat(43) });
    const body = loginBody(t)!;
    expect(body.linkImmediate).toBe(false);
    expect(await signedLinked(body)).toBe(true);
    expect(linkEvents(t)).toContainEqual({ provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number) });
    // The popup shows the pending banner with a Cancel (a fresh Google sign-in over the cancel nonce).
    const done = await notice(t, run, 2);
    expect(done).toMatchObject({ t: 'done', banners: [{ provider: 'email', status: 'pending', fresh: true, action: { kind: 'cancel', prove: { method: 'google', loginHint: SUB } } }] });
  });

  it('D1026: a sign-out while the link is read after the key arrived: answered at once (`logout`); nothing pinned, nothing kept, when the read comes back', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    // From POST /v1/login on, a `get_identity` view (madeLink's read of the joiner, after the key) waits for `release`.
    let armed = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    b.backend.overrides.set('/v1/login', () => {
      armed = true;
      return undefined;
    });
    b.backend.rpcGate = (body) => {
      if (!armed || (body.params as { method_name?: string }).method_name !== 'get_identity') return undefined;
      held = true;
      return gate;
    };
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = (body) => (body.linkTicket === 'T'.repeat(43) ? { decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false } : { decision: 'case_b', googleHosted: false, linkable: true });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    await t.waitUntil(() => held, 'the link read held');
    const pins = (t.vault as unknown as { memoryPins: Map<string, string> }).memoryPins;
    expect(pins.size).toBe(0);
    const signin = (t.vault as unknown as { pending: { done: Promise<unknown> } | null }).pending!;
    expect(signin).not.toBeNull();
    const out = t.request('hana_logout');
    // Answered at the sign-out, while the read is still out.
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'logout' } });
    expect((await out).error).toBeUndefined();
    release();
    // The sign-in's own end, once the read is back: it ends on the abort, before the pin (and the Google record).
    expect(await signin.done.then(() => 'done', (e: unknown) => (e as { code?: string }).code)).toBe('login_cancelled');
    expect(pins.size).toBe(0);
    expect(((await t.request('hana_status')).result as { status: string }).status).toBe('logged_out');
    expect(linkEvents(t)).toEqual([]);
    expect(t.events.filter((e) => e.event === 'accountsChanged' && (e.data as { addresses: unknown }).addresses !== null)).toEqual([]);
  });

  it('D139: a case-B token without this popup’s email step, or for another address, is refused', async () => {
    for (const caseB of [undefined, { linkTicket: 'T'.repeat(43), emailSub: `e1.${'Z'.repeat(43)}` }]) {
      const b = emailBrowser();
      b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
      // Without a `caseB` proof this is a plain sign-in of a wallet holder: since D995 it goes ahead without waiting
      // for google-match and never reads such a token at all (match-not-awaited.test.ts "a token in the late answer
      // is never used"). With sign-in step 4 off it waits for the match, and the token is refused as before.
      if (!caseB) b.backend.app.lateMatch = false;
      const t = await tab(b);
      const pending = t.request('hana_login');
      const run = await popupHello(t);
      const emailToken = await linkToken(t, run, { join: 2, immediate: true });
      b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
      await googleAnswer(t, run, caseB ? { caseB } : {});
      expect((await pending).error).toMatchObject({ code: 'token_invalid', data: { reason: 'link_mismatch' } });
      expect(b.backend.count('/v1/login')).toBe(0);
      // Awaited both times: the match was asked with `link: true`.
      expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
    }
  });

  it('case B without a token (a plain Google login): the Google wallet, no link', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    // On the awaited path (sign-in step 4 off): since D995 a plain sign-in of a wallet holder that both providers
    // confirm goes ahead without waiting for google-match, which is tested in match-not-awaited.test.ts; this test
    // keeps the awaited match's own branch covered.
    b.backend.app.lateMatch = false;
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: true });
    const t = await tab(b);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect(loginBody(t)).not.toHaveProperty('linkJwt');
    expect(b.backend.matchCalls.map((c) => c.link)).toEqual([true]);
  });

  it('google-match unreachable: a Google identity without a wallet is refused (it might be case A); one with a wallet logs in', async () => {
    const b = emailBrowser();
    // On the awaited path (sign-in step 4 off): since D995 a plain sign-in of a wallet holder that both providers
    // confirm goes ahead without waiting for google-match, which is tested in match-not-awaited.test.ts; this test
    // keeps D255's branch of the awaited match covered (a known identity signs in when the issuer can't answer).
    b.backend.app.lateMatch = false;
    b.backend.googleMatch = () => {
      throw new TypeError('Failed to fetch');
    };
    const t = await tab(b);
    expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'email_match_unavailable' } });
    expect(b.backend.count('/v1/login')).toBe(0);
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const u = await tab(b);
    expect((await login(u, g)).reply.error).toBeUndefined();
    // Awaited both times: asked with `link: true`, never in the background.
    expect(b.backend.matchCalls.length).toBeGreaterThanOrEqual(2);
    expect(b.backend.matchCalls.every((c) => c.link === true)).toBe(true);
  });

  it('D137: a linked login answered “session key in use” revokes the session and never derives plainly', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 1, immediate: true });
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
    // A front-runner opened the session with the same key first (a bare create_session, D137).
    const pkHex = Buffer.from(run.params.sessionPublicKey as Uint8Array).toString('hex');
    b.backend.sessions.set(pkHex, { path: pathOf(G), scope_id: SCOPE, expires_at_ms: run.params.expiresAtMs as number, max_uses: 1, used: 0 });
    await googleAnswer(t, run);
    expect((await pending).error).toMatchObject({ code: 'derive_failed', data: { reason: 'link_restart' } });
    expect(b.backend.count('/v1/derive')).toBe(0);
    expect(b.backend.count('/v1/sessions/revoke')).toBe(1);
    expect(b.backend.sessions.has(pkHex)).toBe(false);
  });

  it('an email login of a pending member: link_pending with when it activates; the popup is offered this email’s cancel (D864)', async () => {
    const b = emailBrowser();
    b.backend.link(G, E, { active: false, effectiveAtMs: 1_800_090_000_000 });
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect((await pending).error).toMatchObject({ code: 'link_pending', data: { effectiveAtMs: 1_800_090_000_000 } });
    const n = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'link_waiting' }>;
    expect(n).toMatchObject({ t: 'link_waiting', provider: 'google', effectiveAtMs: 1_800_090_000_000 });
    // The proof it asks for: an email code over the link_change nonce for this email only, at the account's epoch.
    expect(n.prove).toMatchObject({ method: 'email', purpose: 'link_change', commitment: { scopeId: SCOPE, action: 'cancel', rootIk: hex(ik(G)), memberIk: hex(ik(E)), epoch: 1 } });
    expect((n.prove as unknown as { commitment: { salt: number[] } }).commitment.salt).toHaveLength(32);
    // No sub, address or key of either identity reaches the popup.
    expect(JSON.stringify(n)).not.toContain(SUB);
    expect(JSON.stringify(n)).not.toContain(EMAIL_SUB);
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
  });

  it('an email login of an active member opens the Google root’s wallet (after its own notice, D865: Keep it)', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    b.backend.link(G, E);
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect((await notice(t, run, 2)).t).toBe('member_link');
    expect(b.backend.count('/v1/login')).toBe(0);
    await answer(t, run, 2, { choice: 'keep' });
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
  });
});

describe('the wallet’s sign-in methods', () => {
  it('hana.account(): the root and its members, no sub; linkChanged reports what changed', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    expect((await t.request('hana_account')).result).toEqual({ methods: [{ provider: 'google', status: 'active', effectiveAtMs: null, root: true }] });
    b.backend.link(G, E, { active: false, effectiveAtMs: 1_800_090_000_000 });
    t.browser.timers.advance(ACCOUNT_CACHE_MS);
    expect((await t.request('hana_account')).result).toEqual({
      methods: [
        { provider: 'google', status: 'active', effectiveAtMs: null, root: true },
        { provider: 'email', status: 'pending', effectiveAtMs: 1_800_090_000_000, root: false },
      ],
    });
    expect(linkEvents(t)).toContainEqual({ provider: 'email', status: 'pending', effectiveAtMs: 1_800_090_000_000 });
    b.backend.accounts.clear();
    t.browser.timers.advance(ACCOUNT_CACHE_MS);
    await t.request('hana_account');
    expect(linkEvents(t)).toContainEqual({ provider: 'email', status: 'removed', effectiveAtMs: null });
    expect(JSON.stringify((await t.request('hana_account')).result)).not.toContain(SUB);
  });

  it('hana.account() calls within ACCOUNT_CACHE_MS share one get_account read; a later call reads again (W-L4)', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    // The vault's own read after the login settles first.
    await new Promise((r) => setTimeout(r, 20));
    const reads = () => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_account').length;
    const before = reads();
    const [one, two] = await Promise.all([t.request('hana_account'), t.request('hana_account')]);
    expect(one.result).toEqual(two.result);
    await t.request('hana_account');
    expect(reads() - before).toBeLessThanOrEqual(1);
    const cached = reads();
    b.backend.link(G, E, { active: false, effectiveAtMs: 1_800_090_000_000 });
    // Still the shared read: the new member shows once the cache has aged.
    expect(((await t.request('hana_account')).result as { methods: unknown[] }).methods).toHaveLength(1);
    t.browser.timers.advance(ACCOUNT_CACHE_MS);
    expect(((await t.request('hana_account')).result as { methods: unknown[] }).methods).toHaveLength(2);
    expect(reads()).toBe(cached + 1);
  });

  it('a link that just landed: a partner call while the vault’s own read is in flight waits for it, never the cached list from before', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    await new Promise((r) => setTimeout(r, 20));
    // A partner read just before the link: cached for ACCOUNT_CACHE_MS.
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    const h = holdAccountReads(t);
    expect((await linkEmailByHand(t, b)).result).toMatchObject({ provider: 'email', status: 'pending' });
    // The link has landed; the vault's own read of it is in flight.
    expect(h.held).toHaveLength(1);
    const acct = t.request('hana_account');
    await t.waitUntil(() => h.partnerCalls() === 1, 'the partner call reached the vault');
    h.held[0]!.settle();
    expect((await acct).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_PENDING] });
    // It joined the read in flight: no second one.
    expect(h.held).toHaveLength(1);
  });

  it('a banner’s Cancel that just landed: a partner call while the vault’s own read is in flight gets the list without the email', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    expect((await pending).error).toBeUndefined();
    const done = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'done' }>;
    const prove = done.banners[0]!.action!.prove as { method: 'google'; nonce: string };
    await new Promise((r) => setTimeout(r, 20));
    expect(((await t.request('hana_account')).result as { methods: unknown[] }).methods).toHaveLength(2);
    const h = holdAccountReads(t);
    await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [] });
    await t.waitUntil(() => h.held.length === 1, 'the vault’s own read after the Cancel');
    const acct = t.request('hana_account');
    await t.waitUntil(() => h.partnerCalls() === 1, 'the partner call reached the vault');
    h.held[0]!.settle();
    expect((await acct).result).toEqual({ methods: [GOOGLE_ROOT] });
  });

  it('the vault’s own read after a link fails: the partner call that waited on it gets the error, nothing stale is kept, the next call reads again', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    await new Promise((r) => setTimeout(r, 20));
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    const h = holdAccountReads(t);
    await linkEmailByHand(t, b);
    expect(h.held).toHaveLength(1);
    const acct = t.request('hana_account');
    await t.waitUntil(() => h.partnerCalls() === 1, 'the partner call reached the vault');
    // NEAR can't be read (both providers down): the read fails as it would.
    const down = [new URL(EMAIL_ENV2.rpc).origin, new URL(RPC_FALLBACK).origin];
    for (const o of down) b.backend.rpcDown.add(o);
    h.held[0]!.settle(h.readNow());
    expect((await acct).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
    h.open();
    // Still within ACCOUNT_CACHE_MS of the read before the link: the list from before is never answered.
    expect((await t.request('hana_account')).error).toMatchObject({ code: 'api_unavailable' });
    for (const o of down) b.backend.rpcDown.delete(o);
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_PENDING] });
  });

  it('a partner read that started before a link and ends after the vault’s own read answers its caller but is not cached', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    await new Promise((r) => setTimeout(r, 20));
    t.browser.timers.advance(ACCOUNT_CACHE_MS);
    const h = holdAccountReads(t);
    const before = t.request('hana_account');
    await t.waitUntil(() => h.held.length === 1, 'the partner read before the link');
    await linkEmailByHand(t, b);
    expect(h.held).toHaveLength(2);
    // The vault's own read lands first, then the older one.
    h.held[1]!.settle();
    await new Promise((r) => setTimeout(r, 0));
    h.held[0]!.settle();
    expect((await before).result).toEqual({ methods: [GOOGLE_ROOT] });
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_PENDING] });
    expect(h.held).toHaveLength(2);
  });

  it('hana.account() logged out is 4100', async () => {
    const t = await tab(emailBrowser());
    expect((await t.request('hana_account')).error?.code).toBe(4100);
  });

  it('a banner’s Cancel: a Google proof over the link_change nonce, relayed as cancel_link; linkChanged removed', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    const done = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'done' }>;
    const prove = done.banners[0]!.action!.prove as { method: 'google'; nonce: string };
    // A proof with another nonce cancels nothing.
    await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: 'x'.repeat(43) }, {}, t.browser.timers.now)), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'stop', code: 'token_invalid' });
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
    void prove;
  });

  it('a banner’s Cancel with the right proof cancels the pending link', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    expect((await pending).error).toBeUndefined();
    const done = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'done' }>;
    const prove = done.banners[0]!.action!.prove as { method: 'google'; nonce: string };
    await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [] });
    expect(b.backend.calls.find((c) => c.path === '/v1/link/cancel')?.body).toMatchObject({ memberKey: Buffer.from(ik(E)).toString('hex'), epoch: 1 });
    await t.waitUntil(() => linkEvents(t).some((e) => (e as { status: string }).status === 'removed'), 'linkChanged removed');
  });

  it('a banner’s Cancel reports `removed` once: the vault’s own read after it finds the list already without the email', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    expect((await pending).error).toBeUndefined();
    const done = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'done' }>;
    const prove = done.banners[0]!.action!.prove as { method: 'google'; nonce: string };
    // The login's own read has settled: the email is remembered as pending.
    await new Promise((r) => setTimeout(r, 20));
    expect(((await t.request('hana_account')).result as { methods: unknown[] }).methods).toHaveLength(2);
    const reads = () => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_account').length;
    const before = reads();
    await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [] });
    // The vault's own read after the Cancel has run and settled.
    await t.waitUntil(() => reads() > before, 'the vault’s own read after the Cancel');
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    await new Promise((r) => setTimeout(r, 20));
    expect(linkEvents(t).filter((e) => (e as { status: string }).status === 'removed')).toEqual([{ provider: 'email', status: 'removed', effectiveAtMs: null }]);
  });

  it('hana.linkAccount({method: email}): the new address over link_new, then the Google root over link_account, then /v1/link', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    const pending = t.request('hana_linkAccount', { method: 'email' });
    const run = await popupHello(t);
    const task = run.params.task as { kind: string; provider: string; prove: { method: string; purpose: string; commitment: { epoch: number; salt: number[]; rootIk: string } } };
    expect(task).toMatchObject({ kind: 'link', provider: 'email', prove: { method: 'email', purpose: 'link_new', commitment: { scopeId: SCOPE, epoch: 0, rootIk: Buffer.from(ik(G)).toString('hex') } } });
    const salt = Uint8Array.from(task.prove.commitment.salt);
    const newNonce = linkNewNonce(ENV.signer, SCOPE, ik(G), 'email', 0, salt);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, { nonce: newNonce }, t.browser.timers.now)) });
    const n2 = await notice(t, run, 2);
    expect(n2).toMatchObject({ t: 'prove', why: 'link_account', provider: 'google', prove: { method: 'google', loginHint: SUB, nonce: linkAccountNonce(ENV.signer, SCOPE, ik(G), ik(E), 0, salt) } });
    await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: (n2 as { prove: { nonce: string } }).prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
    const reply = await pending;
    expect(reply.result).toEqual({ provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number) });
    expect(b.backend.calls.find((c) => c.path === '/v1/link')?.body).toMatchObject({ epoch: 0, salt: Array.from(salt) });
    expect(await notice(t, run, 4)).toMatchObject({ t: 'done', banners: [{ provider: 'email', status: 'pending', fresh: true }] });
    expect(linkEvents(t)).toContainEqual({ provider: 'email', status: 'pending', effectiveAtMs: expect.any(Number) });
    // Reported once: the vault's own read after the link finds the email it already reported (it said so twice before).
    await new Promise((r) => setTimeout(r, 50));
    expect((await t.request('hana_account')).error).toBeUndefined();
    await new Promise((r) => setTimeout(r, 20));
    expect(linkEvents(t).filter((e) => (e as { status: string }).status === 'pending')).toHaveLength(1);
  });

  it('D405: /v1/link refused: link_refused with its reason and the API request ID (an SDK that takes it), the old shape for an older SDK', async () => {
    for (const [sdk, data] of [
      [API_REQUEST_ID_SDK_MIN, { reason: 'account_full', requestId: '3f2a9c1e-7b4d-4e8f-9a6b-0c1d2e3f4a5b' }],
      ['0.1.0', { reason: 'account_full' }],
    ] as const) {
      const b = emailBrowser();
      b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
      b.backend.overrides.set('/v1/link', () => apiError(422, 'link_refused', { reason: 'account_full', requestId: '3f2a9c1e-7b4d-4e8f-9a6b-0c1d2e3f4a5b' }));
      const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV2, sdk });
      tabs.push(t);
      await login(t, g);
      const pending = t.request('hana_linkAccount', { method: 'email' });
      const run = await popupHello(t);
      const task = run.params.task as { prove: { commitment: { salt: number[] } } };
      const newNonce = linkNewNonce(ENV.signer, SCOPE, ik(G), 'email', 0, Uint8Array.from(task.prove.commitment.salt));
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, { nonce: newNonce }, t.browser.timers.now)) });
      const n2 = await notice(t, run, 2);
      await answer(t, run, 2, { idToken: await g.token(tokenClaims({ nonce: (n2 as { prove: { nonce: string } }).prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
      expect((await pending).error).toEqual({ code: 'link_refused', message: 'The sign-in methods can’t be linked', data });
    }
  });

  it('hana.linkAccount refuses a method the wallet already has, before any popup params', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    expect((await t.request('hana_linkAccount', { method: 'google' })).error).toMatchObject({ code: 'link_refused', data: { reason: 'provider_taken' } });
    expect((await tab(emailBrowser())).vault).toBeDefined();
    const u = await tab(emailBrowser());
    expect((await u.request('hana_linkAccount', { method: 'email' })).error?.code).toBe(4100);
    void fromHex;
  });

  it('D385: hana.linkAccount in a browser that can’t make the session key is derive_failed (webcrypto_unsupported), not api_unavailable', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    const real = crypto.subtle.generateKey.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'generateKey').mockImplementation(((algorithm: AlgorithmIdentifier, ...rest: [boolean, KeyUsage[]]) =>
      (typeof algorithm === 'string' ? algorithm : algorithm.name) === 'Ed25519'
        ? Promise.reject(new DOMException('Unrecognized algorithm name', 'NotSupportedError'))
        : real(algorithm, ...rest)) as typeof crypto.subtle.generateKey);
    try {
      expect((await t.request('hana_linkAccount', { method: 'email' })).error).toMatchObject({ code: 'derive_failed', data: { reason: 'webcrypto_unsupported', error: 'NotSupportedError' } });
      expect(b.backend.count('/v1/link')).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('D864: the email that waits to join a wallet cancels the link itself', () => {
  const PENDING_AT = 1_800_090_000_000;

  /** An email login of E, a pending member of G's account: the login ends link_pending; the popup's link_waiting. */
  async function waiting(o: { setup?: (b: Browser) => void } = {}) {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: false, effectiveAtMs: PENDING_AT });
    o.setup?.(b);
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    const sessionToken = await issuer.token(emailClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: sessionToken });
    expect((await pending).error?.code).toBe('link_pending');
    const n = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'link_waiting' }>;
    expect(n.t).toBe('link_waiting');
    const c = (n.prove as unknown as { commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'cancel', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    /** The issuer's token for the cancel code (this email, or another `sub`). */
    const proof = (over: Record<string, unknown> = {}) => issuer.token(emailClaims(run.params, { nonce, jti: 'jti-email-2', ...over }, t.browser.timers.now));
    return { b, t, run, n, nonce, proof, sessionToken };
  }

  const members = (b: Browser) => b.backend.accounts.get(hex(ik(G)))?.members ?? [];

  it('the right proof: cancel_link for this email, relayed; the popup hears “cancelled”; the partner sees no linkChanged', async () => {
    const { b, t, run, proof } = await waiting();
    const jwt = await proof();
    await answer(t, run, 2, { idToken: jwt, as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'cancelled' });
    const call = b.backend.calls.filter((c) => c.path === '/v1/link/cancel');
    expect(call).toHaveLength(1);
    expect(call[0]!.body).toMatchObject({ jwt, memberKey: hex(ik(E)), epoch: 1 });
    expect(members(b)).toEqual([]);
    expect(linkEvents(t)).toEqual([]);
  });

  it('the login’s own token (its nonce is the session’s), another email’s proof, or a Google token cancels nothing', async () => {
    for (const bad of ['session', 'other', 'google'] as const) {
      const { b, t, run, proof, sessionToken, nonce } = await waiting();
      const idToken = bad === 'session' ? sessionToken : bad === 'other' ? await proof({ sub: 'e1.someone-else' }) : await g.token(tokenClaims({ nonce }, {}, t.browser.timers.now));
      await answer(t, run, 2, { idToken, as: 'proof' });
      expect(await notice(t, run, 4), bad).toEqual({ t: 'stop', code: 'token_invalid' });
      expect(b.backend.count('/v1/link/cancel'), bad).toBe(0);
      expect(members(b), bad).toHaveLength(1);
    }
  });

  it('the waiting period ended while the code was typed: “now_active”, nothing relayed', async () => {
    const { b, t, run, proof } = await waiting();
    members(b)[0]!.active = true;
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'now_active' });
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
  });

  it('now_active offers the member’s own removal right there (D865): remove → an unlink proof for this member → unlink_identity', async () => {
    const { b, t, run, proof } = await waiting();
    members(b)[0]!.active = true;
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'now_active' });
    const store = await openRecordStore(b.idb);
    const pinKey = `pin|${ENV.signer}|${APP_ID}|${SCOPE}|${hex(ik(E))}`;
    await store.put(pinKey, { v: 1, t: 'root-pin', root: hex(ik(G)) });
    await answer(t, run, 4, { choice: 'remove' });
    const r = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'member_remove' }>;
    // D982 ("Clearing a pin"): a removal started from the vault's own notice forgets this identity's pin first.
    expect(await store.get(pinKey)).toBeUndefined();
    const c = (r.prove as unknown as { commitment: { action: string; rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    expect(c).toMatchObject({ action: 'unlink', rootIk: hex(ik(G)), memberIk: hex(ik(E)), epoch: 1 });
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'unlink', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    const jwt = await issuer.token(emailClaims(run.params, { nonce, jti: 'jti-email-9' }, t.browser.timers.now));
    await answer(t, run, 6, { idToken: jwt, as: 'proof' });
    expect(await notice(t, run, 8)).toEqual({ t: 'member_removed', outcome: 'removed' });
    expect(b.backend.calls.filter((x) => x.path === '/v1/link/unlink')).toHaveLength(1);
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
  });

  it('already cancelled (by the Google side, or another window): “already_cancelled”, nothing relayed', async () => {
    const { b, t, run, proof } = await waiting();
    b.backend.accounts.get(hex(ik(G)))!.members.splice(0);
    b.backend.accounts.get(hex(ik(G)))!.epoch += 1;
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'already_cancelled' });
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
  });

  it('the account moved on (another epoch): “not_cancelled” (stale_epoch), nothing relayed', async () => {
    const { b, t, run, proof } = await waiting();
    b.backend.accounts.get(hex(ik(G)))!.epoch += 1;
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'not_cancelled', code: 'stale_epoch' });
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
  });

  it('the API unreachable: the chain still shows the link waiting, so “not_cancelled” (api_unavailable)', async () => {
    const { b, t, run, proof } = await waiting();
    b.backend.overrides.set('/v1/link/cancel', () => {
      throw new TypeError('Failed to fetch');
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'not_cancelled', code: 'api_unavailable' });
    expect(members(b)).toHaveLength(1);
  });

  it('an answer lost after the cancel landed: the chain shows it gone, so “cancelled”', async () => {
    const { b, t, run, proof } = await waiting();
    b.backend.overrides.set('/v1/link/cancel', () => {
      b.backend.accounts.get(hex(ik(G)))!.members.splice(0);
      return apiError(503, 'near_unavailable');
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'cancelled' });
  });

  it('a refusal, then the chain can’t be read: “unknown” with the refusal’s code', async () => {
    const { b, t, run, proof } = await waiting();
    b.backend.overrides.set('/v1/link/cancel', () => {
      // Both providers: the vault's view falls back to the second one.
      b.backend.rpcDown.add(new URL(EMAIL_ENV2.rpc).origin);
      b.backend.rpcDown.add(new URL(RPC_FALLBACK).origin);
      return apiError(422, 'link_refused', { reason: 'no_such_member' });
    });
    await answer(t, run, 2, { idToken: await proof(), as: 'proof' });
    expect(await notice(t, run, 4)).toEqual({ t: 'link_cancel', outcome: 'unknown', code: 'link_refused' });
  });

  it('“Keep the link” (no answer): the wait ends at AFTERWORD_MS, nothing relayed, no runaway read', async () => {
    const { b, t, run } = await waiting();
    const { id } = followSlot(run.params.followKey as Uint8Array, 3);
    await t.waitUntil(() => b.backend.calls.some((c) => isRelayCall(c, id, 'GET')), 'the read of slot 3');
    t.browser.timers.advance(AFTERWORD_MS);
    await new Promise((r) => setTimeout(r, 100));
    expect(b.backend.abortedRelayReads).toBe(0);
    expect(b.backend.count('/v1/link/cancel')).toBe(0);
    expect(members(b)).toHaveLength(1);
  });

  it('an email no longer pending by the time of the offer gets the plain stop as before (nothing to cancel)', async () => {
    const b = emailBrowser();
    b.backend.link(G, E, { active: false, effectiveAtMs: PENDING_AT });
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    let reads = 0;
    const original = b.backend.identityView.bind(b.backend);
    b.backend.identityView = (provider: string, sub: string) => {
      reads += 1;
      // The login's read sees the pending member; the offer's read sees an identity that left the account.
      return reads === 1 ? original(provider, sub) : { ...original(provider, sub), status: 'own', root: undefined };
    };
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect((await pending).error?.code).toBe('link_pending');
    expect(await notice(t, run, 2)).toEqual({ t: 'stop', code: 'link_pending', effectiveAtMs: PENDING_AT });
  });
});

describe('D865: an active member’s own notice, and its removal of itself', () => {
  const SINCE = 1_799_000_000_000;

  /** An email login of E, an active member of G's account (since SINCE): the vault's member_link in slot 2. */
  async function memberLogin() {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    const n = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'member_link' }>;
    // Some tests never await the reply: never an unhandled rejection when the tab closes first.
    pending.catch(() => undefined);
    return { b, t, run, pending, n };
  }

  const account = (b: Browser) => b.backend.accounts.get(hex(ik(G)))!;

  /** Remove: the choice, then the vault's member_remove (slot 4) and the issuer's token over its nonce. */
  async function toRemove(m: Awaited<ReturnType<typeof memberLogin>>) {
    await answer(m.t, m.run, 2, { choice: 'remove' });
    const reply = await m.pending;
    const r = (await notice(m.t, m.run, 4)) as Extract<FollowNotice, { t: 'member_remove' }>;
    const c = (r.prove as unknown as { commitment: { action: string; rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'unlink', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    const proof = (over: Record<string, unknown> = {}) => issuer.token(emailClaims(m.run.params, { nonce, jti: 'jti-email-3', ...over }, m.t.browser.timers.now));
    return { reply, r, c, nonce, proof };
  }

  it('`{choice: other}` (D1035: a passkey check’s answer only) is no answer here: the sign-in ends, nothing opens', async () => {
    const m = await memberLogin();
    await answer(m.t, m.run, 2, { choice: 'other' });
    expect((await m.pending).error?.code).toBe('token_invalid');
    expect(m.b.backend.count('/v1/login')).toBe(0);
  });

  it('asks before anything opens the shared wallet: the root’s method, since when, an opaque link id; nothing else', async () => {
    const { b, n } = await memberLogin();
    // An email member joined by a choice (case B's "Link and continue", or an app's add-a-sign-in): `chosen`.
    expect(n).toEqual({ t: 'member_link', method: 'email', rootProvider: 'google', sinceMs: SINCE, linkId: expect.stringMatching(/^[0-9a-f]{64}$/u), how: 'chosen' });
    expect(JSON.stringify(n)).not.toContain(SUB);
    expect(JSON.stringify(n)).not.toContain(EMAIL_SUB);
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('the same link gives the same id (a device that kept it isn’t asked again); another link another id', async () => {
    const one = await memberLogin();
    const two = await memberLogin();
    expect(two.n.linkId).toBe(one.n.linkId);
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: true, effectiveAtMs: SINCE + 1 });
    const t = await tab(b);
    // The reply isn't awaited here: never an unhandled rejection when the tab closes first.
    t.request('hana_login', { method: 'email' }).catch(() => undefined);
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect(((await notice(t, run, 2)) as Extract<FollowNotice, { t: 'member_link' }>).linkId).not.toBe(one.n.linkId);
  });

  /** An email login of E (an active member of G's account) with `setup` applied first; the reply and the tab. */
  async function memberLoginWith(setup: (b: Browser) => void) {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
    setup(b);
    return memberLoginOn(b);
  }

  /** An email login of E in a new tab of `b`. */
  async function memberLoginOn(b: Browser) {
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    pending.catch(() => undefined);
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    return { b, t, run, pending };
  }

  it('D962: the notice comes from the view the path was resolved and confirmed from: a later read of the member failing no longer skips it', async () => {
    // Every get_identity of E (on either RPC) after the ones the sign-in makes before its path is settled fails.
    // Before D962 the notice made one more read of its own, and a failed one skipped the notice: the sign-in went on
    // into the shared wallet.
    let reads = 0;
    // The reads of E that settle and confirm the path (on both RPCs, D263) all answer.
    const OK = 3;
    const failLater = (body: { method: string; params: Record<string, unknown> }) => {
      if (body.method !== 'query' || body.params.method_name !== 'get_identity') return undefined;
      const args = JSON.parse(fromUtf8(base64Decode(body.params.args_base64 as string))) as { provider: string; sub: string };
      if (args.provider !== E.provider || args.sub !== E.sub) return undefined;
      reads += 1;
      return reads <= OK ? undefined : { error: { name: 'HANDLER_ERROR', cause: { name: 'INTERNAL_ERROR', info: {} } } };
    };
    const { b, t, run } = await memberLoginWith((b) => {
      b.backend.rpcLies.set(ENV.rpc, failLater);
      b.backend.rpcLies.set(RPC_FALLBACK, failLater);
    });
    const n = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'member_link' }>;
    expect(n).toMatchObject({ t: 'member_link', method: 'email', rootProvider: 'google', sinceMs: SINCE, how: 'chosen' });
    // No read of the member's identity of the notice's own.
    expect(reads).toBe(OK);
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('D962: a primary that says own at first can’t skip the notice through the moved path: refused, and the next sign-in asks', async () => {
    // The member's first read on the primary says "own": no notice, and the vault asks for its own path. The contract
    // derives the wallet's (G's) path, the key fails its check, and the re-read (now true, on both providers) names
    // G's path. Before D962 that path was taken and the shared wallet opened with no notice.
    let lied = false;
    const lieOnce = (b: Browser) =>
      b.backend.viewLies.set(ENV.rpc, (method, args) => {
        if (lied || method !== 'get_identity' || args.provider !== E.provider || args.sub !== E.sub) return undefined;
        lied = true;
        return { key: hex(ik(E)), status: 'own', opened: false, account_epoch: 0 };
      });
    const { b, pending } = await memberLoginWith(lieOnce);
    const reply = await pending;
    expect(lied).toBe(true);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
    expect(reply.result).toBeUndefined();
    expect(b.backend.count('/v1/login')).toBe(1);
    // The next sign-in reads the member view and asks before anything opens.
    const again = await memberLoginOn(b);
    const n = (await notice(again.t, again.run, 2)) as Extract<FollowNotice, { t: 'member_link' }>;
    expect(n).toMatchObject({ t: 'member_link', method: 'email', rootProvider: 'google', sinceMs: SINCE });
    expect(b.backend.count('/v1/login')).toBe(1);
  });

  it('D962: a confirmed view that doesn’t say since when the member opens the wallet refuses the sign-in (api_unavailable), never skips the notice', async () => {
    const { b, t, run, pending } = await memberLoginWith((b) => {
      const m = b.backend.accounts.get(hex(ik(G)))!.members[0]!;
      (m as { effective_at_ms: number | null }).effective_at_ms = null;
    });
    const reply = await pending;
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
    expect(b.backend.count('/v1/login')).toBe(0);
    expect((await notice(t, run, 2)).t).toBe('stop');
  });

  it('D962: a path that moves back to the identity’s own (the link removed during the sign-in) is still taken: the sign-in goes on with its own wallet, no notice', async () => {
    // G is an active member of E's wallet when the vault reads it, so the vault plans E's path. The link is removed
    // between that read and the chain step: the contract derives G's own path, the key fails its check against E's,
    // and the re-read (the session and G's own view, on both providers) names G's own path. A move back to the signed-in
    // identity's own path opens no shared wallet, so no notice is owed and the sign-in goes on (D962 item 3).
    const b = new Browser();
    b.backend.opened.add(hex(ik(E)));
    b.backend.link(E, G, { active: true, effectiveAtMs: SINCE });
    b.backend.overrides.set('/v1/login', () => {
      const a = b.backend.accounts.get(hex(ik(E)))!;
      a.members.splice(0);
      a.epoch += 1;
      a.unlinked.push(hex(ik(G)));
      return undefined;
    });
    // A Google-only app: the sign-in has no follow-up channel, so any notice would be a relay write.
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
    expect([...b.backend.sessions.values()][0]!.path).toBe(pathOf(G));
    expect(b.backend.count('/v1/login')).toBe(1);
    // The moved path was read (the branch under test), and nothing was written to the relay: no notice.
    expect(b.backend.rpcCalls.map((c) => c.params.method_name)).toContain('get_session');
    expect(b.backend.relayWrites).toHaveLength(0);
  });

  it('D961: a link into another wallet (another root, the same start time) has another id, so a browser that answered That was me is asked again', async () => {
    const one = await memberLogin();
    const G2 = { provider: 'google', sub: '210248495921238986421' };
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G2)));
    b.backend.link(G2, E, { active: true, effectiveAtMs: SINCE });
    const t = await tab(b);
    // The reply isn't awaited here: never an unhandled rejection when the tab closes first.
    t.request('hana_login', { method: 'email' }).catch(() => undefined);
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    const other = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'member_link' }>;
    expect(other).toMatchObject({ t: 'member_link', sinceMs: SINCE });
    expect(other.linkId).not.toBe(one.n.linkId);
  });

  it('Remove: the login ends login_cancelled (link_remove); an email code over the unlink nonce for this member; unlink_identity relayed; removed', async () => {
    const m = await memberLogin();
    const { reply, r, c, proof } = await toRemove(m);
    expect(reply.error).toMatchObject({ code: 'login_cancelled', data: { reason: 'link_remove' } });
    expect(m.b.backend.count('/v1/login')).toBe(0);
    expect(r.prove).toMatchObject({ method: 'email', purpose: 'link_change' });
    expect(c).toMatchObject({ action: 'unlink', rootIk: hex(ik(G)), memberIk: hex(ik(E)), epoch: 1 });
    expect(c.salt).toHaveLength(32);
    const jwt = await proof();
    await answer(m.t, m.run, 4, { idToken: jwt, as: 'proof' });
    expect(await notice(m.t, m.run, 6)).toEqual({ t: 'member_removed', outcome: 'removed' });
    expect(m.b.backend.calls.filter((x) => x.path === '/v1/link/unlink').map((x) => x.body)).toEqual([expect.objectContaining({ jwt, memberKey: hex(ik(E)), epoch: 1 })]);
    expect(account(m.b).members).toEqual([]);
    expect(account(m.b).unlinked).toEqual([hex(ik(E))]);
  });

  it('a cancel nonce, the login’s own token, another email’s proof or a Google token removes nothing', async () => {
    for (const bad of ['cancel', 'session', 'other', 'google'] as const) {
      const m = await memberLogin();
      const { c, proof, nonce } = await toRemove(m);
      const cancelNonce = linkChangeNonce(ENV.signer, SCOPE, 'cancel', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
      const idToken =
        bad === 'cancel'
          ? await proof({ nonce: cancelNonce })
          : bad === 'session'
            ? await issuer.token(emailClaims(m.run.params, {}, m.t.browser.timers.now))
            : bad === 'other'
              ? await proof({ sub: 'e1.someone-else' })
              : await g.token(tokenClaims({ nonce }, {}, m.t.browser.timers.now));
      await answer(m.t, m.run, 4, { idToken, as: 'proof' });
      expect(await notice(m.t, m.run, 6), bad).toEqual({ t: 'stop', code: 'token_invalid' });
      expect(m.b.backend.count('/v1/link/unlink'), bad).toBe(0);
      expect(account(m.b).members, bad).toHaveLength(1);
    }
  });

  it('already removed (or the account moved on) before the relay: nothing relayed, said so', async () => {
    for (const change of ['gone', 'epoch'] as const) {
      const m = await memberLogin();
      const { proof } = await toRemove(m);
      if (change === 'gone') account(m.b).members.splice(0);
      account(m.b).epoch += 1;
      await answer(m.t, m.run, 4, { idToken: await proof(), as: 'proof' });
      expect(await notice(m.t, m.run, 6), change).toEqual(change === 'gone' ? { t: 'member_removed', outcome: 'already_removed' } : { t: 'member_removed', outcome: 'not_removed', code: 'stale_epoch' });
      expect(m.b.backend.count('/v1/link/unlink'), change).toBe(0);
    }
  });

  it('the API unreachable: still linked on chain, so “not_removed” (api_unavailable); a lost answer that landed: “removed”', async () => {
    const m = await memberLogin();
    const { proof } = await toRemove(m);
    m.b.backend.overrides.set('/v1/link/unlink', () => {
      throw new TypeError('Failed to fetch');
    });
    await answer(m.t, m.run, 4, { idToken: await proof(), as: 'proof' });
    expect(await notice(m.t, m.run, 6)).toEqual({ t: 'member_removed', outcome: 'not_removed', code: 'api_unavailable' });
    expect(account(m.b).members).toHaveLength(1);

    const l = await memberLogin();
    const lost = await toRemove(l);
    l.b.backend.overrides.set('/v1/link/unlink', () => {
      account(l.b).members.splice(0);
      return apiError(503, 'near_unavailable');
    });
    await answer(l.t, l.run, 4, { idToken: await lost.proof(), as: 'proof' });
    expect(await notice(l.t, l.run, 6)).toEqual({ t: 'member_removed', outcome: 'removed' });
  });

  it('a refusal, then the chain can’t be read: “unknown” with the refusal’s code', async () => {
    const m = await memberLogin();
    const { proof } = await toRemove(m);
    m.b.backend.overrides.set('/v1/link/unlink', () => {
      m.b.backend.rpcDown.add(new URL(EMAIL_ENV2.rpc).origin);
      m.b.backend.rpcDown.add(new URL(RPC_FALLBACK).origin);
      return apiError(422, 'link_refused', { reason: 'no_such_member' });
    });
    await answer(m.t, m.run, 4, { idToken: await proof(), as: 'proof' });
    expect(await notice(m.t, m.run, 6)).toEqual({ t: 'member_removed', outcome: 'unknown', code: 'link_refused' });
  });

  it('Remove, then no code: the removal’s wait ends at AFTERWORD_MS, nothing relayed, no runaway read', async () => {
    const m = await memberLogin();
    await toRemove(m);
    const { id } = followSlot(m.run.params.followKey as Uint8Array, 5);
    await m.t.waitUntil(() => m.b.backend.calls.some((c) => isRelayCall(c, id, 'GET')), 'the read of slot 5');
    m.t.browser.timers.advance(AFTERWORD_MS);
    await new Promise((r) => setTimeout(r, 100));
    expect(m.b.backend.abortedRelayReads).toBe(0);
    expect(m.b.backend.count('/v1/link/unlink')).toBe(0);
  });

  it('a link older than 7 days, or 30 (D961’s proposed end, not built), is still offered: the contract sets no window on a member’s own removal, and a time end would let whoever made the link wait it out', async () => {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: true, effectiveAtMs: 1_000 });
    const t = await tab(b);
    // The reply isn't awaited here: never an unhandled rejection when the tab closes first.
    t.request('hana_login', { method: 'email' }).catch(() => undefined);
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect(await notice(t, run, 2)).toMatchObject({ t: 'member_link', sinceMs: 1_000 });
  });

  /**
   * A Google login of G, an active member of E's account (case A: `auto` as given), with google-match's answer for this
   * login (or none: the issuer down); returns the vault's slot-2 notice.
   */
  async function googleMember(o: { auto: boolean; match: Record<string, unknown> | null }) {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(E)));
    b.backend.link(E, G, { active: true, effectiveAtMs: SINCE, auto: o.auto });
    b.backend.googleMatch = o.match ? () => o.match as Record<string, unknown> : () => apiError(500, 'internal');
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await googleAnswer(t, run);
    pending.catch(() => undefined);
    return { b, t, run, pending, n: await notice(t, run, 2) };
  }

  it('item 2: an automatic link of the same person’s Google-hosted address (google-match: linked, hosted) asks nothing', async () => {
    const { n, pending } = await googleMember({ auto: true, match: { decision: 'linked', googleHosted: true, linkable: false } });
    // No member notice: the window's next word is D990's leave (no banner worth showing).
    expect(n.t).toBe('leave');
    expect((await pending).error).toBeUndefined();
  });

  it('item 2: an automatic link whose address Google doesn’t host was made after “Link and continue”: chosen', async () => {
    const { n } = await googleMember({ auto: true, match: { decision: 'linked', googleHosted: false, linkable: false } });
    expect(n).toMatchObject({ t: 'member_link', method: 'google', rootProvider: 'email', how: 'chosen' });
  });

  it('item 2: an explicit link (not auto) is chosen, even for a Google-hosted address', async () => {
    const { n } = await googleMember({ auto: false, match: { decision: 'linked', googleHosted: true, linkable: false } });
    expect(n).toMatchObject({ t: 'member_link', how: 'chosen' });
  });

  it('item 2: can’t tell (google-match down, or its answer isn’t this link’s): shown, with the automatic wording', async () => {
    for (const match of [null, { decision: 'none', googleHosted: true, linkable: false }]) {
      const { n } = await googleMember({ auto: true, match });
      expect(n, JSON.stringify(match)).toMatchObject({ t: 'member_link', how: 'automatic' });
    }
  });

  it('every interactive sign-in that can open a member path has the channel: an app without email login (record) asks too', async () => {
    // A Google member of an email wallet signs in through another app of the scope that offers Google only.
    const b = new Browser();
    b.backend.opened.add(hex(ik(E)));
    b.backend.link(E, G, { active: true, effectiveAtMs: SINCE, auto: true });
    const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV2, options: { googleEmailFlow: 'token_first' } });
    tabs.push(t);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    expect(run.params.emailRecord).toBe(true);
    const relayKey = run.params.relayKey as Uint8Array;
    const one = followSlot(run.params.followKey as Uint8Array, 1).id;
    b.backend.writeRelayRaw(one, await encryptRelayPayload(relayKey, one, { accessToken: 'ya29.record' }));
    await b.backend.writeRelay(run.params.relayId as string, relayKey, { idToken: await g.token(tokenClaims(run.params, {}, t.browser.timers.now)), access: 'follow' } as RelayPayload);
    // No google-match in such an app, so how the link was made can't be told: shown, automatic wording.
    expect(await notice(t, run, 2)).toMatchObject({ t: 'member_link', method: 'google', how: 'automatic' });
    await answer(t, run, 2, { choice: 'keep' });
    expect((await pending).error).toBeUndefined();
    // D990's leave, then its last word, so a popup that stayed closes.
    expect((await notice(t, run, 4)).t).toBe('leave');
    expect((await notice(t, run, 6)).t).toBe('done');
  });

  it('a popup cancel on the notice ends the login (login_cancelled), nothing opened', async () => {
    const m = await memberLogin();
    await answer(m.t, m.run, 2, { error: 'email_cancelled' });
    expect((await m.pending).error?.code).toBe('login_cancelled');
    expect(m.b.backend.count('/v1/login')).toBe(0);
  });

  describe('D982 (instant sign-in, “Clearing a pin”): “Remove this link” forgets this identity’s pinned root', () => {
    const pinKey = (app: string) => `pin|${ENV.signer}|${app}|${SCOPE}|${hex(ik(E))}`;
    const PIN = { v: 1 as const, t: 'root-pin' as const, root: hex(ik(G)) };

    /** An email login of E in the tab `t` of `b`, up to the member notice (slot 2). */
    async function emailLoginIn(b: Browser, t: Tab) {
      const pending = t.request('hana_login', { method: 'email' });
      pending.catch(() => undefined);
      const run = await popupHello(t);
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
      expect((await notice(t, run, 2)).t).toBe('member_link');
      return { run, pending };
    }

    it('kept through a logout; gone from the store and the vault’s memory at “Remove this link”, even with the removal unfinished', async () => {
      const b = emailBrowser();
      b.backend.opened.add(hex(ik(G)));
      b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
      const t = await tab(b);
      const store = await openRecordStore(b.idb);
      // "That was me": the sign-in opens G's wallet and pins G for E (memory and store).
      const one = await emailLoginIn(b, t);
      await answer(t, one.run, 2, { choice: 'keep' });
      expect((await one.pending).error).toBeUndefined();
      for (let i = 0; i < 50 && (await store.get(pinKey(APP_ID))) === undefined; i++) await new Promise((r) => setTimeout(r, 10));
      expect(await store.get(pinKey(APP_ID))).toEqual(PIN);
      // Signing out keeps it.
      expect((await t.request('hana_logout')).error).toBeUndefined();
      expect(await store.get(pinKey(APP_ID))).toEqual(PIN);
      // "Remove this link": the pin goes at once, before the removal's proof (never given here).
      const two = await emailLoginIn(b, t);
      await answer(t, two.run, 2, { choice: 'remove' });
      expect((await two.pending).error?.code).toBe('login_cancelled');
      expect((await notice(t, two.run, 4)).t).toBe('member_remove');
      for (let i = 0; i < 50 && (await store.get(pinKey(APP_ID))) !== undefined; i++) await new Promise((r) => setTimeout(r, 10));
      expect(await store.get(pinKey(APP_ID))).toBeUndefined();
      // And from the vault's memory: a primary that now says own for E isn't held against a pin (no second-provider
      // read for it, no path_disputed). That's the pin rule's own residual once cleared (the spec's "Clearing a pin").
      b.backend.viewLies.set(EMAIL_ENV2.rpc, (method, args) =>
        method === 'get_identity' && args.provider === E.provider && args.sub === E.sub ? { key: hex(ik(E)), status: 'own', opened: false, account_epoch: 0 } : undefined,
      );
      const fallbackReads = () => b.backend.rpcCalls.filter((c) => c.endpoint === RPC_FALLBACK && c.params.method_name === 'get_identity').length;
      const before = fallbackReads();
      const pending = t.request('hana_login', { method: 'email' });
      const run = await popupHello(t);
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
      const reply = await pending;
      expect(reply.error?.data).not.toMatchObject({ reason: 'path_disputed' });
      expect(fallbackReads()).toBe(before);
    });

    it('only this app’s pin: another partner site’s pin for the same identity is neither read nor deleted', async () => {
      const b = emailBrowser();
      b.backend.opened.add(hex(ik(G)));
      b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
      const store = await openRecordStore(b.idb);
      await store.put(pinKey('app_other'), { v: 1, t: 'root-pin', root: hex(ik(G)) });
      const m = await memberLoginOn(b);
      expect((await notice(m.t, m.run, 2)).t).toBe('member_link');
      await answer(m.t, m.run, 2, { choice: 'remove' });
      expect((await m.pending).error?.code).toBe('login_cancelled');
      expect((await notice(m.t, m.run, 4)).t).toBe('member_remove');
      expect(await store.get(pinKey(APP_ID))).toBeUndefined();
      expect(await store.get(pinKey('app_other'))).toEqual(PIN);
    });

    it('a pin that can’t be deleted (storage failing) doesn’t stop the removal', async () => {
      const b = emailBrowser();
      b.backend.opened.add(hex(ik(G)));
      b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
      b.openStore = async () => {
        const store = await openRecordStore(b.idb);
        return { ...store, delete: (key: string) => (key.startsWith('pin|') ? Promise.reject(new Error('blocked')) : store.delete(key)) };
      };
      const m = await memberLoginOn(b);
      expect((await notice(m.t, m.run, 2)).t).toBe('member_link');
      await answer(m.t, m.run, 2, { choice: 'remove' });
      expect((await m.pending).error?.code).toBe('login_cancelled');
      expect((await notice(m.t, m.run, 4)).t).toBe('member_remove');
    });

    it('a store whose delete never answers (a stuck IndexedDB): the removal still goes on, and the memory copy is gone at once', async () => {
      const b = emailBrowser();
      b.backend.opened.add(hex(ik(G)));
      b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
      const deletes: string[] = [];
      // Pins never reach this store (writes of them are dropped, reads find nothing), so the vault's memory is the only
      // copy: what a later sign-in sees tells whether the memory copy went, with the store's delete hanging.
      b.openStore = async () => {
        const store = await openRecordStore(b.idb);
        return {
          ...store,
          get: (key: string) => (key.startsWith('pin|') ? Promise.resolve(undefined) : store.get(key)),
          put: ((key: string, record: Parameters<typeof store.put>[1]) => (key.startsWith('pin|') ? Promise.resolve() : store.put(key, record))) as typeof store.put,
          delete: (key: string) => {
            if (!key.startsWith('pin|')) return store.delete(key);
            deletes.push(key);
            return new Promise<never>(() => undefined);
          },
        };
      };
      const t = await tab(b);
      // "That was me" first: the pin is in the vault's memory (and the store).
      const one = await emailLoginIn(b, t);
      await answer(t, one.run, 2, { choice: 'keep' });
      expect((await one.pending).error).toBeUndefined();
      // "Remove this link": member_remove arrives although the store's delete never settles.
      const two = await emailLoginIn(b, t);
      await answer(t, two.run, 2, { choice: 'remove' });
      expect((await two.pending).error?.code).toBe('login_cancelled');
      expect((await notice(t, two.run, 4)).t).toBe('member_remove');
      expect(deletes).toEqual([pinKey(APP_ID)]);
      // The memory copy went before the store's delete was even called: a primary that now says own for E isn't held
      // against a pin (no second-provider read for it, no path_disputed).
      b.backend.viewLies.set(EMAIL_ENV2.rpc, (method, args) =>
        method === 'get_identity' && args.provider === E.provider && args.sub === E.sub ? { key: hex(ik(E)), status: 'own', opened: false, account_epoch: 0 } : undefined,
      );
      const fallbackReads = () => b.backend.rpcCalls.filter((c) => c.endpoint === RPC_FALLBACK && c.params.method_name === 'get_identity').length;
      const before = fallbackReads();
      const pending = t.request('hana_login', { method: 'email' });
      const run = await popupHello(t);
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
      const reply = await pending;
      expect(reply.error?.data).not.toMatchObject({ reason: 'path_disputed' });
      expect(fallbackReads()).toBe(before);
    });

    it('“That was me” keeps it', async () => {
      const b = emailBrowser();
      b.backend.opened.add(hex(ik(G)));
      b.backend.link(G, E, { active: true, effectiveAtMs: SINCE });
      const store = await openRecordStore(b.idb);
      await store.put(pinKey(APP_ID), PIN);
      const m = await memberLoginOn(b);
      expect((await notice(m.t, m.run, 2)).t).toBe('member_link');
      await answer(m.t, m.run, 2, { choice: 'keep' });
      expect((await m.pending).error).toBeUndefined();
      expect(await store.get(pinKey(APP_ID))).toEqual(PIN);
    });
  });
});

describe('D875: the wallet’s own sign-in is offered Remove for an added sign-in at any age', () => {
  const DAY = 24 * 3_600_000;
  /** A second email member (the fake chain takes it; the real one allows one sign-in per kind): a non-root viewer. */
  const E2 = { provider: 'email', sub: `e1.${'Z'.repeat(43)}` };
  const relayReads = (t: Tab, run: LoginRun, n: number): number => {
    const { id } = followSlot(run.params.followKey as Uint8Array, n);
    return t.browser.backend.calls.filter((c) => isRelayCall(c, id, 'GET')).length;
  };

  /** A Google login of G, the root of an account that E has opened since `since`: the reply, then the slot-2 notice. */
  async function rootLogin(since: number) {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: true, effectiveAtMs: since });
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await googleAnswer(t, run);
    const reply = await pending;
    // D990: the leave notice first, with the same banner and no action (the window stays for it), then the last word.
    const leave = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>;
    expect(leave).toEqual({ t: 'leave', banners: [{ provider: 'email', status: 'active', effectiveAtMs: since, fresh: false }] });
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    return { b, t, run, reply, done };
  }

  const removeOffer = (since: number) => ({
    t: 'done',
    banners: [{ provider: 'email', status: 'active', effectiveAtMs: since, fresh: false, action: { kind: 'unlink', prove: { method: 'google', nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u), loginHint: SUB } } }],
  });

  it('8 days and 1 year after it started: the root is offered Remove, proved and relayed exactly as within the 7 days', async () => {
    for (const age of [8 * DAY, 365 * DAY]) {
      const since = START_MS - age;
      const { b, t, run, reply, done } = await rootLogin(since);
      expect(reply.error, `${age}`).toBeUndefined();
      expect(done, `${age}`).toEqual(removeOffer(since));
      const prove = done.banners[0]!.action!.prove as { nonce: string };
      await answer(t, run, 4, { idToken: await g.token(tokenClaims({ nonce: prove.nonce }, {}, t.browser.timers.now)), as: 'proof' });
      expect(await notice(t, run, 6), `${age}`).toEqual({ t: 'done', banners: [] });
      expect(b.backend.calls.filter((c) => c.path === '/v1/link/unlink').map((c) => c.body), `${age}`).toEqual([expect.objectContaining({ memberKey: hex(ik(E)), epoch: 1 })]);
      expect(b.backend.accounts.get(hex(ik(G)))!.members, `${age}`).toEqual([]);
      await t.waitUntil(() => linkEvents(t).some((e) => (e as { status: string }).status === 'removed'), 'linkChanged removed');
    }
  });

  it('the proof is the same as within the 7 days: another nonce, or a cancel nonce for that member, removes nothing', async () => {
    const { b, t, run } = await rootLogin(START_MS - 30 * DAY);
    await answer(t, run, 4, { idToken: await g.token(tokenClaims({ nonce: 'x'.repeat(43) }, {}, t.browser.timers.now)), as: 'proof' });
    expect(await notice(t, run, 6)).toEqual({ t: 'stop', code: 'token_invalid' });
    expect(b.backend.count('/v1/link/unlink')).toBe(0);
    expect(b.backend.accounts.get(hex(ik(G)))!.members).toHaveLength(1);
  });

  it('an email root: the Remove of its older Google sign-in is an email code over the unlink commitment for that member', async () => {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(E)));
    b.backend.link(E, G, { active: true, effectiveAtMs: START_MS - 90 * DAY });
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('leave');
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners).toMatchObject([{ provider: 'google', status: 'active', fresh: false, action: { kind: 'unlink', prove: { method: 'email', purpose: 'link_change', commitment: { scopeId: SCOPE, action: 'unlink', rootIk: hex(ik(E)), memberIk: hex(ik(G)), epoch: 1 } } } }]);
  });

  it('within the 7 days nothing changed: the same banner with Remove, every sign-in', async () => {
    for (const age of [0, DAY, RECENT_LINK_MS - 60_000]) {
      const { done } = await rootLogin(START_MS - age);
      expect(done, `${age}`).toEqual(removeOffer(START_MS - age));
    }
  });

  it('non-root sign-ins gain nothing: an older added sign-in is sent to nobody but the root (a recent one, as before, without an action)', async () => {
    for (const [age, sent] of [
      [30 * DAY, false],
      [DAY, true],
    ] as const) {
      const b = emailBrowser();
      b.backend.opened.add(hex(ik(G)));
      b.backend.link(G, E, { active: true, effectiveAtMs: START_MS - age });
      b.backend.link(G, E2, { active: true, effectiveAtMs: START_MS - 40 * DAY });
      const t = await tab(b);
      const pending = t.request('hana_login', { method: 'email' });
      const run = await popupHello(t);
      await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, { sub: E2.sub }, t.browser.timers.now)) });
      // E2 is an active member: its own notice first (D865), kept.
      expect((await notice(t, run, 2)).t).toBe('member_link');
      await answer(t, run, 2, { choice: 'keep' });
      expect((await pending).error).toBeUndefined();
      expect((await notice(t, run, 4)).t).toBe('leave');
      const done = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'done' }>;
      expect(done.banners, `${age}`).toEqual(sent ? [{ provider: 'email', status: 'active', effectiveAtMs: START_MS - age, fresh: false }] : []);
    }
  });

  it('an older link comes after the others; with at most 3 members (MAX_MEMBERS) the window’s cap of 4 never drops one', async () => {
    expect(MAX_MEMBERS).toBeLessThan(4);
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, { active: true, effectiveAtMs: START_MS - 30 * DAY });
    for (let i = 0; i < MAX_MEMBERS - 1; i++) b.backend.link(G, { provider: 'email', sub: `e1.${String(i).repeat(43)}` }, { active: false, effectiveAtMs: START_MS + DAY + i });
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await googleAnswer(t, run);
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('leave');
    const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners.map((x) => [x.status, x.action?.kind])).toEqual([
      ['pending', 'cancel'],
      ['pending', 'cancel'],
      ['active', 'unlink'],
    ]);
    expect(done.banners[2]!.effectiveAtMs).toBe(START_MS - 30 * DAY);
  });

  it('no added login delay: the app has its answer before the popup says anything; the popup’s keep ends the vault’s wait at once', async () => {
    const { b, t, run, reply, done } = await rootLogin(START_MS - 30 * DAY);
    // The reply came before any answer in slot 5 (the vault's wait for it runs beside the login, never in front of it).
    expect(reply.error).toBeUndefined();
    expect(done.banners[0]?.action?.kind).toBe('unlink');
    await t.waitUntil(() => relayReads(t, run, 5) > 0, 'the vault waits for slot 5');
    // The popup has nothing more to show (Done, or a line this browser dismissed before): it answers keep, and the
    // vault stops reading.
    await answer(t, run, 4, { choice: 'keep' });
    const { id } = followSlot(run.params.followKey as Uint8Array, 5);
    await t.waitUntil(() => b.backend.relay.get(id) === 'consumed', 'the keep read');
    await new Promise((r) => setTimeout(r, 100));
    const after = relayReads(t, run, 5);
    await new Promise((r) => setTimeout(r, 200));
    expect(relayReads(t, run, 5)).toBe(after);
    expect(relayReads(t, run, 7)).toBe(0);
    expect(b.backend.count('/v1/link/unlink')).toBe(0);
    expect(b.backend.abortedRelayReads).toBe(0);
  });

  it('no answer at all (the window closed): the wait ends at AFTERWORD_MS as before, nothing relayed, no runaway read', async () => {
    const { b, t, run } = await rootLogin(START_MS - 30 * DAY);
    await t.waitUntil(() => relayReads(t, run, 5) > 0, 'the vault waits for slot 5');
    // Still reading before the limit.
    const early = relayReads(t, run, 5);
    await t.waitUntil(() => relayReads(t, run, 5) > early, 'another read of slot 5');
    t.browser.timers.advance(AFTERWORD_MS);
    await new Promise((r) => setTimeout(r, 100));
    // At the limit the reads stop: none more after it.
    const after = relayReads(t, run, 5);
    await new Promise((r) => setTimeout(r, 200));
    expect(relayReads(t, run, 5)).toBe(after);
    expect(b.backend.abortedRelayReads).toBe(0);
    expect(b.backend.count('/v1/link/unlink')).toBe(0);
  });
});

describe('Google’s email permission and google-match’s availability (D264, G-M1, G-M3, G-L2)', () => {
  /** The login's token with `access: 'follow'` (two-request mode); slot 1 is then written by the test. */
  async function followLogin(b: Browser) {
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, access: 'follow' } as RelayPayload);
    return { t, run, pending };
  }
  /** A busy google-match, with the issuer's CORS (it exposes `retry-after`) unless `expose` is false. */
  const busy = (status: number, retryAfter?: string, expose = true) =>
    new Response(JSON.stringify({ error: 'busy', code: status === 429 ? 'rate_limited' : 'unavailable', requestId: 'rq' }), {
      status,
      headers: { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}), ...(expose ? { 'access-control-expose-headers': 'retry-after' } : {}) },
    });

  it('declined (access_denied in slot 1), a new Google identity: the popup explains; “Sign in with email instead” logs in with email', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { error: 'access_denied' });
    expect(await notice(t, run, 2)).toEqual({ t: 'email_consent', reason: 'declined', loginHint: SUB });
    await answer(t, run, 2, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)), as: 'session' });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(b.backend.matchCalls).toHaveLength(0);
  });

  it('declined, then “Try Google again” granted: the new access token goes to google-match and the login goes on', async () => {
    const b = emailBrowser();
    b.backend.googleMatch = () => ({ decision: 'none', googleHosted: false, linkable: false });
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { error: 'access_denied' });
    expect((await notice(t, run, 2)).t).toBe('email_consent');
    await answer(t, run, 2, { accessToken: 'ya29.again' });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect(b.backend.matchCalls.map((m) => m.accessToken)).toEqual(['ya29.again']);
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
  });

  it('declined, then Cancel: login_cancelled with its own reason (never email_match_unavailable)', async () => {
    const b = emailBrowser();
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { error: 'access_denied' });
    expect((await notice(t, run, 2)).t).toBe('email_consent');
    await answer(t, run, 2, { error: 'email_cancelled' });
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'email_consent_declined' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('declined every time: EMAIL_CONSENT_ROUNDS (3, D264) screens, then the login ends (email_consent_declined)', async () => {
    expect(EMAIL_CONSENT_ROUNDS).toBe(3);
    const b = emailBrowser();
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { error: 'access_denied' });
    for (let i = 1; i <= EMAIL_CONSENT_ROUNDS; i++) {
      expect((await notice(t, run, 2 * i)).t).toBe('email_consent');
      await answer(t, run, 2 * i, { error: 'access_denied' });
    }
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'email_consent_declined' } });
    // No fourth screen.
    expect(b.backend.relay.has(followSlot(run.params.followKey as Uint8Array, 2 * EMAIL_CONSENT_ROUNDS + 2).id)).toBe(false);
  });

  it('declined by an identity that already has a wallet: a plain login, no screen', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    // On the awaited path (sign-in step 4 off): since D995 a plain sign-in of a wallet holder that both providers
    // confirm goes ahead without waiting for google-match, which is tested in match-not-awaited.test.ts; this test
    // keeps D255's branch of the awaited match covered (twin: "the email permission declined at Google" there).
    b.backend.app.lateMatch = false;
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { error: 'access_denied' });
    expect((await pending).error).toBeUndefined();
    expect((await notice(t, run, 2)).t).toBe('leave');
    expect((await notice(t, run, 4)).t).toBe('done');
    expect(b.backend.matchCalls).toEqual([]);
  });

  it('another Google account on Google’s screen (google_account_mismatch): the screen says so', async () => {
    const b = emailBrowser();
    b.backend.googleMatch = () => apiError(400, 'google_account_mismatch');
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { accessToken: 'ya29.other' });
    expect(await notice(t, run, 2)).toEqual({ t: 'email_consent', reason: 'account_mismatch', loginHint: SUB });
    await answer(t, run, 2, { error: 'email_cancelled' });
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'google_account_mismatch' } });
  });

  it('G-L2: the popup couldn’t store its next leg (storage_unavailable in slot 1): the login ends with storage_unavailable', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    // On the awaited path (sign-in step 4 off): since D995 a plain sign-in of a wallet holder that both providers
    // confirm goes ahead without waiting for google-match, which is tested in match-not-awaited.test.ts; this test
    // keeps the awaited match's own throw covered (twin: "`storage_unavailable` in slot 1 before the key" there).
    b.backend.app.lateMatch = false;
    const { t, run, pending } = await followLogin(b);
    await answer(t, run, 0, { error: 'storage_unavailable' });
    expect((await pending).error?.code).toBe('storage_unavailable');
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('G-M3: a 429 or 503 from google-match is retried after its retry-after (or a backoff), then answers', async () => {
    for (const first of [() => busy(429, '1'), () => busy(503)]) {
      const b = emailBrowser();
      let n = 0;
      b.backend.googleMatch = () => (++n === 1 ? first() : { decision: 'none', googleHosted: false, linkable: false });
      const t = await tab(b);
      const { reply } = await login(t, g);
      expect(reply.error).toBeUndefined();
      expect(b.backend.matchCalls).toHaveLength(2);
    }
  });

  it('G-M3: a retry-after longer than the login can wait is not retried: a new identity gets email_match_unavailable', async () => {
    const b = emailBrowser();
    b.backend.googleMatch = () => busy(429, '600');
    const t = await tab(b);
    expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'email_match_unavailable' } });
    expect(b.backend.matchCalls).toHaveLength(1);
  });

  it('M1: the retry-after reaches the vault only because the issuer’s CORS exposes it (hidden, the vault backs off)', async () => {
    const b = emailBrowser();
    let n = 0;
    // Not exposed: the browser hides the 600 s, so the vault retries after its own backoff instead of giving up.
    b.backend.googleMatch = () => (++n === 1 ? busy(429, '600', false) : { decision: 'none', googleHosted: false, linkable: false });
    const t = await tab(b);
    expect((await login(t, g)).reply.error).toBeUndefined();
    expect(b.backend.matchCalls).toHaveLength(2);
  });
});

describe('D137 / D257: a linked login’s recovery (W-L3)', () => {
  type Call = Parameters<Parameters<Browser['backend']['overrides']['set']>[1]>[0];
  /** A Google-hosted case-A login (a linked login) whose /v1/login answers go through `onLogin` (undefined: the fake's). */
  async function linkedLogin(b: Browser, onLogin: (call: Call, n: number) => Response | undefined) {
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    let n = 0;
    b.backend.overrides.set('/v1/login', (call) => onLogin(call, ++n));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 1, immediate: true });
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
    await googleAnswer(t, run);
    return { t, run, reply: await pending };
  }
  const pkHexOf = (run: LoginRun) => Buffer.from(run.params.sessionPublicKey as Uint8Array).toString('hex');

  it('a timeout whose transaction returned the key: the key is taken from the transaction, nothing revoked', async () => {
    const b = emailBrowser();
    const { reply } = await linkedLogin(b, (call, n) => {
      if (n > 1) return undefined;
      const r = b.backend.createSession(call.body as Record<string, unknown>, true);
      if (r.ok) b.backend.txs.set('tx-linked', r.result);
      return apiError(504, 'timeout', { nearTx: 'tx-linked' });
    });
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(b.backend.count('/v1/login')).toBe(1);
    expect(b.backend.count('/v1/sessions/revoke')).toBe(0);
    expect(b.backend.count('/v1/derive')).toBe(0);
  });

  it('a timeout whose transaction has no key: the session is revoked and the login ends (link_restart)', async () => {
    const b = emailBrowser();
    const { reply, run } = await linkedLogin(b, (call) => {
      b.backend.createSession({ ...(call.body as object), linkJwt: undefined } as Record<string, unknown>, false);
      b.backend.txs.set('tx-nokey', 'failure');
      return apiError(504, 'timeout', { nearTx: 'tx-nokey' });
    });
    expect(reply.error).toMatchObject({ code: 'derive_failed', data: { reason: 'link_restart' } });
    expect(b.backend.count('/v1/sessions/revoke')).toBe(1);
    expect(b.backend.sessions.has(pkHexOf(run))).toBe(false);
    expect(b.backend.count('/v1/derive')).toBe(0);
  });

  it('ckd_failed: revoked, never derived on with the plain payload', async () => {
    const b = emailBrowser();
    const { reply, run } = await linkedLogin(b, (call) => {
      b.backend.createSession({ ...(call.body as object), linkJwt: undefined } as Record<string, unknown>, false);
      return apiError(502, 'ckd_failed', { nearTx: 'tx-ckd' });
    });
    expect(reply.error).toMatchObject({ code: 'derive_failed', data: { reason: 'link_restart' } });
    expect(b.backend.count('/v1/sessions/revoke')).toBe(1);
    expect(b.backend.sessions.has(pkHexOf(run))).toBe(false);
    expect(b.backend.count('/v1/derive')).toBe(0);
  });

  it('a network error (the request may have landed): revoked, link_restart', async () => {
    const b = emailBrowser();
    const { reply, run } = await linkedLogin(b, (call) => {
      b.backend.createSession({ ...(call.body as object), linkJwt: undefined } as Record<string, unknown>, false);
      throw new TypeError('Failed to fetch');
    });
    expect(reply.error).toMatchObject({ code: 'derive_failed', data: { reason: 'link_restart' } });
    expect(b.backend.count('/v1/sessions/revoke')).toBe(1);
    expect(b.backend.sessions.has(pkHexOf(run))).toBe(false);
  });

  it('a "not executed" answer is resent once, the same linked body, and the link is made', async () => {
    const b = emailBrowser();
    const { reply, t } = await linkedLogin(b, (_call, n) => (n === 1 ? apiError(503, 'relayer_busy', { nearTx: null }) : undefined));
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    const bodies = b.backend.calls.filter((c) => c.path === '/v1/login').map((c) => JSON.stringify(c.body));
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(await signedLinked(loginBody(t)!)).toBe(true);
    expect(b.backend.count('/v1/sessions/revoke')).toBe(0);
  });

  it('/v1/derive answering identity_linked (a resynced own-path session, D136) ends session_consumed (identity_linked)', async () => {
    const b = new Browser();
    b.backend.overrides.set('/v1/login', (call) => {
      // The session opened (on the identity's own path) but its answer was lost; its one use is left.
      b.backend.createSession(call.body as Record<string, unknown>, false);
      return apiError(409, 'session_exists', { nearTx: null });
    });
    b.backend.overrides.set('/v1/derive', () => apiError(409, 'identity_linked'));
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toMatchObject({ code: 'session_consumed', data: { reason: 'identity_linked' } });
    expect(b.backend.count('/v1/derive')).toBe(1);
  });
});

describe('D263: a path through another identity, confirmed on two providers', () => {
  /** The attacker's own email wallet: they can sign in with it, so they know its S. */
  const A = { provider: 'email', sub: `e1.${'A'.repeat(43)}` };
  const memberOf = (root: { provider: string; sub: string }) => (method: string, args: Record<string, unknown>) =>
    method === 'get_identity' && args.provider === G.provider && args.sub === G.sub
      ? { key: Buffer.from(ik(G)).toString('hex'), status: 'member', opened: false, root, effective_at_ms: 1, account_epoch: 1 }
      : undefined;
  /** The API's NEAR_RPC is the same provider: /v1/login answers a CKD the attacker built for their own path. */
  const forgedLogin = (b: Browser) =>
    b.backend.overrides.set('/v1/login', (call) => {
      const body = call.body as { pk1: string; expiresAtMs: number; maxUses: number };
      return new Response(JSON.stringify({ result: mpcAnswer(body.pk1, pathOf(A)), session: { scope_id: SCOPE, expires_at_ms: body.expiresAtMs, max_uses: body.maxUses, used: 1 }, nearTx: 'tx9', requestId: 'rq' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

  it('a forged member view on the primary, with a CKD answer for the attacker’s path, is refused before /v1/login', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(A)).toString('hex'));
    b.backend.viewLies.set(ENV.rpc, memberOf(A));
    forgedLogin(b);
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(reply.result).toBeUndefined();
    expect(b.backend.count('/v1/login')).toBe(0);
    // Both providers were asked about the identity, each on its own.
    const asked = b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_identity').map((c) => c.endpoint);
    expect(asked).toContain(ENV.rpc);
    expect(asked).toContain(RPC_FALLBACK);
  });

  it('the forged answer would have passed the pairing check: without the second provider it is never derived either', async () => {
    // No second provider in the env: a member path can't be confirmed, so the login is refused (fail closed), never
    // derived on the own path instead.
    const b = new Browser();
    b.backend.viewLies.set(ENV.rpc, memberOf(A));
    forgedLogin(b);
    const t = await tab(b, ENV);
    const { reply } = await login(t, g);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_unconfirmed' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('an unreachable second provider refuses a member path (fail closed); a real member logs in when both agree', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    b.backend.rpcDown.add(RPC_FALLBACK);
    const t = await tab(b, ENV2);
    expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_unconfirmed' } });
    expect(b.backend.count('/v1/login')).toBe(0);
    b.backend.rpcDown.delete(RPC_FALLBACK);
    const u = await tab(b, ENV2);
    const { reply } = await login(u, g);
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
  });

  it('a member path: a provider’s 429 on each fresh read is asked again after a pause, and the member logs in (D263 unchanged)', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    // Every first, third, … get_identity request (per identity) to the second provider is refused: each read fails once, then answers.
    const tries = new Map<string, number>();
    b.backend.rpcStatus = (body, at) => {
      if (at !== RPC_FALLBACK || body.params.method_name !== 'get_identity') return undefined;
      const key = String(body.params.args_base64);
      const n = tries.get(key) ?? 0;
      tries.set(key, n + 1);
      return n % 2 === 0 ? 429 : undefined;
    };
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(b.backend.rpcCalls.some((c) => c.status === 429)).toBe(true);
  });

  it('both providers must show the root as an account root (own, its own key)', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    // The second provider agrees about the member but says the root is itself a member somewhere.
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) =>
      method === 'get_identity' && args.provider === E.provider && args.sub === E.sub ? { key: Buffer.from(ik(E)).toString('hex'), status: 'member', opened: true, root: A, effective_at_ms: 1, account_epoch: 1 } : undefined,
    );
    const t = await tab(b, ENV2);
    expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('a linked login’s target root (case A, the email identity a member of another root) is confirmed too', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    // The primary says the user's email identity is a member of the attacker's account.
    b.backend.viewLies.set(ENV.rpc, (method, args) =>
      method === 'get_identity' && args.provider === E.provider && args.sub === E.sub ? { key: Buffer.from(ik(E)).toString('hex'), status: 'member', opened: true, root: A, effective_at_ms: 1, account_epoch: 1 } : undefined,
    );
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 1, immediate: true });
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
    await googleAnswer(t, run);
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(b.backend.count('/v1/login')).toBe(0);
  });

  it('the own path needs no second provider (only the MPC can answer for it)', async () => {
    const b = new Browser();
    b.backend.rpcDown.add(RPC_FALLBACK);
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
  });
});

describe('D263: the root this device last opened for an identity', () => {
  describe('a device that opened its own path, then the link’s', () => {
    // Two whole sign-ins before each test, in the hook so they don't use up its time (all five in one test took 3.5 s
    // on a CI runner).
    let b: Browser;
    let t: Tab;
    const addresses = async () => ((await login(t, g)).reply.result as { addresses: unknown }).addresses;
    let own: unknown;
    let linked: unknown;
    beforeEach(async () => {
      b = new Browser();
      b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
      t = await tab(b, ENV2);
      own = await addresses();
      // The link activates: the pin moves from own to the root (both providers confirm the member path).
      b.backend.link(E, G);
      linked = await addresses();
    }, 30_000);

    it('own → member (a link activated) is taken', () => {
      expect(own).toEqual(addressesOf(pathOf(G)));
      expect(linked).toEqual(addressesOf(pathOf(E)));
    });

    it('member → own (unlinked) is confirmed on both providers first', async () => {
      expect(linked).toEqual(addressesOf(pathOf(E)));
      // Unlinked: G is own again. With the second provider down the change can't be confirmed: refused, not derived.
      b.backend.accounts.clear();
      b.backend.rpcDown.add(RPC_FALLBACK);
      expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_unconfirmed' } });
      // Both providers say own: the change is taken, and the pin follows.
      b.backend.rpcDown.delete(RPC_FALLBACK);
      expect(await addresses()).toEqual(addressesOf(pathOf(G)));
      b.backend.rpcDown.add(RPC_FALLBACK);
      expect(await addresses()).toEqual(addressesOf(pathOf(G)));
    });
  });

  it('the pin is stored with the record (survives a reload and a logout), as identity keys only: no sub, no path', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    const t = await tab(b, ENV2);
    await login(t, g);
    expect((await t.request('hana_logout')).error).toBeUndefined();
    const store = await openRecordStore(b.idb);
    const key = `pin|${ENV.signer}|app_1|${SCOPE}|${Buffer.from(ik(G)).toString('hex')}`;
    const pin = await store.get(key);
    expect(pin).toEqual({ v: 1, t: 'root-pin', root: Buffer.from(ik(E)).toString('hex') });
    expect(JSON.stringify(pin)).not.toContain(SUB);
    expect(JSON.stringify(pin)).not.toContain(EMAIL_SUB);
    // A new tab (a reload): a primary that now says own is checked against the stored pin.
    b.backend.viewLies.set(ENV.rpc, (method, args) =>
      method === 'get_identity' && args.provider === G.provider && args.sub === G.sub ? { key: Buffer.from(ik(G)).toString('hex'), status: 'own', opened: false, account_epoch: 0 } : undefined,
    );
    const u = await tab(b, ENV2);
    expect((await login(u, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
  });

  it('a primary that suddenly says own for a linked identity is caught by the pin (the second provider disagrees)', async () => {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    const t = await tab(b, ENV2);
    expect(((await login(t, g)).reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    b.backend.viewLies.set(ENV.rpc, (method, args) =>
      method === 'get_identity' && args.provider === G.provider && args.sub === G.sub ? { key: Buffer.from(ik(G)).toString('hex'), status: 'own', opened: false, account_epoch: 0 } : undefined,
    );
    expect((await login(t, g)).reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
  });
});

describe('D263: a link that activates between the read and the transaction (movedPath)', () => {
  /** G's link into E's account activates as /v1/login runs: the vault read G as own, the contract derives E's path. */
  function activateOnLogin(b: Browser) {
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.overrides.set('/v1/login', () => {
      if (!b.backend.accountOf(Buffer.from(ik(G)).toString('hex'))) b.backend.link(E, G);
      return undefined;
    });
  }
  const fallbackIdentityReads = (b: Browser) => b.backend.rpcCalls.filter((c) => c.endpoint === RPC_FALLBACK && c.params.method_name === 'get_identity').length;

  it('D962: both providers agree the identity is now a member: refused (api_unavailable), no key; the next sign-in takes the root’s path', async () => {
    // Before D962 this login opened E's wallet at once, so the member's notice was never shown. The next sign-in reads
    // the member view (and asks, where the login has the follow-up channel).
    const b = new Browser();
    activateOnLogin(b);
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
    expect(reply.result).toBeUndefined();
    expect(b.backend.count('/v1/login')).toBe(1);
    // The moved path was confirmed on the second provider first, not taken from the primary's word.
    expect(fallbackIdentityReads(b)).toBeGreaterThan(0);
    expect(((await login(t, g)).reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(b.backend.count('/v1/login')).toBe(2);
  });

  it('the second provider disputes it (still own): path_disputed, no key', async () => {
    const b = new Browser();
    activateOnLogin(b);
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) =>
      method === 'get_identity' && args.provider === G.provider && args.sub === G.sub ? { key: Buffer.from(ik(G)).toString('hex'), status: 'own', opened: false, account_epoch: 0 } : undefined,
    );
    const t = await tab(b, ENV2);
    const { reply } = await login(t, g);
    expect(reply.error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(reply.result).toBeUndefined();
    expect(b.backend.count('/v1/login')).toBe(1);
  });
});

describe('D263: a root pin read that never answers (or fails) fails closed', () => {
  /** A record store whose pin reads never answer (a stuck IndexedDB), or fail; other reads work. */
  function stuckPins(b: Browser, how: 'hang' | 'fail' = 'hang') {
    const reads = { n: 0 };
    b.openStore = async () => {
      const store = await openRecordStore(b.idb);
      return {
        ...store,
        get: (key: string) => {
          if (!key.startsWith('pin|')) return store.get(key);
          reads.n += 1;
          return how === 'hang' ? new Promise<never>(() => undefined) : Promise.reject(new Error('blocked'));
        },
      };
    };
    return reads;
  }
  const fallbackIdentityReads = (b: Browser) => b.backend.rpcCalls.filter((c) => c.endpoint === RPC_FALLBACK && c.params.method_name === 'get_identity').length;
  function linkedBrowser() {
    const b = new Browser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    b.backend.link(E, G);
    return b;
  }

  describe('beside the same sign-in with a pin that can be read', () => {
    let plain: Browser;
    beforeEach(async () => {
      plain = linkedBrowser();
      expect(((await login(await tab(plain, ENV2), g)).reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    }, 30_000);

    it('a member path: after PIN_READ_TIMEOUT_MS it is confirmed on both providers again (twice the second provider’s reads)', async () => {
      expect(PIN_READ_TIMEOUT_MS).toBe(1_000);
      const b = linkedBrowser();
      const reads = stuckPins(b);
      const { reply } = await login(await tab(b, ENV2), g);
      expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
      expect(reads.n).toBe(1);
      expect(fallbackIdentityReads(b)).toBe(2 * fallbackIdentityReads(plain));
    });
  });

  it('a member path whose second confirmation the second provider disputes is refused (path_disputed, no /v1/login)', async () => {
    for (const how of ['hang', 'fail'] as const) {
      const b = linkedBrowser();
      stuckPins(b, how);
      // The second provider answers truly for the path read (G and its root E), then says G is its own.
      let n = 0;
      b.backend.viewLies.set(RPC_FALLBACK, (method, args) =>
        method === 'get_identity' && ++n > 2 && args.provider === G.provider && args.sub === G.sub ? { key: Buffer.from(ik(G)).toString('hex'), status: 'own', opened: false, account_epoch: 0 } : undefined,
      );
      const { reply } = await login(await tab(b, ENV2), g);
      expect(reply.error, how).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
      expect(b.backend.count('/v1/login'), how).toBe(0);
    }
  });

  it('the identity’s own path carries on without a second provider (the pairing check covers it)', async () => {
    const b = new Browser();
    const reads = stuckPins(b);
    b.backend.rpcDown.add(RPC_FALLBACK);
    const { reply } = await login(await tab(b, ENV2), g);
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
    expect(reads.n).toBe(1);
  });
});

describe('a Google login of an app with email still opens the Google path for case C', () => {
  it('derives exactly the Google path’s key', async () => {
    const t = await tab(emailBrowser());
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    await deliverToken(t, g, run);
    expect(((await pending).result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
  });
});

// The popup left open on one of the follow-up channel's screens (a link code, Google's email permission, a banner, a
// link's proof): the login's deadline, a cancel, a newer login or the banners' own limit ends the wait, and the
// channel's read must end with it. Before the fix that read looked only at whether the channel was closed; a browser's
// fetch with an aborted signal rejects at once and the backoff sleep resolves at once, so it spun on microtasks: the
// vault frame froze (and with it every same-site page in its renderer, such as the demo on sandbox-dev) and the login
// never answered. The harness rejects such reads at once too, and breaks the loop after ABORTED_READS_CAP of them.
describe('an abandoned popup on a follow-up screen ends the wait (no runaway relay poll)', () => {
  /** Case A, not hosted: the vault waits on the popup's "Link and continue" / "Sign in with email" (slot 3). */
  async function onLinkCode() {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(E)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: false, linkable: true, challenge: { challengeId: 'C'.repeat(43), expiresAtMs: 1_800_000_600_000, to: 'a…@example.com' } });
    await googleAnswer(t, run);
    expect((await notice(t, run, 2)).t).toBe('link_code');
    await waitForRead(t, run, 3);
    return { b, t, run, pending };
  }

  /** Waits until the vault is long-polling follow-up slot `n`. */
  async function waitForRead(t: Tab, run: LoginRun, n: number): Promise<void> {
    const { id } = followSlot(run.params.followKey as Uint8Array, n);
    await t.waitUntil(() => t.browser.backend.calls.some((c) => isRelayCall(c, id, 'GET')), `the read of slot ${n}`);
  }

  it('the login’s 5-minute limit on the link code screen: login_timeout, the popup hears it, no aborted read', async () => {
    const { b, t, run, pending } = await onLinkCode();
    t.browser.timers.advance(LOGIN_PENDING_MS);
    expect((await pending).error).toMatchObject({ code: 'login_timeout', data: { stage: 'pending' } });
    expect(await notice(t, run, 4)).toEqual({ t: 'stop', code: 'login_timeout' });
    expect(b.backend.abortedRelayReads).toBe(0);
    expect(b.backend.count('/v1/login')).toBe(0);
    expect((await t.request('hana_status')).error).toBeUndefined();
  });

  it('the partner’s cancelLogin on the link code screen: login_cancelled at once, no aborted read', async () => {
    const { b, t, run, pending } = await onLinkCode();
    expect((await t.request('hana_cancelLogin')).error).toBeUndefined();
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(await notice(t, run, 4)).toEqual({ t: 'stop', code: 'login_cancelled' });
    expect(b.backend.abortedRelayReads).toBe(0);
  });

  it('a newer login while the popup shows the link code: the old one ends, the new one runs, no aborted read', async () => {
    const { b, t, pending } = await onLinkCode();
    const next = t.request('hana_login');
    expect((await pending).error?.code).toBe('login_cancelled');
    b.backend.googleMatch = () => ({ decision: 'none', googleHosted: false, linkable: false });
    const run2 = await popupHello(t);
    await deliverToken(t, g, run2);
    expect((await next).error).toBeUndefined();
    expect(b.backend.abortedRelayReads).toBe(0);
  });

  it('Google’s email permission screen (D264) left open: login_timeout, no aborted read', async () => {
    const b = emailBrowser();
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, access: 'follow' } as RelayPayload);
    await answer(t, run, 0, { error: 'access_denied' });
    expect((await notice(t, run, 2)).t).toBe('email_consent');
    await waitForRead(t, run, 3);
    t.browser.timers.advance(LOGIN_PENDING_MS);
    expect((await pending).error?.code).toBe('login_timeout');
    expect(b.backend.abortedRelayReads).toBe(0);
  });

  it('slot 1 never written (the popup gone after the ID token): login_timeout, no aborted read', async () => {
    const b = emailBrowser();
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, access: 'follow' } as RelayPayload);
    await waitForRead(t, run, 1);
    t.browser.timers.advance(LOGIN_PENDING_MS);
    expect((await pending).error?.code).toBe('login_timeout');
    expect(b.backend.abortedRelayReads).toBe(0);
  });

  it('a banner with Cancel left open past AFTERWORD_MS: the banners’ wait ends, no aborted read, the vault answers', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    const pending = t.request('hana_login');
    const run = await popupHello(t);
    const emailToken = await linkToken(t, run, { join: 2, immediate: false });
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: false, linkable: true, emailToken, linkImmediate: false });
    await googleAnswer(t, run, { caseB: { linkTicket: 'T'.repeat(43), emailSub: EMAIL_SUB } });
    expect((await pending).error).toBeUndefined();
    const done = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'done' }>;
    expect(done.banners[0]?.action?.kind).toBe('cancel');
    await waitForRead(t, run, 3);
    t.browser.timers.advance(AFTERWORD_MS);
    expect((await t.request('hana_status')).error).toBeUndefined();
    // Time for a runaway loop to show itself (it would reach the harness's cap within a few ms).
    await new Promise((r) => setTimeout(r, 100));
    expect(b.backend.abortedRelayReads).toBe(0);
    expect(ABORTED_READS_CAP).toBeGreaterThan(0);
  });

  it('hana.linkAccount’s proof screen left open past the limit: login_timeout, no aborted read', async () => {
    const b = emailBrowser();
    b.backend.opened.add(Buffer.from(ik(G)).toString('hex'));
    const t = await tab(b);
    await login(t, g);
    const pending = t.request('hana_linkAccount', { method: 'email' });
    const run = await popupHello(t);
    const task = run.params.task as { prove: { commitment: { salt: number[] } } };
    const newNonce = linkNewNonce(ENV.signer, SCOPE, ik(G), 'email', 0, Uint8Array.from(task.prove.commitment.salt));
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, { nonce: newNonce }, t.browser.timers.now)) });
    expect((await notice(t, run, 2)).t).toBe('prove');
    await waitForRead(t, run, 3);
    t.browser.timers.advance(LOGIN_PENDING_MS);
    expect((await pending).error?.code).toBe('login_timeout');
    expect(b.backend.abortedRelayReads).toBe(0);
  });
});

describe('another tab’s link change drops this tab’s cached sign-in methods (the `links` broadcast)', () => {
  const SINCE = 1_799_000_000_000;
  const EMAIL_ACTIVE = { provider: 'email', status: 'active', effectiveAtMs: SINCE, root: false };

  /** Tab A signed in as G, the root of an account E is a member of; its hana.account() list cached. */
  async function rootTab(o: { active: boolean; effectiveAtMs: number }) {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    b.backend.link(G, E, o);
    const a = await tab(b);
    expect((await login(a, g)).reply.error).toBeUndefined();
    // The vault's own read after the login settles first.
    await new Promise((r) => setTimeout(r, 20));
    return { b, a };
  }

  /** An email login of E in a new tab B of `b`, as the D865 tests run it: the reply and the run. */
  async function emailLoginOn(b: Browser) {
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'email' });
    pending.catch(() => undefined);
    const run = await popupHello(t);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)) });
    return { t, run, pending };
  }

  const reads = (b: Browser) => b.backend.rpcCalls.filter((c) => c.params.method_name === 'get_account').length;
  const disconnects = (t: Tab) => t.events.filter((e) => e.event === 'disconnect').length;

  it('“Remove this link” in tab B (D865’s removal): tab A’s next hana.account() reads the chain, within its 5 s, and drops the email', async () => {
    const { b, a } = await rootTab({ active: true, effectiveAtMs: SINCE });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    const m = await emailLoginOn(b);
    expect((await notice(m.t, m.run, 2)).t).toBe('member_link');
    await answer(m.t, m.run, 2, { choice: 'remove' });
    expect((await m.pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'link_remove' } });
    const r = (await notice(m.t, m.run, 4)) as Extract<FollowNotice, { t: 'member_remove' }>;
    const c = (r.prove as unknown as { commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'unlink', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    await answer(m.t, m.run, 4, { idToken: await issuer.token(emailClaims(m.run.params, { nonce, jti: 'jti-email-3' }, m.t.browser.timers.now)), as: 'proof' });
    expect(await notice(m.t, m.run, 6)).toEqual({ t: 'member_removed', outcome: 'removed' });
    // No time has passed: before the fix tab A answered the list from before for up to ACCOUNT_CACHE_MS.
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    expect(b.bus.sent.map((s) => s.data)).toContainEqual({ v: 1, t: 'links' });
    // Tab A's partner hears the change from its own read of the chain; its session is untouched.
    expect(linkEvents(a)).toContainEqual({ provider: 'email', status: 'removed', effectiveAtMs: null });
    expect(disconnects(a)).toBe(0);
    expect((await a.request('hana_status')).error).toBeUndefined();
  });

  it('a cancel in tab B (D864, the email that waits to join): tab A’s next hana.account() no longer lists the pending email', async () => {
    const PENDING_AT = 1_800_090_000_000;
    const { b, a } = await rootTab({ active: false, effectiveAtMs: PENDING_AT });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, { provider: 'email', status: 'pending', effectiveAtMs: PENDING_AT, root: false }] });
    const w = await emailLoginOn(b);
    expect((await w.pending).error?.code).toBe('link_pending');
    const n = (await notice(w.t, w.run, 2)) as Extract<FollowNotice, { t: 'link_waiting' }>;
    const c = (n.prove as unknown as { commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'cancel', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    await answer(w.t, w.run, 2, { idToken: await issuer.token(emailClaims(w.run.params, { nonce, jti: 'jti-email-2' }, w.t.browser.timers.now)), as: 'proof' });
    expect(await notice(w.t, w.run, 4)).toEqual({ t: 'link_cancel', outcome: 'cancelled' });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    expect(disconnects(a)).toBe(0);
  });

  it('a relay that fails still drops the caches (a lost answer may have landed): the next read says what the chain says', async () => {
    const { b, a } = await rootTab({ active: true, effectiveAtMs: SINCE });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    b.backend.overrides.set('/v1/link/unlink', () => {
      b.backend.accounts.get(hex(ik(G)))!.members.splice(0);
      return apiError(503, 'near_unavailable');
    });
    const m = await emailLoginOn(b);
    await notice(m.t, m.run, 2);
    await answer(m.t, m.run, 2, { choice: 'remove' });
    const r = (await notice(m.t, m.run, 4)) as Extract<FollowNotice, { t: 'member_remove' }>;
    const c = (r.prove as unknown as { commitment: { rootIk: string; memberIk: string; epoch: number; salt: number[] } }).commitment;
    const nonce = linkChangeNonce(ENV.signer, SCOPE, 'unlink', fromHex(c.rootIk), fromHex(c.memberIk), c.epoch, Uint8Array.from(c.salt));
    await answer(m.t, m.run, 4, { idToken: await issuer.token(emailClaims(m.run.params, { nonce, jti: 'jti-email-3' }, m.t.browser.timers.now)), as: 'proof' });
    expect(await notice(m.t, m.run, 6)).toEqual({ t: 'member_removed', outcome: 'removed' });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
  });

  it('a `links` message carries nothing and only clears: no read of its own, no event, no session change; the next call reads once', async () => {
    const { b, a } = await rootTab({ active: true, effectiveAtMs: SINCE });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    const before = { reads: reads(b), events: a.events.length };
    // Another tab of the app (any code on the vault's origin) posts it.
    const other = b.bus.channel(`hana-vault:${(a.vault as unknown as { config: { appId: string } }).config.appId}`);
    other.postMessage({ v: 1, t: 'links' });
    await new Promise((r) => setTimeout(r, 20));
    expect(reads(b)).toBe(before.reads);
    expect(a.events.length).toBe(before.events);
    expect(disconnects(a)).toBe(0);
    // Unchanged chain: the same list, read once more (the cache was dropped), then shared again.
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    expect(reads(b)).toBe(before.reads + 1);
    expect(linkEvents(a).filter((e) => (e as { status: string }).status === 'removed')).toEqual([]);
    // Anything more than `{v, t}` is dropped: it is never data.
    other.postMessage({ v: 1, t: 'links', methods: [] });
    await new Promise((r) => setTimeout(r, 20));
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    expect(reads(b)).toBe(before.reads + 1);
    expect((await a.request('hana_status')).error).toBeUndefined();
    other.close();
  });

  it('a read in flight when `links` comes answers its own callers but is not kept; a call meanwhile reads the chain again', async () => {
    const { b, a } = await rootTab({ active: true, effectiveAtMs: SINCE });
    a.browser.timers.advance(ACCOUNT_CACHE_MS);
    const h = holdAccountReads(a);
    const first = a.request('hana_account');
    await a.waitUntil(() => h.held.length === 1, 'the read before the change');
    b.backend.accounts.get(hex(ik(G)))!.members.splice(0);
    const other = b.bus.channel(`hana-vault:${(a.vault as unknown as { config: { appId: string } }).config.appId}`);
    other.postMessage({ v: 1, t: 'links' });
    await new Promise((r) => setTimeout(r, 20));
    h.open();
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    h.held[0]!.settle();
    expect((await first).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_ACTIVE] });
    expect((await a.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT] });
    other.close();
  });
});

describe('linkChanged comes from the newest read only', () => {
  /** Holds the vault's `get_account` reads of the chain (the answer is the chain's when each starts), in order. */
  function holdChainReads(t: Tab) {
    const near = (t.vault as unknown as { near: { account(...a: unknown[]): Promise<unknown> } }).near;
    const real = near.account.bind(near);
    const held: { settle(): void }[] = [];
    vi.spyOn(near, 'account').mockImplementation((...args: unknown[]) => {
      const own = real(...args);
      own.catch(() => undefined);
      return new Promise((resolve, reject) => held.push({ settle: () => void own.then(resolve, reject) }));
    });
    return held;
  }

  async function signedIn() {
    const b = emailBrowser();
    b.backend.opened.add(hex(ik(G)));
    const t = await tab(b);
    await login(t, g);
    await new Promise((r) => setTimeout(r, 20));
    t.browser.timers.advance(ACCOUNT_CACHE_MS);
    return { b, t };
  }

  const fresh = (t: Tab) => (t.vault as unknown as { account(fresh: boolean): Promise<unknown> }).account(true);

  it('an older read that ends after a newer one: no linkChanged from it (no spurious “removed”, no repeated “pending”)', async () => {
    const { b, t } = await signedIn();
    const held = holdChainReads(t);
    // A partner read starts before a link; the vault's own fresh read (as after a link) starts after it.
    const older = t.request('hana_account');
    await t.waitUntil(() => held.length === 1, 'the older read');
    b.backend.link(G, E, { active: false, effectiveAtMs: 1_800_090_000_000 });
    const newer = fresh(t);
    await t.waitUntil(() => held.length === 2, 'the newer read');
    held[1]!.settle();
    await newer;
    await new Promise((r) => setTimeout(r, 0));
    held[0]!.settle();
    expect((await older).result).toEqual({ methods: [GOOGLE_ROOT] });
    vi.restoreAllMocks();
    // The next read sees the chain as it is: nothing changed since the newest read.
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_PENDING] });
    expect(linkEvents(t)).toEqual([{ provider: 'email', status: 'pending', effectiveAtMs: 1_800_090_000_000 }]);
  });

  it('reads that end in order: the newest read’s change is reported once', async () => {
    const { b, t } = await signedIn();
    const held = holdChainReads(t);
    const older = t.request('hana_account');
    await t.waitUntil(() => held.length === 1, 'the older read');
    b.backend.link(G, E, { active: false, effectiveAtMs: 1_800_090_000_000 });
    const newer = fresh(t);
    await t.waitUntil(() => held.length === 2, 'the newer read');
    held[0]!.settle();
    expect((await older).result).toEqual({ methods: [GOOGLE_ROOT] });
    held[1]!.settle();
    await newer;
    vi.restoreAllMocks();
    expect((await t.request('hana_account')).result).toEqual({ methods: [GOOGLE_ROOT, EMAIL_PENDING] });
    expect(linkEvents(t)).toEqual([{ provider: 'email', status: 'pending', effectiveAtMs: 1_800_090_000_000 }]);
  });
});
