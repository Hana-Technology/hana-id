// passkey-spec.md piece 6, PR 6-4 (6.3 E; D1028 question 6): a passkey wallet's backup added later, the vault's part.
// The offer rides in `leave` (the window stays for it) and in the last word, `done`, with the new sign-in's `link_new`
// proofs; the window answers with that sign-in's token, the vault judges it, asks the passkey for `link_account`
// (`prove`, provider `passkey`), checks that answer as the wallet's own passkey under that nonce, and sends POST /v1/link.
import { p256 } from '@noble/curves/nist';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type FollowNotice,
  type PasskeyProve,
  type RelayPasskeyAnswer,
  base64UrlDecode,
  base64UrlEncode,
  ckdAppId,
  decryptCkd,
  decryptRelayValue,
  deriveWalletAddresses,
  extractPrk,
  newAppKey,
  followSlot,
  fromHex,
  identityKeyHex,
  isFollowNotice,
  linkAccountNonce,
  sha256,
  signupBackupNonceFor,
  toHex,
  utf8,
} from '@hana-id/core';
import { PASSKEY_ALG_ES256, ordinaryChallenge, passkeyAud, passkeyChallengeText, passkeyCred, passkeyKeyId, passkeySessionNonce, passkeySignedMessage, registeringChallenge } from '@hana-id/core/passkey';
import type { HanaEnv } from '../../src/hana-env.ts';
import { AFTERWORD_MS, BACKUP_NOTICES, LINK_LANDED_GAP_MS, LINK_LANDED_READS, backupEligible, linkLanded } from '../../src/vault/login.ts';
import { Browser, EMAIL_ENV, ENV, START_MS as START, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, type Tab, emailClaims, emailIssuer, enableEmail, google, partnerApproval, mpcAnswer, persisted, popupHello, readyTab, tokenClaims } from './harness.ts';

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

const RP_ID = new URL(ENV.authOrigin).hostname;
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
const SDK = '0.8.0';
/** The authenticator's flags: UP | UV (a device-bound passkey), and with BE (backup eligible: a synced one). */
const FLAGS_BOUND = 0x05;
const FLAGS_SYNCED = 0x0d;

function passkeyBrowser(o: { email?: boolean } = {}): Browser {
  const b = new Browser();
  if (o.email) enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, loginMethods: o.email ? ['google', 'email', 'passkey'] : ['google', 'passkey'] };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  return b;
}

async function tab(browser: Browser, env: HanaEnv = PK_ENV): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env, sdk: SDK });
  tabs.push(t);
  return t;
}

interface Device {
  credentialId: Uint8Array;
  key: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

function esDevice(): Device {
  const priv = p256.utils.randomPrivateKey();
  return { credentialId: crypto.getRandomValues(new Uint8Array(16)), key: p256.getPublicKey(priv, true), sign: async (m) => p256.sign(sha256(m), priv, { prehash: false, lowS: true }).toDERRawBytes() };
}
const subOf = (d: Device): string => toHex(passkeyKeyId(PASSKEY_ALG_ES256, d.key));

/** The passkey's record on chain, and (by default) its wallet already made: the backup is offered to a wallet that exists. */
function record(b: Browser, d: Device, o: { opened?: boolean } = {}): void {
  b.backend.passkeyRecords.set(`${toHex(passkeyCred(d.credentialId))}|${subOf(d)}`, { alg: PASSKEY_ALG_ES256, key: toHex(d.key) });
  if (o.opened !== false) b.backend.opened.add(identityKeyHex(SCOPE, 'passkey', subOf(d)));
}

/** The device's answer to a challenge over `claims` (the window builds it; here the test does). */
async function sign(d: Device, claims: { aud: string; expiresAtMs: number; nonce: Uint8Array }, o: { form?: 'ordinary' | 'registering'; flags?: number } = {}): Promise<RelayPasskeyAnswer> {
  const form = o.form ?? 'ordinary';
  const challenge = form === 'ordinary' ? ordinaryChallenge(claims) : registeringChallenge(claims, { cred: passkeyCred(d.credentialId), alg: PASSKEY_ALG_ES256, key: d.key });
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = o.flags ?? FLAGS_BOUND;
  const sig = await d.sign(passkeySignedMessage(authData, clientData));
  return {
    form,
    id: base64UrlEncode(d.credentialId),
    authData: base64UrlEncode(authData),
    clientData: base64UrlEncode(clientData),
    sig: base64UrlEncode(sig),
    ...(form === 'registering' ? { key: { alg: PASSKEY_ALG_ES256, key: base64UrlEncode(d.key) } } : {}),
  };
}

/** The sign-in's answer: this session's nonce, the vault's end time. */
function signIn(d: Device, run: LoginRun, o: { form?: 'ordinary' | 'registering'; flags?: number } = {}): Promise<RelayPasskeyAnswer> {
  const p = run.params;
  const nonce = passkeySessionNonce({ signer: p.signer as string, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array });
  return sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.passkeyExpiresAtMs as number, nonce }, o);
}

/** The window's answer to a backup's `prove`: the challenge rebuilt from the commitment (as passkey-device.ts does). */
function linkAnswer(d: Device, p: PasskeyProve, o: { signer?: string } = {}): Promise<RelayPasskeyAnswer> {
  const c = p.commitment;
  const nonce = base64UrlDecode(linkAccountNonce(o.signer ?? ENV.signer, SCOPE, fromHex(c.rootIk), fromHex(c.newIk), c.epoch, Uint8Array.from(c.salt)));
  return sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.expiresAtMs, nonce });
}

async function start(t: Tab): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login');
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { run, pending };
}

const relay = (t: Tab, run: LoginRun, a: RelayPasskeyAnswer) => t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { passkey: a });
function reply(t: Tab, run: LoginRun, n: number, payload: Parameters<Browser['backend']['writeRelay']>[2]): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  return t.browser.backend.writeRelay(id, run.params.relayKey as Uint8Array, payload);
}
async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

const googleToken = (t: Tab, run: LoginRun, nonce: string, sub = 'g-backup') => g.token(tokenClaims(run.params, { nonce, sub }, t.browser.timers.now));

/** A sign-in of `d` up to its last word: `leave` (slot 2) and `done` (slot 4). */
async function signedIn(t: Tab, d: Device, o: { flags?: number } = {}) {
  const { run, pending } = await start(t);
  await relay(t, run, await signIn(d, run, o));
  const leave = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>;
  expect((await pending).error).toBeUndefined();
  await persisted(t);
  const done = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>;
  return { run, leave, done };
}

const accountOf = (b: Browser, d: Device) => b.backend.accounts.get(identityKeyHex(SCOPE, 'passkey', subOf(d)));

describe('the offer', () => {
  it('a wallet with no backup: `leave` carries it (the window stays), `done` its Google proof; a device-bound passkey says so', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { leave, done } = await signedIn(t, d);
    expect(leave).toEqual({ t: 'leave', banners: [], backup: { deviceBound: true } });
    expect(done.t).toBe('done');
    expect(done.banners).toEqual([]);
    expect(done.backup?.deviceBound).toBe(true);
    expect(done.backup?.google.method).toBe('google');
    expect(done.backup?.google.loginHint).toBeNull();
    // No email in this app: no email proof.
    expect(done.backup?.email).toBeUndefined();
  });

  it('a synced passkey (backup eligible) is not called device-bound; an app with email offers an email proof too', async () => {
    const b = passkeyBrowser({ email: true });
    const d = esDevice();
    record(b, d);
    const t = await tab(b, { ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } } as HanaEnv);
    const { leave, done } = await signedIn(t, d, { flags: FLAGS_SYNCED });
    expect(leave.backup).toEqual({ deviceBound: false });
    expect(done.backup?.deviceBound).toBe(false);
    const email = done.backup?.email as Extract<FollowProve, { method: 'email' }>;
    expect(email.purpose).toBe('link_new');
    expect(email.commitment).toMatchObject({ scopeId: SCOPE, rootIk: identityKeyHex(SCOPE, 'passkey', subOf(d)), epoch: 0 });
  });

  it('the backup-eligible flag, read from the authenticator data', () => {
    const at = (flags: number) => {
      const ad = new Uint8Array(37);
      ad[32] = flags;
      return { form: 'ordinary', id: 'AA', authData: base64UrlEncode(ad), clientData: 'AA', sig: 'AA' } as RelayPasskeyAnswer;
    };
    expect(backupEligible(at(FLAGS_SYNCED))).toBe(true);
    expect(backupEligible(at(FLAGS_BOUND))).toBe(false);
    expect(backupEligible({ ...at(0x08), authData: 'AA' })).toBe(false);
    expect(backupEligible({ ...at(0x08), authData: '!' })).toBe(false);
  });

  it('never on the sign-up’s own run (a registering answer), nor a passkey’s first wallet here', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await signIn(d, run, { form: 'registering' }));
    expect(await notice(t, run, 2)).toEqual({ t: 'leave', banners: [] });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [] });

    // The record exists but this scope's wallet was never made: an ordinary answer opens it now, with no offer.
    const b2 = passkeyBrowser();
    const d2 = esDevice();
    record(b2, d2, { opened: false });
    const t2 = await tab(b2);
    const second = await start(t2);
    await relay(t2, second.run, await signIn(d2, second.run));
    expect(await notice(t2, second.run, 2)).toEqual({ t: 'leave', banners: [] });
  });

  it('never to a wallet that has a backup, active or waiting', async () => {
    for (const active of [true, false]) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'google', sub: 'g-1' }, { active, auto: false });
      const t = await tab(b);
      const { run, pending } = await start(t);
      await relay(t, run, await signIn(d, run));
      const leave = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>;
      expect(leave.backup).toBeUndefined();
      expect((await pending).error).toBeUndefined();
      await persisted(t);
      expect(((await notice(t, run, 4)) as Extract<FollowNotice, { t: 'done' }>).backup).toBeUndefined();
    }
  });

  it('never while a signing call of the page waits for the wallet', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen = new Promise<void>((resolve) => {
      b.backend.overrides.set('/v1/login', async () => {
        resolve();
        await gate;
        return undefined;
      });
    });
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await signIn(d, run));
    await seen;
    expect(((await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>).backup).toEqual({ deviceBound: true });
    // An approval window opened by the page while the wallet loads: it waits for this sign-in.
    partnerApproval(t);
    await new Promise((r) => setTimeout(r, 20));
    b.backend.overrides.delete('/v1/login');
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    // D1090: nothing added and the wallet still without a backup: the window that chose one says so.
    expect(await notice(t, run, 4)).toEqual({ t: 'done', banners: [], noBackup: true });
  });

  /** A sign-in held at /v1/login (after the offer was read, before the account is read again), then `change`, then on. */
  async function heldThen(change: (b: Browser, d: Device) => void): Promise<FollowNotice> {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    b.backend.overrides.set('/v1/login', async () => {
      await gate;
      return undefined;
    });
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await signIn(d, run));
    expect(((await notice(t, run, 2)) as Extract<FollowNotice, { t: 'leave' }>).backup).toEqual({ deviceBound: true });
    change(b, d);
    b.backend.overrides.delete('/v1/login');
    release();
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    return notice(t, run, 4);
  }

  it('a backup added some other way after the offer: a plain last word, no `noBackup` (D1090: the window says nothing more)', async () => {
    for (const active of [true, false]) {
      const n = await heldThen((b, d) => b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'google', sub: 'g-elsewhere' }, { active, auto: false }));
      expect(n).toEqual({ t: 'done', banners: [] });
    }
  });

  it('the account can’t be read after the offer: nothing offered, `noBackup` (D1090: it may still have none)', async () => {
    const n = await heldThen((b) => {
      const fail = (body: { method: string; params: Record<string, unknown> }) => (body.params.method_name === 'get_account' ? { error: { name: 'INTERNAL_ERROR', cause: { name: 'INTERNAL_ERROR' } } } : undefined);
      b.backend.rpcLies.set(ENV.rpc, fail);
      b.backend.rpcLies.set(RPC_FALLBACK, fail);
    });
    expect(n).toEqual({ t: 'done', banners: [], noBackup: true });
  });

  it('only while the follow-up channel has room for its notices', () => {
    // `leave`, `done` with the offer, the passkey's `prove`, the last word: after at most two `passkey_check` notices.
    expect(BACKUP_NOTICES).toBe(4);
  });
});

describe('taking it', () => {
  it('Google: its token, then the passkey’s link_account proof; POST /v1/link with that proof; the last word is the pending banner', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run, done } = await signedIn(t, d);
    await reply(t, run, 4, { idToken: await googleToken(t, run, done.backup!.google.nonce), as: 'proof' });
    const prove = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'prove' }>;
    expect(prove.why).toBe('link_account');
    expect(prove.provider).toBe('passkey');
    const p = prove.prove as PasskeyProve;
    expect(p.commitment.rootIk).toBe(identityKeyHex(SCOPE, 'passkey', subOf(d)));
    expect(p.commitment.newIk).toBe(identityKeyHex(SCOPE, 'google', 'g-backup'));
    expect(p.credentialId).toBe(base64UrlEncode(d.credentialId));
    expect(p.expiresAtMs).toBe(Math.floor(b.timers.now) + 600_000);
    await reply(t, run, 6, { passkey: await linkAnswer(d, p) });
    const last = (await notice(t, run, 8)) as Extract<FollowNotice, { t: 'done' }>;
    expect(last.banners).toHaveLength(1);
    expect(last.banners[0]).toMatchObject({ provider: 'google', status: 'pending', fresh: true });
    // The link the API took: the account side is the passkey's ordinary proof (the harness verified it under that nonce).
    expect(b.backend.passkeyLinks.map((l) => l.outcome)).toEqual(['linked']);
    expect((b.backend.passkeyLinks[0]!.body.accountJwt as string).startsWith('passkey:')).toBe(true);
    expect(accountOf(b, d)?.members.map((m) => [m.provider, m.sub, m.active])).toEqual([['google', 'g-backup', false]]);
    // The partner hears a pending link (a kind and a time only).
    await new Promise((r) => setTimeout(r, 10));
    const changed = t.events.filter((e) => e.event === 'linkChanged');
    expect(changed.at(-1)?.data).toMatchObject({ provider: 'google', status: 'pending' });
    expect(JSON.stringify(t.portMessages)).not.toContain(subOf(d));
  });

  it('email: its token for the email proof’s nonce, then the passkey', async () => {
    const b = passkeyBrowser({ email: true });
    const d = esDevice();
    record(b, d);
    const t = await tab(b, { ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } } as HanaEnv);
    const { run, done } = await signedIn(t, d);
    const email = done.backup!.email as Extract<FollowProve, { method: 'email' }>;
    const { linkNewNonce, identityKey } = await import('@hana-id/core');
    const nonce = linkNewNonce(ENV.signer, SCOPE, identityKey(SCOPE, 'passkey', subOf(d)), 'email', 0, Uint8Array.from((email.commitment as { salt: number[] }).salt));
    await reply(t, run, 4, { idToken: await issuer.token(emailClaims(run.params, { nonce, sub: 'e1.backupbackupbackupbackupbackupbackupbackupb' }, t.browser.timers.now)), as: 'proof' });
    const prove = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'prove' }>;
    expect((prove.prove as PasskeyProve).commitment.newIk).toBe(identityKeyHex(SCOPE, 'email', 'e1.backupbackupbackupbackupbackupbackupbackupb'));
    await reply(t, run, 6, { passkey: await linkAnswer(d, prove.prove as PasskeyProve) });
    const last = (await notice(t, run, 8)) as Extract<FollowNotice, { t: 'done' }>;
    expect(last.banners[0]).toMatchObject({ provider: 'email', status: 'pending', fresh: true });
  });

  it('Not now (any answer that is not a token) sends nothing', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run } = await signedIn(t, d);
    await reply(t, run, 4, { choice: 'keep' });
    await new Promise((r) => setTimeout(r, 30));
    expect(b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);
    expect(accountOf(b, d)).toBeUndefined();
  });
});

describe('every doubt stops it before anything is sent', () => {
  async function upToToken(o: { sub?: string; nonce?: string; prepare?: (b: Browser) => void } = {}) {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    o.prepare?.(b);
    const t = await tab(b);
    const { run, done } = await signedIn(t, d);
    await reply(t, run, 4, { idToken: await googleToken(t, run, o.nonce ?? done.backup!.google.nonce, o.sub), as: 'proof' });
    return { b, d, t, run, next: await notice(t, run, 6) };
  }

  it('a token for another nonce', async () => {
    const { b, next } = await upToToken({ nonce: 'x'.repeat(43) });
    expect(next).toEqual({ t: 'stop', code: 'token_invalid' });
    expect(b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);
  });

  it('a backup that already has a wallet here (W19), or is in another wallet', async () => {
    const has = await upToToken({ prepare: (b) => b.backend.opened.add(identityKeyHex(SCOPE, 'google', 'g-backup')) });
    expect(has.next).toEqual({ t: 'stop', code: 'has_wallet' });
    const linked = await upToToken({ prepare: (b) => b.backend.link({ provider: 'email', sub: 'e1.other' }, { provider: 'google', sub: 'g-backup' }) });
    expect(linked.next).toEqual({ t: 'stop', code: 'already_linked' });
    for (const x of [has, linked]) expect(x.b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);
  });

  it('a passkey answer for another nonce, another passkey, or no passkey answer at all', async () => {
    // Another nonce (a challenge the window did not rebuild from this commitment): refused by the vault's own check.
    const a = await upToToken();
    const p = (a.next as Extract<FollowNotice, { t: 'prove' }>).prove as PasskeyProve;
    await reply(a.t, a.run, 6, { passkey: await linkAnswer(a.d, p, { signer: 'other.testnet' }) });
    expect(await notice(a.t, a.run, 8)).toEqual({ t: 'stop', code: 'token_invalid' });
    expect(a.b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);

    // Another passkey on this device (its own wallet): it can't prove this wallet's account.
    const c = await upToToken();
    const other = esDevice();
    record(c.b, other);
    await reply(c.t, c.run, 6, { passkey: await linkAnswer(other, (c.next as Extract<FollowNotice, { t: 'prove' }>).prove as PasskeyProve) });
    expect(await notice(c.t, c.run, 8)).toEqual({ t: 'stop', code: 'token_invalid' });
    expect(c.b.backend.calls.filter((x) => x.path === '/v1/link')).toEqual([]);

    // The window stopped (closed sheet, closed window): nothing more.
    const e = await upToToken();
    await reply(e.t, e.run, 6, { error: 'passkey_cancelled' });
    await new Promise((r) => setTimeout(r, 30));
    expect(e.b.backend.calls.filter((x) => x.path === '/v1/link')).toEqual([]);
  });

  it('the API’s refusal is the last word, with its code', async () => {
    const { b, t, run, d, next } = await upToToken();
    b.backend.overrides.set('/v1/link', () => new Response(JSON.stringify({ error: 'Rate limited', code: 'rate_limited', requestId: 'rq' }), { status: 429, headers: { 'content-type': 'application/json' } }));
    await reply(t, run, 6, { passkey: await linkAnswer(d, (next as Extract<FollowNotice, { t: 'prove' }>).prove as PasskeyProve) });
    expect(await notice(t, run, 8)).toEqual({ t: 'stop', code: 'rate_limited' });
  });
});

describe('review fixes (security review of PR 358)', () => {
  /** Up to the passkey's `prove`, then its answer: `/v1/link` is then called (or not). */
  async function upToLink(prepare?: (b: Browser, d: Device) => void) {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    prepare?.(b, d);
    const t = await tab(b);
    const { run, done } = await signedIn(t, d);
    await reply(t, run, 4, { idToken: await googleToken(t, run, done.backup!.google.nonce), as: 'proof' });
    const prove = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'prove' }>;
    await reply(t, run, 6, { passkey: await linkAnswer(d, prove.prove as PasskeyProve) });
    return { b, d, t, run };
  }
  /** The last word while the vault's re-reads sleep on the fake clock. */
  async function lastWord(b: Browser, t: Tab, run: LoginRun): Promise<FollowNotice> {
    const word = notice(t, run, 8);
    for (let i = 0; i < LINK_LANDED_READS + 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
      b.timers.advance(LINK_LANDED_GAP_MS);
    }
    return word;
  }
  const server500 = () => new Response(JSON.stringify({ error: 'Internal error', code: 'internal', requestId: 'rq' }), { status: 500, headers: { 'content-type': 'application/json' } });

  it('/v1/link without a refusal, the backup on chain as a waiting member on both providers: added, the pending banner', async () => {
    const effectiveAtMs = START + 86_400_000;
    const x = await upToLink((b, d) =>
      b.backend.overrides.set('/v1/link', () => {
        b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'google', sub: 'g-backup' }, { active: false, effectiveAtMs });
        return server500();
      }),
    );
    const last = (await lastWord(x.b, x.t, x.run)) as Extract<FollowNotice, { t: 'done' }>;
    expect(last).toEqual({ t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs, fresh: true }] });
    await new Promise((r) => setTimeout(r, 10));
    expect(x.t.events.filter((e) => e.event === 'linkChanged').at(-1)?.data).toMatchObject({ provider: 'google', status: 'pending' });
  });

  it('/v1/link without a refusal, nothing on chain after every read: can’t tell (it may still land), never “it failed”', async () => {
    const x = await upToLink((b) => b.backend.overrides.set('/v1/link', () => server500()));
    expect(await lastWord(x.b, x.t, x.run)).toEqual({ t: 'stop', code: 'link_unknown' });
    // Each provider read the root's account, LINK_LANDED_READS times.
    expect(x.b.backend.rpcCalls.filter((c) => (c.params as { method_name?: string }).method_name === 'get_account').length).toBeGreaterThanOrEqual(2 * LINK_LANDED_READS);
  });

  it('/v1/link without a refusal, a provider that doesn’t answer: can’t tell (`link_unknown`)', async () => {
    const x = await upToLink((b) =>
      b.backend.overrides.set('/v1/link', () => {
        b.backend.rpcDown.add(RPC_FALLBACK);
        return server500();
      }),
    );
    expect(await lastWord(x.b, x.t, x.run)).toEqual({ t: 'stop', code: 'link_unknown' });
  });

  it('a timed-out /v1/link (no answer at all), nothing on chain yet: `link_unknown`', async () => {
    const x = await upToLink((b) =>
      b.backend.overrides.set('/v1/link', () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect(await lastWord(x.b, x.t, x.run)).toEqual({ t: 'stop', code: 'link_unknown' });
  });

  it('`409 link_in_flight` is no refusal: the chain says (added here)', async () => {
    const effectiveAtMs = START + 86_400_000;
    const x = await upToLink((b, d) =>
      b.backend.overrides.set('/v1/link', () => {
        b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'google', sub: 'g-backup' }, { active: false, effectiveAtMs });
        return new Response(JSON.stringify({ error: 'x', code: 'link_in_flight', requestId: 'rq' }), { status: 409, headers: { 'content-type': 'application/json' } });
      }),
    );
    expect(await lastWord(x.b, x.t, x.run)).toEqual({ t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs, fresh: true }] });
  });

  it('`409 link_in_flight` with nothing on chain: `link_unknown`, not a refusal', async () => {
    const x = await upToLink((b) => b.backend.overrides.set('/v1/link', () => new Response(JSON.stringify({ error: 'x', code: 'link_in_flight', requestId: 'rq' }), { status: 409, headers: { 'content-type': 'application/json' } })));
    expect(await lastWord(x.b, x.t, x.run)).toEqual({ t: 'stop', code: 'link_unknown' });
  });

  it('with no second provider the chain decides nothing: `unknown`, no read', async () => {
    const view = vi.fn(async () => ({}));
    const got = await linkLanded({ near: { independent: () => null, view } as never, timers: { setTimeout: () => 0, clearTimeout: () => undefined } as never }, SCOPE, 'ab'.repeat(32), 'cd'.repeat(32));
    expect(got).toEqual({ kind: 'unknown' });
    expect(view).not.toHaveBeenCalled();
  });

  it('a refusal (4xx) is the last word at once, with no chain read', async () => {
    const x = await upToLink((b) => b.backend.overrides.set('/v1/link', () => new Response(JSON.stringify({ error: 'x', code: 'link_pending', requestId: 'rq' }), { status: 409, headers: { 'content-type': 'application/json' } })));
    const reads = x.b.backend.rpcCalls.length;
    expect(await notice(x.t, x.run, 8)).toEqual({ t: 'stop', code: 'link_pending' });
    expect(x.b.backend.rpcCalls.slice(reads).filter((c) => (c.params as { method_name?: string }).method_name === 'get_account')).toEqual([]);
  });

  it('never to a passkey whose removal waits (the sign-in went on with keep)', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const effectiveAtMs = b.timers.now + 86_400_000;
    b.backend.retirements.set(identityKeyHex(SCOPE, 'passkey', subOf(d)), { requested_by: 'ab'.repeat(32), requested_at_ms: effectiveAtMs - 7 * 86_400_000, effective_at_ms: effectiveAtMs, in_force: false, in_force_at_ms: null, recorded: false });
    const t = await tab(b);
    const { run, pending } = await start(t);
    await relay(t, run, await signIn(d, run));
    expect((await notice(t, run, 2)).t).toBe('passkey_check');
    await reply(t, run, 2, { choice: 'keep' });
    expect(await notice(t, run, 4)).toEqual({ t: 'leave', banners: [] });
    expect((await pending).error).toBeUndefined();
    await persisted(t);
    expect(await notice(t, run, 6)).toEqual({ t: 'done', banners: [] });
  });

  it('the wait over (AFTERWORD_MS * 2) with the window still reading: it is told (`login_timeout`), nothing sent', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run } = await signedIn(t, d);
    b.timers.advance(AFTERWORD_MS * 2);
    expect(await notice(t, run, 6)).toEqual({ t: 'stop', code: 'login_timeout' });
    expect(b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);
  });

  it('the wait over while the passkey’s answer is awaited: told too', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run, done } = await signedIn(t, d);
    await reply(t, run, 4, { idToken: await googleToken(t, run, done.backup!.google.nonce), as: 'proof' });
    expect((await notice(t, run, 6)).t).toBe('prove');
    b.timers.advance(AFTERWORD_MS * 2);
    expect(await notice(t, run, 8)).toEqual({ t: 'stop', code: 'login_timeout' });
    expect(b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);
  });

  it('a signing call of the page that began to wait before /v1/link: nothing sent', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const t = await tab(b);
    const { run, done } = await signedIn(t, d);
    await reply(t, run, 4, { idToken: await googleToken(t, run, done.backup!.google.nonce), as: 'proof' });
    const prove = (await notice(t, run, 6)) as Extract<FollowNotice, { t: 'prove' }>;
    // The vault's own flag (a sign-in's wallet waited for by an approval window): set as signinWaitFor sets it.
    (t.vault as unknown as { signingWaitedOnSignin: boolean }).signingWaitedOnSignin = true;
    await reply(t, run, 6, { passkey: await linkAnswer(d, prove.prove as PasskeyProve) });
    expect(await notice(t, run, 8)).toEqual({ t: 'stop', code: 'rate_limited' });
    expect(b.backend.calls.filter((c) => c.path === '/v1/link')).toEqual([]);
  });
});

describe('the backup at sign-up (email only, D1038)', () => {
  const SIGNUP_ENV = (): HanaEnv => ({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } }) as HanaEnv;
  const E_SUB = `e1.${'S'.repeat(43)}`;
  function v7Browser(mark: (b: Browser) => void = (b) => b.backend.retireDelayMs.set('*', 7 * 86_400_000)): Browser {
    const b = passkeyBrowser({ email: true });
    mark(b);
    return b;
  }
  /** A sign-up's window: the auth-params it got. */
  async function opened(b: Browser) {
    const t = await tab(b, SIGNUP_ENV());
    const { run, pending } = await start(t);
    return { t, run, pending };
  }
  const nonceOf = (run: LoginRun, d: Device) => {
    const p = run.params;
    return signupBackupNonceFor({ signer: p.signer as string, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array }, subOf(d));
  };
  const backupToken = (t: Tab, run: LoginRun, nonce: string, sub = E_SUB) => issuer.token(emailClaims(run.params, { nonce, sub }, t.browser.timers.now));
  const signUp = (t: Tab, run: LoginRun, a: RelayPasskeyAnswer, backup?: string) => t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { passkey: a, ...(backup ? { backup } : {}) });

  it('offered only when both providers list the v7 mark, the app has email and a passkey', async () => {
    const yes = await opened(v7Browser());
    expect(yes.run.params.signupBackup).toBe(true);
    const cases: ((b: Browser) => void)[] = [
      () => undefined,
      (b) => b.backend.retireDelayMs.set(ENV.rpc, 7 * 86_400_000),
      (b) => b.backend.retireDelayMs.set('*', 0),
      (b) => b.backend.retireDelayMs.set('*', '7d'),
      (b) => {
        b.backend.retireDelayMs.set('*', 7 * 86_400_000);
        b.backend.rpcDown.add(RPC_FALLBACK);
      },
    ];
    for (const mark of cases) expect((await opened(v7Browser(mark))).run.params.signupBackup).toBeUndefined();
    // No email in the app: never.
    const b = passkeyBrowser();
    b.backend.retireDelayMs.set('*', 7 * 86_400_000);
    const t = await tab(b);
    const { run } = await start(t);
    expect(run.params.signupBackup).toBeUndefined();
  });

  it('taken: the sign-up carries it as linkJwt under the session key’s signature; active at once', async () => {
    const b = v7Browser();
    const d = esDevice();
    const { t, run, pending } = await opened(b);
    await signUp(t, run, await signIn(d, run, { form: 'registering' }), await backupToken(t, run, nonceOf(run, d)));
    expect((await notice(t, run, 2)).t).toBe('leave');
    expect((await pending).error).toBeUndefined();
    expect(b.backend.signupLinks.map((l) => l.outcome)).toEqual(['linked']);
    const body = b.backend.signupLinks[0]!.body;
    expect(typeof body.linkJwt).toBe('string');
    expect(body.linkImmediate).toBeUndefined();
    expect(accountOf(b, d)?.members.map((m) => [m.provider, m.sub, m.active])).toEqual([['email', E_SUB, true]]);
  });

  it('D1088: a sign-up carrying its backup counts as a link for instant sign-in: nothing let through, no record write (the same sign-up without one writes)', async () => {
    const FP = '/v1/wallets/fingerprints';
    for (const withBackup of [true, false]) {
      const b = v7Browser();
      b.backend.app = { ...b.backend.app, instantSignin: true, earlyAddresses: true };
      for (const endpoint of [ENV.rpc, RPC_FALLBACK]) b.backend.viewLies.set(endpoint, (method) => (method === 'get_wallet_fingerprints' ? { generation: 1, entries: [] } : undefined));
      b.backend.overrides.set('/v1/wallets/lookup', async () => new Response(JSON.stringify({ known: false, requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } }));
      const writes: unknown[] = [];
      b.backend.overrides.set(FP, async (call) => {
        writes.push(call.body);
        return new Response(JSON.stringify({ fingerprints: [], requestId: 'rq' }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
      const d = esDevice();
      const path = `${SCOPE}#passkey#${subOf(d)}#0`;
      const appKey = newAppKey();
      const key = deriveWalletAddresses(extractPrk(decryptCkd(mpcAnswer(appKey.publicKey.AppPublicKeyPV.pk1, path), appKey.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey)));
      b.backend.walletRecord = () => ({ recorded: true, fingerprints: (['stellar', 'evm', 'near'] as const).map((chain) => ({ chain, address: key[chain], state: 'pending', salt: '11'.repeat(32) })) });
      const works: Promise<unknown>[] = [];
      const results: unknown[] = [];
      const t = await readyTab(b, { googleJwk: g.jwk, env: SIGNUP_ENV(), sdk: SDK, options: { earlyTrack: (w) => void works.push(w), earlyObserver: { onResult: (r) => results.push(r), onOutcome: () => undefined } } });
      tabs.push(t);
      const { run, pending } = await start(t);
      await signUp(t, run, await signIn(d, run, { form: 'registering' }), withBackup ? await backupToken(t, run, nonceOf(run, d)) : undefined);
      expect((await pending).error).toBeUndefined();
      await persisted(t);
      await t.waitUntil(() => b.backend.count('/v1/wallets/record') === 1, 'the record');
      for (let i = 0; i < 5; i++) await Promise.allSettled(works);
      await new Promise((r) => setTimeout(r, 20));
      expect(b.backend.calls.filter((c) => c.path === '/v1/wallets/lookup').length, `lookup, backup ${withBackup}`).toBe(1);
      // Nothing let through either way (a sign-up is `new`: never an address); only the sign-up without a link writes.
      expect(results.every((r) => (r as { kind: string }).kind !== 'found')).toBe(true);
      if (withBackup) {
        expect(b.backend.signupLinks.map((l) => l.outcome)).toEqual(['linked']);
        expect(writes).toEqual([]);
      } else {
        expect(b.backend.signupLinks).toEqual([]);
        await t.waitUntil(() => writes.length === 1, 'the write');
        expect(writes).toHaveLength(1);
      }
    }
  });

  it('refused before anything is sent: another nonce, an address with a wallet or in an account; Continue signs up without it', async () => {
    for (const [prepare, code, nonce] of [
      [() => undefined, 'token_invalid', 'x'.repeat(43)],
      [(b: Browser) => b.backend.opened.add(identityKeyHex(SCOPE, 'email', E_SUB)), 'has_wallet', null],
      [(b: Browser) => b.backend.link({ provider: 'google', sub: 'g-9' }, { provider: 'email', sub: E_SUB }), 'already_linked', null],
    ] as const) {
      const b = v7Browser();
      (prepare as (b: Browser) => void)(b);
      const d = esDevice();
      const { t, run, pending } = await opened(b);
      await signUp(t, run, await signIn(d, run, { form: 'registering' }), await backupToken(t, run, nonce ?? nonceOf(run, d)));
      expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'backup_refused', code });
      expect(b.backend.calls.filter((c) => c.path === '/v1/login')).toEqual([]);
      // The window's Continue: the same sign-up, no backup.
      await reply(t, run, 2, { passkey: await signIn(d, run, { form: 'registering' }) });
      expect((await notice(t, run, 4)).t).toBe('leave');
      expect((await pending).error).toBeUndefined();
      expect(b.backend.signupLinks).toEqual([]);
      expect(b.backend.passkeyLogins.map((l) => l.outcome)).toEqual(['opened']);
    }
  });

  it('one wallet per person: the check may ask "Used Google here before?" of the backup; "No" sends it once more, "Yes" and "has a wallet" end the sign-up; the window stays until then', async () => {
    const JSON_HEADERS = { 'content-type': 'application/json' };
    for (const c of ['no', 'yes', 'has_wallet', 'in_use', 'pending', 'off'] as const) {
      const b = v7Browser();
      if (c !== 'off') b.backend.app = { ...b.backend.app, oneWallet: true };
      const bodies: Record<string, unknown>[] = [];
      b.backend.overrides.set('/v1/login', async (call) => {
        bodies.push(call.body as Record<string, unknown>);
        const code = c === 'has_wallet' ? 'other_sign_in_has_wallet' : c === 'in_use' ? 'other_sign_in_in_use' : c === 'pending' ? 'link_pending' : 'google_wallet_unknown';
        if (c !== 'off' && bodies.length === 1) return new Response(JSON.stringify({ error: code, code, method: 'google', requestId: 'rq' }), { status: 409, headers: JSON_HEADERS });
        return null as never;
      });
      const d = esDevice();
      const { t, run, pending } = await opened(b);
      await signUp(t, run, await signIn(d, run, { form: 'registering' }), await backupToken(t, run, nonceOf(run, d)));
      const first = await notice(t, run, 2);
      if (c === 'off') expect(first.t).toBe('leave');
      else if (c === 'has_wallet') expect(first).toEqual({ t: 'stop', code: 'email_has_wallet' });
      else if (c === 'in_use') expect(first).toEqual({ t: 'stop', code: 'link_try_later' });
      else if (c === 'pending') expect(first).toEqual({ t: 'stop', code: 'link_pending' });
      else {
        expect(first).toEqual({ t: 'google_before', backup: true });
        await reply(t, run, 2, { choice: c });
        expect(await notice(t, run, 4)).toEqual(c === 'no' ? expect.objectContaining({ t: 'done' }) : { t: 'stop', code: 'email_has_wallet' });
      }
      const { error } = await pending;
      expect(error === undefined, c).toBe(c === 'no' || c === 'off');
      // The window has the reason (above); the partner's page hears a plain cancel.
      if (error) expect(error).toEqual({ code: 'login_cancelled', message: 'The sign-in was cancelled' });
      expect(bodies.map((x) => x.noGoogleHere), c).toEqual(c === 'no' ? [undefined, true] : [undefined]);
      expect(bodies.every((x) => typeof x.linkJwt === 'string' && x.ahead === undefined)).toBe(true);
    }
  });

  it('never where it wasn’t offered (no mark), nor beside an ordinary answer', async () => {
    const b = v7Browser(() => undefined);
    const d = esDevice();
    const { t, run } = await opened(b);
    expect(run.params.signupBackup).toBeUndefined();
    await signUp(t, run, await signIn(d, run, { form: 'registering' }), await backupToken(t, run, nonceOf(run, d)));
    expect(await notice(t, run, 2)).toEqual({ t: 'passkey_check', result: 'backup_refused', code: 'token_invalid' });
    expect(b.backend.calls.filter((c) => c.path === '/v1/login')).toEqual([]);
  });
});

type FollowProve = import('@hana-id/core').FollowProve;
