// Adding a sign-in to a wallet while each address may have one wallet only ("one wallet per person"): what the vault does
// with every answer of POST /v1/link, what it sends again (each at most once), what the window is told, and that the
// partner's page hears no more than before. For a wallet made with Google or email (`hana.linkAccount`), and for one made
// with a passkey (the same call, and the backup offered after a sign-in).
import { p256 } from '@noble/curves/nist';
import {
  ApiError,
  type FollowNotice,
  type LinkBody,
  type PasskeyProve,
  type RelayPasskeyAnswer,
  type RelayPayload,
  base64UrlDecode,
  base64UrlEncode,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  fromHex,
  identityKey,
  identityKeyHex,
  isFollowNotice,
  linkAccountNonce,
  linkNewNonce,
  sha256,
  toHex,
  utf8,
} from '@hana-id/core';
import { PASSKEY_ALG_ES256, ordinaryChallenge, passkeyAud, passkeyChallengeText, passkeyCred, passkeyKeyId, passkeySessionNonce, passkeySignedMessage } from '@hana-id/core/passkey';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HanaEnv } from '../../src/hana-env.ts';
import { API_FAILED_MESSAGE } from '../../src/vault/errors.ts';
import { IN_USE_WAIT_MS, type LinkSend, WALLET_CHECK_WAIT_MS, sendLink } from '../../src/vault/one-wallet.ts';
import { Browser, EMAIL_ENV, EMAIL_SUB, ENV, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, SUB, type Tab, apiError, deliverEmailToken, emailClaims, emailIssuer, enableEmail, google, login, persisted, popupHello, readyTab, tokenClaims } from './harness.ts';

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

type Kind = 'google' | 'email';
type Switch = 'on' | 'off';
const RP_ID = new URL(ENV.authOrigin).hostname;
const PAGE_ENV = { ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } } as HanaEnv;
const REF = { google: { provider: 'google', sub: SUB }, email: { provider: 'email', sub: EMAIL_SUB } } as const;
const hexOf = (r: { provider: string; sub: string }): string => identityKeyHex(SCOPE, r.provider, r.sub);
/** What the page hears of a window its person cancelled. */
const CANCELLED = { code: 'login_cancelled', message: 'The sign-in was cancelled' };
const refuse = (status: number, code: string, more: Record<string, unknown> = {}): Response => apiError(status, code, more);
const links = (b: Browser): LinkBody[] => b.backend.calls.filter((c) => c.path === '/v1/link').map((c) => c.body as unknown as LinkBody);
/** Every wait the vault asked its timers for, in ms (long ones are warped by the harness). */
const waitsOf = (b: Browser): number[] => {
  const seen: number[] = [];
  const real = b.timers.setTimeout.bind(b.timers);
  vi.spyOn(b.timers, 'setTimeout').mockImplementation((fn, ms) => (seen.push(ms), real(fn, ms)));
  return seen;
};
const soon = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function browser(o: { on?: boolean; answers?: (Response | undefined)[]; passkey?: boolean } = {}): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, ...(o.on === false ? {} : { oneWallet: true }), ...(o.passkey ? { loginMethods: ['google', 'email', 'passkey'] } : {}) };
  if (o.passkey) {
    b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
    b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  }
  const queue = [...(o.answers ?? [])];
  b.backend.overrides.set('/v1/link', () => queue.shift());
  return b;
}
async function tab(b: Browser): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env: PAGE_ENV, sdk: '0.8.0' });
  tabs.push(t);
  return t;
}
async function put(t: Tab, run: LoginRun, id: string, payload: RelayPayload): Promise<void> {
  t.browser.backend.writeRelayValue(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, payload));
}
const answer = (t: Tab, run: LoginRun, n: number, payload: RelayPayload) => put(t, run, followSlot(run.params.followKey as Uint8Array, n + 1).id, payload);
async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

type Proving = { nonce?: string; address?: true; commitment?: { salt: number[]; epoch: number } };
/** The token of `ref`'s own sign-in for a proof the vault asked for (over `nonce`, worked out here for an email). */
const tokenFor = (t: Tab, run: LoginRun, ref: { provider: string; sub: string }, nonce: string): Promise<string> =>
  ref.provider === 'google' ? g.token(tokenClaims({ nonce }, { sub: ref.sub }, t.browser.timers.now)) : issuer.token(emailClaims(run.params, { nonce, sub: ref.sub }, t.browser.timers.now));

/** `hana.linkAccount({method: added})` in a wallet made with the other kind, up to POST /v1/link's first answer. */
async function adding(added: Kind, o: { on?: boolean; answers?: (Response | undefined)[]; before?: (b: Browser) => void } = {}) {
  const b = browser(o);
  const root = REF[added === 'google' ? 'email' : 'google'];
  const fresh = REF[added];
  b.backend.opened.add(hexOf(root));
  const waits = waitsOf(b);
  const t = await tab(b);
  if (root.provider === 'google') await login(t, g);
  else {
    const signing = t.request('hana_login');
    await deliverEmailToken(t, issuer, await popupHello(t));
    expect((await signing).error).toBeUndefined();
    await persisted(t);
  }
  o.before?.(b);
  const pending = t.request('hana_linkAccount', { method: added });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const task = run.params.task as { prove: Proving };
  const rootIk = identityKey(SCOPE, root.provider, root.sub);
  const nonce = task.prove.nonce ?? linkNewNonce(ENV.signer, SCOPE, rootIk, 'email', 0, Uint8Array.from(task.prove.commitment!.salt));
  await put(t, run, run.params.relayId as string, { idToken: await tokenFor(t, run, fresh, nonce) });
  const proveRoot = async (): Promise<void> => {
    const n = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'prove' }>;
    expect(n).toMatchObject({ t: 'prove', why: 'link_account', provider: root.provider });
    const p = n.prove as Proving & { commitment?: { newIk?: string } };
    const over = p.nonce ?? linkAccountNonce(ENV.signer, SCOPE, rootIk, identityKey(SCOPE, fresh.provider, fresh.sub), 0, Uint8Array.from(p.commitment!.salt));
    await answer(t, run, 2, { idToken: await tokenFor(t, run, root, over), as: 'proof' });
  };
  return { b, t, run, task, pending, waits, proveRoot };
}
/** The call's answer once its window is closed, and that it waited for that. */
async function closed(x: { run: LoginRun; pending: ReturnType<Tab['request']> }) {
  let settled = false;
  void x.pending.then(() => (settled = true));
  await soon();
  expect(settled, 'answered before its window was closed').toBe(false);
  x.run.popup.close();
  return x.pending;
}
/** The wait after a sign-in used a moment ago, passed on the tab's clock: nothing is sent a moment before its end. */
async function waitOut(x: { b: Browser; t: Tab }): Promise<void> {
  await x.t.waitUntil(() => links(x.b).length === 1, 'the first request');
  await soon();
  x.b.timers.advance(IN_USE_WAIT_MS - 1);
  await soon();
  expect(links(x.b)).toHaveLength(1);
  x.b.timers.advance(1);
}
const same = (bodies: LinkBody[], n: number): void => {
  expect(bodies).toHaveLength(n);
  for (const x of bodies) expect({ ...x, noGoogleHere: undefined }).toEqual({ ...bodies[0], noGoogleHere: undefined });
};

describe('Google’s address first', () => {
  it('while the check is on, a Google sign-in being added is asked for its address; with it off, the request is the one it was', async () => {
    const on = await adding('google');
    expect(on.task.prove).toEqual({ method: 'google', nonce: expect.any(String), loginHint: null, address: true });
    const off = await adding('google', { on: false });
    expect(off.task.prove).toEqual({ method: 'google', nonce: expect.any(String), loginHint: null });
    // Never of the wallet's own Google account, which only proves the add.
    const email = await adding('email');
    expect(((await notice(email.t, email.run, 2)) as { prove: Proving }).prove).not.toHaveProperty('address');
  });
});

describe('POST /v1/link while each address may have one wallet only', () => {
  it.each(['google', 'email'] as const)('%s, nothing in the way: one request, added, as before', async (added) => {
    const x = await adding(added);
    await x.proveRoot();
    expect((await x.pending).result).toMatchObject({ provider: added, status: 'pending' });
    expect(await notice(x.t, x.run, 4)).toMatchObject({ t: 'done', banners: [{ provider: added, status: 'pending', fresh: true }] });
    expect(links(x.b)).toHaveLength(1);
    expect(links(x.b)[0]).not.toHaveProperty('noGoogleHere');
  });

  it.each(['google', 'email'] as const)('%s: the other sign-in with this address has a wallet: the window says so and stays; the page hears a cancel', async (added) => {
    const x = await adding(added, { answers: [refuse(409, 'other_sign_in_has_wallet', { method: added === 'google' ? 'email' : 'google' })] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: `${added}_has_wallet` });
    expect((await closed(x)).error).toEqual(CANCELLED);
    same(links(x.b), 1);
  });

  it('this sign-in waits to join a wallet: said in the window, a cancel for the page', async () => {
    const x = await adding('email', { answers: [refuse(409, 'link_pending', { effectiveAtMs: 1_800_000_000_000 })] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'link_waits' });
    expect((await closed(x)).error).toEqual(CANCELLED);
    same(links(x.b), 1);
  });

  it('the same with the check off: the window’s word, the page’s answer and its moment as they were before the check', async () => {
    const x = await adding('email', { on: false, answers: [refuse(409, 'link_pending', { effectiveAtMs: 1_800_000_000_000 })] });
    await x.proveRoot();
    expect((await x.pending).error).toMatchObject({ code: 'link_pending', data: { api: '409 link_pending' } });
    expect(await notice(x.t, x.run, 4)).toMatchObject({ t: 'stop', code: 'link_pending' });
    same(links(x.b), 1);
  });

  it.each(['has_wallet', 'already_linked'])('link_refused (%s): the window says so and stays; the page hears the refusal it always heard', async (reason) => {
    const refusal = () => refuse(422, 'link_refused', { reason });
    const x = await adding('google', { answers: [refusal()] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'google_has_wallet' });
    const { error } = await closed(x);
    const off = await adding('google', { on: false, answers: [refusal()] });
    await off.proveRoot();
    // Off: the window's word as it was, and the call answered at once.
    expect(await notice(off.t, off.run, 4)).toEqual({ t: 'stop', code: 'link_refused' });
    expect((await off.pending).error).toEqual(error);
    expect(error).toMatchObject({ code: 'link_refused', message: 'The sign-in methods can’t be linked', data: { reason } });
  });

  it('the vault’s own read shows the new sign-in has a wallet, or is in one: the same words, and nothing is sent', async () => {
    for (const [reason, prepare] of [
      ['has_wallet', (b: Browser) => void b.backend.opened.add(hexOf(REF.email))],
      ['already_linked', (b: Browser) => void b.backend.link({ provider: 'google', sub: 'g-9' }, REF.email)],
    ] as const) {
      const x = await adding('email', { before: prepare });
      expect(await notice(x.t, x.run, 2)).toEqual({ t: 'stop', code: 'email_has_wallet' });
      expect((await closed(x)).error).toMatchObject({ code: 'link_refused', data: { reason } });
      expect(links(x.b)).toEqual([]);
      const off = await adding('email', { on: false, before: prepare });
      expect((await off.pending).error).toMatchObject({ code: 'link_refused', data: { reason } });
      expect(await notice(off.t, off.run, 2)).toEqual({ t: 'stop', code: 'link_refused' });
    }
  });

  it('any other refusal keeps its code and reason, and the call is answered at once', async () => {
    const x = await adding('email', { answers: [refuse(422, 'link_refused', { reason: 'account_full' })] });
    await x.proveRoot();
    expect((await x.pending).error).toMatchObject({ code: 'link_refused', data: { reason: 'account_full' } });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'link_refused' });
  });
});

describe('sent once more', () => {
  const uncertain = [
    [409, 'wallet_not_open'],
    [502, 'near_unavailable'],
    [503, 'wallet_check_unavailable'],
  ] as const;
  it.each(uncertain)('%i %s: the same body after 2 s, and it is added', async (status, code) => {
    const x = await adding('email', { answers: [refuse(status, code)] });
    x.waits.length = 0;
    await x.proveRoot();
    expect((await x.pending).result).toMatchObject({ provider: 'email', status: 'pending' });
    same(links(x.b), 2);
    expect(x.waits).toContain(WALLET_CHECK_WAIT_MS);
  });

  it.each(uncertain)('%i %s twice: "try again" in the window; the page hears a plain failure, never which', async (status, code) => {
    const x = await adding('email', { answers: [refuse(status, code), refuse(status, code)] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'link_try_again' });
    const { error } = await closed(x);
    expect(error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
    expect(Object.keys((error as { data?: object }).data ?? {}).filter((k) => k !== 'requestId')).toEqual([]);
    same(links(x.b), 2);
  });

  it('two different uncertain answers are still one wait: never a third request', async () => {
    const x = await adding('email', { answers: [refuse(409, 'wallet_not_open'), refuse(503, 'wallet_check_unavailable')] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'link_try_again' });
    await closed(x);
    same(links(x.b), 2);
  });

  const inUse = () => refuse(409, 'other_sign_in_in_use', { method: 'google' });
  it('the other sign-in used a moment ago: the same body after 8 s, and it is added; no word of it in the window', async () => {
    const x = await adding('email', { answers: [inUse()] });
    x.waits.length = 0;
    await x.proveRoot();
    await waitOut(x);
    expect((await x.pending).result).toMatchObject({ provider: 'email', status: 'pending' });
    expect((await notice(x.t, x.run, 4)).t).toBe('done');
    same(links(x.b), 2);
    expect(x.waits).toContain(IN_USE_WAIT_MS);
    expect(x.waits).not.toContain(WALLET_CHECK_WAIT_MS);
  });

  it('used a moment ago, twice: "try again later" in the window, a cancel for the page, never a third request', async () => {
    const x = await adding('email', { answers: [inUse(), inUse()] });
    await x.proveRoot();
    await waitOut(x);
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'link_try_later' });
    expect((await closed(x)).error).toEqual(CANCELLED);
    same(links(x.b), 2);
  });

  it.each([
    ['during the wait', IN_USE_WAIT_MS, inUse],
    ['during the short wait', WALLET_CHECK_WAIT_MS, () => refuse(409, 'wallet_not_open')],
  ] as const)('the window closed %s: nothing more is sent, and the page hears what any closed window tells it', async (_, wait, refusal) => {
    const x = await adding('email', { answers: [refusal()] });
    // The wait never ends by itself: only the closed window can.
    vi.mocked(x.b.timers.setTimeout).mockImplementation(((real) => (fn: () => void, ms: number) => real(ms === wait ? () => undefined : fn, ms))(vi.mocked(x.b.timers.setTimeout).getMockImplementation()!));
    await x.proveRoot();
    await x.t.waitUntil(() => links(x.b).length === 1, 'the first request');
    x.run.popup.close();
    const { error } = await x.pending;
    const plain = await adding('email');
    await notice(plain.t, plain.run, 2);
    plain.run.popup.close();
    expect(error).toEqual((await plain.pending).error);
    await soon();
    expect(links(x.b)).toHaveLength(1);
  });

  it('with the check off, near_unavailable ends the call at once, as before', async () => {
    const x = await adding('email', { on: false, answers: [refuse(502, 'near_unavailable')] });
    await x.proveRoot();
    expect((await x.pending).error).toMatchObject({ code: 'api_unavailable' });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'api_unavailable' });
    same(links(x.b), 1);
  });

  it('a sign-out during the wait: nothing more is sent, and the page is answered at once', async () => {
    const x = await adding('email', { answers: [refuse(503, 'wallet_check_unavailable')] });
    // The wait is held: only the sign-out can end it.
    vi.mocked(x.b.timers.setTimeout).mockImplementation(((real) => (fn: () => void, ms: number) => real(ms === WALLET_CHECK_WAIT_MS ? () => undefined : fn, ms))(vi.mocked(x.b.timers.setTimeout).getMockImplementation()!));
    await x.proveRoot();
    await x.t.waitUntil(() => links(x.b).length === 1, 'the first request');
    expect((await x.t.request('hana_logout')).error).toBeUndefined();
    expect((await x.pending).error?.code).toBe('login_cancelled');
    await soon();
    expect(links(x.b)).toHaveLength(1);
  });
});

describe('Google’s address unknown to the email service', () => {
  const needed = () => refuse(409, 'google_address_needed');
  const ASK = { t: 'email_consent', reason: 'declined', loginHint: SUB, link: true };

  it('the window asks that Google account once more; then the same body, and it is added', async () => {
    const x = await adding('google', { answers: [needed()] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual(ASK);
    expect(links(x.b)).toHaveLength(1);
    await answer(x.t, x.run, 4, { accessToken: 'ya29.test' });
    expect((await x.pending).result).toMatchObject({ provider: 'google', status: 'pending' });
    expect((await notice(x.t, x.run, 6)).t).toBe('done');
    same(links(x.b), 2);
    // The access token is the window's business with the email service: the API never gets it.
    expect(JSON.stringify(links(x.b))).not.toContain('ya29');
  });

  it('the window says Google hasn’t confirmed the address: that is why it stops, and nothing more is sent', async () => {
    const x = await adding('google', { answers: [needed()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    await answer(x.t, x.run, 4, { error: 'google_email_unverified' });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'link_unverified' });
    const { error } = await closed(x);
    expect(error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
    expect((error as { data?: { reason?: string } }).data?.reason).toBeUndefined();
    same(links(x.b), 1);
  });

  it('still unknown for any other reason (another account picked, Google down): "try again", never asked twice', async () => {
    const x = await adding('google', { answers: [needed(), needed()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    await answer(x.t, x.run, 4, { accessToken: 'ya29.test' });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'link_try_again' });
    expect((await closed(x)).error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
    same(links(x.b), 2);
  });

  it.each([{ error: 'access_denied' }, { error: 'email_cancelled' }, { choice: 'yes' }, { idToken: 'a.b.c', accessToken: 'ya29.test' }] as RelayPayload[])('answered %o: nothing more is sent, and it is a cancel', async (payload) => {
    const x = await adding('google', { answers: [needed()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    await answer(x.t, x.run, 4, payload);
    expect((await x.pending).error).toEqual(CANCELLED);
    expect(links(x.b)).toHaveLength(1);
  });
});

describe('the Google question of an email being added to a wallet made with Google: about another Google account', () => {
  const unknown = () => refuse(409, 'google_wallet_unknown');

  it('"No": the same body says so, once, and it is added', async () => {
    const x = await adding('email', { answers: [unknown()] });
    await x.proveRoot();
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'google_before', backup: true, another: true });
    await soon();
    expect(links(x.b).map((l) => l.noGoogleHere)).toEqual([undefined]);
    await answer(x.t, x.run, 4, { choice: 'no' });
    expect((await x.pending).result).toMatchObject({ provider: 'email', status: 'pending' });
    expect(links(x.b).map((l) => l.noGoogleHere)).toEqual([undefined, true]);
    same(links(x.b), 2);
  });

  it('"Yes": the window says the address has a wallet, nothing more is sent, the page hears a cancel', async () => {
    const x = await adding('email', { answers: [unknown()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    await answer(x.t, x.run, 4, { choice: 'yes' });
    expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: 'email_has_wallet' });
    expect((await closed(x)).error).toEqual(CANCELLED);
    expect(links(x.b).map((l) => l.noGoogleHere)).toEqual([undefined]);
  });

  it.each([{ error: 'email_cancelled' }, { choice: 'other' }, { choice: 'link' }, { accessToken: 'ya29.test' }] as RelayPayload[])('answered %o: never taken for a "No"', async (payload) => {
    const x = await adding('email', { answers: [unknown()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    await answer(x.t, x.run, 4, payload);
    expect((await x.pending).error).toEqual(CANCELLED);
    expect(links(x.b)).toHaveLength(1);
  });

  it('the window closed on the question: a cancel, the same as any closed window, and nothing sent', async () => {
    const x = await adding('email', { answers: [unknown()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    x.run.popup.close();
    const { error } = await x.pending;
    const plain = await adding('email');
    await notice(plain.t, plain.run, 2);
    plain.run.popup.close();
    expect(error).toEqual((await plain.pending).error);
    expect(links(x.b)).toHaveLength(1);
  });

  it('a refusal after the "No" is masked too: the page can’t tell that Google was asked about', async () => {
    for (const [status, code, more, stop] of [
      [409, 'google_wallet_unknown', {}, 'link_try_again'],
      [422, 'link_refused', { reason: 'has_wallet' }, 'email_has_wallet'],
      [422, 'link_refused', { reason: 'link_mismatch' }, 'link_refused'],
      [409, 'link_pending', {}, 'link_waits'],
    ] as const) {
      const x = await adding('email', { answers: [unknown(), refuse(status, code, more)] });
      await x.proveRoot();
      await notice(x.t, x.run, 4);
      await answer(x.t, x.run, 4, { choice: 'no' });
      expect(await notice(x.t, x.run, 6)).toEqual({ t: 'stop', code: stop });
      const { error } = await closed(x);
      if (stop === 'link_try_again') expect(error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
      else expect(error).toEqual(CANCELLED);
      expect(links(x.b)).toHaveLength(2);
    }
  });

  it('a cancelled add, then a new one: starts afresh, and may ask again', async () => {
    const x = await adding('email', { answers: [unknown()] });
    await x.proveRoot();
    await notice(x.t, x.run, 4);
    await answer(x.t, x.run, 4, { error: 'email_cancelled' });
    expect((await x.pending).error).toEqual(CANCELLED);
    const again = x.t.request('hana_linkAccount', { method: 'email' });
    again.catch(() => undefined);
    const run = await popupHello(x.t);
    expect(run.params.task).toMatchObject({ kind: 'link', provider: 'email' });
    expect(run.params.relayId).not.toBe(x.run.params.relayId);
    run.popup.close();
    expect((await again).error?.code).toBe('login_cancelled');
  });
});

// ---- a wallet made with a passkey ----

interface Device {
  credentialId: Uint8Array;
  key: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}
function device(): Device {
  const priv = p256.utils.randomPrivateKey();
  return { credentialId: crypto.getRandomValues(new Uint8Array(16)), key: p256.getPublicKey(priv, true), sign: async (m) => p256.sign(sha256(m), priv, { prehash: false, lowS: true }).toDERRawBytes() };
}
const subOf = (d: Device): string => toHex(passkeyKeyId(PASSKEY_ALG_ES256, d.key));
async function passkeyAnswer(d: Device, claims: { aud: string; expiresAtMs: number; nonce: Uint8Array }): Promise<RelayPasskeyAnswer> {
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(ordinaryChallenge(claims)), origin: ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = 0x05;
  return { form: 'ordinary', id: base64UrlEncode(d.credentialId), authData: base64UrlEncode(authData), clientData: base64UrlEncode(clientData), sig: base64UrlEncode(await d.sign(passkeySignedMessage(authData, clientData))) };
}
const proves = (d: Device, p: PasskeyProve): Promise<RelayPasskeyAnswer> => {
  const c = p.commitment;
  return passkeyAnswer(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.expiresAtMs, nonce: base64UrlDecode(linkAccountNonce(ENV.signer, SCOPE, fromHex(c.rootIk), fromHex(c.newIk), c.epoch, Uint8Array.from(c.salt))) });
};

/** A passkey wallet's backup up to the passkey's own proof: offered after the sign-in, or by `hana.linkAccount()`. */
async function backingUp(how: 'offer' | 'call', added: Kind, sw: Switch, answers: (Response | undefined)[], o: { google?: 'active' | 'pending' } = {}) {
  const b = browser({ on: sw === 'on', answers, passkey: true });
  const d = device();
  b.backend.passkeyRecords.set(`${toHex(passkeyCred(d.credentialId))}|${subOf(d)}`, { alg: PASSKEY_ALG_ES256, key: toHex(d.key) });
  b.backend.opened.add(identityKeyHex(SCOPE, 'passkey', subOf(d)));
  if (o.google) b.backend.link({ provider: 'passkey', sub: subOf(d) }, REF.google, o.google === 'pending' ? { active: false, effectiveAtMs: b.timers.now + 86_400_000 } : {});
  const t = await tab(b);
  const signing = t.request('hana_login');
  let run = await popupHello(t);
  const p = run.params;
  const nonce = passkeySessionNonce({ signer: p.signer as string, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array });
  await put(t, run, p.relayId as string, { passkey: await passkeyAnswer(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.passkeyExpiresAtMs as number, nonce }) });
  expect((await notice(t, run, 2)).t).toBe('leave');
  expect((await signing).error).toBeUndefined();
  await persisted(t);
  const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
  const fresh = REF[added];
  const newNonce = (q: Proving): string => q.nonce ?? linkNewNonce(ENV.signer, SCOPE, identityKey(SCOPE, 'passkey', subOf(d)), 'email', q.commitment!.epoch, Uint8Array.from(q.commitment!.salt));
  let pending: ReturnType<Tab['request']> | null = null;
  let at: number;
  let asked: Proving;
  if (how === 'offer') {
    asked = done.backup![added] as Proving;
    await answer(t, run, 4, { idToken: await tokenFor(t, run, fresh, newNonce(asked)), as: 'proof' });
    at = 6;
  } else {
    if (!o.google) await answer(t, run, 4, { choice: 'keep' });
    await soon(10);
    pending = t.request('hana_linkAccount', { method: added });
    pending.catch(() => undefined);
    run = await popupHello(t);
    asked = (run.params.task as { prove: Proving }).prove;
    await put(t, run, run.params.relayId as string, { idToken: await tokenFor(t, run, fresh, newNonce(asked)) });
    at = 2;
  }
  const n = (await notice(t, run, at)) as Extract<FollowNotice, { t: 'prove' }>;
  expect(n.provider).toBe('passkey');
  const prove = async () => answer(t, run, at, { passkey: await proves(d, n.prove as PasskeyProve) });
  return { b, t, d, run, asked, pending, prove, last: at + 2 };
}

describe.each(['offer', 'call'] as const)('a passkey wallet’s backup (%s)', (how) => {
  it('Google is asked for its address first only while the check is on', async () => {
    expect((await backingUp(how, 'google', 'on', [])).asked.address).toBe(true);
    expect((await backingUp(how, 'google', 'off', [])).asked).not.toHaveProperty('address');
  });

  it.each([
    ['google', refuse.bind(null, 409, 'other_sign_in_has_wallet', { method: 'email' }), 'has_wallet', 'cancelled'],
    ['email', refuse.bind(null, 422, 'link_refused', { reason: 'has_wallet' }), 'has_wallet', 'link_refused'],
    ['google', refuse.bind(null, 409, 'link_pending', {}), 'link_waits', 'cancelled'],
  ] as const)('%s %#: the window says why (%s after the refusal), and nothing is added', async (added, refusal, stop, page) => {
    const x = await backingUp(how, added, 'on', [refusal()]);
    await x.prove();
    expect(await notice(x.t, x.run, x.last)).toEqual({ t: 'stop', code: stop });
    if (x.pending) {
      const { error } = await closed({ run: x.run, pending: x.pending });
      if (page === 'cancelled') expect(error).toEqual(CANCELLED);
      else expect(error).toMatchObject({ code: 'link_refused', data: { reason: 'has_wallet' } });
    }
    expect(links(x.b)).toHaveLength(1);
    expect(x.b.backend.passkeyLinks).toEqual([]);
  });

  it('link_pending with the check off: the window’s word and the page’s answer as they were before the check', async () => {
    const x = await backingUp(how, 'google', 'off', [refuse(409, 'link_pending', {})]);
    await x.prove();
    expect(await notice(x.t, x.run, x.last)).toEqual({ t: 'stop', code: 'link_pending' });
    if (x.pending) expect((await closed({ run: x.run, pending: x.pending })).error).toMatchObject({ code: 'link_pending' });
    expect(links(x.b)).toHaveLength(1);
  });

  it.each([
    [{ error: 'google_email_unverified' }, 'link_unverified', 1],
    [{ accessToken: 'ya29.test' }, 'google_address_needed', 2],
  ] as const)('Google asked again, answered %o: the window hears %s', async (reply, stop, sent) => {
    const x = await backingUp(how, 'google', 'on', [refuse(409, 'google_address_needed'), refuse(409, 'google_address_needed')]);
    await x.prove();
    await notice(x.t, x.run, x.last);
    await answer(x.t, x.run, x.last, reply as RelayPayload);
    expect(await notice(x.t, x.run, x.last + 2)).toEqual({ t: 'stop', code: stop });
    if (x.pending) expect((await closed({ run: x.run, pending: x.pending })).error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
    same(links(x.b), sent);
  });

  it.each([
    ['a refusal that says nothing of the other sign-in', () => refuse(503, 'wallet_check_unavailable'), null],
    ['the Google question', () => refuse(409, 'google_wallet_unknown'), 'no'],
  ] as const)('the answer lost after %s: the window can’t tell, and the page hears `link_unknown`, as without the check', async (_, first, choice) => {
    const x = await backingUp(how, 'email', 'on', [first(), refuse(502, 'relay_failed')]);
    await x.prove();
    if (choice) {
      await notice(x.t, x.run, x.last);
      await answer(x.t, x.run, x.last, { choice });
    }
    expect(await notice(x.t, x.run, choice ? x.last + 2 : x.last)).toEqual({ t: 'stop', code: 'link_unknown' });
    if (x.pending) expect((await closed({ run: x.run, pending: x.pending })).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'link_unknown' } });
    same(links(x.b), 2);
  });

  it('the other sign-in used a moment ago: sent once more; refused again, the window says try later', async () => {
    const used = () => refuse(409, 'other_sign_in_in_use', { method: 'google' });
    const once = await backingUp(how, 'email', 'on', [used()]);
    await once.prove();
    await waitOut(once);
    expect(await notice(once.t, once.run, once.last)).toMatchObject({ t: 'done', banners: [{ provider: 'email', status: 'pending', fresh: true }] });
    same(links(once.b), 2);
    const twice = await backingUp(how, 'email', 'on', [used(), used()]);
    await twice.prove();
    await waitOut(twice);
    expect(await notice(twice.t, twice.run, twice.last)).toEqual({ t: 'stop', code: 'link_try_later' });
    if (twice.pending) expect((await closed({ run: twice.run, pending: twice.pending })).error).toEqual(CANCELLED);
    same(links(twice.b), 2);
    expect(twice.b.backend.passkeyLinks).toEqual([]);
  });

  it('"No" to the Google question: sent once more with it, and added; the last word comes one notice later', async () => {
    const x = await backingUp(how, 'email', 'on', [refuse(409, 'google_wallet_unknown')]);
    await x.prove();
    expect(await notice(x.t, x.run, x.last)).toEqual({ t: 'google_before', backup: true });
    await answer(x.t, x.run, x.last, { choice: 'no' });
    expect(await notice(x.t, x.run, x.last + 2)).toMatchObject({ t: 'done', banners: [{ provider: 'email', status: 'pending', fresh: true }] });
    expect(links(x.b).map((l) => l.noGoogleHere)).toEqual([undefined, true]);
    same(links(x.b), 2);
    if (x.pending) expect((await x.pending).result).toMatchObject({ provider: 'email', status: 'pending' });
  });

  it('"Yes", or no answer: nothing more is sent, and the window hears an end', async () => {
    for (const [payload, stop] of [
      [{ choice: 'yes' }, 'has_wallet'],
      [{ error: 'email_cancelled' }, 'login_cancelled'],
    ] as const) {
      const x = await backingUp(how, 'email', 'on', [refuse(409, 'google_wallet_unknown')]);
      await x.prove();
      await notice(x.t, x.run, x.last);
      await answer(x.t, x.run, x.last, payload as RelayPayload);
      expect(await notice(x.t, x.run, x.last + 2)).toEqual({ t: 'stop', code: stop });
      if (x.pending) expect((await closed({ run: x.run, pending: x.pending })).error).toEqual(CANCELLED);
      expect(links(x.b)).toHaveLength(1);
    }
  });

  it('Google’s address asked for, then the same body once more', async () => {
    const x = await backingUp(how, 'google', 'on', [refuse(409, 'google_address_needed')]);
    await x.prove();
    expect(await notice(x.t, x.run, x.last)).toEqual({ t: 'email_consent', reason: 'declined', loginHint: SUB, link: true });
    await answer(x.t, x.run, x.last, { accessToken: 'ya29.test' });
    expect((await notice(x.t, x.run, x.last + 2)).t).toBe('done');
    same(links(x.b), 2);
  });

  it('no certain answer twice while the check is on: nothing was added, and the chain isn’t asked to tell', async () => {
    const x = await backingUp(how, 'email', 'on', [refuse(502, 'near_unavailable'), refuse(502, 'near_unavailable')]);
    await x.prove();
    expect(await notice(x.t, x.run, x.last)).toEqual({ t: 'stop', code: 'near_unavailable' });
    if (x.pending) expect((await closed({ run: x.run, pending: x.pending })).error).toMatchObject({ code: 'api_unavailable', message: API_FAILED_MESSAGE });
    same(links(x.b), 2);
  });
});

describe('an email added to a passkey wallet that has Google', () => {
  it.each(['active', 'pending'] as const)('its Google sign-in is %s: the question is about another Google account', async (google) => {
    const x = await backingUp('call', 'email', 'on', [refuse(409, 'google_wallet_unknown')], { google });
    await x.prove();
    expect(await notice(x.t, x.run, x.last)).toEqual({ t: 'google_before', backup: true, another: true });
    await answer(x.t, x.run, x.last, { choice: 'no' });
    expect((await x.pending!).result).toMatchObject({ provider: 'email', status: 'pending' });
    expect(links(x.b).map((l) => l.noGoogleHere)).toEqual([undefined, true]);
  });
});

describe('sendLink', () => {
  const E = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, code, null, null, details);
  const run = (answers: (ApiError | number)[], o: Partial<LinkSend> = {}) => {
    const sent: LinkBody[] = [];
    const heard: boolean[] = [];
    const queue = [...answers];
    const result = sendLink({
      body: { accountJwt: 'a', newJwt: 'n', epoch: 0, salt: [1] },
      added: 'email',
      sub: 'e1.x',
      hasGoogle: false,
      on: () => true,
      send: async (body) => {
        sent.push(body);
        const a = queue.shift();
        if (typeof a === 'number') return { effectiveAtMs: a };
        throw a ?? new Error('one request too many');
      },
      ask: async () => ({ choice: 'no' }),
      wait: async () => undefined,
      mayGoOn: () => true,
      heard: (tells) => void heard.push(tells),
      ...o,
    });
    return { result, sent, heard };
  };

  it('ends whatever it is answered, in at most four requests', async () => {
    const codes = ['other_sign_in_in_use', 'wallet_not_open', 'wallet_check_unavailable', 'near_unavailable', 'google_wallet_unknown', 'google_address_needed'];
    for (const added of ['google', 'email'] as const)
      for (const a of codes) for (const b of codes) for (const c of codes) for (const d of codes) for (const e of codes) {
        const x = run([a, b, c, d, e].map((code) => E(409, code)), { added, ask: async () => (added === 'google' ? { accessToken: 'x' } : { choice: 'no' }) });
        expect(await x.result).toMatchObject({ kind: 'stopped', stop: expect.stringMatching(/^try_(again|later)$/u) });
        expect(x.sent.length).toBeLessThanOrEqual(4);
      }
  });

  it('a question that can’t be shown, or the wrong one for this sign-in, is "try again"', async () => {
    expect(await run([E(409, 'google_wallet_unknown')], { ask: async () => null }).result).toMatchObject({ kind: 'stopped', stop: 'try_again' });
    expect(await run([E(409, 'google_address_needed')]).result).toMatchObject({ kind: 'stopped', stop: 'try_again' });
    expect(await run([E(409, 'google_wallet_unknown')], { added: 'google' }).result).toMatchObject({ kind: 'stopped', stop: 'try_again' });
  });

  it('asked to hold (a signing call waits, the task ended): nothing more is sent', async () => {
    for (const code of ['wallet_not_open', 'google_wallet_unknown']) {
      const x = run([E(409, code)], { mayGoOn: () => false });
      expect(await x.result).toEqual({ kind: 'held' });
      expect(x.sent).toHaveLength(1);
    }
  });

  it('says which answers tell something of the other sign-in', async () => {
    for (const code of ['other_sign_in_has_wallet', 'other_sign_in_in_use', 'google_wallet_unknown', 'link_pending']) {
      const x = run([E(409, code), 5]);
      await x.result;
      expect(x.heard, code).toEqual([true]);
    }
    for (const code of ['wallet_not_open', 'wallet_check_unavailable']) {
      const x = run([E(409, code), 5]);
      expect(await x.result).toEqual({ kind: 'added', effectiveAtMs: 5 });
      expect(x.heard, code).toEqual([false]);
    }
    // `link_pending` is an older answer too: with the check off it is as it was, and says nothing.
    const off = run([E(409, 'link_pending')], { on: () => false });
    expect(await off.result).toMatchObject({ kind: 'failed', error: { code: 'link_pending' } });
    expect(off.heard).toEqual([]);
    for (const e of [E(422, 'link_refused', { reason: 'account_full' }), E(429, 'rate_limited'), E(502, 'relay_failed')]) {
      const x = run([e]);
      expect(await x.result).toEqual({ kind: 'failed', error: e });
      expect(x.heard).toEqual([]);
    }
  });
});
