// D980 (the Tech Lead's yes of 2026-12-08, amending the timing in D263 and D962): a Google sign-in of an app with email
// login starts its path reads beside google-match, once the ID token passed its local check: `get_identity`, and when
// the device's pin names a root, the path's confirmation on both providers and the member-link reading's `get_account`.
// They change when reads happen, never what is checked or whether it is awaited; their results are used only when
// google-match answered, kept the identity, attached no link and showed no screen, within EARLY_PATH_MAX_AGE_MS.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addressesFromCkdSecret, autoLinkNonce, base64Decode, ckdAppId, decryptCkd, decryptRelayValue, encryptRelayPayload, followSlot, fromUtf8, identityKey, isFollowNotice, newAppKey, sessionHashOf } from '@hana-id/core';
import type { RelayPayload } from '@hana-id/core';
import type { HanaEnv } from '../../src/hana-env.ts';
import { EARLY_PATH_MAX_AGE_MS } from '../../src/vault/login.ts';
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
const hex = (r: { provider: string; sub: string }) => Buffer.from(ik(r)).toString('hex');
const pathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;
const EMAIL_ENV2: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK });

async function tab(b: Browser, o: Parameters<typeof readyTab>[1] = {}): Promise<Tab> {
  const t = await readyTab(b, { googleJwk: g.jwk, env: EMAIL_ENV2, ...o });
  tabs.push(t);
  return t;
}

function addressesOf(path: string) {
  const key = newAppKey();
  return addressesFromCkdSecret(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey));
}

/** A Google member of an email wallet whose google-match says `linked`, Google-hosted: the silent case (no notice). */
function memberBrowser(): Browser {
  const b = new Browser();
  enableEmail(b.backend, issuer);
  b.backend.opened.add(hex(E));
  b.backend.link(E, G, { auto: true });
  b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: true, linkable: false });
  return b;
}

/** google-match held until `release()`: what the vault does beside it is then visible. */
function holdMatch(b: Browser) {
  const answer = b.backend.googleMatch!;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  b.backend.googleMatch = async (body) => {
    await gate;
    return answer(body);
  };
  return () => release();
}

/** The chain reads made so far: `method` of `who` (any provider), or on one endpoint. */
const reads = (b: Browser, method: string, who?: { provider: string; sub: string }, endpoint?: string) =>
  b.backend.rpcCalls.filter((c) => {
    if (c.params.method_name !== method || (endpoint && c.endpoint !== endpoint)) return false;
    if (!who) return true;
    const args = JSON.parse(fromUtf8(base64Decode(c.params.args_base64 as string))) as { provider: string; sub: string };
    return args.provider === who.provider && args.sub === who.sub;
  }).length;

const until = async (check: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  const deadline = Date.now() + 4000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** A Google sign-in (`method: 'google'`) with the access token beside the ID token. */
async function startLogin(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', { method: 'google' });
  const run = await popupHello(t);
  const token = await g.token(tokenClaims(run.params, {}, t.browser.timers.now));
  await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: token, accessToken: 'ya29.test' } as RelayPayload);
  return { run, pending };
}

/** The member notice in follow-up slot 2, answered Keep; returns the notice. */
async function keepNotice(b: Browser, run: LoginRun): Promise<unknown> {
  const n = followSlot(run.params.followKey as Uint8Array, 2);
  const notice = await decryptRelayValue(run.params.relayKey as Uint8Array, n.id, await b.backend.takeRelay(n.id), isFollowNotice);
  const a = followSlot(run.params.followKey as Uint8Array, 3);
  b.backend.writeRelayValue(a.id, await encryptRelayPayload(run.params.relayKey as Uint8Array, a.id, { choice: 'keep' } as RelayPayload));
  return notice;
}

/**
 * D1043: these tests are about a member's sign-in that WAITS for google-match (D980's reads beside it). The first
 * sign-in here remembers the link's word (`silent`), with which the next one would go ahead instead
 * (member-ahead.test.ts): the word is forgotten once it has been written, so the next sign-in waits as before.
 */
async function forgetWord(t: Tab): Promise<void> {
  const pins = (t.vault as unknown as { rootPins(): { word(ik: string): Promise<unknown>; setWord(ik: string, w: null): Promise<void> } }).rootPins();
  await until(async () => (await pins.word(hex(G))) !== null, 'the remembered word');
  await pins.setWord(hex(G), null);
}

/** One full member sign-in (no hold): sets the device's pin to E's root. */
async function pinRoot(b: Browser): Promise<Tab> {
  const t = await tab(b);
  const { pending } = await startLogin(t);
  const reply = await pending;
  expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
  await persisted(t);
  await forgetWord(t);
  return t;
}

describe('D980: the path reads start beside google-match', () => {
  it('an own wallet: only get_identity runs early, and it is the one the path is read from', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    // D995's standing read (sign-in step 4) is off here, so the count below is D980's own read alone; with it on, the
    // two providers are each asked once more (match-not-awaited.test.ts "the reads it makes").
    b.backend.app.lateMatch = false;
    const release = holdMatch(b);
    const t = await tab(b);
    const { pending } = await startLogin(t);
    await until(() => b.backend.matchCalls.length === 1, 'google-match');
    await until(() => reads(b, 'get_identity', G) === 1, 'the early get_identity');
    expect(reads(b, 'get_account')).toBe(0);
    expect(reads(b, 'get_identity', G, RPC_FALLBACK)).toBe(0);
    expect(b.backend.count('/v1/login')).toBe(0);
    release();
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
    // No second read for the path after google-match.
    expect(reads(b, 'get_identity', G)).toBe(1);
  });

  it('a member whose pin names its root: get_identity, both providers’ confirmation and get_account in one round beside google-match', async () => {
    const b = memberBrowser();
    const t = await pinRoot(b);
    const before = { g: reads(b, 'get_identity', G), e: reads(b, 'get_identity', E), a: reads(b, 'get_account') };
    const release = holdMatch(b);
    const { pending } = await startLogin(t);
    await until(() => b.backend.matchCalls.length === 2, 'google-match');
    await until(() => reads(b, 'get_identity', E, RPC_FALLBACK) > 0 && reads(b, 'get_account') > before.a, 'the early round');
    const during = { g: reads(b, 'get_identity', G), e: reads(b, 'get_identity', E), a: reads(b, 'get_account') };
    // get_identity of G on the vault's RPC, and on each provider alone; E (the root) on each provider; G's account.
    expect(during.g - before.g).toBe(3);
    expect(during.e - before.e).toBe(2);
    expect(during.a - before.a).toBe(1);
    expect(b.backend.count('/v1/login')).toBe(1);
    let atLogin: typeof during | null = null;
    b.backend.overrides.set('/v1/login', () => {
      atLogin = { g: reads(b, 'get_identity', G), e: reads(b, 'get_identity', E), a: reads(b, 'get_account') };
      return undefined;
    });
    release();
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    // Nothing read again for the path between google-match and /v1/login: those reads were the path's (the pin's own
    // check reads nothing: the pin names the root the path opens). The one more `get_account` is D990's: the wallet's
    // banners for the window's `leave` notice, read beside the sign-in once the path is known.
    expect(atLogin).toEqual({ ...during, a: during.a + 1 });
    expect(b.backend.count('/v1/login')).toBe(2);
  });

  it('google-match failing: the early reads are dropped and the path is read again after it, as before', async () => {
    const b = memberBrowser();
    const t = await pinRoot(b);
    b.backend.googleMatch = () => apiError(400, 'bad_request');
    const release = holdMatch(b);
    const e0 = reads(b, 'get_identity', E, RPC_FALLBACK);
    const { run, pending } = await startLogin(t);
    await until(() => b.backend.matchCalls.length === 2, 'google-match');
    await until(() => reads(b, 'get_identity', E, RPC_FALLBACK) > e0, 'the early round');
    const held = { g: reads(b, 'get_identity', G), e: reads(b, 'get_identity', E) };
    release();
    // Without google-match's answer the member is asked (how: automatic): by then the path was read again.
    await keepNotice(b, run);
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    // After google-match: G read again (its fallback check and the path), and the root confirmed again on both.
    expect(reads(b, 'get_identity', G)).toBeGreaterThan(held.g + 1);
    expect(reads(b, 'get_identity', E)).toBe(held.e + 2);
  });

  it('a screen shown during google-match (the account-mismatch consent round) drops the early reads: the path is read after it', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    let n = 0;
    b.backend.googleMatch = () => (++n === 1 ? apiError(400, 'google_account_mismatch') : { decision: 'none', googleHosted: true, linkable: true });
    const t = await tab(b);
    const { run, pending } = await startLogin(t);
    const n2 = followSlot(run.params.followKey as Uint8Array, 2);
    const consent = await decryptRelayValue(run.params.relayKey as Uint8Array, n2.id, await b.backend.takeRelay(n2.id), isFollowNotice);
    expect(consent).toMatchObject({ t: 'email_consent', reason: 'account_mismatch' });
    // While the screen is up: the early read, and the consent round's own check of the identity.
    const before = reads(b, 'get_identity', G);
    const a = followSlot(run.params.followKey as Uint8Array, 3);
    b.backend.writeRelayValue(a.id, await encryptRelayPayload(run.params.relayKey as Uint8Array, a.id, { accessToken: 'ya29.again' } as RelayPayload));
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(G)));
    expect(b.backend.matchCalls).toHaveLength(2);
    // The path was read again after google-match answered (the early read, from before the screen, was dropped).
    expect(reads(b, 'get_identity', G)).toBe(before + 1);
  });

  it('a link attached by google-match is never judged from a read made before it: the judgement reads after the answer', async () => {
    const b = new Browser();
    enableEmail(b.backend, issuer);
    b.backend.opened.add(hex(E));
    const t = await tab(b);
    const pending = t.request('hana_login', { method: 'google' });
    const run = await popupHello(t);
    const session = {
      signer: ENV.signer,
      scopeId: SCOPE,
      sessionPublicKey: run.params.sessionPublicKey as Uint8Array,
      expiresAtMs: run.params.expiresAtMs as number,
      keyIndex: run.params.keyIndex as number,
      maxUses: run.params.maxUses as number,
      salt: run.params.salt as Uint8Array,
    };
    const nonce = autoLinkNonce({ signer: ENV.signer, scopeId: SCOPE, sessionHash: sessionHashOf(session), sessionIk: ik(G), join: 1, joinerIk: ik(G), targetRootIk: ik(E), targetEpoch: 0, immediate: true });
    const emailToken = await issuer.token(emailClaims(run.params, { nonce }, t.browser.timers.now));
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
    const release = holdMatch(b);
    await b.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, t.browser.timers.now)), accessToken: 'ya29.test' } as RelayPayload);
    // (One early read of the path, and D995's two standing reads, one per provider: G has no wallet, so it waits.)
    await until(() => b.backend.matchCalls.length === 1 && reads(b, 'get_identity', G) >= 1, 'the early get_identity');
    release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    // The link's judgement read both identities again after google-match answered.
    expect(reads(b, 'get_identity', G)).toBeGreaterThan(1);
    expect(reads(b, 'get_identity', E)).toBeGreaterThan(0);
  });

  it('early reads that fail are dropped, never an error of their own: the reads after google-match decide, as before', async () => {
    const b = memberBrowser();
    const t = await pinRoot(b);
    const release = holdMatch(b);
    // Every path read fails while google-match is held (the providers down for those reads only).
    let down = true;
    let failed = 0;
    const failPathReads = (body: { method: string; params: Record<string, unknown> }) => {
      if (!down || body.method !== 'query' || (body.params.method_name !== 'get_identity' && body.params.method_name !== 'get_account')) return undefined;
      failed += 1;
      return { error: { name: 'HANDLER_ERROR', cause: { name: 'INTERNAL_ERROR', info: {} } } };
    };
    b.backend.rpcLies.set(ENV.rpc, failPathReads);
    b.backend.rpcLies.set(RPC_FALLBACK, failPathReads);
    const { pending } = await startLogin(t);
    await until(() => b.backend.matchCalls.length === 2, 'google-match');
    await until(() => failed >= 4, 'the early reads failing');
    down = false;
    release();
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
  });

  it('the second provider unreachable throughout: path_unconfirmed, no /v1/login, as before', async () => {
    const b = memberBrowser();
    const t = await pinRoot(b);
    b.backend.rpcDown.add(RPC_FALLBACK);
    const { pending } = await startLogin(t);
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_unconfirmed' } });
    expect(b.backend.count('/v1/login')).toBe(1);
  });

  it('providers that disagree about the root: path_disputed, no /v1/login, as before', async () => {
    const b = memberBrowser();
    const t = await pinRoot(b);
    const A = { provider: 'email', sub: `e1.${'A'.repeat(43)}` };
    b.backend.viewLies.set(RPC_FALLBACK, (method, args) =>
      method === 'get_identity' && args.provider === E.provider && args.sub === E.sub ? { key: hex(E), status: 'member', opened: true, root: A, effective_at_ms: 1, account_epoch: 1 } : undefined,
    );
    const { pending } = await startLogin(t);
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(b.backend.count('/v1/login')).toBe(1);
  });

  it(`early reads older than EARLY_PATH_MAX_AGE_MS (${EARLY_PATH_MAX_AGE_MS} ms) when google-match answers are dropped and read again`, async () => {
    const b = memberBrowser();
    const t0 = await tab(b, { fakePerf: true });
    {
      const { pending } = await startLogin(t0);
      await pending;
      await persisted(t0);
      await forgetWord(t0);
    }
    const release = holdMatch(b);
    const { pending } = await startLogin(t0);
    await until(() => b.backend.matchCalls.length === 2, 'google-match');
    await until(() => reads(b, 'get_identity', E, RPC_FALLBACK) >= 2 && reads(b, 'get_account') >= 2, 'the early round');
    const held = { g: reads(b, 'get_identity', G), e: reads(b, 'get_identity', E) };
    b.timers.perf += EARLY_PATH_MAX_AGE_MS + 1;
    release();
    const reply = await pending;
    expect((reply.result as { addresses: unknown }).addresses).toEqual(addressesOf(pathOf(E)));
    expect(reads(b, 'get_identity', G)).toBeGreaterThan(held.g);
    expect(reads(b, 'get_identity', E)).toBe(held.e + 2);
  });

  it('a member’s notice still comes before /v1/login, and the early reads gave the same notice', async () => {
    // Not the silent case (not Google-hosted): the member is asked.
    const b = memberBrowser();
    b.backend.googleMatch = () => ({ decision: 'linked', googleHosted: false, linkable: false });
    const t = await tab(b);
    // First sign-in (no pin yet): the notice, answered Keep.
    const first = await startLogin(t);
    await until(() => b.backend.relayWrites.length > 0, 'the notice');
    const n1 = await keepNotice(b, first.run);
    expect((await first.pending).error).toBeUndefined();
    await persisted(t);
    const logins = b.backend.count('/v1/login');
    // Second sign-in: the pin names E, so the early round runs; the notice is the same and still comes first.
    const second = await startLogin(t);
    const n2 = await keepNotice(b, second.run);
    expect(b.backend.count('/v1/login')).toBe(logins);
    expect(n2).toEqual(n1);
    expect((await second.pending).error).toBeUndefined();
    expect(b.backend.count('/v1/login')).toBe(logins + 1);
  });
});
