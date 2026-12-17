// Passkey linking piece 4 (D1065, the design's gap 1): `hana.linkAccount()` on a passkey wallet, the vault's part.
// The link task's window is told it is a backup (`task.backup`); the new sign-in is checked as for any wallet; then
// the wallet's own passkey proves `link_account` (6-4's step, shared: `prove`, provider `passkey`), checked by the
// vault's own passkey check on both NEAR providers as this wallet's ordinary proof over exactly that nonce, and
// `POST /v1/link` carries it. Every precondition is judged before the window is given anything.
import { p256 } from '@noble/curves/nist';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type FollowNotice,
  type PasskeyProve,
  type RelayPasskeyAnswer,
  base64UrlDecode,
  base64UrlEncode,
  decryptRelayValue,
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
import { PASSKEY_ALG_ES256, ordinaryChallenge, passkeyAud, passkeyChallengeText, passkeyCred, passkeyKeyId, passkeySessionNonce, passkeySignedMessage, registeringChallenge } from '@hana-id/core/passkey';
import type { HanaEnv } from '../../src/hana-env.ts';
import { LINK_LANDED_GAP_MS, LINK_LANDED_READS, LOGIN_PENDING_MS } from '../../src/vault/login.ts';
import { Browser, EMAIL_ENV, ENV, START_MS as START, type EmailIssuer, type Google, type LoginRun, RPC_FALLBACK, SCOPE, type Tab, emailClaims, emailIssuer, enableEmail, google, persisted, popupHello, readyTab, tokenClaims } from './harness.ts';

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
const PK_EMAIL_ENV = { ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } } as HanaEnv;
const SDK = '0.8.0';
const NEW_GOOGLE = 'g-new-backup';
const EMAIL_SUB = 'e1.backupbackupbackupbackupbackupbackupbackupb';

function passkeyBrowser(o: { email?: boolean; methods?: string[] } = {}): Browser {
  const b = new Browser();
  if (o.email) enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, loginMethods: o.methods ?? (o.email ? ['google', 'email', 'passkey'] : ['google', 'passkey']) };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  return b;
}

async function tab(browser: Browser, env: HanaEnv = PK_ENV, sdk = SDK): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env, sdk });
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
const rootKey = (d: Device): string => identityKeyHex(SCOPE, 'passkey', subOf(d));

/** The passkey's record on chain and its wallet already made. */
function record(b: Browser, d: Device): void {
  b.backend.passkeyRecords.set(`${toHex(passkeyCred(d.credentialId))}|${subOf(d)}`, { alg: PASSKEY_ALG_ES256, key: toHex(d.key) });
  b.backend.opened.add(rootKey(d));
}

async function sign(d: Device, claims: { aud: string; expiresAtMs: number; nonce: Uint8Array }, o: { form?: 'ordinary' | 'registering' } = {}): Promise<RelayPasskeyAnswer> {
  const form = o.form ?? 'ordinary';
  const challenge = form === 'ordinary' ? ordinaryChallenge(claims) : registeringChallenge(claims, { cred: passkeyCred(d.credentialId), alg: PASSKEY_ALG_ES256, key: d.key });
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = 0x05;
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

/** The window's answer to the passkey's `prove`: the challenge rebuilt from the commitment (as passkey-device.ts does). */
function linkAnswer(d: Device, p: PasskeyProve, o: { signer?: string; newIk?: string; form?: 'ordinary' | 'registering' } = {}): Promise<RelayPasskeyAnswer> {
  const c = p.commitment;
  const nonce = base64UrlDecode(linkAccountNonce(o.signer ?? ENV.signer, SCOPE, fromHex(c.rootIk), fromHex(o.newIk ?? c.newIk), c.epoch, Uint8Array.from(c.salt)));
  return sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.expiresAtMs, nonce }, o.form ? { form: o.form } : {});
}

function reply(t: Tab, run: LoginRun, n: number, payload: Parameters<Browser['backend']['writeRelay']>[2]): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  return t.browser.backend.writeRelay(id, run.params.relayKey as Uint8Array, payload);
}
async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}

/** A passkey sign-in of `d`, its window's last word answered with "Not now" or Done (nothing offered stays waiting). */
async function signedIn(t: Tab, d: Device): Promise<void> {
  const pending = t.request('hana_login');
  pending.catch(() => undefined);
  const run = await popupHello(t);
  const p = run.params;
  const nonce = passkeySessionNonce({ signer: p.signer as string, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array });
  await t.browser.backend.writeRelay(p.relayId as string, p.relayKey as Uint8Array, { passkey: await sign(d, { aud: passkeyAud(SCOPE), expiresAtMs: p.passkeyExpiresAtMs as number, nonce }) });
  await notice(t, run, 2);
  expect((await pending).error).toBeUndefined();
  await persisted(t);
  await notice(t, run, 4);
  await reply(t, run, 4, { choice: 'keep' });
  await new Promise((r) => setTimeout(r, 10));
}

type Task = { kind: string; provider: string; backup?: true; prove: { method: string; nonce?: string; commitment?: { salt: number[]; rootIk: string; epoch: number } } };

/** hana.linkAccount({method}) up to the window's params. */
async function linkStart(t: Tab, method: 'google' | 'email' = 'google') {
  const pending = t.request('hana_linkAccount', { method });
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { pending, run, task: run.params.task as Task };
}

/** The new sign-in's token into the login's first slot: Google's over the task's nonce, or email's over its commitment. */
async function newSignIn(t: Tab, d: Device, run: LoginRun, task: Task, o: { sub?: string; nonce?: string } = {}): Promise<void> {
  const relay = (idToken: string) => t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken });
  if (task.provider === 'google') return relay(await g.token(tokenClaims(run.params, { nonce: o.nonce ?? task.prove.nonce, sub: o.sub ?? NEW_GOOGLE }, t.browser.timers.now)));
  const salt = Uint8Array.from(task.prove.commitment!.salt);
  const nonce = o.nonce ?? linkNewNonce(ENV.signer, SCOPE, identityKey(SCOPE, 'passkey', subOf(d)), 'email', task.prove.commitment!.epoch, salt);
  return relay(await issuer.token(emailClaims(run.params, { nonce, sub: o.sub ?? EMAIL_SUB }, t.browser.timers.now)));
}

/** Up to the passkey's `prove` (slot 2). */
async function upToProve(o: { email?: boolean; prepare?: (b: Browser, d: Device) => void; method?: 'google' | 'email'; after?: (b: Browser) => void } = {}) {
  const b = passkeyBrowser({ email: !!o.email });
  const d = esDevice();
  record(b, d);
  o.prepare?.(b, d);
  const t = await tab(b, o.email ? PK_EMAIL_ENV : PK_ENV);
  await signedIn(t, d);
  o.after?.(b);
  const { pending, run, task } = await linkStart(t, o.method ?? 'google');
  await newSignIn(t, d, run, task);
  const prove = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'prove' }>;
  return { b, d, t, run, task, pending, prove, p: prove.prove as PasskeyProve };
}

const links = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/link');
const accountOf = (b: Browser, d: Device) => b.backend.accounts.get(rootKey(d));

describe('hana.linkAccount() on a passkey wallet: the wallet’s passkey proves it', () => {
  it('Google: the window is told it is a backup; the new sign-in over link_new; the passkey over link_account; POST /v1/link; pending', async () => {
    const x = await upToProve();
    // The window opens on “Add a backup”: the task says so, and its proof is the new sign-in’s, over the passkey root.
    expect(x.task.backup).toBe(true);
    expect(x.task).toMatchObject({ kind: 'link', provider: 'google', prove: { method: 'google', loginHint: null } });
    const salt = Uint8Array.from(x.p.commitment.salt);
    expect(x.task.prove.nonce).toBe(linkNewNonce(ENV.signer, SCOPE, identityKey(SCOPE, 'passkey', subOf(x.d)), 'google', 0, salt));
    // The passkey's `prove`: exactly this new identity, this wallet's root, the passkey that opened this session.
    expect(x.prove).toMatchObject({ t: 'prove', why: 'link_account', provider: 'passkey' });
    expect(x.p).toEqual({
      method: 'passkey',
      purpose: 'link_account',
      commitment: { rootIk: rootKey(x.d), newIk: identityKeyHex(SCOPE, 'google', NEW_GOOGLE), epoch: 0, salt: Array.from(salt) },
      expiresAtMs: Math.floor(x.b.timers.now) + 600_000,
      credentialId: base64UrlEncode(x.d.credentialId),
    });
    expect(links(x.b)).toEqual([]);
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    const r = await x.pending;
    expect(r.error).toBeUndefined();
    expect(r.result).toEqual({ provider: 'google', status: 'pending', effectiveAtMs: expect.any(Number) });
    // The account's side the API took: the passkey's ordinary proof (the harness checked it under that nonce).
    expect(x.b.backend.passkeyLinks.map((l) => l.outcome)).toEqual(['linked']);
    expect((x.b.backend.passkeyLinks[0]!.body.accountJwt as string).startsWith('passkey:')).toBe(true);
    expect(accountOf(x.b, x.d)?.members.map((m) => [m.provider, m.sub, m.active])).toEqual([['google', NEW_GOOGLE, false]]);
    // The window's last word: the pending banner (6-4's “Backup added.”).
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs: (r.result as { effectiveAtMs: number }).effectiveAtMs, fresh: true }] });
    // The partner hears it once, and hana.account() lists it waiting.
    await new Promise((r2) => setTimeout(r2, 30));
    expect(x.t.events.filter((e) => e.event === 'linkChanged').map((e) => e.data)).toEqual([{ provider: 'google', status: 'pending', effectiveAtMs: expect.any(Number) }]);
    const account = (await x.t.request('hana_account')).result as { methods: { provider: string; status: string; root: boolean }[] };
    expect(account.methods.map((m) => [m.provider, m.status, m.root])).toEqual([
      ['passkey', 'active', true],
      ['google', 'pending', false],
    ]);
    expect(JSON.stringify(x.t.portMessages)).not.toContain(subOf(x.d));
  });

  it('the passkey’s check: a provider’s failed read (a 429) is made once more after a pause, and the backup is added', async () => {
    const x = await upToProve();
    const seen = new Set<string>();
    x.b.backend.rpcStatus = (body, at) => {
      const m = body.params.method_name as string | undefined;
      if (at !== ENV.rpc || (m !== 'get_passkey_config' && m !== 'get_passkey')) return undefined;
      const key = `${m}|${String(body.params.args_base64)}`;
      if (seen.has(key)) return undefined;
      seen.add(key);
      return 429;
    };
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    const r = await x.pending;
    expect(r.error).toBeUndefined();
    expect(x.b.backend.passkeyLinks.map((l) => l.outcome)).toEqual(['linked']);
    expect(x.b.backend.rpcCalls.filter((c) => c.status === 429).length).toBeGreaterThan(0);
  });

  it('the link gate: a provider’s 429 on the account read is asked again after a pause, and the link goes on', async () => {
    const x = await upToProve({
      after: (b) => {
        let failed = false;
        b.backend.rpcStatus = (body, at) => {
          if (failed || at !== RPC_FALLBACK || body.params.method_name !== 'get_account') return undefined;
          failed = true;
          return 429;
        };
      },
    });
    expect(x.prove).toMatchObject({ t: 'prove', why: 'link_account' });
    expect(x.b.backend.rpcCalls.filter((c) => c.status === 429 && c.params.method_name === 'get_account').length).toBe(1);
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await x.pending).error).toBeUndefined();
  });

  it('email: the new address over its commitment, then the passkey', async () => {
    const x = await upToProve({ email: true, method: 'email' });
    expect(x.task).toMatchObject({ provider: 'email', backup: true, prove: { method: 'email', purpose: 'link_new', commitment: { scopeId: SCOPE, rootIk: rootKey(x.d), epoch: 0 } } });
    expect(x.p.commitment.newIk).toBe(identityKeyHex(SCOPE, 'email', EMAIL_SUB));
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await x.pending).result).toMatchObject({ provider: 'email', status: 'pending' });
  });

  it('a second backup: a wallet with one already (active) takes another kind', async () => {
    const x = await upToProve({ email: true, prepare: (b, d) => b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'email', sub: EMAIL_SUB }, { active: true, auto: false }) });
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await x.pending).result).toMatchObject({ provider: 'google', status: 'pending' });
    expect(accountOf(x.b, x.d)?.members.map((m) => [m.provider, m.active])).toEqual([
      ['email', true],
      ['google', false],
    ]);
  });

  it('a session the vault doesn’t know the passkey of (a reload: unlocked from its record): asked without a list, only this wallet’s passkey proves it', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const first = await tab(b);
    await signedIn(first, d);
    first.close();
    const t = await tab(b);
    expect(((await t.request('hana_status')).result as { status: string }).status).toBe('logged_in');
    const { run, task, pending } = await linkStart(t);
    await newSignIn(t, d, run, task);
    const prove = (await notice(t, run, 2)) as Extract<FollowNotice, { t: 'prove' }>;
    const p = prove.prove as PasskeyProve;
    expect(p.credentialId).toBeUndefined();
    expect(Object.keys(p).sort()).toEqual(['commitment', 'expiresAtMs', 'method', 'purpose']);
    await reply(t, run, 2, { passkey: await linkAnswer(d, p) });
    expect((await pending).result).toMatchObject({ provider: 'google', status: 'pending' });
  });
});

describe('every precondition is refused before the window is given anything', () => {
  /** A passkey session, then hana.linkAccount() refused at once: no auth-params, no /v1/link. */
  async function refusedAtOnce(prepare: (b: Browser, d: Device) => void, o: { email?: boolean; method?: 'google' | 'email'; after?: (b: Browser, d: Device, t: Tab) => unknown } = {}) {
    const b = passkeyBrowser({ email: !!o.email });
    const d = esDevice();
    record(b, d);
    prepare(b, d);
    const t = await tab(b, o.email ? PK_EMAIL_ENV : PK_ENV);
    await signedIn(t, d);
    // What `after` sets up is in place when it returns (it waits for the exact state it makes): no real-time wait here.
    await o.after?.(b, d, t);
    const posted = b.backend.relayWrites.length;
    const r = await t.request('hana_linkAccount', { method: o.method ?? 'google' });
    expect(links(b)).toEqual([]);
    // Nothing written for a window: the task never had params to give.
    expect(b.backend.relayWrites.length).toBe(posted);
    return r.error;
  }

  it('the passkey’s removal waiting, or in force', async () => {
    for (const inForce of [false, true]) {
      // A removal needs a backup that stays (the passkey's own request too): one active email backup.
      const err = await refusedAtOnce((b, d) => b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'email', sub: EMAIL_SUB }, { active: true, auto: false }), {
        after: (b, d) => b.backend.retirements.set(rootKey(d), { requested_by: rootKey(d), requested_at_ms: START, effective_at_ms: START + 7 * 86_400_000, in_force: inForce, in_force_at_ms: inForce ? START : null, recorded: inForce }),
      });
      expect(err, String(inForce)).toMatchObject({ code: 'link_refused', data: { reason: 'unsupported' } });
    }
  });

  it('no room (three backups), or a kind already there', async () => {
    const full = await refusedAtOnce((b, d) => {
      for (const [provider, sub] of [
        ['google', 'g-a'],
        ['email', 'e1.a'],
        ['google', 'g-b'],
      ] as const)
        b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider, sub }, { active: true, auto: false });
    });
    expect(full).toMatchObject({ code: 'link_refused', data: { reason: 'account_full' } });
    const taken = await refusedAtOnce((b, d) => b.backend.link({ provider: 'passkey', sub: subOf(d) }, { provider: 'google', sub: 'g-a' }, { active: false, auto: false }));
    expect(taken).toMatchObject({ code: 'link_refused', data: { reason: 'provider_taken' } });
  });

  it('the two NEAR providers disagree on the account, or one doesn’t answer: nothing decided', async () => {
    const lying = await refusedAtOnce(() => undefined, {
      after: (b, d) => b.backend.viewLies.set(RPC_FALLBACK, (method) => (method === 'get_account' ? { root: { provider: 'passkey', sub: subOf(d) }, members: [], epoch: 5, unlinked: [] } : undefined)),
    });
    expect(lying).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
    const down = await refusedAtOnce(() => undefined, { after: (b) => b.backend.rpcDown.add(RPC_FALLBACK) });
    expect(down).toMatchObject({ code: 'api_unavailable', data: { reason: 'identity_unchecked' } });
  });

  it('an app that doesn’t list passkey (an add needs it, D1031)', async () => {
    // The app drops passkey after the sign-in; the next page load (a fresh read of the app) still holds the session.
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const first = await tab(b);
    await signedIn(first, d);
    first.close();
    b.backend.app = { ...b.backend.app, loginMethods: ['google'] };
    const t = await tab(b);
    expect(((await t.request('hana_status')).result as { status: string }).status).toBe('logged_in');
    const writes = b.backend.relayWrites.length;
    expect((await t.request('hana_linkAccount', { method: 'google' })).error).toMatchObject({ code: 'link_refused', data: { reason: 'unsupported' } });
    expect(b.backend.relayWrites.length).toBe(writes);
    expect(links(b)).toEqual([]);
  });

  it('a build without the switch holds no passkey wallet’s session, so it never gets here', async () => {
    const b = passkeyBrowser();
    const d = esDevice();
    record(b, d);
    const first = await tab(b);
    await signedIn(first, d);
    first.close();
    const t = await tab(b, { ...PK_ENV, passkey: undefined } as HanaEnv);
    expect((await t.request('hana_linkAccount', { method: 'google' })).error?.code).toBe(4100);
  });

  it('a signing call of the page waiting: nothing is asked', async () => {
    const err = await refusedAtOnce(() => undefined, {
      after: async (_b, _d, t) => {
        void t.request('stellar_signMessage', { message: 'waiting' }, { popupOpened: true }).catch(() => undefined);
        // The call is waiting once the vault holds it for approval: the link is asked only then (a fixed real-time
        // wait let the link go first on a loaded machine; it then waited for a window and ran past the test's 5 s).
        const waiting = () => (t.vault as unknown as { approvals: { pending: number } | null }).approvals?.pending ?? 0;
        await t.waitUntil(() => waiting() === 1, 'the signing call waiting');
      },
    });
    expect(err?.code).toBe('busy');
  });
});

/**
 * The page's answer to a refusal the backup window shows: only once the window has gone (the SDK closes it on a
 * rejection), so the person reads why first. Not before; at once when the window closes.
 */
async function gone<T>(run: LoginRun, pending: Promise<T>): Promise<T> {
  let settled = false;
  void pending.then(() => (settled = true));
  await new Promise((r) => setTimeout(r, 60));
  expect(settled, 'answered while the window still shows its last word').toBe(false);
  run.popup.close();
  return pending;
}

describe('the passkey’s proof: this wallet’s, ordinary, over exactly this link’s nonce', () => {
  it('another passkey (its own wallet here): “Wrong passkey.”, link_refused wrong_account, nothing sent', async () => {
    const x = await upToProve();
    const other = esDevice();
    record(x.b, other);
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(other, x.p) });
    expect((await gone(x.run, x.pending)).error).toMatchObject({ code: 'link_refused', data: { reason: 'wrong_account' } });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'passkey_mismatch' });
    expect(links(x.b)).toEqual([]);
  });

  // One proof per test: three sign-ins and links in one test ran past vitest's 5 s on a loaded machine.
  for (const [name, o] of [
    ['another identity’s nonce', { newIk: identityKeyHex(SCOPE, 'google', 'g-someone-else') }],
    ['another signer’s', { signer: 'other.testnet' }],
    ['a registering one', { form: 'registering' as const }],
  ] as const) {
    it(`a proof over ${name}: refused, nothing sent`, async () => {
      const x = await upToProve();
      await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p, o) });
      const err = (await gone(x.run, x.pending)).error;
      expect(['api_unavailable', 'token_invalid'], JSON.stringify(o)).toContain(err?.code);
      expect(((await notice(x.t, x.run, 4)) as { code: string }).code).toBe('token_invalid');
      expect(links(x.b)).toEqual([]);
    });
  }

  it('a token where the passkey’s answer belongs, or the window’s own stop', async () => {
    const a = await upToProve();
    await reply(a.t, a.run, 2, { idToken: 'a.b.c', as: 'proof' });
    expect((await gone(a.run, a.pending)).error?.code).toBe('token_invalid');
    expect(links(a.b)).toEqual([]);
    // The window's browser can't use passkeys: unsupported, and the window says so.
    const b = await upToProve();
    await reply(b.t, b.run, 2, { error: 'passkey_unavailable' });
    expect((await gone(b.run, b.pending)).error).toMatchObject({ code: 'link_refused', data: { reason: 'unsupported' } });
    expect(await notice(b.t, b.run, 4)).toEqual({ t: 'stop', code: 'passkey_unavailable' });
    // Anything else it says: cancelled.
    const c = await upToProve();
    await reply(c.t, c.run, 2, { error: 'passkey_cancelled' });
    expect((await gone(c.run, c.pending)).error?.code).toBe('login_cancelled');
    expect(links(c.b)).toEqual([]);
  });

  it('a removal asked while the window was open: refused at the passkey’s check, nothing sent', async () => {
    const x = await upToProve();
    x.b.backend.retirements.set(rootKey(x.d), { requested_by: rootKey(x.d), requested_at_ms: START, effective_at_ms: START + 7 * 86_400_000, in_force: false, in_force_at_ms: null, recorded: false });
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await gone(x.run, x.pending)).error).toMatchObject({ code: 'link_refused', data: { reason: 'unsupported' } });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'removal_waiting' });
    expect(links(x.b)).toEqual([]);
  });

  it('a signing call that began to wait meanwhile: nothing is sent', async () => {
    const x = await upToProve();
    void x.t.request('stellar_signMessage', { message: 'waiting' }, { popupOpened: true }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 20));
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await gone(x.run, x.pending)).error?.code).toBe('busy');
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'rate_limited' });
    expect(links(x.b)).toEqual([]);
  });

  it('a new sign-in that already has a wallet, or is in one: W19’s codes for the window, before the passkey is asked', async () => {
    for (const [prepare, code] of [
      [(b: Browser) => b.backend.opened.add(identityKeyHex(SCOPE, 'google', NEW_GOOGLE)), 'has_wallet'],
      [(b: Browser) => b.backend.link({ provider: 'email', sub: 'e1.other' }, { provider: 'google', sub: NEW_GOOGLE }), 'already_linked'],
    ] as const) {
      const b = passkeyBrowser();
      const d = esDevice();
      record(b, d);
      prepare(b);
      const t = await tab(b);
      await signedIn(t, d);
      const { pending, run, task } = await linkStart(t);
      await newSignIn(t, d, run, task);
      expect((await gone(run, pending)).error).toMatchObject({ code: 'link_refused', data: { reason: code } });
      expect(await notice(t, run, 2)).toEqual({ t: 'stop', code });
      expect(links(b)).toEqual([]);
    }
  });
});

describe('the API’s answer, and a lost one judged from the chain both ways', () => {
  const apiErr = (status: number, code: string, extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ error: 'x', code, requestId: 'rq', ...extra }), { status, headers: { 'content-type': 'application/json' } });
  async function lastWord(x: Awaited<ReturnType<typeof upToProve>>): Promise<FollowNotice> {
    const word = notice(x.t, x.run, 4);
    for (let i = 0; i < LINK_LANDED_READS + 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
      x.b.timers.advance(LINK_LANDED_GAP_MS);
    }
    return word;
  }

  it('the API’s 409 removal_waiting (a removal the vault’s read missed): unsupported, the window told', async () => {
    const x = await upToProve();
    x.b.backend.overrides.set('/v1/link', () => apiErr(409, 'removal_waiting'));
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await gone(x.run, x.pending)).error).toMatchObject({ code: 'link_refused', data: { reason: 'unsupported' } });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'removal_waiting' });
  });

  it('the API’s link_refused: its reason for the partner, W19 for has_wallet', async () => {
    const x = await upToProve();
    x.b.backend.overrides.set('/v1/link', () => apiErr(422, 'link_refused', { reason: 'account_full' }));
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect((await gone(x.run, x.pending)).error).toMatchObject({ code: 'link_refused', data: { reason: 'account_full' } });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'link_refused' });
  });

  it('no answer, the link on chain on both providers: success, as the chain shows it', async () => {
    const effectiveAtMs = START + 86_400_000;
    const x = await upToProve();
    x.b.backend.overrides.set('/v1/link', () => {
      x.b.backend.link({ provider: 'passkey', sub: subOf(x.d) }, { provider: 'google', sub: NEW_GOOGLE }, { active: false, effectiveAtMs });
      return apiErr(500, 'internal');
    });
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    const word = await lastWord(x);
    expect((await x.pending).result).toEqual({ provider: 'google', status: 'pending', effectiveAtMs });
    expect(word).toEqual({ t: 'done', banners: [{ provider: 'google', status: 'pending', effectiveAtMs, fresh: true }] });
  });

  it('no answer and nothing on chain: api_unavailable (link_unknown), never “it failed”; the window can’t tell either', async () => {
    const x = await upToProve();
    x.b.backend.overrides.set('/v1/link', () => {
      throw new TypeError('Failed to fetch');
    });
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    expect(await lastWord(x)).toEqual({ t: 'stop', code: 'link_unknown' });
    expect((await gone(x.run, x.pending)).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'link_unknown' } });
  });
});

describe('the end of the call: an abort, and a window showing why it stopped (security review of PR 397)', () => {
  const settledIn = async <T,>(p: Promise<T>, ms: number): Promise<boolean> => {
    let done = false;
    void p.then(() => (done = true));
    await new Promise((r) => setTimeout(r, ms));
    return done;
  };

  it('a sign-out while POST /v1/link runs: the link landed, so the call answers with it, and linkChanged says so', async () => {
    const x = await upToProve();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hit!: () => void;
    const reached = new Promise<void>((r) => (hit = r));
    x.b.backend.overrides.set('/v1/link', async () => {
      hit();
      await gate;
      return undefined;
    });
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(x.d, x.p) });
    await reached;
    expect((await x.t.request('hana_logout')).error).toBeUndefined();
    release();
    const r = await x.pending;
    expect(r.error).toBeUndefined();
    expect(r.result).toMatchObject({ provider: 'google', status: 'pending' });
    expect(x.t.events.filter((e) => e.event === 'linkChanged').map((e) => e.data)).toContainEqual(expect.objectContaining({ provider: 'google', status: 'pending' }));
    expect(links(x.b)).toHaveLength(1);
  });

  it('a sign-out while the window shows why it stopped: the call is answered at once, with the refusal', async () => {
    const x = await upToProve();
    const other = esDevice();
    record(x.b, other);
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(other, x.p) });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'passkey_mismatch' });
    expect(await settledIn(x.pending, 60)).toBe(false);
    expect((await x.t.request('hana_logout')).error).toBeUndefined();
    // The window is still open: the sign-out alone ends the wait.
    expect(x.run.popup.closed).toBe(false);
    expect((await x.pending).error).toMatchObject({ code: 'link_refused', data: { reason: 'wrong_account' } });
  });

  it('a failure the vault was told to end (the time limit) is answered at once, whatever the window shows', async () => {
    const x = await upToProve();
    x.b.timers.advance(LOGIN_PENDING_MS);
    expect((await x.pending).error?.code).toBe('login_timeout');
    expect(x.run.popup.closed).toBe(false);
  });

  it('while the window shows why it stopped, the call is no longer running: another linkAccount() is not busy', async () => {
    const x = await upToProve();
    const other = esDevice();
    record(x.b, other);
    await reply(x.t, x.run, 2, { passkey: await linkAnswer(other, x.p) });
    expect(await notice(x.t, x.run, 4)).toEqual({ t: 'stop', code: 'passkey_mismatch' });
    const again = x.t.request('hana_linkAccount', { method: 'google' });
    again.catch(() => undefined);
    // It starts (a new window's hello is answered), never `busy`.
    const run2 = await popupHello(x.t);
    expect((run2.params.task as Task).backup).toBe(true);
    expect(await settledIn(again, 30)).toBe(false);
    // The first one still waits for its window; closing it answers it.
    x.run.popup.close();
    expect((await x.pending).error).toMatchObject({ code: 'link_refused', data: { reason: 'wrong_account' } });
    // A sign-out ends the second.
    expect((await x.t.request('hana_logout')).error).toBeUndefined();
    expect((await again).error?.code).toBe('login_cancelled');
  });
});

describe('unchanged elsewhere', () => {
  it('a page on an SDK before 0.8.0 holds no passkey wallet’s session (so it never reaches this)', async () => {
    const b = passkeyBrowser();
    const t = await tab(b, PK_ENV, '0.7.0');
    expect((await t.request('hana_linkAccount', { method: 'google' })).error?.code).toBe(4100);
  });
});
