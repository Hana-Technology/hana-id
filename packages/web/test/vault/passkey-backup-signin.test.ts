// passkey-spec.md "Linking and recovery" ("Linking moves nothing: a backup opens the passkey wallet's existing path";
// "A lost passkey": "The backup opens the same wallet"), D1045: a Google or email sign-in that is an active member (a
// backup) of a wallet made with a passkey opens that wallet, on the passkey's own path, the one the passkey's own
// sign-in derives. Nothing about a path changes: the vault names the account's root as both NEAR providers give it.
//
// What is pinned here:
// - the same path and the same three addresses as the passkey's own sign-in, for an email backup and a Google one;
// - both NEAR providers' answers decide it: each must name the same passkey root and show that root as an account
//   root, every answer in; a provider that lies, disagrees or doesn't answer opens nothing;
// - the member's notice comes first, naming "a passkey"; no channel to show it on refuses the sign-in;
// - the removal rules: a waiting backup opens nothing; a removed backup opens its own wallet, never the passkey's; a
//   removal of the passkey, waiting or in force, leaves the backup opening the wallet;
// - the gate: an older SDK, or a build without passkeys, refuses the backup exactly as before (`root_unsupported`);
// - key export from a session a backup opened, and none from one the passkey opened.
import { p256 } from '@noble/curves/nist';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type FollowNotice,
  type RelayPasskeyAnswer,
  type RelayPayload,
  addressesFromCkdSecret,
  autoLinkNonce,
  base64UrlEncode,
  ckdAppId,
  decryptCkd,
  decryptRelayValue,
  encryptRelayPayload,
  followSlot,
  fromHex,
  identityKeyHex,
  isFollowNotice,
  newAppKey,
  sessionHashOf,
  sha256,
  toHex,
  utf8,
} from '@hana-id/core';
import { PASSKEY_ALG_ES256, ordinaryChallenge, passkeyAud, passkeyChallengeText, passkeyCred, passkeyKeyId, passkeySessionNonce, passkeySignedMessage } from '@hana-id/core/passkey';
import type { HanaEnv } from '../../src/hana-env.ts';
import { openRecordStore, parseRecord } from '../../src/vault/record.ts';
import { passkeyWalletsOpen } from '../../src/vault/passkey.ts';
import {
  Browser,
  EMAIL_ENV,
  EMAIL_SUB,
  ENV,
  type EmailIssuer,
  type Google,
  type LoginRun,
  PARTNER,
  RPC_FALLBACK,
  SCOPE,
  SUB,
  type Tab,
  emailClaims,
  emailIssuer,
  enableEmail,
  google,
  makeConfig,
  mpcAnswer,
  persisted,
  popupHello,
  readyTab,
  tokenClaims,
  waitLauncher,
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

const RP_ID = new URL(ENV.authOrigin).hostname;
/** A build with passkeys on, the email issuer and two NEAR providers. */
const PK_EMAIL_ENV: HanaEnv = Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
/** The same build without the email issuer: a Google sign-in of an app without email has no follow-up channel. */
const PK_ENV: HanaEnv = Object.freeze({ ...ENV, rpcFallback: RPC_FALLBACK, passkey: { rpId: RP_ID } });
const SDK = '0.8.0';
const OLD_SDKS = ['0.0.0', '0.5.2', '0.7.0'];
const SINCE = 1_799_000_000_000;

const G = { provider: 'google', sub: SUB };
const E = { provider: 'email', sub: EMAIL_SUB };
const keyOf = (r: { provider: string; sub: string }) => identityKeyHex(SCOPE, r.provider, r.sub);
const ownPathOf = (r: { provider: string; sub: string }) => `${SCOPE}#${r.provider}#${r.sub}#0`;

// ---- a passkey (the wallet's first sign-in) ----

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
const rootOf = (d: Device) => ({ provider: 'passkey', sub: subOf(d) });
/** The passkey's own path: what its own sign-in derives, and what the contract gives a session of its backup. */
const passkeyPath = (d: Device): string => `${SCOPE}#passkey#${subOf(d)}#0`;

/** The wallet's three addresses for `path`, from the test MPC alone (no vault code): what any session on it must hold. */
function addressesOf(path: string) {
  const key = newAppKey();
  return addressesFromCkdSecret(decryptCkd(mpcAnswer(key.publicKey.AppPublicKeyPV.pk1, path), key.a, ckdAppId(ENV.signer, path), ENV.ckdNetworkKey));
}

/** An app with Google, email and a passkey, the scope's passkey client and the auth origin in force. */
function walletBrowser(o: { email?: boolean } = {}): Browser {
  const b = new Browser();
  if (o.email !== false) enableEmail(b.backend, issuer);
  b.backend.app = { ...b.backend.app, loginMethods: o.email !== false ? ['google', 'email', 'passkey'] : ['google', 'passkey'] };
  b.backend.clientScopes.set(`passkey|${passkeyAud(SCOPE)}`, SCOPE);
  b.backend.passkeyConfig = { origins: [[RP_ID, ENV.authOrigin]], pending_origins: [] };
  return b;
}

/** A wallet made with `d` (its record on chain, its path opened), with `backups` as members of its account. */
function wallet(b: Browser, d: Device, backups: { who: { provider: string; sub: string }; active?: boolean; effectiveAtMs?: number }[]): void {
  b.backend.passkeyRecords.set(`${toHex(passkeyCred(d.credentialId))}|${subOf(d)}`, { alg: PASSKEY_ALG_ES256, key: toHex(d.key) });
  b.backend.opened.add(keyOf(rootOf(d)));
  for (const m of backups) b.backend.link(rootOf(d), m.who, { active: m.active ?? true, effectiveAtMs: m.effectiveAtMs ?? SINCE, auto: false });
}

async function tab(browser: Browser, o: Parameters<typeof readyTab>[1] = {}): Promise<Tab> {
  const t = await readyTab(browser, { googleJwk: g.jwk, env: PK_EMAIL_ENV, sdk: SDK, ...o });
  tabs.push(t);
  return t;
}

async function start(t: Tab, params?: Record<string, unknown>): Promise<{ run: LoginRun; pending: ReturnType<Tab['request']> }> {
  const pending = t.request('hana_login', params);
  pending.catch(() => undefined);
  const run = await popupHello(t);
  return { run, pending };
}

async function notice(t: Tab, run: LoginRun, n: number): Promise<FollowNotice> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n);
  return decryptRelayValue(run.params.relayKey as Uint8Array, id, await t.browser.backend.takeRelay(id), isFollowNotice);
}
async function answer(t: Tab, run: LoginRun, n: number, payload: RelayPayload): Promise<void> {
  const { id } = followSlot(run.params.followKey as Uint8Array, n + 1);
  t.browser.backend.writeRelayValue(id, await encryptRelayPayload(run.params.relayKey as Uint8Array, id, payload));
}

/** The passkey's own sign-in (an ordinary proof), whole. */
async function passkeyLogin(t: Tab, d: Device) {
  const { run, pending } = await start(t);
  const p = run.params;
  const nonce = passkeySessionNonce({ signer: p.signer as string, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array });
  const challenge = ordinaryChallenge({ aud: passkeyAud(SCOPE), expiresAtMs: p.passkeyExpiresAtMs as number, nonce });
  const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: ENV.authOrigin, crossOrigin: false }));
  const authData = new Uint8Array(37);
  authData.set(sha256(utf8(RP_ID)));
  authData[32] = 0x05;
  const a: RelayPasskeyAnswer = { form: 'ordinary', id: base64UrlEncode(d.credentialId), authData: base64UrlEncode(authData), clientData: base64UrlEncode(clientData), sig: base64UrlEncode(await d.sign(passkeySignedMessage(authData, clientData))) };
  await t.browser.backend.writeRelay(p.relayId as string, p.relayKey as Uint8Array, { passkey: a });
  const reply = await pending;
  await persisted(t);
  return { run, reply };
}

/** A backup's token in the sign-in's first slot: email's from the issuer, or Google's with its access token. */
async function backupToken(t: Tab, run: LoginRun, who: 'email' | 'google', claims: Record<string, unknown> = {}): Promise<void> {
  const p = run.params;
  if (who === 'email') return t.browser.backend.writeRelay(p.relayId as string, p.relayKey as Uint8Array, { idToken: await issuer.token(emailClaims(p, claims, t.browser.timers.now)) });
  return t.browser.backend.writeRelay(p.relayId as string, p.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(p, claims, t.browser.timers.now)), accessToken: 'ya29.test' } as RelayPayload);
}

/** A backup's sign-in up to the vault's first notice (slot 2), unanswered. */
async function backupStart(t: Tab, who: 'email' | 'google') {
  const { run, pending } = await start(t);
  await backupToken(t, run, who);
  return { run, pending };
}

/** A backup's whole sign-in: the member's notice answered "That was me". */
async function backupLogin(t: Tab, who: 'email' | 'google') {
  const { run, pending } = await backupStart(t, who);
  const n = await notice(t, run, 2);
  await answer(t, run, 2, { choice: 'keep' });
  const reply = await pending;
  await persisted(t);
  return { run, reply, n };
}

const sessionPaths = (b: Browser): string[] => [...b.backend.sessions.values()].map((s) => s.path);
const logins = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/login');
const addressesIn = (reply: { result?: unknown }) => (reply.result as { addresses: Record<string, string> }).addresses;
type ViewCall = { endpoint: string; params: { method_name?: string; args_base64?: string } };
/** Every `get_identity` the vault made, as `[endpoint, provider, sub]`. */
function identityReads(b: Browser): [string, string, string][] {
  return (b.backend.rpcCalls as unknown as ViewCall[])
    .filter((c) => c.params.method_name === 'get_identity')
    .map((c) => {
      const args = JSON.parse(Buffer.from(c.params.args_base64 as string, 'base64').toString('utf8')) as { provider: string; sub: string };
      return [c.endpoint, args.provider, args.sub];
    });
}

describe('a backup opens the passkey’s wallet: the same path, the same addresses (D1045)', () => {
  for (const [who, ref] of [
    ['email', E],
    ['google', G],
  ] as const) {
    describe(`${who}: after the passkey’s own sign-in`, () => {
      let b: Browser;
      let path: string;
      let byPasskey: Record<string, string>;
      beforeEach(async () => {
        b = walletBrowser();
        const d = esDevice();
        wallet(b, d, [{ who: ref }]);
        path = passkeyPath(d);

        // The passkey itself: its own path.
        const first = await passkeyLogin(await tab(b), d);
        expect(first.reply.error).toBeUndefined();
        expect(sessionPaths(b)).toEqual([path]);
        byPasskey = addressesIn(first.reply);
      }, 30_000);

      it('the backup’s sign-in is a second session on that very path, with that wallet’s addresses', async () => {
        // The backup, in another tab of the same browser: the contract gives its session the same path, and the vault
        // asked for exactly that path (its pairing check is for the path it computed, so any other would fail).
        const t = await tab(b);
        const second = await backupLogin(t, who);
        expect(second.reply.error).toBeUndefined();
        expect(sessionPaths(b)).toEqual([path, path]);
        expect(addressesIn(second.reply)).toEqual(byPasskey);
        // And they are the wallet's own, worked out here from the test MPC for that path alone.
        const expected = addressesOf(path);
        expect(byPasskey).toMatchObject({ stellar: expected.stellar, evm: expected.evm });
        expect(addressesIn(second.reply)).toMatchObject({ stellar: expected.stellar, evm: expected.evm });
        // Never the backup's own path: no wallet of its own is made or opened.
        expect(sessionPaths(b)).not.toContain(ownPathOf(ref));
        expect(b.backend.opened.has(keyOf(ref))).toBe(false);
        // What was sent is the backup's own token, for its own session: nothing of the passkey.
        const body = logins(b).at(-1)!.body as Record<string, unknown>;
        expect(String(body.jwt).startsWith('passkey:')).toBe(false);
        expect(body.linkJwt).toBeUndefined();
      });
    });
  }

  it('a backup alone (the passkey is gone): the wallet opens on the passkey’s path, read from the chain’s root, with the wallet’s addresses', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { reply } = await backupLogin(t, 'email');
    expect(reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
    const expected = addressesOf(passkeyPath(d));
    expect(addressesIn(reply)).toMatchObject({ stellar: expected.stellar, evm: expected.evm });
    // The session is the wallet's for the page too: hana.account() lists the passkey first, then the backup.
    t.browser.timers.advance(6_000);
    expect(((await t.request('hana_account')).result as { methods: unknown[] }).methods).toEqual([
      { provider: 'passkey', status: 'active', effectiveAtMs: null, root: true },
      { provider: 'email', status: 'active', effectiveAtMs: SINCE, root: false },
    ]);
  });

  it('two backups of one wallet (email and Google) both open the one path', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }, { who: G }]);
    const one = await backupLogin(await tab(b), 'email');
    const two = await backupLogin(await tab(b), 'google');
    expect(one.reply.error).toBeUndefined();
    expect(two.reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d), passkeyPath(d)]);
    expect(addressesIn(two.reply)).toEqual(addressesIn(one.reply));
  });

  it('the saved session reopens after a reload, on the same path with the same addresses', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { reply } = await backupLogin(t, 'email');
    t.close();
    const again = await tab(b);
    const status = (await again.request('hana_status')).result as { status: string; addresses: Record<string, string> };
    expect(status.status).toBe('logged_in');
    expect(status.addresses).toEqual(addressesIn(reply));
    // No second sign-in: the one session on chain.
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
  });
});

describe('the wallet record (POST /v1/wallets/record) goes out for the passkey’s path, whoever opened the session (D1047)', () => {
  const records = (b: Browser) => b.backend.calls.filter((c) => c.path === '/v1/wallets/record').map((c) => c.body as { path: string; wallets: Record<string, { address: string }> });

  it('after the passkey’s own sign-in and after its backup’s: the same path and the same addresses, nothing naming the backup', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const first = await passkeyLogin(await tab(b), d);
    await expect.poll(() => records(b).length).toBe(1);
    const second = await backupLogin(await tab(b), 'email');
    await expect.poll(() => records(b).length).toBe(2);
    for (const [r, reply] of [
      [records(b)[0]!, first.reply],
      [records(b)[1]!, second.reply],
    ] as const) {
      expect(r.path).toBe(passkeyPath(d));
      expect(r.wallets.evm!.address).toBe(addressesIn(reply).evm);
      expect(r.wallets.stellar!.address).toBe(addressesIn(reply).stellar);
      expect(JSON.stringify(r)).not.toContain(EMAIL_SUB);
    }
  });
});

describe('both NEAR providers decide the path (D263, unchanged for a passkey root)', () => {
  /** A wallet of `d` with the email backup, and a tab. */
  async function setup(lie?: (b: Browser, d: Device) => void) {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    lie?.(b, d);
    const t = await tab(b);
    return { b, d, t };
  }
  const isRead = (method: string, args: Record<string, unknown>, who: { provider: string; sub: string }) => method === 'get_identity' && args.provider === who.provider && args.sub === who.sub;

  it('the backup’s view and the passkey root’s view are each read on both providers before anything is sent', async () => {
    const { b, d, t } = await setup();
    const { run } = await backupStart(t, 'email');
    await notice(t, run, 2);
    // The notice is up and nothing was sent: by now both providers have answered for both identities.
    expect(logins(b)).toEqual([]);
    const reads = identityReads(b);
    for (const endpoint of [PK_EMAIL_ENV.rpc, RPC_FALLBACK]) {
      expect(reads.some(([e, p, s]) => e === endpoint && p === 'email' && s === EMAIL_SUB), `${endpoint} the backup`).toBe(true);
      expect(reads.some(([e, p, s]) => e === endpoint && p === 'passkey' && s === subOf(d)), `${endpoint} the passkey`).toBe(true);
    }
  });

  it('the second provider says the backup is on its own (not a member): path_disputed, nothing sent', async () => {
    const { b, t } = await setup((b) => b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (isRead(m, a, E) ? { key: keyOf(E), status: 'own', opened: false, account_epoch: 0 } : undefined)));
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });

  it('the first provider alone names a passkey (the second says own): path_disputed, so one provider can’t send a sign-in to a wallet of its choosing', async () => {
    // No such link on chain: the backup is on its own. The primary invents membership of an attacker's passkey wallet.
    const b = walletBrowser();
    const attacker = esDevice();
    b.backend.passkeyRecords.set(`${toHex(passkeyCred(attacker.credentialId))}|${subOf(attacker)}`, { alg: PASSKEY_ALG_ES256, key: toHex(attacker.key) });
    b.backend.opened.add(keyOf(rootOf(attacker)));
    b.backend.viewLies.set(PK_EMAIL_ENV.rpc, (m, a) => (isRead(m, a, E) ? { key: keyOf(E), status: 'member', opened: false, root: rootOf(attacker), effective_at_ms: SINCE, account_epoch: 1 } : undefined));
    const t = await tab(b);
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });

  it('the providers name two different passkeys as the root: path_disputed', async () => {
    const other = esDevice();
    const { b, t } = await setup((b) =>
      b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (isRead(m, a, E) ? { key: keyOf(E), status: 'member', opened: false, root: rootOf(other), effective_at_ms: SINCE, account_epoch: 1 } : undefined)),
    );
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(logins(b)).toEqual([]);
  });

  it('a provider that says the passkey is not an account root (itself a member): path_disputed', async () => {
    for (const endpoint of [PK_EMAIL_ENV.rpc, RPC_FALLBACK]) {
      const { b, t } = await setup((b, d) =>
        b.backend.viewLies.set(endpoint, (m, a) => (isRead(m, a, rootOf(d)) ? { key: keyOf(rootOf(d)), status: 'member', opened: true, root: G, effective_at_ms: SINCE, account_epoch: 1 } : undefined)),
      );
      const { pending } = await backupStart(t, 'email');
      expect((await pending).error, endpoint).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
      expect(logins(b), endpoint).toEqual([]);
    }
  });

  it('the providers disagree about when the link began (the notice shows it): path_disputed', async () => {
    const { b, t } = await setup((b, d) =>
      b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (isRead(m, a, E) ? { key: keyOf(E), status: 'member', opened: false, root: rootOf(d), effective_at_ms: SINCE + 1, account_epoch: 1 } : undefined)),
    );
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(logins(b)).toEqual([]);
  });

  it('a provider that doesn’t answer: path_unconfirmed, never a guess', async () => {
    const { b, t } = await setup((b) => b.backend.rpcDown.add(RPC_FALLBACK));
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'api_unavailable' });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });

  it('a root whose sub is not a passkey’s (not 64 lowercase hex): refused, never made into a path', async () => {
    const b = walletBrowser();
    const bad = { provider: 'passkey', sub: 'AB'.repeat(32) };
    b.backend.opened.add(keyOf(bad));
    b.backend.link(bad, E, { active: true, effectiveAtMs: SINCE, auto: false });
    const t = await tab(b);
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'root_unsupported' } });
    expect(logins(b)).toEqual([]);
  });
});

describe('the member’s notice comes first (D865, D961, D962)', () => {
  it('names a passkey as the wallet’s other sign-in, since when, by the backup’s own choice; nothing is sent before the answer', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }, { who: G }]);
    for (const who of ['email', 'google'] as const) {
      const t = await tab(b);
      const { run, pending } = await backupStart(t, who);
      const before = logins(b).length;
      expect(await notice(t, run, 2)).toEqual({ t: 'member_link', method: who, rootProvider: 'passkey', sinceMs: SINCE, linkId: expect.stringMatching(/^[0-9a-f]{64}$/u), how: 'chosen' });
      expect(logins(b).length).toBe(before);
      await answer(t, run, 2, { choice: 'keep' });
      expect((await pending).error).toBeUndefined();
      expect(logins(b).length).toBe(before + 1);
    }
  });

  it('“Remove this link”: the sign-in ends and nothing opens; the backup’s own removal takes the channel', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { run, pending } = await backupStart(t, 'email');
    await notice(t, run, 2);
    await answer(t, run, 2, { choice: 'remove' });
    expect((await pending).error).toMatchObject({ code: 'login_cancelled', data: { reason: 'link_remove' } });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
    // The removal's proof is asked of this backup, over the passkey root's account.
    const r = (await notice(t, run, 4)) as Extract<FollowNotice, { t: 'member_remove' }>;
    expect(r.t).toBe('member_remove');
    expect((r.prove as unknown as { commitment: { rootIk: string; memberIk: string; action: string } }).commitment).toMatchObject({ rootIk: keyOf(rootOf(d)), memberIk: keyOf(E), action: 'unlink' });
  });

  it('a window closed on the notice opens nothing', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { run, pending } = await backupStart(t, 'email');
    await notice(t, run, 2);
    await answer(t, run, 2, { error: 'email_cancelled' });
    expect((await pending).error?.code).toBe('login_cancelled');
    expect(logins(b)).toEqual([]);
  });

  it('no channel to show the notice on (an app without email, an env without the issuer): refused as before, nothing sent', async () => {
    const b = walletBrowser({ email: false });
    const d = esDevice();
    wallet(b, d, [{ who: G }]);
    const t = await tab(b, { env: PK_ENV });
    const { run, pending } = await start(t);
    await t.browser.backend.writeRelay(run.params.relayId as string, run.params.relayKey as Uint8Array, { idToken: await g.token(tokenClaims(run.params, {}, t.browser.timers.now)) });
    expect((await pending).error).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'root_unsupported' } });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });
});

describe('the removal rules', () => {
  const retirement = (requestedBy: string, effectiveAtMs: number, o: { inForce?: boolean; recorded?: boolean } = {}) => ({
    requested_by: requestedBy,
    requested_at_ms: effectiveAtMs - 7 * 86_400_000,
    effective_at_ms: effectiveAtMs,
    in_force: o.inForce ?? false,
    in_force_at_ms: o.inForce ? effectiveAtMs : null,
    recorded: o.recorded ?? false,
  });

  it('a backup still waiting (its 24 hours not over) opens nothing: link_pending with the time it starts, nothing sent', async () => {
    const b = walletBrowser();
    const d = esDevice();
    const at = b.timers.now + 3_600_000;
    wallet(b, d, [{ who: E, active: false, effectiveAtMs: at }]);
    const t = await tab(b);
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'link_pending', data: { effectiveAtMs: at } });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });

  it('a backup that was removed opens its own wallet, never the passkey’s, and only once both providers say it is on its own', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    // It opened the passkey's wallet once on this device (the pin names the passkey as its root).
    const first = await backupLogin(await tab(b), 'email');
    expect(first.reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
    // Removed from the wallet (unlink_identity): the chain now shows it on its own.
    const account = b.backend.accounts.get(keyOf(rootOf(d)))!;
    account.members.splice(0, 1);
    account.epoch += 1;
    account.unlinked.push(keyOf(E));
    const before = identityReads(b).length;
    const t = await tab(b);
    const { pending } = await backupStart(t, 'email');
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    await persisted(t);
    // Its own path: a wallet of its own, with other addresses.
    expect(sessionPaths(b)).toEqual([passkeyPath(d), ownPathOf(E)]);
    expect(addressesIn(reply)).not.toEqual(addressesIn(first.reply));
    const own = addressesOf(ownPathOf(E));
    expect(addressesIn(reply)).toMatchObject({ stellar: own.stellar, evm: own.evm });
    // The change from the pinned root was confirmed on the second provider too.
    expect(identityReads(b).slice(before).some(([endpoint, p]) => endpoint === RPC_FALLBACK && p === 'email')).toBe(true);
  });

  it('a removed backup, with one provider still saying it is in the wallet: refused (the pin’s change is not confirmed)', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    await backupLogin(await tab(b), 'email');
    const stale = b.backend.identityView(E.provider, E.sub);
    const account = b.backend.accounts.get(keyOf(rootOf(d)))!;
    account.members.splice(0, 1);
    account.epoch += 1;
    b.backend.viewLies.set(RPC_FALLBACK, (m, a) => (m === 'get_identity' && a.provider === E.provider && a.sub === E.sub ? stale : undefined));
    const t = await tab(b);
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'api_unavailable', data: { reason: 'path_disputed' } });
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
  });

  it('a removal of the passkey that waits: the backup opens the wallet as usual, on the same path', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    b.backend.retirements.set(keyOf(rootOf(d)), retirement(keyOf(E), b.timers.now + 3 * 86_400_000));
    // Piece 6-5b: after the member's notice the removal's own notice (passkey-backup-keep.test.ts); Continue goes on.
    const t = await tab(b);
    const { run, pending } = await backupStart(t, 'email');
    expect((await notice(t, run, 2)).t).toBe('member_link');
    await answer(t, run, 2, { choice: 'keep' });
    expect(await notice(t, run, 4)).toMatchObject({ t: 'removal_waiting', self: true });
    await answer(t, run, 4, { choice: 'keep' });
    const reply = await pending;
    await persisted(t);
    expect(reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
    const expected = addressesOf(passkeyPath(d));
    expect(addressesIn(reply)).toMatchObject({ stellar: expected.stellar, evm: expected.evm });
  });

  it('a removal of the passkey in force: the passkey opens nothing, the backup still opens the same wallet (the path keeps the removed passkey’s sub)', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    // Before the removal: the passkey's own sign-in, for the addresses.
    const byPasskey = await passkeyLogin(await tab(b), d);
    expect(byPasskey.reply.error).toBeUndefined();
    b.backend.retirements.set(keyOf(rootOf(d)), retirement(keyOf(E), b.timers.now - 86_400_000, { inForce: true, recorded: true }));
    // The passkey now: told it was removed, nothing sent.
    const p = await tab(b);
    const again = await start(p);
    const params = again.run.params;
    const nonce = passkeySessionNonce({ signer: params.signer as string, scopeId: SCOPE, sessionPublicKey: params.sessionPublicKey as Uint8Array, expiresAtMs: params.expiresAtMs as number, keyIndex: params.keyIndex as number, maxUses: params.maxUses as number, salt: params.salt as Uint8Array });
    const clientData = utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(ordinaryChallenge({ aud: passkeyAud(SCOPE), expiresAtMs: params.passkeyExpiresAtMs as number, nonce })), origin: ENV.authOrigin, crossOrigin: false }));
    const authData = new Uint8Array(37);
    authData.set(sha256(utf8(RP_ID)));
    authData[32] = 0x05;
    await b.backend.writeRelay(params.relayId as string, params.relayKey as Uint8Array, {
      passkey: { form: 'ordinary', id: base64UrlEncode(d.credentialId), authData: base64UrlEncode(authData), clientData: base64UrlEncode(clientData), sig: base64UrlEncode(await d.sign(passkeySignedMessage(authData, clientData))) },
    });
    expect(await notice(p, again.run, 2)).toMatchObject({ t: 'passkey_check', result: 'removed' });
    await answer(p, again.run, 2, { error: 'passkey_removed' });
    expect((await again.pending).error?.code).toBe('login_cancelled');
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
    // The backup: the same wallet.
    const { reply } = await backupLogin(await tab(b), 'email');
    expect(reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d), passkeyPath(d)]);
    expect(addressesIn(reply)).toEqual(addressesIn(byPasskey.reply));
  });
});

describe('D1061: no automatic link into a wallet made with a passkey', () => {
  /** The `auto_link` token an issuer before D1061 would have minted for A′ (G joins the account E is in, at once). */
  async function oldIssuerToken(t: Tab, run: LoginRun, root: { provider: string; sub: string }): Promise<string> {
    const p = run.params;
    const session = { signer: ENV.signer, scopeId: SCOPE, sessionPublicKey: p.sessionPublicKey as Uint8Array, expiresAtMs: p.expiresAtMs as number, keyIndex: p.keyIndex as number, maxUses: p.maxUses as number, salt: p.salt as Uint8Array };
    const nonce = autoLinkNonce({ signer: ENV.signer, scopeId: SCOPE, sessionHash: sessionHashOf(session), sessionIk: fromHex(keyOf(G)), join: 1, joinerIk: fromHex(keyOf(G)), targetRootIk: fromHex(keyOf(root)), targetEpoch: 1, immediate: true });
    return issuer.token(emailClaims(p, { nonce, sub: EMAIL_SUB }, t.browser.timers.now));
  }

  it('A′: the issuer’s “not linkable” ends on use_email; “Sign in with email” is the backup’s own sign-in: the member’s notice, then the passkey’s path; no link sent', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    // What the issuer answers now for a Google account whose address is the passkey wallet's email backup.
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: false });
    const t = await tab(b);
    const { run, pending } = await start(t);
    await backupToken(t, run, 'google');
    expect(await notice(t, run, 2)).toEqual({ t: 'use_email', reason: 'provider_taken' });
    expect(logins(b)).toEqual([]);
    await answer(t, run, 2, { idToken: await issuer.token(emailClaims(run.params, {}, t.browser.timers.now)), as: 'session' });
    expect(await notice(t, run, 4)).toMatchObject({ t: 'member_link', method: 'email', rootProvider: 'passkey' });
    await answer(t, run, 4, { choice: 'keep' });
    const reply = await pending;
    expect(reply.error).toBeUndefined();
    const expected = addressesOf(passkeyPath(d));
    expect(addressesIn(reply)).toMatchObject({ stellar: expected.stellar, evm: expected.evm });
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
    // One login, the email backup's token alone: nothing that could join the Google account to the wallet.
    expect(logins(b)).toHaveLength(1);
    expect(logins(b)[0]!.body).not.toHaveProperty('linkJwt');
    expect((logins(b)[0]!.body as { jwt: string }).jwt.startsWith('{')).toBe(true);
  });

  it('A′ with an issuer from before D1061 (its silent token): the vault’s own refusal stays (root_unsupported), nothing sent', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { run, pending } = await start(t);
    const emailToken = await oldIssuerToken(t, run, rootOf(d));
    b.backend.googleMatch = () => ({ decision: 'case_a', googleHosted: true, linkable: true, emailToken, linkImmediate: true });
    await backupToken(t, run, 'google');
    expect((await pending).error).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'root_unsupported' } });
    expect(logins(b)).toEqual([]);
    expect(sessionPaths(b)).toEqual([]);
  });

  it('B′: the Google backup’s sign-in after “Continue with Google” (no ticket, so no caseB): the passkey’s path after the member’s notice, no link sent', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: G }]);
    // What the issuer answers now: case B into the passkey wallet, never linkable.
    b.backend.googleMatch = () => ({ decision: 'case_b', googleHosted: true, linkable: false });
    const { reply, n } = await backupLogin(await tab(b), 'google');
    expect(n).toMatchObject({ t: 'member_link', method: 'google', rootProvider: 'passkey' });
    expect(reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
    expect(logins(b)).toHaveLength(1);
    expect(logins(b)[0]!.body).not.toHaveProperty('linkJwt');
  });
});

describe('the gate: only where this vault holds a passkey wallet’s session at all', () => {
  it('passkeyWalletsOpen: the build’s switch and an SDK that takes passkeys, both', () => {
    expect(passkeyWalletsOpen(PK_EMAIL_ENV, '0.8.0')).toBe(true);
    expect(passkeyWalletsOpen(PK_EMAIL_ENV, '1.2.0')).toBe(true);
    for (const sdk of [...OLD_SDKS, undefined, null, '']) expect(passkeyWalletsOpen(PK_EMAIL_ENV, sdk), String(sdk)).toBe(false);
    expect(passkeyWalletsOpen(EMAIL_ENV, '0.8.0')).toBe(false);
  });

  it('a page on an older SDK: the backup is refused exactly as before (root_unsupported), nothing sent, nothing naming a passkey reaches the page', async () => {
    for (const sdk of OLD_SDKS) {
      const b = walletBrowser();
      const d = esDevice();
      wallet(b, d, [{ who: E }]);
      const t = await tab(b, { sdk });
      const { pending } = await backupStart(t, 'email');
      expect((await pending).error, sdk).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'root_unsupported' } });
      expect(logins(b), sdk).toEqual([]);
      expect(sessionPaths(b), sdk).toEqual([]);
      expect(JSON.stringify(t.portMessages), sdk).not.toContain('passkey');
    }
  });

  it('a build without passkeys (the switch off): refused exactly as before, whatever the SDK', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b, { env: Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK }) });
    const { pending } = await backupStart(t, 'email');
    expect((await pending).error).toMatchObject({ code: 'login_method_unavailable', data: { reason: 'root_unsupported' } });
    expect(logins(b)).toEqual([]);
  });

  it('an app that no longer lists a passkey: the backup still opens the wallet (recovery does not depend on the app’s choice)', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    b.backend.app = { ...b.backend.app, loginMethods: ['google', 'email'] };
    const { reply } = await backupLogin(await tab(b), 'email');
    expect(reply.error).toBeUndefined();
    expect(sessionPaths(b)).toEqual([passkeyPath(d)]);
  });

  it('a Google or email wallet and its linked sign-in are untouched: the root’s own path, as before', async () => {
    const b = walletBrowser();
    b.backend.opened.add(keyOf(G));
    b.backend.link(G, E, { active: true, effectiveAtMs: SINCE, auto: false });
    for (const sdk of [SDK, '0.7.0']) {
      const t = await tab(b, { sdk });
      const { run, pending } = await backupStart(t, 'email');
      expect(await notice(t, run, 2), sdk).toMatchObject({ t: 'member_link', method: 'email', rootProvider: 'google' });
      await answer(t, run, 2, { choice: 'keep' });
      expect((await pending).error, sdk).toBeUndefined();
      expect(sessionPaths(b).at(-1), sdk).toBe(ownPathOf(G));
    }
  });
});

describe('key export from a wallet made with a passkey', () => {
  async function exportStarts(t: Tab, address: string): Promise<void> {
    const reply = t.request('hana_export', { chain: 'evm' });
    await waitLauncher(t, 'Export key in Journear Passport');
    t.launcher.click();
    const w = t.opened.at(-1)!;
    expect(w.url).toBe(`${ENV.authOrigin}/export`);
    t.dispatch({ data: { v: 1, t: 'hana:export-hello' }, origin: ENV.authOrigin, source: w });
    const ctx = await w.next('hana:export-context');
    // The message every wallet's export window gets: nothing more for this one.
    expect(ctx).toEqual({ v: 1, t: 'hana:export-context', pk: makeConfig().publishableKey, appName: 'Partner', parentOrigin: PARTNER, scopeId: SCOPE, signer: ENV.signer, keyIndex: 0, chain: 'evm', address, sessionExpiresAtMs: expect.any(Number) });
    expect((await reply).result).toBeNull();
  }

  it('a session the backup opened: the export window starts, for this wallet’s address (that backup signs in again there)', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { reply } = await backupLogin(t, 'email');
    await exportStarts(t, addressesIn(reply).evm as string);
  });

  it('after a reload the saved session still knows a backup opened it (the record’s mark), and exports', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    const { reply } = await backupLogin(t, 'email');
    const stored = parseRecord(await (await openRecordStore(b.idb)).get(`${ENV.signer}|${makeConfig().appId}|${SCOPE}|0`));
    expect(stored?.viaMember).toBe(true);
    t.close();
    const again = await tab(b);
    expect(((await again.request('hana_status')).result as { status: string }).status).toBe('logged_in');
    await exportStarts(again, addressesIn(reply).evm as string);
  });

  it('each kind of session gets its own step: the passkey’s is named to the window (the passkey step), the backup’s never is (its own sign-in)', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    /** hana_export, the launcher's click, the window's hello: the context the export window gets. */
    const context = async (t: Tab) => {
      const reply = t.request('hana_export', { chain: 'evm' });
      await waitLauncher(t, 'Export key in Journear Passport');
      t.launcher.click();
      const w = t.opened.at(-1)!;
      t.dispatch({ data: { v: 1, t: 'hana:export-hello' }, origin: ENV.authOrigin, source: w });
      const ctx = await w.next('hana:export-context');
      expect((await reply).result).toBeNull();
      return ctx;
    };
    const store = async () => parseRecord(await (await openRecordStore(b.idb)).get(`${ENV.signer}|${makeConfig().appId}|${SCOPE}|0`));

    // The passkey's own session: the window is told which passkey to ask for; the record carries no mark.
    const p = await tab(b);
    const byPasskey = await passkeyLogin(p, d);
    expect(byPasskey.reply.error).toBeUndefined();
    const stored = await store();
    expect(stored).not.toBeNull();
    expect(stored && 'viaMember' in stored).toBe(false);
    const forPasskey = await context(p);
    expect(forPasskey.passkeySub).toBe(subOf(d));
    await p.request('hana_logout');
    p.close();

    // The backup's session, the same wallet and path: no passkey is named, so the window never asks for the passkey
    // the person may have lost; the same address.
    const t = await tab(b);
    const byBackup = await backupLogin(t, 'email');
    expect(byBackup.reply.error).toBeUndefined();
    expect(sessionPaths(b).at(-1)).toBe(passkeyPath(d));
    expect((await store())?.viaMember).toBe(true);
    const forBackup = await context(t);
    expect('passkeySub' in forBackup).toBe(false);
    expect(forBackup.address).toBe(forPasskey.address);
    expect(JSON.stringify(forBackup)).not.toContain(subOf(d));
    // And after a reload, from the saved record.
    t.close();
    const again = await tab(b);
    expect('passkeySub' in (await context(again))).toBe(false);
  });

  it('a backup’s session on an older SDK or in a build with the switch off: none is held, so nothing is exported', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    await backupLogin(t, 'email');
    t.close();
    for (const o of [...OLD_SDKS.map((sdk) => ({ sdk })), { env: Object.freeze({ ...EMAIL_ENV, rpcFallback: RPC_FALLBACK }) as HanaEnv }]) {
      const old = await tab(b, o);
      expect((await old.request('hana_export', { chain: 'evm' })).error?.code, JSON.stringify(o)).toBe(4100);
      expect(old.opened).toEqual([]);
    }
  });

  it('a mark that is not exactly `true` is dropped on read, and the record is kept', async () => {
    const b = walletBrowser();
    const d = esDevice();
    wallet(b, d, [{ who: E }]);
    const t = await tab(b);
    await backupLogin(t, 'email');
    const raw = (await (await openRecordStore(b.idb)).get(`${ENV.signer}|${makeConfig().appId}|${SCOPE}|0`)) as Record<string, unknown>;
    for (const bad of [false, 1, 'true', null, {}]) {
      const parsed = parseRecord({ ...raw, viaMember: bad });
      expect(parsed, String(bad)).not.toBeNull();
      expect(parsed && 'viaMember' in parsed, String(bad)).toBe(false);
    }
    expect(parseRecord({ ...raw })?.viaMember).toBe(true);
  });

  it('a Google wallet’s own session and its linked sign-in’s export as before; only the linked one carries the mark', async () => {
    const b = walletBrowser();
    b.backend.opened.add(keyOf(G));
    b.backend.link(G, E, { active: true, effectiveAtMs: SINCE, auto: false });
    const t = await tab(b);
    const { reply } = await backupLogin(t, 'email');
    expect(sessionPaths(b)).toEqual([ownPathOf(G)]);
    await exportStarts(t, addressesIn(reply).evm as string);
  });
});
