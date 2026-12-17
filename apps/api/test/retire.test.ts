// Removing a passkey, the API's part (src/retire.ts; docs/passkey-spec.md "Removing a passkey: the design of its own
// piece", sections 6 and 9): the two app routes and Home's cancel, each proof kind, every refusal before a relay, the
// limits, the notice asked of the email issuer, the contract's refusals as answers, the session cut-off flag, and
// that with the switch off or a contract before layout v7 the routes do not exist and nothing is read, relayed or
// sent. The contract here is a stand-in that checks nothing: what the API itself decides is the subject.
import { HOME_EMAIL_AUDIENCE, HOME_RETIRE_JTI_PREFIX, encodeHomeIdentity, homeMessage, homeNonce } from '@hana-id/core/home';
import { passkeyAud } from '@hana-id/core/passkey';
import { KeyPair, type KeyPairString } from '@near-js/crypto';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import vectors from '../../../packages/core/test/vectors/passkey-removal-v1.json';
import { fromHex, hex } from '../src/bytes.ts';
import { DEFAULT_GAS_TGAS } from '../src/gas.ts';
import { ipKey, limiter, NOT_EXECUTED } from '../src/handlers.ts';
import type { RelayResult } from '../src/relayer-key.ts';
import { LINK_CHANGES_PER_ROOT_MINUTE, linkRootWindow } from '../src/links.ts';
import { PASSKEY_OPEN, PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN_LEASE_MS, passkeyOpenLimiterKey } from '../src/passkey/limits.ts';
import { clearLinkViewCaches, parseAccount, parseIdentity, parseRetirement, ViewShapeError } from '../src/link-views.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import { signerPanic } from '../src/panics.ts';
import { forgetPasskeyConfig } from '../src/passkey/chain.ts';
import { POOL_METHODS, parseRelayerKeys } from '../src/relayer-config.ts';
import {
  CANCELS_PER_REMOVAL,
  CANCEL_RETIRE_ROOT_ACTION,
  HOME_LINK_RETIRE_CANCEL_ENDPOINT,
  HOME_LINK_RETIRE_ENDPOINT,
  HOME_PROOF_ONLY,
  HOME_PROOF_ONLY_IN_HOME,
  HOME_RETIRE_PER_IP_MINUTE,
  HOME_RETIRE_PER_KEY_MINUTE,
  LINK_RETIRE_CANCEL_ENDPOINT,
  LINK_RETIRE_ENDPOINT,
  REMOVALS_PER_APP_HOUR,
  REMOVALS_PER_ROOT_HOUR,
  RETIRE_ROOT_ACTION,
  type RemovalAction,
  alarmCounts,
  removalOn,
  tellIssuer,
  toRemovalBody,
} from '../src/retire.ts';
import { eventId } from '../src/changes/guard.ts';
import { CANCEL_COUNTS, DISPUTED_COUNTS, REMOVAL_ALARM_OBJECT, REMOVAL_BURST_KIND, REQUEST_COUNTS, WINDOW_MS } from '../src/removal-alarm.ts';
import { linkChangeNonce } from '../src/session-crypto.ts';
import { precheckSessionUse } from '../src/session-use.ts';
import { clearViewCaches, getConfig } from '../src/views.ts';
import { type EmailChain, emailAud, emailEnv, emailToken, ikSync, withEmail } from './email-helpers.ts';
import { GOOGLE_ISS, call, chain, google, newSessionKey, seedApp, startOfMinuteClock, uid } from './helpers.ts';
import { hanaHeaders } from './login-helpers.ts';
import { receiptFailure } from './near-mock.ts';
import { RP_ID, RP_ORIGIN, type TestPasskey, es256Passkey, proofFor, recordKey } from './passkey-helpers.ts';
import { ledger, usageOf } from './usage-ledger.ts';

const AUTH = env.AUTH_ORIGIN!;
const OWN = 'partner-own.apps.googleusercontent.com';
const HANA = 'org_hanaRemoval';
const WEEK = 7 * 86_400_000;
const sessionKeys = parseRelayerKeys(env.RELAYER_KEYS, 'RELAYER_KEYS').map((k) => KeyPair.fromString(k as KeyPairString).getPublicKey().toString());

type Json = Record<string, unknown>;
const json = (r: Response): Promise<Json> => r.json() as Promise<Json>;
/** A body's text with its request id (new for every request) taken out. */
const noId = (text: string): string => text.replace(/"requestId":"[^"]+"/u, '"requestId":"-"');
const b64uBytes = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0));
const randomIp = (): string => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const newSalt = (): number[] => Array.from(crypto.getRandomValues(new Uint8Array(32)));

interface Retirement {
  requested_by: string;
  requested_at_ms: number;
  effective_at_ms: number;
  in_force: boolean;
  in_force_at_ms: number | null;
  recorded: boolean;
}

let near: EmailChain;
let scope: string;
let app: Awaited<ReturnType<typeof seedApp>>;
let passkey: TestPasskey;
let G: string;
const E = 'e1.backup';
/** The contract's layout: v7 lists `retire_delay_ms`; anything older does not. */
let v7: boolean;
let retirement: Retirement | null;
let epoch: number;
/** What the API asked of the email issuer (the binding's fetch). */
let asked: { url: string; method: string; headers: Record<string, string>; body: unknown }[];
let issuerStatus: number;

const issuer = {
  fetch: async (url: string, init: RequestInit): Promise<Response> => {
    asked.push({ url, method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers).entries()), body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify({ sent: 1 }), { status: issuerStatus });
  },
} as unknown as Fetcher;

/** `PASSKEYS` on, email tokens on, the issuer bound: an env where removing a passkey can exist. */
const onEnv = (): Partial<typeof env> => ({ ...emailEnv(), PASSKEYS: 'on', EMAIL_ISSUER: issuer, HANA_ORG_ID: HANA });

const rootIk = (): string => ikSync(scope, 'passkey', passkey.sub);
const ikOf = (who: 'passkey' | 'google' | 'email'): string => (who === 'passkey' ? rootIk() : who === 'google' ? ikSync(scope, 'google', G) : ikSync(scope, 'email', E));
const ACTION: Record<string, RemovalAction> = {
  [LINK_RETIRE_ENDPOINT]: RETIRE_ROOT_ACTION,
  [LINK_RETIRE_CANCEL_ENDPOINT]: CANCEL_RETIRE_ROOT_ACTION,
  [HOME_LINK_RETIRE_CANCEL_ENDPOINT]: CANCEL_RETIRE_ROOT_ACTION,
  [HOME_LINK_RETIRE_ENDPOINT]: RETIRE_ROOT_ACTION,
};

/** The passkey wallet: root `passkey`, with a Google backup `G` and an email backup `E`. */
function wallet(o: { google?: 'active' | 'pending' | 'none'; email?: 'active' | 'pending' | 'none' } = {}): void {
  const g = o.google ?? 'active';
  const e = o.email ?? 'active';
  const root = { provider: 'passkey', sub: passkey.sub };
  near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: true });
  const members = [];
  if (g !== 'none') {
    near.identities.set(`google#${G}`, { status: g === 'active' ? 'member' : 'pending', opened: false, root });
    members.push({ provider: 'google', sub: G, active: g === 'active' });
  } else near.identities.delete(`google#${G}`);
  if (e !== 'none') {
    near.identities.set(`email#${E}`, { status: e === 'active' ? 'member' : 'pending', opened: false, root });
    members.push({ provider: 'email', sub: E, active: e === 'active' });
  } else near.identities.delete(`email#${E}`);
  near.accounts.set(`passkey#${passkey.sub}`, { root, members, epoch });
  fresh();
}

const waiting = (by: 'passkey' | 'google' | 'email' = 'google', inForce = false): Retirement => ({ requested_by: ikOf(by), requested_at_ms: Date.now() - 1000, effective_at_ms: Date.now() + WEEK, in_force: inForce, in_force_at_ms: inForce ? Date.now() - 1 : null, recorded: inForce });

function fresh(): void {
  clearViewCaches();
  clearLinkViewCaches();
  forgetPasskeyConfig();
  clearPanicCache();
}

interface ProofOpts {
  action?: RemovalAction;
  epoch?: number;
  salt?: number[];
  /** The root the nonce names (hex); default the wallet's. */
  root?: string;
  aud?: string;
  form?: 'registering' | 'ordinary';
  scope?: string;
  /** A token's `sub`, when it is not the wallet's backup's. */
  sub?: string;
  /** A Google token's life from now, seconds (negative: already ended). */
  expS?: number;
  /** An email token's `jti` (default: an app flow's, base64url alone). */
  jti?: string;
}

/** A `jti` as the issuer's Home route marks a removal token (D1046). */
const homeJti = (): string => `${HOME_RETIRE_JTI_PREFIX}${'A'.repeat(22)}`;

/** The actor's proof for a removal action: a Google or email token, or the passkey's ordinary proof. */
async function proofOf(who: 'passkey' | 'google' | 'email', o: ProofOpts & { salt: number[] }): Promise<string> {
  const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, o.scope ?? scope, o.action ?? RETIRE_ROOT_ACTION, fromHex(o.root ?? rootIk()), fromHex(ikOf(who)), o.epoch ?? epoch, Uint8Array.from(o.salt));
  if (who === 'google') return google.sign({ iss: GOOGLE_ISS, aud: o.aud ?? OWN, sub: o.sub ?? G, nonce, exp: Math.floor(Date.now() / 1000) + (o.expS ?? 600) });
  if (who === 'email') return emailToken({ aud: o.aud ?? emailAud(scope), sub: o.sub ?? E, nonce, ...(o.jti ? { jti: o.jti } : {}) });
  return proofFor(passkey, scope, b64uBytes(nonce), { form: o.form ?? 'ordinary', ...(o.aud ? { aud: o.aud } : {}) });
}

/** POST to an app route from Journear's vault page, as `who`. */
async function send(endpoint: string, who: 'passkey' | 'google' | 'email', o: ProofOpts & { env?: Partial<typeof env>; ip?: string; jwt?: string; body?: unknown } = {}): Promise<Response> {
  const salt = o.salt ?? newSalt();
  const jwt = o.jwt ?? (await proofOf(who, { ...o, salt, action: o.action ?? ACTION[endpoint]! }));
  return call(endpoint, { headers: { ...hanaHeaders(app), 'cf-connecting-ip': o.ip ?? randomIp() }, body: o.body ?? { jwt, epoch: o.epoch ?? epoch, salt }, env: o.env ?? onEnv() });
}

let homeCounter = 0;
/** A live Home sign-in: its key, and the header it signs for one request (a fresh counter each time). */
interface HomeKey {
  header: (path: string, raw: string, counter?: number) => string;
}
/**
 * A Home sign-in as `who`: `other` (the default) is a Google account that is not in the wallet; `google` is the
 * wallet's Google backup `G`; `email` its email backup `E` (the issuer's Home audience, which the chain's exit list
 * must name).
 */
async function homeKey(who: 'other' | 'google' | 'email' = 'other', o: { aud?: string } = {}): Promise<HomeKey> {
  const kp = KeyPair.fromRandom('ed25519');
  const pub = Uint8Array.from(kp.getPublicKey().data);
  const expiresAtMs = Date.now() + 15 * 60_000;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const nonce = homeNonce({ signer: env.SIGNER_ACCOUNT, homePublicKey: pub, expiresAtMs, salt });
  const jwt =
    who === 'email'
      ? await emailToken({ aud: HOME_EMAIL_AUDIENCE, sub: E, nonce })
      : await google.sign({ iss: GOOGLE_ISS, aud: o.aud ?? SHARED, sub: who === 'google' ? G : `9${G}`, nonce, exp: Math.floor(Date.now() / 1000) + 3600 });
  return {
    header: (path, raw, c = ++homeCounter) => {
      const sig = kp.sign(homeMessage({ signer: env.SIGNER_ACCOUNT, counter: c, method: 'POST', path, body: new TextEncoder().encode(raw) })).signature;
      return encodeHomeIdentity({ jwt, key: pub, expiresAtMs, salt, counter: c, sig: Uint8Array.from(sig) });
    },
  };
}
/** POST to Home's route with a live Home sign-in (`as`, or the one given in `home`). */
async function homeSend(
  body: unknown,
  o: { path?: string; env?: Partial<typeof env>; origin?: string | null; signedPath?: string; as?: 'other' | 'google' | 'email'; home?: HomeKey; ip?: string; counter?: number } = {},
): Promise<Response> {
  const path = o.path ?? HOME_LINK_RETIRE_CANCEL_ENDPOINT;
  const raw = JSON.stringify(body);
  const home = o.home ?? (await homeKey(o.as ?? 'other'));
  const header = home.header(o.signedPath ?? path, raw, o.counter);
  return call(path, { method: 'POST', rawBody: raw, headers: { ...(o.origin === null ? {} : { origin: o.origin ?? AUTH }), 'x-hana-home': header, 'content-type': 'application/json', 'cf-connecting-ip': o.ip ?? randomIp() }, env: o.env ?? onEnv() });
}
const SHARED = 'shared-client.apps.googleusercontent.com';

const sentOf = (method: string) => near.sent.filter((t) => t.method === method);
const refusal = async (r: Response): Promise<[number, unknown, unknown]> => {
  const b = await json(r);
  return [r.status, b.code, b.reason];
};

beforeEach(async () => {
  G = `1${uid().replace(/\D/gu, '').padEnd(12, '7').slice(0, 12)}`;
  scope = `s${uid()}`.toLowerCase().replace(/[^a-z0-9]/gu, '').slice(0, 60);
  passkey = es256Passkey();
  v7 = true;
  retirement = null;
  epoch = 3;
  asked = [];
  issuerStatus = 202;
  near = withEmail(chain({ [OWN]: scope }, { shared: [SHARED] }), [scope]);
  const scopeFor = near.views.scope_for_client!;
  near.views.scope_for_client = (a) => (a.provider === 'passkey' ? (a.aud === passkeyAud(scope) ? scope : null) : scopeFor(a));
  near.views.get_passkey_config = () => ({ origins: [[RP_ID, RP_ORIGIN]], pending_origins: [] });
  near.views.get_passkey = (a) => (`${a.cred as string}:${a.key_id as string}` === recordKey(passkey) ? { alg: passkey.alg, key: hex(passkey.key) } : null);
  const config = near.views.get_config!;
  near.views.get_config = () => ({ ...(config({}) as Json), ...(v7 ? { retire_delay_ms: WEEK, pending_retire_delay: null } : {}) });
  const account = near.views.get_account!;
  near.views.get_account = (a) => {
    const v = account(a) as Json | null;
    return v && v7 ? { ...v, retirement } : v;
  };
  const identity = near.views.get_identity!;
  near.views.get_identity = (a) => ({ ...(identity(a) as Json), ...(v7 ? { retirement } : {}) });
  near.contract.retire_root = () => Date.now() + WEEK;
  near.contract.cancel_retire_root = () => null;
  near.install();
  app = await seedApp({ scope });
  wallet();
});
afterEach(() => vi.restoreAllMocks());

describe('off: the switch off, or a contract before layout v7', () => {
  const paths = [LINK_RETIRE_ENDPOINT, LINK_RETIRE_CANCEL_ENDPOINT, HOME_LINK_RETIRE_CANCEL_ENDPOINT, HOME_LINK_RETIRE_ENDPOINT];

  /** Every method on every path answers exactly what an unknown path answers. */
  async function expectNoRoutes(bindings: Partial<typeof env>): Promise<void> {
    for (const method of ['POST', 'OPTIONS', 'GET']) {
      const unknown = await call('/v1/link/nothing-here', { method, headers: hanaHeaders(app), ...(method === 'POST' ? { body: {} } : {}), env: bindings });
      const want = { status: unknown.status, body: noId(await unknown.text()), cors: unknown.headers.get('access-control-allow-origin'), allow: unknown.headers.get('allow') };
      expect(want.status).toBe(404);
      for (const path of paths) {
        const salt = newSalt();
        const body = { jwt: await proofOf('google', { salt, action: ACTION[path]! }), epoch, salt, ...(path === HOME_LINK_RETIRE_CANCEL_ENDPOINT || path === HOME_LINK_RETIRE_ENDPOINT ? { scopeId: scope } : {}) };
        const r = await call(path, { method, headers: hanaHeaders(app), ...(method === 'POST' ? { body } : {}), env: bindings });
        expect({ status: r.status, body: noId(await r.text()), cors: r.headers.get('access-control-allow-origin'), allow: r.headers.get('allow') }, `${method} ${path}`).toEqual(want);
      }
    }
    // A real request too: a valid proof from the vault, and Home's cancel with a live Home sign-in.
    expect((await send(LINK_RETIRE_ENDPOINT, 'google', { env: bindings })).status).toBe(404);
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey', { env: bindings })).status).toBe(404);
    const salt = newSalt();
    expect((await homeSend({ jwt: await proofOf('passkey', { salt, action: CANCEL_RETIRE_ROOT_ACTION }), epoch, salt, scopeId: scope }, { env: bindings })).status).toBe(404);
    // Home's request, with a live Home sign-in of the wallet's Google backup and its fresh proof (D1042).
    const askSalt = newSalt();
    expect((await homeSend({ jwt: await proofOf('google', { salt: askSalt, aud: SHARED }), epoch, salt: askSalt, scopeId: scope }, { env: bindings, as: 'google', path: HOME_LINK_RETIRE_ENDPOINT })).status).toBe(404);
  }

  it('with PASSKEYS off (every generated config) the four paths are unknown paths: nothing is read from the chain, relayed or sent', async () => {
    retirement = waiting();
    fresh();
    for (const bindings of [emailEnv(), { ...emailEnv(), PASSKEYS: '1' }, { ...emailEnv(), PASSKEYS: 'ON' }] as Partial<typeof env>[]) {
      near.viewCalls.length = 0;
      await expectNoRoutes({ ...bindings, EMAIL_ISSUER: issuer });
      // Not even get_config: the switch is asked first.
      expect(near.viewCalls).toEqual([]);
    }
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
    expect(usageOf(app.id)).toEqual([]);
    expect(await removalOn({ ...env, PASSKEYS: 'off' })).toBe(false);
  });

  it('with PASSKEYS on and a contract of layout v5 or v6 (no retire_delay_ms) the same: only the cached get_config is read', async () => {
    v7 = false;
    fresh();
    near.viewCalls.length = 0;
    await expectNoRoutes(onEnv());
    expect(new Set(near.viewCalls.map((v) => v.method))).toEqual(new Set(['get_config']));
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
    expect(usageOf(app.id)).toEqual([]);
    expect(await removalOn({ ...env, PASSKEYS: 'on' })).toBe(false);
    expect((await getConfig(env)).retire_delay_ms).toBeNull();
  });

  it('on a v5 contract the link routes that exist answer as before, and a session that is gone is unknown_session with no new field', async () => {
    v7 = false;
    near.contract.cancel_link = () => null;
    near.identities.set(`email#${E}`, { status: 'pending', opened: false, root: { provider: 'passkey', sub: passkey.sub } });
    near.accounts.set(`passkey#${passkey.sub}`, { root: { provider: 'passkey', sub: passkey.sub }, members: [{ provider: 'email', sub: E, active: false }], epoch });
    fresh();
    const salt = newSalt();
    const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, 'cancel', fromHex(rootIk()), fromHex(ikOf('email')), epoch, Uint8Array.from(salt));
    const r = await call('/v1/link/cancel', { headers: hanaHeaders(app), body: { jwt: await emailToken({ aud: emailAud(scope), sub: E, nonce }), memberKey: ikOf('email'), epoch, salt }, env: onEnv() });
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
    expect(await json(r)).toEqual({ result: null, nearTx: expect.any(String), requestId: expect.any(String) });
    // A revoked session: absent to get_session, its key still taken. Before v7 the answer has no flag and asks nothing more.
    const key = newSessionKey();
    near.sessions.set(JSON.stringify(key), { path: `${scope}#google#${G}#0`, scope_id: scope, expires_at_ms: Date.now() + 3_600_000, max_uses: 5, used: 1, revoked: true });
    near.viewCalls.length = 0;
    const check = await precheckSessionUse(env, scope, 'derive_key', key, 2);
    expect(check.rejection).toEqual({ status: 404, code: 'unknown_session', error: 'Unknown or expired session' });
    expect(near.viewCalls.map((v) => v.method)).not.toContain('session_key_in_use');
  });

  it('the config read fails with the switch on: 502, nothing relayed', async () => {
    near.views.get_config = () => {
      throw new Error('down');
    };
    fresh();
    const r = await send(LINK_RETIRE_ENDPOINT, 'google');
    expect([r.status, (await json(r)).code]).toEqual([502, 'near_unavailable']);
    expect(near.sent).toEqual([]);
  });
});

describe('POST /v1/link/retire', () => {
  // Hour and UTC-day windows (the requests' and the cancels' counts, the alarm's): start each test a second into a
  // minute that isn't its hour's last (helpers.ts startOfMinuteClock), so none is split across two windows.
  beforeEach(startOfMinuteClock);
  it('a Google backup asks: one retire_root from the session pool with the proof’s exact arguments; the issuer is told once; the shares end', async () => {
    const salt = newSalt();
    const jwt = await proofOf('google', { salt });
    const r = await send(LINK_RETIRE_ENDPOINT, 'google', { jwt, salt });
    const b = await json(r);
    expect(r.status, JSON.stringify(b)).toBe(200);
    expect(b).toEqual({ result: { effectiveAtMs: expect.any(Number) }, nearTx: expect.any(String), requestId: expect.any(String) });
    expect(near.sent).toHaveLength(1);
    const tx = near.sent[0]!;
    expect([tx.receiverId, tx.method]).toEqual([env.SIGNER_ACCOUNT, 'retire_root']);
    expect(tx.args).toEqual({ scope_id: scope, jwt, epoch, salt });
    expect(sessionKeys).toContain(tx.publicKey);
    expect(BigInt(tx.gas)).toBe(BigInt(DEFAULT_GAS_TGAS.retire_root) * 10n ** 12n);
    // The issuer: one request through the binding, naming the scope and the root passkey only. No address, no
    // member, no token; no client address (the issuer answers no request that carries one).
    expect(asked).toEqual([{ url: 'https://email-issuer.internal/v1/email/removal-notice', method: 'POST', headers: { 'content-type': 'application/json' }, body: { scopeId: scope, rootSub: passkey.sub } }]);
    expect(usageOf(app.id).map((e) => [e.endpoint, e.outcome, e.relayed])).toEqual([['link_unlink', 'ok', true]]);
  });

  it('D1162: a request that succeeded leaves its due time for the cron (one row per wallet, the contract’s time); a refused one, or a cancel, writes none', async () => {
    const rowsOf = () => env.DB.prepare('SELECT scope_id, root_ik, provider, sub, due_at, next_check_at, state FROM passkey_removals WHERE scope_id = ?1').bind(scope).all();
    const dueAt = Date.now() + WEEK + 123;
    near.contract.retire_root = () => {
      throw new Error('A removal is already waiting');
    };
    expect((await send(LINK_RETIRE_ENDPOINT, 'google')).status).toBe(422);
    expect((await rowsOf()).results).toEqual([]);
    near.contract.retire_root = () => dueAt;
    fresh();
    const r = await send(LINK_RETIRE_ENDPOINT, 'google');
    expect(await json(r)).toMatchObject({ result: { effectiveAtMs: dueAt } });
    expect((await rowsOf()).results).toEqual([{ scope_id: scope, root_ik: rootIk(), provider: 'passkey', sub: passkey.sub, due_at: dueAt, next_check_at: dueAt, state: 'waiting' }]);
    retirement = waiting();
    fresh();
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200);
    expect((await rowsOf()).results).toHaveLength(1);
    // A D1 failure on the write is logged and changes no answer (the shares then end at their own limits, as before).
    retirement = null;
    passkey = es256Passkey();
    wallet();
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l));
    const real = env.DB;
    const db = new Proxy(real, { get: (t, k) => (k === 'prepare' ? (q: string) => (q.includes('passkey_removals') ? { bind: () => ({ run: () => Promise.reject(new Error('D1 down')) }) } : t.prepare(q)) : Reflect.get(t, k).bind?.(t) ?? Reflect.get(t, k)) });
    const failed = await send(LINK_RETIRE_ENDPOINT, 'google', { env: { ...onEnv(), DB: db as D1Database } });
    expect(failed.status).toBe(200);
    expect(lines.some((l) => l.includes('passkey_removal_record_failed'))).toBe(true);
  });

  it('an email backup asks, and the passkey itself asks with its ordinary proof (sent on exactly as it came)', async () => {
    expect((await send(LINK_RETIRE_ENDPOINT, 'email')).status).toBe(200);
    const salt = newSalt();
    const jwt = await proofOf('passkey', { salt });
    const r = await send(LINK_RETIRE_ENDPOINT, 'passkey', { jwt, salt });
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
    expect(sentOf('retire_root').map((t) => t.args.jwt)).toEqual([expect.any(String), jwt]);
    expect(jwt.startsWith('passkey:')).toBe(true);
    expect(asked).toHaveLength(2);
  });

  it('is not gated on the app naming passkey in login_methods (a sign-in is, P5-a): the passkey asks from an app with Google alone', async () => {
    const row = await env.DB.prepare('SELECT login_methods FROM apps WHERE id = ?1').bind(app.id).first<{ login_methods: string }>();
    expect(row!.login_methods).toBe('google');
    const salt = newSalt();
    const jwt = await proofOf('passkey', { salt });
    const r = await send(LINK_RETIRE_ENDPOINT, 'passkey', { jwt, salt });
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
    expect(sentOf('retire_root').map((t) => t.args.jwt)).toEqual([jwt]);
  });

  it('a registering proof, a hana-home proof, a proof for another scope and a broken signature are refused before anything is relayed', async () => {
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey', { form: 'registering' }))).toEqual([422, 'link_refused', 'registering_proof']);
    for (const endpoint of [LINK_RETIRE_ENDPOINT, LINK_RETIRE_CANCEL_ENDPOINT]) {
      retirement = endpoint === LINK_RETIRE_CANCEL_ENDPOINT ? waiting() : null;
      fresh();
      expect((await refusal(await send(endpoint, 'passkey', { aud: 'hana-home' }))).slice(0, 2), endpoint).toEqual([403, 'scope_mismatch']);
      expect((await refusal(await send(endpoint, 'passkey', { aud: passkeyAud('otherscope') }))).slice(0, 2)).toEqual([403, 'scope_mismatch']);
    }
    const salt = newSalt();
    const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, RETIRE_ROOT_ACTION, fromHex(rootIk()), fromHex(rootIk()), epoch, Uint8Array.from(salt));
    const broken = await proofFor(passkey, scope, b64uBytes(nonce), { form: 'ordinary', breakSignature: true });
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey', { jwt: broken, salt }))).slice(0, 2)).toEqual([401, 'invalid_passkey_proof']);
    // A passkey the chain has no record of.
    const stranger = es256Passkey();
    const unknown = await proofFor(stranger, scope, b64uBytes(nonce), { form: 'ordinary' });
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey', { jwt: unknown, salt }))).slice(0, 2)).toEqual([409, 'passkey_not_set_up']);
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('a proof made for the other action, another epoch, another salt or another root is a nonce mismatch', async () => {
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { action: CANCEL_RETIRE_ROOT_ACTION }))).toEqual([422, 'link_refused', 'link_mismatch']);
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey', { action: CANCEL_RETIRE_ROOT_ACTION }))).toEqual([422, 'link_refused', 'link_mismatch']);
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'email', { root: 'ab'.repeat(32) }))).toEqual([422, 'link_refused', 'link_mismatch']);
    const salt = newSalt();
    const jwt = await proofOf('google', { salt });
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { jwt, salt: newSalt() }))).toEqual([422, 'link_refused', 'link_mismatch']);
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { jwt, salt, body: { jwt, epoch: epoch + 1, salt } }))).toEqual([422, 'link_refused', 'link_mismatch']);
    // The right nonce for an epoch that is not the account's.
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { epoch: epoch + 1 }))).toEqual([422, 'link_refused', 'stale_epoch']);
    expect(near.sent).toEqual([]);
  });

  it('the contract’s rules, from the chain now, each refused before a relay', async () => {
    // A backup still waiting can't ask.
    wallet({ google: 'pending' });
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'google'))).slice(0, 2)).toEqual([409, 'link_pending']);
    // No active backup: the wallet keeps one sign-in.
    wallet({ google: 'pending', email: 'none' });
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey'))).toEqual([422, 'link_refused', 'last_sign_in']);
    wallet({ google: 'none', email: 'none' });
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey'))).toEqual([422, 'link_refused', 'last_sign_in']);
    // One is already waiting; one is in force.
    wallet();
    retirement = waiting();
    fresh();
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'email'))).toEqual([422, 'link_refused', 'removal_waiting']);
    retirement = waiting('google', true);
    fresh();
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'email'))).slice(0, 2)).toEqual([409, 'sign_in_removed']);
    expect((await refusal(await send(LINK_RETIRE_CANCEL_ENDPOINT, 'email'))).slice(0, 2)).toEqual([409, 'sign_in_removed']);
    // A wallet whose root is not a passkey; a sign-in that is in no account with a passkey root.
    retirement = null;
    near.identities.set(`google#${G}`, { status: 'own', opened: true });
    near.accounts.set(`google#${G}`, { root: { provider: 'google', sub: G }, members: [{ provider: 'email', sub: E, active: true }], epoch });
    fresh();
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { root: ikOf('google') }))).toEqual([422, 'link_refused', 'not_a_passkey']);
    near.accounts.delete(`google#${G}`);
    near.identities.delete(`google#${G}`);
    fresh();
    expect(await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { root: ikOf('google'), epoch: 0 }))).toEqual([422, 'link_refused', 'not_a_passkey']);
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('the body is exactly {jwt, epoch, salt}; only Journear’s own pages may call, with the app’s key', async () => {
    const salt = newSalt();
    const jwt = await proofOf('google', { salt });
    for (const body of [{}, { jwt, epoch }, { jwt, epoch, salt, memberKey: rootIk() }, { jwt: 'x', epoch, salt }, { jwt, epoch: -1, salt }, { jwt, epoch, salt: [1, 2] }]) {
      expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { body }))).slice(0, 2)).toEqual([400, 'bad_request']);
    }
    expect(toRemovalBody({ jwt, epoch, salt }, false)).toEqual({ jwt, epoch, salt });
    expect(toRemovalBody({ jwt, epoch, salt, scopeId: scope }, true)).toEqual({ error: 'jwt must be a passkey proof' });
    // A partner page, and no key.
    const partner = await call(LINK_RETIRE_ENDPOINT, { headers: { 'x-hana-key': app.key, origin: 'https://wallet.example.com' }, body: { jwt, epoch, salt }, env: onEnv() });
    expect([partner.status, (await json(partner)).code]).toEqual([403, 'origin_not_allowed']);
    const noKey = await call(LINK_RETIRE_ENDPOINT, { headers: { origin: AUTH }, body: { jwt, epoch, salt }, env: onEnv() });
    expect([noKey.status, (await json(noKey)).code]).toEqual([401, 'missing_key']);
    const get = await call(LINK_RETIRE_ENDPOINT, { method: 'GET', headers: hanaHeaders(app), env: onEnv() });
    expect(get.status).toBe(405);
    const preflight = await call(LINK_RETIRE_ENDPOINT, { method: 'OPTIONS', headers: { origin: AUTH, 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-hana-key,content-type' }, env: onEnv() });
    expect(preflight.status).toBe(204);
    expect(near.sent).toEqual([]);
  });

  it('one relay per proof; a wallet’s requests are limited, its cancels never by that window', async () => {
    const salt = newSalt();
    const jwt = await proofOf('google', { salt });
    expect((await send(LINK_RETIRE_ENDPOINT, 'google', { jwt, salt })).status).toBe(200);
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { jwt, salt }))).slice(0, 2)).toEqual([409, 'link_in_flight']);
    for (let i = 1; i < REMOVALS_PER_ROOT_HOUR; i++) expect((await send(LINK_RETIRE_ENDPOINT, i % 2 ? 'email' : 'passkey')).status).toBe(200);
    const over = await send(LINK_RETIRE_ENDPOINT, 'google');
    expect([over.status, (await json(over)).error]).toEqual([429, 'Rate limit exceeded (removal requests per wallet per hour)']);
    expect(over.headers.get('retry-after')).toMatch(/^\d+$/u);
    expect(sentOf('retire_root')).toHaveLength(REMOVALS_PER_ROOT_HOUR);
    // The refused request's proof is not left claimed, and a cancel still goes through.
    retirement = waiting();
    fresh();
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
    expect(sentOf('cancel_retire_root')).toHaveLength(1);
  });

  // Security review of PR 332, finding 6: whoever keeps asking for removals (or anyone else) must not be able to hold
  // a cancel shut. Each case fills something a cancel used to pass through, and the cancel still goes.
  it('a cancel is not held by the shared link-change window, the app’s staff stop, or the app’s open relays; a request is by each', async () => {
    // The account's shared link-change window, full (link cancels, unlinks and removal requests fill it).
    const shared = linkRootWindow(scope, rootIk(), false);
    for (let i = 0; i < LINK_CHANGES_PER_ROOT_MINUTE; i++) expect((await limiter(env, shared.subject).hit(shared.limits, Date.now())).ok).toBe(true);
    const held = await send(LINK_RETIRE_ENDPOINT, 'google');
    expect([held.status, (await json(held)).error]).toEqual([429, 'Rate limit exceeded (link changes per account per minute)']);
    retirement = waiting();
    fresh();
    for (const who of ['google', 'email', 'passkey'] as const) expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, who)).status, who).toBe(200);
    expect(sentOf('cancel_retire_root')).toHaveLength(3);
    for (let i = 0; i < LINK_CHANGES_PER_ROOT_MINUTE; i++) await limiter(env, shared.subject).unhit(shared.limits, Date.now());

    // The app's staff stop of passkey relays: a passkey's request is refused, its cancel is not.
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, ?2, 5)').bind(app.id, Date.now()).run();
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
    retirement = null;
    fresh();
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'passkey'))).slice(0, 2)).toEqual([503, 'passkey_relays_stopped']);
    await env.DB.prepare('DELETE FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).run();

    // Every open-relay slot of the app taken (other wallets' sign-ins): a passkey's request waits, its cancel does not.
    for (let i = 0; i < PASSKEY_OPEN.perApp; i++) expect(await limiter(env, passkeyOpenLimiterKey(app.id)).lease(PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN.perApp, `held_${i}`, Date.now() + PASSKEY_OPEN_LEASE_MS, Date.now())).toBe(true);
    const busy = await send(LINK_RETIRE_ENDPOINT, 'passkey');
    expect([busy.status, (await json(busy)).reason]).toEqual([429, 'passkey_busy']);
    retirement = waiting();
    fresh();
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
    expect(sentOf('cancel_retire_root')).toHaveLength(5);
    expect(sentOf('retire_root')).toHaveLength(0);
  });

  it('a cancel is counted per waiting removal and epoch, and counts nowhere a request counts', async () => {
    retirement = waiting();
    fresh();
    for (let i = 0; i < CANCELS_PER_REMOVAL; i++) expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200);
    const over = await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google');
    expect([over.status, (await json(over)).error]).toEqual([429, 'Rate limit exceeded (cancels of this removal by this sign-in per day)']);
    expect(over.headers.get('retry-after')).toMatch(/^\d+$/u);
    expect(sentOf('cancel_retire_root')).toHaveLength(CANCELS_PER_REMOVAL);
    // The same removal after the account's epoch moved: counted from zero (a cancel made for the old epoch can only
    // have failed on chain, and must not stand in the way of one made for the new).
    epoch += 1;
    wallet();
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
    // The cancels took nothing from the shared window or the requests' own: a request still goes.
    retirement = null;
    fresh();
    expect((await send(LINK_RETIRE_ENDPOINT, 'google')).status).toBe(200);
  });

  // Re-review of PR 332: whoever holds a backup sends removals straight to the contract (no API limit) and bursts good
  // cancels through the API each time. With a count per wallet (20 a minute, 200 a day) that used the wallet's cancels
  // up, and one more removal left the owner's cancel refused for up to a day: longer than sandbox-dev's 10-minute wait.
  it('bursts of good cancels of earlier removals never leave a later removal’s cancel refused', async () => {
    const t0 = Date.now() - 3_600_000;
    for (let n = 0; n < 45; n++) {
      // A new removal on chain (its own time), then the burst: every cancel the API will take for it.
      retirement = { ...waiting(), requested_at_ms: t0 + n };
      fresh();
      for (let i = 0; i < CANCELS_PER_REMOVAL; i++) expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200);
      expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(429);
    }
    expect(sentOf('cancel_retire_root')).toHaveLength(45 * CANCELS_PER_REMOVAL);
    // One more removal: the owner's cancel goes, by passkey or by the other backup.
    retirement = { ...waiting(), requested_at_ms: t0 + 1000 };
    fresh();
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'email')).status).toBe(200);
    // About 700 requests: 2 s on a quiet machine, but it ran past 30 s under a loaded `pnpm verify` (2026-12-11), and the
    // retry then met the first try's counts (429). A longer limit, not a retry, is the fix.
  }, 120_000);

  // Security review of PR 334: a cancel the API accepts can be refused by the contract with the removal left waiting
  // (a token just past its `exp`, inside the API's tolerated clock skew; any difference between the two checks). With
  // one count for the removal, five of those by whoever holds one sign-in left every other sign-in's cancel refused.
  it('five cancels by one sign-in that the contract refuses leave the other sign-ins’ cancels free', async () => {
    retirement = waiting();
    fresh();
    near.contract.cancel_retire_root = () => {
      throw new Error('Token expired');
    };
    for (let i = 0; i < CANCELS_PER_REMOVAL; i++) {
      const r = await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google');
      expect(r.status, `refused on chain ${i}`).toBeGreaterThanOrEqual(400);
      expect(r.status).not.toBe(429);
    }
    expect(sentOf('cancel_retire_root')).toHaveLength(CANCELS_PER_REMOVAL);
    // Executed and refused: counted, for that sign-in only.
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(429);
    near.contract.cancel_retire_root = () => null;
    // The removal still waits at the same epoch: the passkey's cancel, and the other backup's, are relayed.
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'email')).status).toBe(200);
    expect(sentOf('cancel_retire_root')).toHaveLength(CANCELS_PER_REMOVAL + 2);
  });

  it('a cancel that was certainly not executed is not counted; a refused one is not counted either', async () => {
    retirement = waiting();
    fresh();
    // No relayer key: the relay is not sent.
    for (let i = 0; i < CANCELS_PER_REMOVAL + 2; i++) {
      const r = await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google', { env: { ...onEnv(), RELAYER_KEYS: '' } });
      expect([r.status, (await json(r)).code]).toEqual([503, 'relayer_unconfigured']);
    }
    expect(sentOf('cancel_retire_root')).toHaveLength(0);
    for (let i = 0; i < CANCELS_PER_REMOVAL; i++) expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200);
    // Refused hits count nothing: after many of them the count is still exactly the limit.
    for (let i = 0; i < 3; i++) expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(429);
    const subject = `retire-cancel:${scope}:${rootIk()}:${retirement.requested_at_ms}:${epoch}:${ikOf('google')}`;
    const limits = [{ name: 'day', windowMs: 86_400_000, max: CANCELS_PER_REMOVAL }];
    await limiter(env, subject).unhit(limits, Date.now());
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200);
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(429);
  });

  it('what still refuses a cancel by passkey is the caller’s own address: its block after refused proofs; a backup’s token is not held by it', async () => {
    retirement = waiting();
    fresh();
    const ip = '203.0.113.77';
    await limiter(env, ipKey(new Request('https://api.test/', { headers: { 'cf-connecting-ip': ip } }))).reserve('passkey-mismatch-block', Date.now() + 60_000, Date.now());
    expect((await refusal(await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey', { ip }))).slice(0, 2)).toEqual([429, 'rate_limited']);
    expect(sentOf('cancel_retire_root')).toHaveLength(0);
    // The same passkey from another address, and a backup from the blocked one, both stop the removal.
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google', { ip })).status).toBe(200);
    expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200);
  });

  it('the contract’s refusals come back as answers; nothing is asked of the issuer for a request that failed', async () => {
    const cases: [string, number, string, string | undefined][] = [
      ['A removal is already waiting', 422, 'contract_rejected', 'removal_waiting'],
      ['A wallet must keep one sign-in', 422, 'contract_rejected', 'last_sign_in'],
      ['Only a passkey can be removed from its wallet', 422, 'contract_rejected', 'not_a_passkey'],
      ['A registering proof is not accepted here', 422, 'contract_rejected', 'registering_proof'],
      ['This sign-in was removed from its wallet', 409, 'sign_in_removed', undefined],
      ['Wrong epoch', 422, 'contract_rejected', 'stale_epoch'],
    ];
    for (const [text, status, code, reason] of cases) {
      // A wallet of its own each time: a refused request still counts in its wallet's window.
      passkey = es256Passkey();
      wallet();
      near.contract.retire_root = () => {
        throw new Error(text);
      };
      const r = await send(LINK_RETIRE_ENDPOINT, 'google');
      const b = await json(r);
      expect([r.status, b.code, b.reason], text).toEqual([status, code, reason]);
    }
    near.contract.cancel_retire_root = () => {
      throw new Error('No removal is waiting');
    };
    retirement = waiting();
    fresh();
    expect(await refusal(await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google'))).toEqual([422, 'contract_rejected', 'no_removal']);
    expect(asked).toEqual([]);
    const cut = signerPanic(env, { ok: false, status: 422, code: 'contract_rejected', error: 'Smart contract panicked: This session was opened before a sign-in was removed, sign in again', executor: env.SIGNER_ACCOUNT } as never);
    expect(cut).toEqual({ status: 409, body: { error: expect.stringContaining('sign in again'), code: 'session_cut_off' } });
    // A failure in another account's receipt is not read as the signer's.
    expect(receiptFailure('mpc.test.near', 'A removal is already waiting')).toBeDefined();
  });

  it('a notice that can’t be asked for never fails the removal: no binding, an issuer that refuses, an issuer that throws', async () => {
    const { EMAIL_ISSUER: _none, ...unbound } = onEnv();
    expect((await send(LINK_RETIRE_ENDPOINT, 'google', { env: unbound })).status).toBe(200);
    issuerStatus = 404;
    expect((await send(LINK_RETIRE_ENDPOINT, 'email')).status).toBe(200);
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await tellIssuer({ ...env, EMAIL_ISSUER: { fetch: async () => Promise.reject(new Error('down')) } as unknown as Fetcher }, scope, passkey.sub, { requestId: 'r1', endpoint: LINK_RETIRE_ENDPOINT });
    await tellIssuer({ ...env }, scope, passkey.sub, { requestId: 'r2', endpoint: LINK_RETIRE_ENDPOINT });
    expect(lines.map((l) => (JSON.parse(l) as Json).code)).toEqual(['issuer_unreachable', 'no_issuer_binding']);
    // The log names no passkey.
    expect(lines.join('\n')).not.toContain(passkey.sub);
    expect(sentOf('retire_root')).toHaveLength(2);
  });

  it('nothing in a log line names a proof, a sub or an identity key', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(String(l)));
    const salt = newSalt();
    const jwt = await proofOf('passkey', { salt });
    expect((await send(LINK_RETIRE_ENDPOINT, 'passkey', { jwt, salt })).status).toBe(200);
    expect((await send(LINK_RETIRE_ENDPOINT, 'google', { epoch: 9 })).status).toBe(422);
    const all = lines.join('\n');
    for (const secret of [jwt, jwt.slice(8, 60), passkey.sub, G, E, rootIk(), ikOf('google'), ikOf('email')]) expect(all).not.toContain(secret);
    expect(all).toContain('"event":"removal_notice_asked"');
  });
});

describe('POST /v1/link/retire/cancel', () => {
  it('the passkey, or any active backup, cancels a waiting removal: one cancel_retire_root; the issuer is not asked', async () => {
    retirement = waiting('google');
    fresh();
    for (const who of ['passkey', 'email', 'google'] as const) {
      const salt = newSalt();
      const jwt = await proofOf(who, { salt, action: CANCEL_RETIRE_ROOT_ACTION });
      const r = await send(LINK_RETIRE_CANCEL_ENDPOINT, who, { jwt, salt });
      const b = await json(r);
      expect(r.status, JSON.stringify(b)).toBe(200);
      expect(b).toEqual({ result: null, nearTx: expect.any(String), requestId: expect.any(String) });
      expect(near.sent.at(-1)!.args).toEqual({ scope_id: scope, jwt, epoch, salt });
    }
    expect(sentOf('cancel_retire_root')).toHaveLength(3);
    expect(sentOf('retire_root')).toEqual([]);
    expect(asked).toEqual([]);
    expect(usageOf(app.id).map((e) => e.endpoint)).toEqual(['link_cancel', 'link_cancel', 'link_cancel']);
  });

  it('nothing waiting, a retire-root proof, a waiting backup: refused before a relay', async () => {
    expect(await refusal(await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey'))).toEqual([422, 'link_refused', 'no_removal']);
    retirement = waiting();
    fresh();
    expect(await refusal(await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey', { action: RETIRE_ROOT_ACTION }))).toEqual([422, 'link_refused', 'link_mismatch']);
    wallet({ email: 'pending' });
    expect((await refusal(await send(LINK_RETIRE_CANCEL_ENDPOINT, 'email'))).slice(0, 2)).toEqual([409, 'link_pending']);
    expect(near.sent).toEqual([]);
  });
});

describe('POST /v1/home/link/retire/cancel', () => {
  const homeBody = async (o: ProofOpts = {}): Promise<{ jwt: string; epoch: number; salt: number[]; scopeId: string }> => {
    const salt = o.salt ?? newSalt();
    return { jwt: await proofOf('passkey', { ...o, salt, action: o.action ?? CANCEL_RETIRE_ROOT_ACTION }), epoch: o.epoch ?? epoch, salt, scopeId: scope };
  };

  it('the cancel a window sends is the cancel Home sends: the shared vector’s nonce, the passkey’s proof for passkey:<scope>, relayed as it came', async () => {
    // Vector 3 (the passkey cancels): the API's nonce builder gives its bytes for its inputs.
    const i = vectors.inputs;
    const v3 = vectors.removal.find((v) => v.action === CANCEL_RETIRE_ROOT_ACTION && v.by !== 'token')!;
    const built = await linkChangeNonce(i.signer, i.scope_id, CANCEL_RETIRE_ROOT_ACTION, fromHex(i.root.ik_hex), fromHex(v3.actor_ik_hex), i.epoch, fromHex(i.salt_hex));
    expect(hex(b64uBytes(built))).toBe(v3.nonce_hex);
    expect(v3.actor_ik_hex).toBe(i.root.ik_hex);
    expect(i.aud).toBe(passkeyAud(i.scope_id));

    retirement = waiting('google');
    fresh();
    const body = await homeBody();
    // Two Home sign-ins of the same person, one after the other (the second after the first's answer was lost, say).
    for (const again of [false, true]) {
      const r = await homeSend(again ? await homeBody() : body);
      const b = await json(r);
      expect(r.status, JSON.stringify(b)).toBe(200);
      expect(b).toEqual({ result: null, nearTx: expect.any(String), sharesRevoked: true, requestId: expect.any(String) });
    }
    expect(sentOf('cancel_retire_root')).toHaveLength(2);
    const tx = sentOf('cancel_retire_root')[0]!;
    expect(tx.args).toEqual({ scope_id: scope, jwt: body.jwt, epoch, salt: body.salt });
    expect(sessionKeys).toContain(tx.publicKey);
    expect(POOL_METHODS.home).toEqual(['create_session_and_derive']);
    expect(asked).toEqual([]);
    // Journear's own org, a scope and no app.
    const events = ledger.events.filter((e) => e.scope_id === scope && e.app_id === null);
    expect(events.map((e) => [e.endpoint, e.org_id, e.outcome, e.relayed])).toEqual([
      ['home_link_cancel', HANA, 'ok', true],
      ['home_link_cancel', HANA, 'ok', true],
    ]);
  });

  // D1042 (the Tech Lead, 2026-12-11) gave Home a request route of its own, `POST /v1/home/link/retire` (below). What
  // this test still holds: the cancel route never asks, and the passkey's own proof never asks through Home.
  it('Home’s cancel route never asks for a removal, and the passkey’s retire-root proof is not a request Home takes', async () => {
    const ask = await homeBody({ action: RETIRE_ROOT_ACTION });
    // Home's request route takes a backup's token only: the passkey's proof is not a body it reads.
    expect((await refusal(await homeSend(ask, { path: HOME_LINK_RETIRE_ENDPOINT, as: 'google' }))).slice(0, 2)).toEqual([400, 'bad_request']);
    // The nonce is judged first, as the contract does: a proof for the other action is never this route's.
    expect(await refusal(await homeSend(ask))).toEqual([422, 'link_refused', 'link_mismatch']);
    retirement = waiting();
    fresh();
    expect(await refusal(await homeSend(await homeBody({ action: RETIRE_ROOT_ACTION })))).toEqual([422, 'link_refused', 'link_mismatch']);
    expect(near.sent).toEqual([]);
  });

  it('a hana-home proof, a token, a registering proof, another origin and a missing Home sign-in are refused', async () => {
    retirement = waiting();
    fresh();
    // A proof for Home's own audience never passes (403, never 401: Home's own sign-in has not ended).
    expect((await refusal(await homeSend(await homeBody({ aud: 'hana-home' })))).slice(0, 2)).toEqual([403, 'scope_mismatch']);
    const expired = await proofFor(passkey, scope, new Uint8Array(32), { form: 'ordinary', expiresAtMs: Date.now() - 1000 });
    expect((await refusal(await homeSend({ jwt: expired, epoch, salt: newSalt(), scopeId: scope }))).slice(0, 2)).toEqual([403, 'invalid_passkey_proof']);
    // A backup's token is not what Home sends.
    const salt = newSalt();
    expect((await refusal(await homeSend({ jwt: await proofOf('google', { salt, action: CANCEL_RETIRE_ROOT_ACTION }), epoch, salt, scopeId: scope }))).slice(0, 2)).toEqual([400, 'bad_request']);
    expect(await refusal(await homeSend(await homeBody({ form: 'registering' })))).toEqual([422, 'link_refused', 'registering_proof']);
    const body = await homeBody();
    expect((await refusal(await homeSend({ jwt: body.jwt, epoch, salt: body.salt }))).slice(0, 2)).toEqual([400, 'bad_request']);
    expect((await refusal(await homeSend(body, { origin: 'https://wallet.example.com' }))).slice(0, 2)).toEqual([403, 'origin_not_allowed']);
    // A Home signature made for another route does not open this one.
    expect((await homeSend(body, { signedPath: '/v1/home/link/cancel' })).status).toBe(401);
    const bare = await call(HOME_LINK_RETIRE_CANCEL_ENDPOINT, { method: 'POST', rawBody: JSON.stringify(body), headers: { origin: AUTH, 'content-type': 'application/json' }, env: onEnv() });
    expect(bare.status).toBe(401);
    expect(near.sent).toEqual([]);
  });
});

// The Tech Lead's decision of 2026-12-11 (D1042): Home's own route for a backup to ask, superseding D1005 question 6
// and D1028 question 9 (a). The person stands in for the app twice: the live Home sign-in, and a fresh token of the
// same identity over the `retire-root` nonce of one wallet.
describe('POST /v1/home/link/retire', () => {
  // Hour and UTC-day windows (the requests' and the cancels' counts, the alarm's): start each test a second into a
  // minute that isn't its hour's last (helpers.ts startOfMinuteClock), so none is split across two windows.
  beforeEach(startOfMinuteClock);
  /** A request's body as `who` (the wallet's Google backup on the shared client, or its email backup). */
  const askBody = async (who: 'google' | 'email' = 'google', o: ProofOpts = {}): Promise<{ jwt: string; epoch: number; salt: number[]; scopeId: string }> => {
    const salt = o.salt ?? newSalt();
    // An email proof is the issuer's Home route's own (its marked `jti`) unless a test says otherwise.
    return { jwt: await proofOf(who, { ...o, salt, action: o.action ?? RETIRE_ROOT_ACTION, ...(who === 'google' ? { aud: o.aud ?? SHARED } : { jti: o.jti ?? homeJti() }) }), epoch: o.epoch ?? epoch, salt, scopeId: o.scope ?? scope };
  };
  const ask = (body: unknown, o: Parameters<typeof homeSend>[1] = {}): Promise<Response> => homeSend(body, { path: HOME_LINK_RETIRE_ENDPOINT, as: 'google', ...o });
  /** The scope lets the shared Google client in (as every wallet Home offers this on). */
  beforeEach(() => {
    const scopeView = near.views.get_scope!;
    near.views.get_scope = (a) => {
      const v = scopeView(a) as Json | null;
      return v && a.scope_id === scope ? { ...v, allow_shared: true } : v;
    };
    near.exit = [['email', HOME_EMAIL_AUDIENCE]];
    fresh();
  });

  it('a Google backup asks: one retire_root from the session pool with the proof’s exact arguments, the shares ended, the issuer told once, Journear’s own org billed', async () => {
    // Vector 1 (a backup asks): the API's nonce builder gives its bytes for its inputs.
    const i = vectors.inputs;
    const v1 = vectors.removal.find((v) => v.action === RETIRE_ROOT_ACTION && v.by === 'token')!;
    expect(hex(b64uBytes(await linkChangeNonce(i.signer, i.scope_id, RETIRE_ROOT_ACTION, fromHex(i.root.ik_hex), fromHex(v1.actor_ik_hex), i.epoch, fromHex(i.salt_hex))))).toBe(v1.nonce_hex);

    const body = await askBody();
    const r = await ask(body);
    const b = await json(r);
    expect(r.status, JSON.stringify(b)).toBe(200);
    expect(b).toEqual({ result: { effectiveAtMs: expect.any(Number) }, nearTx: expect.any(String), sharesRevoked: true, requestId: expect.any(String) });
    expect(near.sent).toHaveLength(1);
    const tx = near.sent[0]!;
    expect([tx.receiverId, tx.method]).toEqual([env.SIGNER_ACCOUNT, 'retire_root']);
    expect(tx.args).toEqual({ scope_id: scope, jwt: body.jwt, epoch, salt: body.salt });
    expect(sessionKeys).toContain(tx.publicKey);
    expect(BigInt(tx.gas)).toBe(BigInt(DEFAULT_GAS_TGAS.retire_root) * 10n ** 12n);
    // The same notice the app's route asks for: the scope and the root passkey only.
    expect(asked).toEqual([{ url: 'https://email-issuer.internal/v1/email/removal-notice', method: 'POST', headers: { 'content-type': 'application/json' }, body: { scopeId: scope, rootSub: passkey.sub } }]);
    // Journear's own org, a scope and no app: no partner is named or billed.
    const events = ledger.events.filter((e) => e.scope_id === scope && e.app_id === null);
    // A kind of its own: a removal request is never recorded as a cancel (security review of PR 363, L1).
    expect(events.map((e) => [e.endpoint, e.org_id, e.outcome, e.relayed])).toEqual([['home_link_retire', HANA, 'ok', true]]);
    expect(usageOf(app.id)).toEqual([]);
  });

  it('an email proof must be one the issuer’s Home route minted: an app flow’s token, and every near miss of the mark, is refused before a relay (D1046)', async () => {
    // The very token an app's `link_change` code gives (the right audience, nonce, identity and epoch): only its `jti` differs.
    const unmarked = ['AAECAwQFBgcICQoLDA0ODw', `home-retire.${'A'.repeat(21)}`, `home-retire.${'A'.repeat(23)}`, `Home-retire.${'A'.repeat(22)}`, `home-retire:${'A'.repeat(22)}`, `x${homeJti()}`, 'home-retire.'];
    for (const jti of unmarked) {
      const r = await ask(await askBody('email', { jti }), { as: 'email' });
      expect(await refusal(r), jti).toEqual([403, HOME_PROOF_ONLY, undefined]);
    }
    // A token with no `jti` at all, or one that is not a string.
    for (const jti of [undefined, 7, null]) {
      const salt = newSalt();
      const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, RETIRE_ROOT_ACTION, fromHex(rootIk()), fromHex(ikOf('email')), epoch, Uint8Array.from(salt));
      const jwt = await emailToken({ aud: emailAud(scope), sub: E, nonce, jti });
      expect((await refusal(await ask({ jwt, epoch, salt, scopeId: scope }, { as: 'email' })))[0]).toBe(403);
    }
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
    expect(ledger.events.filter((e) => e.scope_id === scope && e.app_id === null)).toEqual([]);
    // The app's own route still takes its own token, behind the app's gate (unchanged).
    fresh();
    expect((await send(LINK_RETIRE_ENDPOINT, 'email')).status).toBe(200);
  });

  it('a token the issuer’s Home route minted is Home’s own: the app’s routes refuse it before a relay, behind every app gate (review of PR 366)', async () => {
    for (const endpoint of [LINK_RETIRE_ENDPOINT, LINK_RETIRE_CANCEL_ENDPOINT]) {
      fresh();
      // The app's own key, origin and gate, a genuine token of an active backup: only the mark differs.
      expect(await refusal(await send(endpoint, 'email', { jti: homeJti() })), endpoint).toEqual([403, HOME_PROOF_ONLY_IN_HOME, undefined]);
    }
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
    // Unmarked, the app's route takes it as before.
    fresh();
    expect((await send(LINK_RETIRE_ENDPOINT, 'email')).status).toBe(200);
  });

  it('the mark changes nothing for Google: a Google proof needs none and gets none', async () => {
    expect((await ask(await askBody())).status).toBe(200);
  });

  it('an email backup asks with its own fresh email token for the scope’s email client', async () => {
    const body = await askBody('email');
    const r = await ask(body, { as: 'email' });
    const b = await json(r);
    expect(r.status, JSON.stringify(b)).toBe(200);
    expect(b).toEqual({ result: { effectiveAtMs: expect.any(Number) }, nearTx: expect.any(String), sharesRevoked: true, requestId: expect.any(String) });
    expect(sentOf('retire_root').map((t) => t.args)).toEqual([{ scope_id: scope, jwt: body.jwt, epoch, salt: body.salt }]);
    expect(asked).toHaveLength(1);
  });

  it('a usage event only for a request that reached the relay: no refusal before it writes one, on Home’s request or Home’s cancel (review L3)', async () => {
    const appless = () => ledger.events.filter((e) => e.scope_id === scope && e.app_id === null);
    // Home's request: another account's proof, a stale epoch, a removal already waiting.
    expect((await refusal(await ask(await askBody('google', { sub: `9${G}` })))).slice(0, 2)).toEqual([403, 'home_account_mismatch']);
    fresh();
    expect(await refusal(await ask(await askBody('google', { epoch: epoch + 1 })))).toEqual([422, 'link_refused', 'stale_epoch']);
    retirement = waiting('email');
    fresh();
    expect(await refusal(await ask(await askBody()))).toEqual([422, 'link_refused', 'removal_waiting']);
    // Home's cancel: nothing to cancel.
    retirement = null;
    fresh();
    const keepSalt = newSalt();
    const keep = { jwt: await proofOf('passkey', { salt: keepSalt, action: CANCEL_RETIRE_ROOT_ACTION }), epoch, salt: keepSalt, scopeId: scope };
    expect(await refusal(await homeSend(keep))).toEqual([422, 'link_refused', 'no_removal']);
    expect(near.sent).toEqual([]);
    expect(appless()).toEqual([]);
    // One that reaches the relay is one event.
    fresh();
    expect((await ask(await askBody())).status).toBe(200);
    expect(appless().map((e) => [e.endpoint, e.outcome, e.relayed])).toEqual([['home_link_retire', 'ok', true]]);
  });

  it('the proof must be the same identity as Home’s sign-in: another Google account, the other kind of sign-in, and an outsider’s Home are refused before a relay', async () => {
    // Home signed in as an outsider, the proof the wallet's real Google backup's.
    expect((await refusal(await ask(await askBody(), { as: 'other' }))).slice(0, 2)).toEqual([403, 'home_account_mismatch']);
    // Home signed in as the Google backup, the proof another Google account's.
    expect((await refusal(await ask(await askBody('google', { sub: `9${G}` })))).slice(0, 2)).toEqual([403, 'home_account_mismatch']);
    // Home signed in with Google, the proof the email backup's (both in the wallet): still not the same identity.
    expect((await refusal(await ask(await askBody('email'))))).toEqual([403, 'home_account_mismatch', undefined]);
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('a Google proof must be for the shared client: the scope’s own client and the exit client are refused; an email proof for Home’s own audience too', async () => {
    expect((await refusal(await ask(await askBody('google', { aud: OWN })))).slice(0, 2)).toEqual([403, 'not_shared_client']);
    const EXIT = 'exit-client.apps.googleusercontent.com';
    near.exit = [EXIT, ['email', HOME_EMAIL_AUDIENCE]];
    fresh();
    expect((await refusal(await ask(await askBody('google', { aud: EXIT })))).slice(0, 2)).toEqual([403, 'not_shared_client']);
    // A scope that does not let the shared client in.
    near.views.get_scope = () => null;
    fresh();
    const closed = await ask(await askBody());
    expect(closed.status).toBeGreaterThanOrEqual(400);
    expect(closed.status).not.toBe(401);
    expect(near.sent).toEqual([]);
  });

  it('a refused proof answers 403 with its code, never 401 (401 on a Home route means Home’s own sign-in ended)', async () => {
    // An expired token (past the tolerated skew), and a token signed by nobody.
    const expired = await ask(await askBody('google', { expS: -600 }));
    expect(expired.status).not.toBe(401);
    expect(expired.status).toBeGreaterThanOrEqual(400);
    const good = await askBody();
    const [h, p] = good.jwt.split('.') as [string, string, string];
    const forged = await ask({ ...good, jwt: `${h}.${p}.${'A'.repeat(342)}` });
    expect(await refusal(forged)).toEqual([403, 'invalid_token', undefined]);
    expect(near.sent).toEqual([]);
  });

  it('the nonce is this one change’s: a proof for a cancel, another epoch, another salt, another root or another scope is refused', async () => {
    expect(await refusal(await ask(await askBody('google', { action: CANCEL_RETIRE_ROOT_ACTION })))).toEqual([422, 'link_refused', 'link_mismatch']);
    const b = await askBody();
    expect(await refusal(await ask({ ...b, epoch: epoch + 1 }))).toEqual([422, 'link_refused', 'link_mismatch']);
    const c = await askBody();
    expect(await refusal(await ask({ ...c, salt: newSalt() }))).toEqual([422, 'link_refused', 'link_mismatch']);
    expect(await refusal(await ask(await askBody('google', { root: 'ab'.repeat(32) })))).toEqual([422, 'link_refused', 'link_mismatch']);
    // A nonce made for another scope, sent for this one.
    expect(await refusal(await ask(await askBody('google', { scope: 'otherscope' }).then((x) => ({ ...x, scopeId: scope }))))).toEqual([422, 'link_refused', 'link_mismatch']);
    // An ordinary session nonce (what a sign-in's token carries) is no request either.
    const session = await google.sign({ iss: GOOGLE_ISS, aud: SHARED, sub: G, nonce: 'A'.repeat(43), exp: Math.floor(Date.now() / 1000) + 600 });
    expect(await refusal(await ask({ jwt: session, epoch, salt: newSalt(), scopeId: scope }))).toEqual([422, 'link_refused', 'link_mismatch']);
    expect(near.sent).toEqual([]);
  });

  it('the contract’s rules, from the chain now: a waiting backup, a stale epoch, a removal already waiting or in force, no passkey root, each refused before a relay', async () => {
    wallet({ google: 'pending' });
    expect((await refusal(await ask(await askBody()))).slice(0, 2)).toEqual([409, 'link_pending']);
    wallet();
    epoch = 4;
    wallet();
    expect(await refusal(await ask(await askBody('google', { epoch: 3 })))).toEqual([422, 'link_refused', 'stale_epoch']);
    retirement = waiting('email');
    fresh();
    expect(await refusal(await ask(await askBody()))).toEqual([422, 'link_refused', 'removal_waiting']);
    retirement = waiting('email', true);
    fresh();
    expect((await refusal(await ask(await askBody()))).slice(0, 2)).toEqual([409, 'sign_in_removed']);
    retirement = null;
    // A Google account with a wallet of its own (no passkey): nothing to remove.
    near.identities.set(`google#${G}`, { status: 'own', opened: true });
    near.accounts.delete(`passkey#${passkey.sub}`);
    fresh();
    const salt = newSalt();
    const jwt = await proofOf('google', { salt, aud: SHARED, root: ikOf('google'), epoch: 0 });
    expect(await refusal(await ask({ jwt, epoch: 0, salt, scopeId: scope }))).toEqual([422, 'link_refused', 'not_a_passkey']);
    expect(near.sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('someone who is not in the wallet can’t ask for it, even signed in to Home and with a fresh token of their own', async () => {
    // The outsider's own fresh proof over the wallet's root: genuine, the same identity as their Home sign-in.
    const salt = newSalt();
    const outsider = `9${G}`;
    const nonce = await linkChangeNonce(env.SIGNER_ACCOUNT, scope, RETIRE_ROOT_ACTION, fromHex(rootIk()), fromHex(ikSync(scope, 'google', outsider)), epoch, Uint8Array.from(salt));
    const jwt = await google.sign({ iss: GOOGLE_ISS, aud: SHARED, sub: outsider, nonce, exp: Math.floor(Date.now() / 1000) + 600 });
    const r = await ask({ jwt, epoch, salt, scopeId: scope }, { as: 'other' });
    expect(r.status).toBe(422);
    expect((await json(r)).code).toBe('link_refused');
    expect(near.sent).toEqual([]);
  });

  it('the body is exactly {jwt, epoch, salt, scopeId} with a token; Home’s page only, with a live Home sign-in signed for this route and this body', async () => {
    const good = await askBody();
    for (const body of [{}, { jwt: good.jwt, epoch, salt: good.salt }, { ...good, memberKey: rootIk() }, { ...good, jwt: 'x' }, { ...good, epoch: -1 }, { ...good, salt: [1, 2] }, { ...good, scopeId: 'Not A Scope' }, { ...good, scopeId: [scope] }]) {
      expect((await refusal(await ask(body))).slice(0, 2), JSON.stringify(Object.keys(body))).toEqual([400, 'bad_request']);
    }
    expect(toRemovalBody(good, true, 'token')).toEqual(good);
    expect(toRemovalBody({ ...good, jwt: await proofOf('passkey', { salt: good.salt }) }, true, 'token')).toEqual({ error: 'jwt must be an ID token' });
    expect((await refusal(await ask(good, { origin: 'https://wallet.example.com' }))).slice(0, 2)).toEqual([403, 'origin_not_allowed']);
    // A Home signature made for another route, or for another body, does not open this one.
    expect((await ask(good, { signedPath: HOME_LINK_RETIRE_CANCEL_ENDPOINT })).status).toBe(401);
    const home = await homeKey('google');
    const other = await askBody();
    const swapped = await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'POST', rawBody: JSON.stringify(good), headers: { origin: AUTH, 'x-hana-home': home.header(HOME_LINK_RETIRE_ENDPOINT, JSON.stringify(other)), 'content-type': 'application/json' }, env: onEnv() });
    expect([swapped.status, (await json(swapped)).code]).toEqual([401, 'invalid_signature']);
    const bare = await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'POST', rawBody: JSON.stringify(good), headers: { origin: AUTH, 'content-type': 'application/json' }, env: onEnv() });
    expect([bare.status, (await json(bare)).code]).toEqual([401, 'missing_home_identity']);
    // The app's key opens nothing here: the route has no app gate to pass.
    const withKey = await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'POST', rawBody: JSON.stringify(good), headers: { 'x-hana-key': app.key, origin: AUTH, 'content-type': 'application/json' }, env: onEnv() });
    expect([withKey.status, (await json(withKey)).code]).toEqual([401, 'missing_home_identity']);
    const fromVault = await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'POST', rawBody: JSON.stringify(good), headers: { ...hanaHeaders(app), 'content-type': 'application/json' }, env: onEnv() });
    expect([fromVault.status, (await json(fromVault)).code]).toEqual([403, 'origin_not_allowed']);
    const get = await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'GET', headers: { origin: AUTH }, env: onEnv() });
    expect(get.status).toBe(405);
    expect((await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'OPTIONS', headers: { origin: AUTH }, env: onEnv() })).status).toBe(204);
    expect((await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'OPTIONS', headers: { origin: 'https://evil.example' }, env: onEnv() })).status).toBe(403);
    expect(near.sent).toEqual([]);
  });

  it('a Home request is used once: the same counter again is refused, and so is the same proof from a new request', async () => {
    const home = await homeKey('google');
    const body = await askBody();
    const c = ++homeCounter;
    expect((await ask(body, { home, counter: c })).status).toBe(200);
    expect((await refusal(await ask(body, { home, counter: c }))).slice(0, 2)).toEqual([409, 'counter_reused']);
    // A new counter, the same proof: one relay per proof (the claim the app's routes share).
    retirement = null;
    expect((await refusal(await ask(body, { home }))).slice(0, 2)).toEqual([409, 'link_in_flight']);
    expect(sentOf('retire_root')).toHaveLength(1);
    // And the app's route refuses that same proof too.
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'google', { jwt: body.jwt, salt: body.salt }))).slice(0, 2)).toEqual([409, 'link_in_flight']);
  });

  it('the wallet’s 3 an hour is one count with the app’s route, in both directions; the account’s link-change window holds a request too', async () => {
    expect((await send(LINK_RETIRE_ENDPOINT, 'passkey')).status).toBe(200);
    expect((await ask(await askBody())).status).toBe(200);
    expect((await send(LINK_RETIRE_ENDPOINT, 'email')).status).toBe(200);
    expect(REMOVALS_PER_ROOT_HOUR).toBe(3);
    const over = await ask(await askBody());
    expect([over.status, (await json(over)).error]).toEqual([429, 'Rate limit exceeded (removal requests per wallet per hour)']);
    expect(over.headers.get('retry-after')).toMatch(/^\d+$/u);
    expect((await refusal(await send(LINK_RETIRE_ENDPOINT, 'google'))).slice(0, 2)).toEqual([429, 'rate_limited']);
    expect(sentOf('retire_root')).toHaveLength(3);
    // Another wallet: its account's shared link-change window, filled, refuses Home's request.
    passkey = es256Passkey();
    wallet();
    const window = linkRootWindow(scope, rootIk(), false);
    for (let i = 0; i < LINK_CHANGES_PER_ROOT_MINUTE; i++) await limiter(env, window.subject).hit(window.limits, Date.now());
    expect((await refusal(await ask(await askBody()))).slice(0, 2)).toEqual([429, 'rate_limited']);
    expect(sentOf('retire_root')).toHaveLength(3);
  });

  it('per address 10 a minute and per Home key 5 a minute, each before anything is relayed', async () => {
    await startOfMinuteClock();
    const ip = randomIp();
    for (let i = 0; i < HOME_RETIRE_PER_IP_MINUTE; i++) await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'POST', rawBody: '{}', headers: { origin: AUTH, 'content-type': 'application/json', 'cf-connecting-ip': ip }, env: onEnv() });
    const eleventh = await call(HOME_LINK_RETIRE_ENDPOINT, { method: 'POST', rawBody: '{}', headers: { origin: AUTH, 'content-type': 'application/json', 'cf-connecting-ip': ip }, env: onEnv() });
    expect([eleventh.status, (await json(eleventh)).code]).toEqual([429, 'rate_limited']);
    const home = await homeKey('google');
    for (let i = 0; i < HOME_RETIRE_PER_KEY_MINUTE; i++) expect((await refusal(await ask({}, { home }))).slice(0, 2)).toEqual([400, 'bad_request']);
    const sixth = await ask(await askBody(), { home });
    expect([sixth.status, (await json(sixth)).error]).toEqual([429, 'Rate limit exceeded (per Home key per minute)']);
    expect(near.sent).toEqual([]);
  });

  it('many requests through Home are counted on their own, raise an alarm line and refuse nothing; the count is not an app’s', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(String(l)));
    const count = limiter(env, 'home:removals');
    for (let i = 0; i < REMOVALS_PER_APP_HOUR; i++) await count.hit([{ name: 'hour', windowMs: 3_600_000, max: REMOVALS_PER_APP_HOUR }], Date.now());
    expect((await ask(await askBody())).status).toBe(200);
    const alarm = lines.map((l) => JSON.parse(l) as Json).filter((l) => l.event === 'passkey_removals_high');
    expect(alarm).toHaveLength(1);
    expect(alarm[0]).not.toHaveProperty('appId');
    expect(alarm[0]!.endpoint).toBe(HOME_LINK_RETIRE_ENDPOINT);
  });

  it('the contract’s refusals come back as answers, the proof stays claimed, and nothing is asked of the issuer for a request that failed', async () => {
    near.contract.retire_root = () => {
      throw new Error('A removal is already waiting');
    };
    const body = await askBody();
    expect(await refusal(await ask(body))).toEqual([422, 'contract_rejected', 'removal_waiting']);
    expect(asked).toEqual([]);
    // A relay that ran and was refused keeps its proof's claim (a second copy can only fail on chain).
    expect((await refusal(await ask(body))).slice(0, 2)).toEqual([409, 'link_in_flight']);
    expect(sentOf('retire_root')).toHaveLength(1);
  });

  it('a paused contract refuses before a relay, and a chain that can’t be read is 502', async () => {
    near.paused = true;
    fresh();
    const paused = await ask(await askBody());
    expect([paused.status, (await json(paused)).code]).toEqual([503, 'paused']);
    near.paused = false;
    near.views.get_identity = () => {
      throw new Error('down');
    };
    fresh();
    expect((await refusal(await ask(await askBody()))).slice(0, 2)).toEqual([502, 'near_unavailable']);
    expect(near.sent).toEqual([]);
  });

  it('nothing in a log line or an answer names the proof, a sub or an identity key', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(String(l)));
    const body = await askBody();
    const okAnswer = await ask(body);
    const okText = await okAnswer.text();
    expect(okAnswer.status, okText).toBe(200);
    const mismatch = await ask(await askBody(), { as: 'other' });
    const mismatchText = await mismatch.text();
    const stale = await ask(await askBody('google', { epoch: 9 }));
    const staleText = await stale.text();
    const all = [lines.join('\n'), okText, mismatchText, staleText].join('\n');
    for (const secret of [body.jwt, body.jwt.split('.')[2]!, passkey.sub, G, E, rootIk(), ikOf('google'), ikOf('email')]) expect(all).not.toContain(secret);
    expect(all).toContain('"event":"removal_notice_asked"');
  });
});

describe('the reads', () => {
  const view = { requested_by: 'ab'.repeat(32), requested_at_ms: 10, effective_at_ms: 20, in_force: false, in_force_at_ms: null, recorded: false };

  it('retirement: absent or null is none (a contract before v7); the v7 shape is read; anything else is refused', () => {
    expect(parseRetirement(undefined, 'x')).toBeNull();
    expect(parseRetirement(null, 'x')).toBeNull();
    expect(parseRetirement(view, 'x')).toEqual({ requestedBy: 'ab'.repeat(32), requestedAtMs: 10, effectiveAtMs: 20, inForce: false, inForceAtMs: null, recorded: false });
    expect(parseRetirement({ ...view, in_force: true, in_force_at_ms: 20, recorded: true }, 'x')).toMatchObject({ inForce: true, inForceAtMs: 20, recorded: true });
    for (const bad of [{}, 'x', 7, { ...view, requested_by: 'zz' }, { ...view, in_force: 1 }, { ...view, in_force_at_ms: 'soon' }, { ...view, recorded: undefined }]) expect(() => parseRetirement(bad, 'get_account')).toThrow(ViewShapeError);
    const account = { root: { provider: 'passkey', sub: 'p' }, members: [], epoch: 1, unlinked: [] };
    expect(parseAccount(account)!.retirement).toBeNull();
    expect(parseAccount({ ...account, retirement: view })!.retirement!.effectiveAtMs).toBe(20);
    const identity = { key: 'cd'.repeat(32), status: 'own', opened: true, root: null, effective_at_ms: null, account_epoch: 1 };
    expect(parseIdentity(identity).retirement).toBeNull();
    expect(parseIdentity({ ...identity, retirement: view }).retirement!.requestedBy).toBe('ab'.repeat(32));
  });

  it('get_config: retire_delay_ms is a whole positive number or the contract is before v7', async () => {
    for (const [value, want] of [[WEEK, WEEK], [600_000, 600_000], [0, null], [-1, null], ['604800000', null], [1.5, null], [null, null]] as [unknown, number | null][]) {
      const config = near.views.get_config!;
      near.views.get_config = () => ({ ...(config({}) as Json), retire_delay_ms: value });
      fresh();
      expect((await getConfig(env)).retire_delay_ms, String(value)).toBe(want);
      near.views.get_config = config;
    }
  });

  it('both removal methods are the session pool’s, with gas, and no other pool’s', () => {
    expect(POOL_METHODS.session).toContain('retire_root');
    expect(POOL_METHODS.session).toContain('cancel_retire_root');
    for (const pool of ['owner', 'home'] as const) for (const m of ['retire_root', 'cancel_retire_root']) expect(POOL_METHODS[pool] as readonly string[]).not.toContain(m);
    expect([DEFAULT_GAS_TGAS.retire_root, DEFAULT_GAS_TGAS.cancel_retire_root]).toEqual([150, 150]);
  });
});

describe('a session the contract cut off (v7): get_session null while session_key_in_use is true', () => {
  it('the refusal says the key is still taken, so the device makes a new one; a key that is free is not flagged', async () => {
    const key = newSessionKey();
    // As after a removal took force or an unlink: the views read the session as absent, its key stays taken.
    near.sessions.set(JSON.stringify(key), { path: `${scope}#passkey#${passkey.sub}#0`, scope_id: scope, expires_at_ms: Date.now() + 3_600_000, max_uses: 5, used: 1, revoked: true });
    for (const method of ['derive_key', 'revoke_session'] as const) {
      const check = await precheckSessionUse(env, scope, method, key, 2);
      expect(check.rejection).toEqual({ status: 404, code: 'unknown_session', error: 'Unknown or expired session', sessionKeyInUse: true });
    }
    // Never opened, and one whose time has run out: unknown_session as before.
    expect((await precheckSessionUse(env, scope, 'derive_key', newSessionKey(), 1)).rejection).toEqual({ status: 404, code: 'unknown_session', error: 'Unknown or expired session' });
    const old = newSessionKey();
    near.sessions.set(JSON.stringify(old), { path: `${scope}#passkey#${passkey.sub}#0`, scope_id: scope, expires_at_ms: Date.now() - 1, max_uses: 5, used: 1, revoked: true });
    expect((await precheckSessionUse(env, scope, 'derive_key', old, 2)).rejection).toEqual({ status: 404, code: 'unknown_session', error: 'Unknown or expired session' });
    // The second read failing leaves the answer as it was.
    near.views.session_key_in_use = () => {
      throw new Error('down');
    };
    expect((await precheckSessionUse(env, scope, 'derive_key', key, 2)).rejection).toEqual({ status: 404, code: 'unknown_session', error: 'Unknown or expired session' });
  });

  it('POST /v1/derive carries the flag in its answer', async () => {
    const key = newSessionKey();
    near.sessions.set(JSON.stringify(key), { path: `${scope}#passkey#${passkey.sub}#0`, scope_id: scope, expires_at_ms: Date.now() + 3_600_000, max_uses: 5, used: 1, revoked: true });
    const { signSession } = await import('./helpers.ts');
    const { appKey } = await import('./login-helpers.ts');
    const { ckdPayload } = await import('../src/session-crypto.ts');
    const k = appKey();
    const r = await call('/v1/derive', { headers: hanaHeaders(app), body: { sessionPublicKey: key, counter: 2, pk1: k.pk1, pk2: k.pk2, signature: await signSession(key, 2, ckdPayload(k.pk1, k.pk2)) } });
    expect(r.status).toBe(404);
    expect(await json(r)).toMatchObject({ code: 'unknown_session', sessionKeyInUse: true });
    expect(near.sent).toEqual([]);
  });
});

// D1060: the env-wide burst alarm (src/removal-alarm.ts; its levels and windows are test/removal-alarm.test.ts's). Here:
// what the routes count. Deltas of the env-wide object, read before and after (other cases in this file count too).
//
// Clock-independent: the windows are fixed and judged with the previous one, so these cases never run at the wall
// clock. Every Date.now (the Worker's and the limiter's) runs at the real pace from a time two weeks ahead, 20 minutes
// into an hour at noon on a week's fourth day: far from any hour, day or week edge, and with the previous hour, day and
// week empty of the other cases' counts. (The limiter trusts a caller's time in the tests' env, and keeps its own
// clock monotone, so the shift goes only forward.)
const realDateNow = Date.now.bind(Date);
let alarmOffset: number | undefined;
let alarmSkew = 0;
let alarmFast = false;
const alarmClock = (): void => {
  alarmOffset ??= Math.floor(realDateNow() / WINDOW_MS.week) * WINDOW_MS.week + 2 * WINDOW_MS.week + 3 * WINDOW_MS.day + 12 * WINDOW_MS.hour + 20 * 60_000 - realDateNow();
  alarmFast = false;
  vi.spyOn(Date, 'now').mockImplementation(() => realDateNow() + alarmOffset! + (alarmFast ? (alarmSkew += 10_000) : alarmSkew));
};

describe('the removal burst alarm: what the routes count (D1060)', () => {
  beforeEach(alarmClock);
  const counts = async (): Promise<{ requests: number; cancels: number; disputed: number }> => {
    const c = await limiter(env, REMOVAL_ALARM_OBJECT).count([...REQUEST_COUNTS, ...CANCEL_COUNTS, ...DISPUTED_COUNTS], Date.now());
    return { requests: c['requests:hour']!, cancels: c['cancels:hour']!, disputed: c['disputed:day']! };
  };
  const delta = async (f: () => Promise<unknown>): Promise<{ requests: number; cancels: number; disputed: number }> => {
    const a = await counts();
    await f();
    const b = await counts();
    return { requests: b.requests - a.requests, cancels: b.cancels - a.cancels, disputed: b.disputed - a.disputed };
  };
  const homeReady = (): void => {
    const scopeView = near.views.get_scope!;
    near.views.get_scope = (a) => {
      const v = scopeView(a) as Json | null;
      return v && a.scope_id === scope ? { ...v, allow_shared: true } : v;
    };
    near.exit = [['email', HOME_EMAIL_AUDIENCE]];
    fresh();
  };

  it('a relayed request counts once, by either route; a refusal before the relay, a relay the contract refused and one never sent count nothing', async () => {
    expect(await delta(async () => expect((await send(LINK_RETIRE_ENDPOINT, 'google')).status).toBe(200))).toEqual({ requests: 1, cancels: 0, disputed: 0 });
    passkey = es256Passkey();
    wallet();
    expect(await delta(async () => expect((await send(LINK_RETIRE_ENDPOINT, 'passkey')).status).toBe(200))).toEqual({ requests: 1, cancels: 0, disputed: 0 });
    // Refused before the relay: a nonce for another epoch.
    passkey = es256Passkey();
    wallet();
    expect(await delta(async () => expect((await send(LINK_RETIRE_ENDPOINT, 'google', { epoch: epoch + 1, body: undefined })).status).toBe(422))).toEqual({ requests: 0, cancels: 0, disputed: 0 });
    // Refused by the contract.
    near.contract.retire_root = () => {
      throw new Error('A removal is already waiting');
    };
    expect(await delta(async () => expect((await send(LINK_RETIRE_ENDPOINT, 'google')).status).toBe(422))).toEqual({ requests: 0, cancels: 0, disputed: 0 });
    // Never sent (no relayer key).
    near.contract.retire_root = () => Date.now() + WEEK;
    passkey = es256Passkey();
    wallet();
    expect(await delta(async () => expect((await send(LINK_RETIRE_ENDPOINT, 'google', { env: { ...onEnv(), RELAYER_KEYS: '' } })).status).toBe(503))).toEqual({ requests: 0, cancels: 0, disputed: 0 });
    // Home's request counts too.
    homeReady();
    passkey = es256Passkey();
    wallet();
    const salt = newSalt();
    const body = { jwt: await proofOf('google', { salt, aud: SHARED }), epoch, salt, scopeId: scope };
    expect(await delta(async () => expect((await homeSend(body, { path: HOME_LINK_RETIRE_ENDPOINT, as: 'google' })).status).toBe(200))).toEqual({ requests: 1, cancels: 0, disputed: 0 });
  });

  it('a cancel by the sign-in that asked is a cancel; by another (the passkey, or another backup) a disputed cancel too; Home’s cancel counts the same', async () => {
    retirement = waiting('google');
    fresh();
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200))).toEqual({ requests: 0, cancels: 1, disputed: 0 });
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200))).toEqual({ requests: 0, cancels: 1, disputed: 1 });
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'email')).status).toBe(200))).toEqual({ requests: 0, cancels: 1, disputed: 1 });
    // Asked by the passkey itself: its own cancel is not disputed, a backup's is.
    retirement = waiting('passkey');
    fresh();
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(200))).toEqual({ requests: 0, cancels: 1, disputed: 0 });
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'google')).status).toBe(200))).toEqual({ requests: 0, cancels: 1, disputed: 1 });
    // Home's cancel (the passkey's own proof) of a removal a backup asked: disputed.
    retirement = waiting('email');
    fresh();
    const salt = newSalt();
    const body = { jwt: await proofOf('passkey', { salt, action: CANCEL_RETIRE_ROOT_ACTION }), epoch, salt, scopeId: scope };
    expect(await delta(async () => expect((await homeSend(body)).status).toBe(200))).toEqual({ requests: 0, cancels: 1, disputed: 1 });
    // A cancel the contract refused counts nothing.
    near.contract.cancel_retire_root = () => {
      throw new Error('No removal is waiting');
    };
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(422))).toEqual({ requests: 0, cancels: 0, disputed: 0 });
  });

  it('a relay whose outcome is unknown (it may have executed) counts: review of PR 390', async () => {
    // send_tx times out and every poll for the outcome fails: the relay gives up on its deadline (504 timeout), the
    // transaction sent. Run the clock fast, as home-link-cancel.test.ts does.
    const timedOut = async (f: () => Promise<Response>): Promise<Response> => {
      near.sendTxTimesOut = true;
      near.txPollFailures = 1000;
      // Each read of the clock 10 s on (the describe's clock, still forward only).
      alarmFast = true;
      try {
        return await f();
      } finally {
        alarmFast = false;
        near.sendTxTimesOut = false;
        near.txPollFailures = 0;
      }
    };
    passkey = es256Passkey();
    wallet();
    expect(await delta(async () => expect((await timedOut(() => send(LINK_RETIRE_ENDPOINT, 'google'))).status).toBe(504))).toEqual({ requests: 1, cancels: 0, disputed: 0 });
    retirement = waiting('google');
    fresh();
    expect(await delta(async () => expect((await timedOut(() => send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey'))).status).toBe(504))).toEqual({ requests: 0, cancels: 1, disputed: 1 });
  });

  it('what counts, by relay result: success and an unknown outcome; never a relay certainly not executed, a contract refusal or one already relayed', () => {
    const fail = (code: string, extra: Record<string, unknown> = {}) => ({ ok: false as const, status: 500, code, error: 'x', ...extra });
    expect(alarmCounts({ ok: true, result: null, nearTx: 't' } as RelayResult)).toBe(true);
    for (const code of ['timeout', 'near_error', 'relayer_unavailable', 'dropped']) expect(alarmCounts(fail(code, { nearTx: 't' }) as RelayResult), code).toBe(true);
    for (const code of [...NOT_EXECUTED, 'contract_rejected', 'already_relayed']) expect(alarmCounts(fail(code) as RelayResult), code).toBe(false);
    // Never sent, whatever the code.
    for (const code of ['timeout', 'relayer_unavailable']) expect(alarmCounts(fail(code, { notSent: true }) as RelayResult), code).toBe(false);
  });

  it('with passkeys off, or a contract before v7, nothing counts', async () => {
    retirement = waiting('google');
    fresh();
    expect(
      await delta(async () => {
        expect((await send(LINK_RETIRE_ENDPOINT, 'google', { env: emailEnv() })).status).toBe(404);
        expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey', { env: emailEnv() })).status).toBe(404);
      }),
    ).toEqual({ requests: 0, cancels: 0, disputed: 0 });
    v7 = false;
    fresh();
    expect(await delta(async () => expect((await send(LINK_RETIRE_CANCEL_ENDPOINT, 'passkey')).status).toBe(404))).toEqual({ requests: 0, cancels: 0, disputed: 0 });
  });

  it('a request that reaches a level writes one security event with counts only, once; the answer is the same either way', async () => {
    // A week level one past this week's count (the previous week is empty on this describe's clock), reached by the next
    // request exactly; the request after it writes nothing more. The event is picked by its id, never by row order.
    const weekStart = Math.floor(Date.now() / WINDOW_MS.week) * WINDOW_MS.week;
    const week = (await limiter(env, REMOVAL_ALARM_OBJECT).count([...REQUEST_COUNTS], Date.now()))['requests:week']!;
    const levels = JSON.stringify({ requests: { warn: { hour: 1_000_000 }, alarm: { week: week + 1 } }, disputedCancels: { warn: 1_000, alarm: 1_001 } });
    const id = await eventId(REMOVAL_BURST_KIND, 'requests', 'alarm', 'week', String(weekStart));
    const rows = async (): Promise<Json[]> => (await env.DB.prepare('SELECT org_id, app_id, scope_id, detail_json FROM security_events WHERE id = ?1').bind(id).all<Json>()).results;
    expect(await rows()).toEqual([]);
    const r = await send(LINK_RETIRE_ENDPOINT, 'google', { env: { ...onEnv(), REMOVAL_ALARM: levels } });
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ result: { effectiveAtMs: expect.any(Number) }, nearTx: expect.any(String), requestId: expect.any(String) });
    expect(await rows()).toHaveLength(1);
    passkey = es256Passkey();
    wallet();
    expect((await send(LINK_RETIRE_ENDPOINT, 'google', { env: { ...onEnv(), REMOVAL_ALARM: levels } })).status).toBe(200);
    const results = await rows();
    expect(results).toHaveLength(1);
    const row = results[0]!;
    expect([row.org_id, row.app_id, row.scope_id]).toEqual([null, null, null]);
    const detail = JSON.parse(row.detail_json as string) as Json;
    expect(detail).toMatchObject({ counter: 'requests', level: 'alarm', window: 'week', windowStart: weekStart, threshold: week + 1, count: week + 1, source: 'api_relay' });
    const text = row.detail_json as string;
    for (const secret of [scope, passkey.sub, G, E, rootIk(), ikOf('google'), app.id]) expect(text).not.toContain(secret);
  });
});
