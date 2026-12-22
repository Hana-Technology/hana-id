// The backup chosen at sign-up at POST /v1/login (docs/passkey-spec.md "A backup chosen at sign-up", piece 6 row L;
// the contract's `signup_link`, D1030): with PASSKEYS on, a passkey login may carry a Google or email token as
// `linkJwt`, relayed as `link_jwt` alone, once the API has checked what the contract will: the token, its client in
// this scope, its kid, the session key's signature over the passkey CKD payload with the link, links open, a new
// wallet for the passkey, the `signup_backup` nonce, and a backup with no wallet and no account. Every other
// combination is refused before anything is relayed. The contract here is a stand-in that checks none of it
// (passkey-helpers.ts): what the API itself refuses is the subject.
import { passkeyCkdPayload } from '@hana-id/core/passkey';
// Core's builder, by its file: the package's root also loads browser-only modules this test's types don't have.
import { signupBackupNonce as coreSignupBackupNonce } from '../../../packages/core/src/links.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import vectors from '../../../packages/core/test/vectors/passkey-signup-backup-v1.json';
import { usageDay } from '../src/apps.ts';
import { base64UrlEncode, fromHex, hex, sha256 } from '../src/bytes.ts';
import { precheckSignupBackup, SIGNUP_NOT_NEW, type Side } from '../src/link-precheck.ts';
import { toHomeLogin } from '../src/home/login.ts';
import { toLogin } from '../src/login.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import { signerPanic } from '../src/panics.ts';
import { forgetPasskeyConfig } from '../src/passkey/chain.ts';
import { isPasskeyVerifierMismatch } from '../src/passkey/limits.ts';
import { passkeyRequestKey } from '../src/passkey/verify.ts';
import { identityKey, sessionNoncePreimage, signupBackupNonce } from '../src/session-crypto.ts';
import { clearViewCaches } from '../src/views.ts';
import { env } from 'cloudflare:workers';
import { GOOGLE_ISS, bytes, call, google, newSessionKey, seedApp, signSession, startOfMinuteClock, uid } from './helpers.ts';
import { type EmailChain, emailAud, emailEnv, emailToken, ikSync, setLoginMethods, withEmail } from './email-helpers.ts';
import { AUTH, type AppKey, appKey, hanaHeaders } from './login-helpers.ts';
import { rsaSigner } from './near-mock.ts';
import { FakeIssuer, emailSubOf, listed, setSwitch } from './one-wallet-helpers.ts';
import { PASSKEYS_ENV, type PasskeyChain, type TestPasskey, allowPasskeyLogin, es256Passkey, passkeyChain, proofFor, rs256Passkey } from './passkey-helpers.ts';

beforeEach(() => {
  forgetPasskeyConfig();
  clearViewCaches();
  clearPanicCache();
});
afterEach(() => vi.restoreAllMocks());

type Json = Record<string, unknown>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;
const ON = { ...PASSKEYS_ENV, ...emailEnv() };
const newAud = (): string => `${uid()}.apps.googleusercontent.com`;
let ipCounter = 0;
const newIp = (): string => `10.78.${Math.floor(ipCounter / 250) % 250}.${ipCounter++ % 250}`;
const login = (app: { key: string }, body: unknown, o: { bindings?: Partial<typeof env>; headers?: Record<string, string> } = {}): Promise<Response> =>
  call('/v1/login', { headers: { ...(o.headers ?? hanaHeaders(app)), 'cf-connecting-ip': newIp() }, body, env: o.bindings ?? ON });
const emailUsage = async (appId: string): Promise<{ email_sessions: number; links: number } | null> =>
  env.DB.prepare('SELECT email_sessions, links FROM email_usage WHERE app_id = ?1 AND day = ?2').bind(appId, usageDay(Date.now())).first();
const securityEvents = async (appId: string): Promise<string[]> =>
  (await env.DB.prepare('SELECT kind FROM security_events WHERE app_id = ?1').bind(appId).all<{ kind: string }>()).results.map((r) => r.kind);

type Near = PasskeyChain & EmailChain;

/** An app with passkeys and email on, its Google client in its scope, and a chain that knows passkeys, email and the identity views. */
async function setup(methods = 'google,email') {
  const app = await seedApp();
  await setLoginMethods(app.id, methods);
  await allowPasskeyLogin(app.id);
  const aud = newAud();
  const near = withEmail(passkeyChain(app.scope), [app.scope]) as Near;
  // passkeyChain answers `scope_for_client` for the passkey client only: Google's registered clients answer too.
  const passkeyAndEmail = near.views.scope_for_client!;
  near.views.scope_for_client = (a) => (a.provider === 'google' ? (near.clients[a.aud as string] ?? null) : passkeyAndEmail(a));
  near.clients[aud] = app.scope;
  return { app, aud, near };
}

interface Session {
  sessionPublicKey: number[];
  expiresAtMs: number;
  salt: number[];
  keyIndex: number;
  maxUses: number;
}

/** The `signup_backup` nonce of `session` in `scope`, for the passkey `passkey`. */
async function backupNonce(scope: string, session: Session, passkey: Pick<TestPasskey, 'sub'>): Promise<string> {
  const hash = await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: scope, ...session }));
  return signupBackupNonce(env.SIGNER_ACCOUNT, scope, hash, await identityKey(scope, 'passkey', passkey.sub));
}

interface SignupOptions {
  /** Which token carries the backup; default Google. */
  kind?: 'google' | 'email';
  /** The backup's `sub`; default a new one. */
  sub?: string;
  /** The token's nonce; default the right `signup_backup` nonce. */
  nonce?: string;
  /** The Google token's aud; default the app's client. */
  aud?: string;
  /** What the session key signs the link as: the token sent (default), another token, or no link at all. */
  signLink?: 'sent' | 'none' | string;
  /** Body fields replaced after signing. */
  overrides?: Record<string, unknown>;
  /** Google claims added to the backup's token. */
  claims?: Record<string, unknown>;
  signer?: Awaited<ReturnType<typeof rsaSigner>>;
  form?: 'registering' | 'ordinary';
}

/**
 * A passkey sign-up's /v1/login body carrying a backup: the passkey's proof for a new session, the backup's token with
 * the `signup_backup` nonce of that session and passkey, and the session key's signature over the passkey CKD payload
 * that binds the token (`0x01 ‖ sha256(link_jwt)`).
 */
async function signupBody(app: { scope: string }, aud: string, passkey: TestPasskey, o: SignupOptions = {}): Promise<{ body: Json; session: Session; linkJwt: string; sub: string; key: AppKey }> {
  const session: Session = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + 3_600_000, salt: bytes(16, 7), keyIndex: 0, maxUses: 1 };
  const proofNonce = await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: app.scope, ...session }));
  const jwt = await proofFor(passkey, app.scope, proofNonce, { form: o.form ?? 'registering' });
  const nonce = o.nonce ?? (await backupNonce(app.scope, session, passkey));
  const kind = o.kind ?? 'google';
  const sub = o.sub ?? (kind === 'google' ? `g-${uid()}` : `e1.${uid()}`);
  const linkJwt =
    kind === 'google'
      ? await (o.signer ?? google).sign({ iss: GOOGLE_ISS, aud: o.aud ?? aud, sub, nonce, exp: Math.floor(Date.now() / 1000) + 600, ...(o.claims ?? {}) })
      : await emailToken({ aud: emailAud(app.scope), sub, nonce });
  const key = appKey();
  const signed = o.signLink === undefined || o.signLink === 'sent' ? linkJwt : o.signLink === 'none' ? undefined : o.signLink;
  const signature = await signSession(session.sessionPublicKey, 1, passkeyCkdPayload(jwt, key.pk1, key.pk2, signed));
  return { body: { ...session, jwt, pk1: key.pk1, pk2: key.pk2, signature, linkJwt, ...(o.overrides ?? {}) }, session, linkJwt, sub, key };
}

const refusal = async (res: Response): Promise<[number, unknown, unknown]> => {
  const b = await json(res);
  return [res.status, b.code, b.reason];
};

describe('POST /v1/login: a passkey sign-up with its backup (D1030)', () => {
  it('a Google backup: relayed as link_jwt alone (no link_immediate) with the linked login gas, the session signed over the link; no email usage counted', async () => {
    await startOfMinuteClock(); // the usage row is keyed by the UTC day
    const { app, aud, near } = await setup();
    const { body, linkJwt } = await signupBody(app, aud, es256Passkey());
    const res = await login(app, body);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(near.sent).toHaveLength(1);
    const tx = near.sent[0]!;
    expect(tx.method).toBe('create_session_and_derive');
    expect(tx.args.link_jwt).toBe(linkJwt);
    expect('link_immediate' in tx.args).toBe(false);
    expect(tx.args.jwt).toBe(body.jwt);
    expect(tx.gas).toBe(250n * 1_000_000_000_000n);
    expect(await emailUsage(app.id)).toBeNull();
    // Both sides read fresh, once each: the passkey's and the backup's identity and account.
    const reads = near.viewCalls.filter((v) => v.method === 'get_identity' || v.method === 'get_account').map((v) => `${v.method}:${v.args.provider as string}`);
    expect(reads.filter((r) => r.endsWith(':google')).sort()).toEqual(['get_account:google', 'get_identity:google']);
  });

  it('an email backup: relayed the same way, and counted as one link of the app’s email usage', async () => {
    await startOfMinuteClock();
    const { app, aud, near } = await setup();
    const { body, linkJwt } = await signupBody(app, aud, es256Passkey(), { kind: 'email' });
    const res = await login(app, body);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(near.sent[0]!.args.link_jwt).toBe(linkJwt);
    expect('link_immediate' in near.sent[0]!.args).toBe(false);
    expect(await emailUsage(app.id)).toEqual({ email_sessions: 0, links: 1 });
  });

  it('an RS256 passkey, and an ordinary proof of a passkey with no wallet in this scope yet, take a backup too (a registering proof is not required)', async () => {
    for (const [passkey, form] of [[await rs256Passkey(), 'registering'], [es256Passkey(), 'ordinary']] as const) {
      const { app, aud, near } = await setup();
      if (form === 'ordinary') near.passkeyRecords.set(`${hex(passkey.cred)}:${hex(passkey.keyId)}`, { alg: passkey.alg, key: hex(passkey.key) });
      const res = await login(app, (await signupBody(app, aud, passkey, { form })).body);
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
      expect(near.sent).toHaveLength(1);
    }
  });

  it('a passkey login without a backup is relayed exactly as before: no link_jwt, no link_immediate', async () => {
    const { app, aud, near } = await setup();
    const { body } = await signupBody(app, aud, es256Passkey(), { signLink: 'none' });
    delete body.linkJwt;
    expect((await login(app, body)).status).toBe(200);
    expect(near.sent[0]!.args).not.toHaveProperty('link_jwt');
    expect(near.sent[0]!.args).not.toHaveProperty('link_immediate');
    expect(near.sent[0]!.gas).toBe(150n * 1_000_000_000_000n);
  });
});

describe('POST /v1/login: every other combination is refused before the relay (D1030)', () => {
  it('linkImmediate with a backup, true or false or anything: 400, nothing read or relayed', async () => {
    const { app, aud, near } = await setup();
    for (const linkImmediate of [true, false, 'yes', null]) {
      const { body } = await signupBody(app, aud, es256Passkey(), { overrides: { linkImmediate } });
      const res = await login(app, body);
      expect([res.status, await json(res)]).toEqual([400, expect.objectContaining({ code: 'bad_request', error: 'A sign-up backup takes no linkImmediate' })]);
    }
    expect(near.viewCalls).toEqual([]);
    expect(near.sent).toEqual([]);
  });

  it('a linkJwt that is no token (a passkey proof, a number, junk): 400, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    const { body } = await signupBody(app, aud, es256Passkey());
    for (const linkJwt of [body.jwt, 7, '', 'not a token', { a: 1 }]) {
      const res = await login(app, { ...body, linkJwt });
      expect([res.status, await json(res)]).toEqual([400, expect.objectContaining({ code: 'bad_request', error: 'linkJwt must be a Google or email token' })]);
    }
    expect(near.sent).toEqual([]);
  });

  it('linkImmediate without linkJwt: refused as before', async () => {
    const { app, aud, near } = await setup();
    const { body } = await signupBody(app, aud, es256Passkey());
    delete body.linkJwt;
    const res = await login(app, { ...body, linkImmediate: true });
    expect([res.status, (await json(res)).error]).toEqual([400, 'linkImmediate needs a linkJwt']);
    expect(near.sent).toEqual([]);
  });

  it('a Google or email login keeps its rules with the switch on: a Google linkJwt on a Google login is refused, as before', async () => {
    const { app, aud, near } = await setup();
    const compact = await google.sign({ iss: GOOGLE_ISS, aud, sub: 'x', nonce: 'n', exp: Math.floor(Date.now() / 1000) + 600 });
    const parsed = toLogin({ jwt: compact, sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + 3_600_000, salt: bytes(16, 1), keyIndex: 0, maxUses: 1, signature: Array(64).fill(1), pk1: appKey().pk1, pk2: appKey().pk2, linkJwt: compact }, app.scope, Date.now(), undefined, true);
    expect(parsed).toEqual({ error: 'linkJwt must be an email token' });
    expect(near.sent).toEqual([]);
  });

  it('the session key signed no link, or another one: 401 invalid_signature (a backup can’t be added, swapped or stripped)', async () => {
    const { app, aud, near } = await setup();
    const passkey = es256Passkey();
    const other = await google.sign({ iss: GOOGLE_ISS, aud, sub: 'other', nonce: 'n', exp: Math.floor(Date.now() / 1000) + 600 });
    for (const signLink of ['none', other]) {
      const { body } = await signupBody(app, aud, passkey, { signLink });
      const res = await login(app, body);
      expect([res.status, (await json(res)).code]).toEqual([401, 'invalid_signature']);
    }
    // Stripped: signed over the link, sent without it.
    const { body } = await signupBody(app, aud, passkey);
    delete body.linkJwt;
    expect([(await login(app, body)).status]).toEqual([401]);
    expect(near.sent).toEqual([]);
  });

  it('a token whose nonce is not this sign-up’s signup_backup nonce: 422 link_refused link_mismatch, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    const passkey = es256Passkey();
    const elsewhere: Session = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + 3_600_000, salt: bytes(16, 7), keyIndex: 0, maxUses: 1 };
    const nonces = [
      // The session's own nonce (a token minted for a sign-in, not a backup).
      async (s: Session) => base64UrlEncode(await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: app.scope, ...s }))),
      // Another passkey, another session, another scope, another deployment.
      async (s: Session) => backupNonce(app.scope, s, es256Passkey()),
      async () => backupNonce(app.scope, elsewhere, passkey),
      async (s: Session) => backupNonce('sother', s, passkey),
      async (s: Session) => signupBackupNonce('other.testnet', app.scope, await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: app.scope, ...s })), await identityKey(app.scope, 'passkey', passkey.sub)),
    ];
    for (const make of nonces) {
      // The body's session is made inside signupBody: build once to learn it, then again with the wrong nonce for it.
      const first = await signupBody(app, aud, passkey);
      const wrong = await make(first.session);
      const sessionNonce = await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: app.scope, ...first.session }));
      const jwt = await proofFor(passkey, app.scope, sessionNonce, { form: 'registering' });
      const linkJwt = await google.sign({ iss: GOOGLE_ISS, aud, sub: `g-${uid()}`, nonce: wrong, exp: Math.floor(Date.now() / 1000) + 600 });
      const signature = await signSession(first.session.sessionPublicKey, 1, passkeyCkdPayload(jwt, first.key.pk1, first.key.pk2, linkJwt));
      const res = await login(app, { ...first.session, jwt, pk1: first.key.pk1, pk2: first.key.pk2, signature, linkJwt });
      expect(await refusal(res)).toEqual([422, 'link_refused', 'link_mismatch']);
    }
    expect(near.sent).toEqual([]);
  });

  it('the passkey already has a wallet, is in an account, or roots one (even emptied): 422 not_new_wallet, nothing relayed', async () => {
    const passkey = es256Passkey();
    const states: ((near: Near) => void)[] = [
      (near) => near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: true }),
      (near) => near.accounts.set(`passkey#${passkey.sub}`, { root: { provider: 'passkey', sub: passkey.sub }, members: [], epoch: 2 }),
      (near) => near.accounts.set(`passkey#${passkey.sub}`, { root: { provider: 'passkey', sub: passkey.sub }, members: [{ provider: 'email', sub: 'e1.x', active: true }], epoch: 1 }),
      (near) => near.identities.set(`passkey#${passkey.sub}`, { status: 'member', opened: false, root: { provider: 'google', sub: 'root' } }),
    ];
    for (const state of states) {
      const { app, aud, near } = await setup();
      state(near);
      const res = await login(app, (await signupBody(app, aud, passkey)).body);
      const b = await json(res);
      expect([res.status, b.code, b.reason, b.error]).toEqual([422, 'link_refused', 'not_new_wallet', SIGNUP_NOT_NEW]);
      expect(near.sent).toEqual([]);
    }
  });

  it('the backup already has a wallet, is a member (waiting or active), or roots an account: 422 has_wallet or already_linked, nothing relayed', async () => {
    for (const kind of ['google', 'email'] as const) {
      const sub = kind === 'google' ? `g-${uid()}` : `e1.${uid()}`;
      const cases: [(near: Near) => void, string][] = [
        [(near) => near.identities.set(`${kind}#${sub}`, { status: 'own', opened: true }), 'has_wallet'],
        [(near) => near.identities.set(`${kind}#${sub}`, { status: 'pending', opened: false, root: { provider: 'google', sub: 'r' } }), 'already_linked'],
        [(near) => near.identities.set(`${kind}#${sub}`, { status: 'member', opened: false, root: { provider: 'google', sub: 'r' } }), 'already_linked'],
        [(near) => near.accounts.set(`${kind}#${sub}`, { root: { provider: kind, sub }, members: [], epoch: 3 }), 'already_linked'],
      ];
      for (const [state, reason] of cases) {
        const { app, aud, near } = await setup();
        state(near);
        const res = await login(app, (await signupBody(app, aud, es256Passkey(), { kind, sub })).body);
        expect(await refusal(res)).toEqual([422, 'link_refused', reason]);
        expect(near.sent).toEqual([]);
      }
    }
  });

  it('links not open on chain yet (wallets before v3 not recorded): 409 links_unavailable, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    near.unrecordedWallets = true;
    const res = await login(app, (await signupBody(app, aud, es256Passkey())).body);
    expect([res.status, (await json(res)).code]).toEqual([409, 'links_unavailable']);
    expect(near.sent).toEqual([]);
  });

  it('a Google backup of another app’s client, or of no registered client: refused as a link token for another app, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    const elsewhere = newAud();
    near.clients[elsewhere] = 'sother';
    for (const tokenAud of [elsewhere, newAud()]) {
      const res = await login(app, (await signupBody(app, aud, es256Passkey(), { aud: tokenAud })).body);
      const b = await json(res);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(String(b.error)).toMatch(/^The link token: /u);
    }
    expect(near.sent).toEqual([]);
  });

  it('an email backup for an app without email: refused by the token check, nothing relayed', async () => {
    const { app, aud, near } = await setup('google');
    const res = await login(app, (await signupBody(app, aud, es256Passkey(), { kind: 'email' })).body);
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('login_method_disabled');
    expect(near.sent).toEqual([]);
  });

  it('a backup token that is not genuine (another key, expired): refused by the token check, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    const stranger = await rsaSigner('kid-stranger');
    for (const o of [{ signer: stranger }, { claims: { exp: Math.floor(Date.now() / 1000) - 600 } }] as SignupOptions[]) {
      const res = await login(app, (await signupBody(app, aud, es256Passkey(), o)).body);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(near.sent).toEqual([]);
  });

  it('a Google backup whose key is not active on chain yet: 503 issuer_key_pending (the gate checks the backup’s kid), nothing relayed', async () => {
    const { app, aud, near } = await setup();
    near.activeKids.clear();
    const res = await login(app, (await signupBody(app, aud, es256Passkey())).body);
    expect([res.status, (await json(res)).code]).toEqual([503, 'issuer_key_pending']);
    expect(near.sent).toEqual([]);
  });

  it('the export window never carries a backup: 400, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    const res = await login(app, (await signupBody(app, aud, es256Passkey())).body, { headers: hanaHeaders(app, AUTH) });
    expect([res.status, (await json(res)).error]).toEqual([400, 'An export does not carry a link']);
    expect(near.sent).toEqual([]);
  });

  it('the identities can’t be read: 502 near_unavailable, nothing relayed', async () => {
    const { app, aud, near } = await setup();
    near.views.get_account = () => {
      throw new Error('rpc down');
    };
    const res = await login(app, (await signupBody(app, aud, es256Passkey())).body);
    expect([res.status, (await json(res)).code]).toEqual([502, 'near_unavailable']);
    expect(near.sent).toEqual([]);
  });

  it('with the switch off, the same body is refused as before (toLogin), and Passport Home’s route never takes one', async () => {
    const { app, aud, near } = await setup();
    const { body } = await signupBody(app, aud, es256Passkey(), { kind: 'email' });
    const res = await login(app, body, { bindings: emailEnv() });
    expect([res.status, (await json(res)).error]).toEqual([400, 'A passkey sign-in does not carry linkJwt']);
    // toLogin's default (Home's call) is the switch off.
    expect(toLogin(body, app.scope)).toEqual({ error: 'A passkey sign-in does not carry linkJwt' });
    expect(toHomeLogin({ ...body, scopeId: app.scope })).toEqual({ error: 'Unexpected field linkJwt' });
    expect(near.sent).toEqual([]);
  });
});

describe('the contract refusing a sign-up backup after the API passed it (a race)', () => {
  it('"A sign-up backup needs a new wallet": 422 contract_rejected not_new_wallet, never a verifier mismatch; the next request is relayed again', { retry: 0 }, async () => {
    const { app, aud, near } = await setup();
    near.refuseWith = SIGNUP_NOT_NEW;
    const passkey = es256Passkey();
    const res = await login(app, (await signupBody(app, aud, passkey)).body);
    expect(await refusal(res)).toEqual([422, 'contract_rejected', 'not_new_wallet']);
    expect(near.sent).toHaveLength(1);
    expect(await securityEvents(app.id)).toEqual([]);
    near.refuseWith = null;
    expect((await login(app, (await signupBody(app, aud, passkey)).body)).status).toBe(200);
  });

  it('the backup’s refusals map to their reasons, and none counts as a passkey verifier mismatch', { retry: 0 }, () => {
    const fail = (error: string) => ({ ok: false as const, status: 422, code: 'contract_rejected', error, nearTx: 'tx', executor: env.SIGNER_ACCOUNT });
    const table: [string, string][] = [
      [SIGNUP_NOT_NEW, 'not_new_wallet'],
      ["Link token nonce doesn't match", 'link_mismatch'],
      ['Sign-in method already has a wallet', 'has_wallet'],
      ['Sign-in method is already linked', 'already_linked'],
    ];
    for (const [panic, reason] of table) {
      expect(signerPanic(env, fail(panic) as never)?.body.reason).toBe(reason);
      expect(isPasskeyVerifierMismatch(env, fail(panic) as never)).toBe(false);
    }
  });
});

describe('the pieces', () => {
  it('signupBackupNonce matches core’s and the shared vectors, byte for byte', async () => {
    const v = vectors as unknown as {
      inputs: { signer: string; scope_id: string; session: { hash_hex: string }; passkey: { ik_hex: string; sub: string } };
      vectors: { name: string; signer?: string; scope_id?: string; session_hash_hex?: string; root_ik_hex?: string; nonce_claim: string }[];
    };
    expect(v.vectors.length).toBeGreaterThanOrEqual(5);
    for (const t of v.vectors) {
      const signer = t.signer ?? v.inputs.signer;
      const scope = t.scope_id ?? v.inputs.scope_id;
      const hash = fromHex(t.session_hash_hex ?? v.inputs.session.hash_hex);
      const ik = fromHex(t.root_ik_hex ?? v.inputs.passkey.ik_hex);
      expect(await signupBackupNonce(signer, scope, hash, ik), t.name).toBe(t.nonce_claim);
      expect(coreSignupBackupNonce(signer, scope, hash, ik), t.name).toBe(t.nonce_claim);
    }
    expect(hex(await identityKey(v.inputs.scope_id, 'passkey', v.inputs.passkey.sub))).toBe(v.inputs.passkey.ik_hex);
    expect(() => signupBackupNonce('s', 's', new Uint8Array(31), new Uint8Array(32))).toThrow('The session hash is 32 bytes');
  });

  it('precheckSignupBackup follows signup_link’s order: a new wallet, then the nonce, then the backup’s wallet, then its links', async () => {
    const scope = 'sp';
    const sessionHash = new Uint8Array(32).fill(3);
    const side = (provider: string, sub: string, o: Partial<Side['identity']> = {}, account: Side['account'] = null): Side => ({
      provider,
      sub,
      identity: { key: ikSync(scope, provider, sub), status: 'own', opened: false, root: null, effectiveAtMs: null, accountEpoch: 0, ...o },
      account,
    });
    const x = side('passkey', 'pk');
    const b = side('google', 'g');
    const nonce = await signupBackupNonce('signer', scope, sessionHash, fromHex(x.identity.key));
    const check = (passkey: Side, backup: Side, linkNonce: string | null = nonce) => precheckSignupBackup({ signer: 'signer', scopeId: scope, sessionHash, passkey, backup, linkNonce });
    expect(await check(x, b)).toBeNull();
    const empty = { root: { provider: 'passkey', sub: 'pk' }, members: [], epoch: 1, unlinked: [] };
    // Not new and a wrong nonce and a backup with a wallet: the first, as the contract.
    expect((await check(side('passkey', 'pk', { opened: true }), side('google', 'g', { opened: true }), 'x'))?.reason).toBe('not_new_wallet');
    expect((await check(side('passkey', 'pk', {}, empty), b))?.reason).toBe('not_new_wallet');
    expect((await check(x, side('google', 'g', { opened: true }), 'x'))?.reason).toBe('link_mismatch');
    expect((await check(x, b, null))?.reason).toBe('link_mismatch');
    expect((await check(x, side('google', 'g', { opened: true, status: 'member', root: { provider: 'email', sub: 'r' } })))?.reason).toBe('has_wallet');
    expect((await check(x, side('google', 'g', { status: 'pending', root: { provider: 'email', sub: 'r' } })))?.reason).toBe('already_linked');
    expect((await check(x, side('google', 'g', {}, { ...empty, root: { provider: 'google', sub: 'g' } })))?.reason).toBe('already_linked');
    expect(await check(x, b)).toBeNull();
  });

  it('the panic cache key: unchanged without a backup, different with one, and different per backup', async () => {
    const proof = { cred: new Uint8Array([1, 2]), keyId: new Uint8Array([3]), nonceBytes: new Uint8Array(32).fill(9) };
    const plain = await passkeyRequestKey('create_session_and_derive', 's1', proof);
    const before = hex(await sha256(new TextEncoder().encode(`passkey\ncreate_session_and_derive\ns1\n${hex(proof.cred)}\n${hex(proof.keyId)}\n${hex(proof.nonceBytes)}`)));
    expect(plain).toBe(before);
    expect(await passkeyRequestKey('create_session_and_derive', 's1', proof, null)).toBe(before);
    const a = await passkeyRequestKey('create_session_and_derive', 's1', proof, '{"payload":"a","signatures":[]}');
    const b = await passkeyRequestKey('create_session_and_derive', 's1', proof, '{"payload":"b","signatures":[]}');
    expect(new Set([plain, a, b]).size).toBe(3);
  });
});

describe('a sign-up with a backup and the check before a new wallet (src/one-wallet.ts)', () => {
  const HOUR = 3_600_000;
  beforeEach(startOfMinuteClock);
  afterEach(() => setSwitch('off'));

  it('is asked about even though the passkey itself has no address: the backup is the mark, the passkey the wallet it joins', async () => {
    await setSwitch('on');
    const { app, aud, near } = await setup();
    const issuer = new FakeIssuer();
    const passkey = es256Passkey();
    const { body, sub } = await signupBody(app, aud, passkey);
    issuer.addresses.set(sub, emailSubOf('owner'));
    expect((await login(app, body, { bindings: { ...ON, ...issuer.bindings } })).status).toBe(200);
    expect(issuer.checks).toMatchObject([{ marks: [{ provider: 'google', sub }], joins: { provider: 'passkey', sub: passkey.sub }, unread: false }]);
    expect(issuer.results).toMatchObject([{ markId: issuer.checks[0]!.markId, outcome: 'has_wallet' }]);
    expect(near.sent).toHaveLength(1);
  });

  it('refused, or without an answer: nothing relayed, and the open slot and the first-time count are given back', async () => {
    await setSwitch('on');
    const { app, aud, near } = await setup();
    const issuer = new FakeIssuer();
    const ip = newIp();
    const send = async (bindings: Partial<typeof env>): Promise<[number, unknown]> => {
      const { body } = await signupBody(app, aud, es256Passkey(), { kind: 'email', sub: emailSubOf('backup') });
      const res = await call('/v1/login', { headers: { ...hanaHeaders(app), 'cf-connecting-ip': ip }, body, env: { ...ON, ...bindings } });
      return [res.status, (await json(res)).code];
    };
    issuer.onCheck = () => ({ v: 1, result: 'refused', reason: 'has_wallet', method: 'google' });
    // Three open slots an address, and a first-time count: more refusals than slots, and none is left behind.
    for (let i = 0; i < 4; i++) expect(await send(issuer.bindings), String(i)).toEqual([409, 'other_sign_in_has_wallet']);
    expect(await send({ EMAIL_ISSUER: undefined })).toEqual([503, 'wallet_check_unavailable']);
    expect(near.sent).toEqual([]);
    const now = Date.now();
    const first = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`passkey-first:${app.id}`));
    expect((await first.hit([{ name: 'hour', windowMs: HOUR, max: 1 }], now)).ok).toBe(true);
  });

  it('an email backup asked about Google passes with `noGoogleHere`; a Google backup never carries it', async () => {
    await setSwitch('on');
    const { app, aud, near } = await setup();
    const issuer = new FakeIssuer();
    issuer.onCheck = (b) => (b.noGoogleHere ? { v: 1, result: 'open', marked: true, how: 'first' } : { v: 1, result: 'refused', reason: 'google_unknown' });
    const { body } = await signupBody(app, aud, es256Passkey(), { kind: 'email', sub: emailSubOf('asked') });
    const send = async (b: unknown): Promise<[number, unknown]> => {
      const res = await login(app, b, { bindings: { ...ON, ...issuer.bindings } });
      return [res.status, (await json(res)).code];
    };
    expect(await send(body)).toEqual([409, 'google_wallet_unknown']);
    expect((await send({ ...body, noGoogleHere: true }))[0]).toBe(200);
    expect(near.sent).toHaveLength(1);
    const google = await signupBody(app, aud, es256Passkey());
    expect(await send({ ...google.body, noGoogleHere: true })).toEqual([400, 'bad_request']);
  });

  it('an app with email off: no email backup beside a passkey, also while the check decides', async () => {
    await setSwitch('on');
    const { app, aud, near } = await setup();
    await setLoginMethods(app.id, 'google,passkey');
    const issuer = new FakeIssuer();
    const { body } = await signupBody(app, aud, es256Passkey(), { kind: 'email', sub: emailSubOf('emailoff') });
    const res = await login(app, body, { bindings: { ...ON, ...issuer.bindings } });
    expect([res.status, (await json(res)).code]).toEqual([403, 'login_method_disabled']);
    // Refused as an email token, before anything of the link is judged.
    const other = await signupBody(app, aud, es256Passkey(), { kind: 'email', sub: emailSubOf('emailoff'), nonce: 'another' });
    expect((await refusal(await login(app, other.body, { bindings: { ...ON, ...issuer.bindings } }))).slice(0, 2)).toEqual([403, 'login_method_disabled']);
    expect([issuer.checks, near.sent]).toEqual([[], []]);
  });

  it('off: listed before it is sent, under the backup’s name', async () => {
    const { app, aud, near } = await setup();
    const { body, sub } = await signupBody(app, aud, es256Passkey());
    expect((await login(app, body)).status).toBe(200);
    expect(near.sent).toHaveLength(1);
    expect(await listed(app.scope)).toMatchObject([{ provider: 'google', sub }]);
  });
});
