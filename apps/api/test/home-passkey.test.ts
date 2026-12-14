// Passport Home with a passkey (docs/passkey-spec.md "Passport Home", piece 6 row P5-c): Home's identity gate
// (home/identity.ts, the proof in `x-hana-home`) and POST /v1/home/login (home/login.ts, the proof in the body).
//
// - With PASSKEYS off every Home route answers a passkey exactly as before passkeys, byte for byte, and reads nothing.
// - A Home proof works only at Home: `aud` `hana-home`, the ordinary form, Home's own nonce, made on the auth origin,
//   with `("passkey", "hana-home")` on the exit list. An app's `passkey:<scope>` proof never works at Home.
// - Registering proofs, proofs for another scope or session, and broken signatures are refused before anything is
//   relayed; the cheap ones before anything is read from the chain.
// - A Home derive with a passkey: only for the same passkey Home signed in with, only where it already has a wallet,
//   with the passkey CKD payload, the address's block and open-relay slot, the mismatch alarm, no directory row.
// The contract is a stand-in that checks nothing: what the API decides is the subject.
import { encodeHomeIdentity, homeMessage, homeNonce, homeNoncePreimage } from '@hana-id/core/home';
import { PASSKEY_HOME_AUD, passkeyAud, passkeyCkdPayload } from '@hana-id/core/passkey';
import { KeyPair } from '@near-js/crypto';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64UrlEncode, hex, sha256 } from '../src/bytes.ts';
import { ipKey, limiter } from '../src/handlers.ts';
import { homeCoverage } from '../src/home/coverage.ts';
import { HOME_PROOF_CACHE_MS, clearHomeProofCache, homeProofProblem, verifyHomeGatePasskey } from '../src/home/passkey.ts';
import { HOME_LOGIN_ENDPOINT, checkHomeClientScope } from '../src/home/login.ts';
import { clearLinkViewCaches } from '../src/link-views.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import { forgetPasskeyConfig } from '../src/passkey/chain.ts';
import { PASSKEY_OPEN, PASSKEY_VERIFIER_PANICS } from '../src/passkey/limits.ts';
import { ckdPayload, sessionNoncePreimage } from '../src/session-crypto.ts';
import { clearViewCaches, getConfig } from '../src/views.ts';
import { type EmailChain, withEmail } from './email-helpers.ts';
import { GOOGLE_ISS, bytes, call, chain, google, newSessionKey, seedApp, signSession, startOfMinuteClock, uid } from './helpers.ts';
import { appKey } from './login-helpers.ts';
import { RP_ID, RP_ORIGIN, type TestPasskey, es256Passkey, proofFor, rs256Passkey } from './passkey-helpers.ts';

const AUTH = env.AUTH_ORIGIN!;
const SHARED = 'shared-client.apps.googleusercontent.com';
const ON: Partial<typeof env> = { PASSKEYS: 'on' };
const OTHER_ORIGIN = 'https://two.auth.test';
const HOME_EXIT: [string, string] = ['passkey', PASSKEY_HOME_AUD];

type Json = Record<string, unknown>;
const json = (r: Response): Promise<Json> => r.json() as Promise<Json>;
let ipCounter = 0;
const newIp = (): string => `10.88.${Math.floor(ipCounter / 250) % 250}.${ipCounter++ % 250}`;
const ipLimiter = (ip: string) => limiter(env, ipKey(new Request('https://api.test/', { headers: { 'cf-connecting-ip': ip } })));

let near: EmailChain;
let scope: string;
let passkey: TestPasskey;
let origins: [string, string][];
let records: Map<string, { alg: number; key: string }>;
/** When set, create_session_and_derive panics with this text (the contract refusing the proof). */
let refuseWith: string | null;

const recordOf = (p: TestPasskey): [string, { alg: number; key: string }] => [`${hex(p.cred)}:${hex(p.keyId)}`, { alg: p.alg, key: hex(p.key) }];

/** Chain state changed under cached views: read them fresh, as a later request would after their TTL. */
function fresh(): void {
  clearViewCaches();
  clearLinkViewCaches();
  forgetPasskeyConfig();
  clearPanicCache();
  clearHomeProofCache();
}

/** The passkey has a wallet (the chain's `opened`), as after a sign-in through an app. */
const hasWallet = (p: TestPasskey): void => {
  near.identities.set(`passkey#${p.sub}`, { status: 'own', opened: true });
  fresh();
};

beforeEach(() => {
  scope = `s${uid()}`.toLowerCase().replace(/[^a-z0-9]/gu, '').slice(0, 60);
  passkey = es256Passkey();
  origins = [[RP_ID, RP_ORIGIN]];
  records = new Map([recordOf(passkey)]);
  refuseWith = null;
  near = withEmail(chain({}, { shared: [SHARED] }), [scope]);
  near.allowShared.add(scope);
  near.exit = [HOME_EXIT];
  const scopeFor = near.views.scope_for_client!;
  // The scope's own passkey client is `passkey:<scope>`, as on chain; `hana-home` is never a scope's client.
  near.views.scope_for_client = (a) => (a.provider === 'passkey' ? (a.aud === passkeyAud(scope) ? scope : null) : scopeFor(a));
  near.views.get_passkey_config = () => ({ origins, pending_origins: [] });
  near.views.get_passkey = (a) => records.get(`${a.cred as string}:${a.key_id as string}`) ?? null;
  near.contract.create_session_and_derive = (a) => {
    const existing = near.sessions.get(JSON.stringify(a.session_public_key));
    if (existing && (existing.expires_at_ms as number) > Date.now()) throw new Error('Session key already in use');
    if (refuseWith) throw new Error(refuseWith);
    near.sessions.set(JSON.stringify(a.session_public_key), { path: `${a.scope_id as string}#passkey#x#0`, scope_id: a.scope_id, expires_at_ms: a.expires_at_ms, max_uses: a.max_uses, used: 1 });
    return { big_y: 'bls12381g1:Y', big_c: 'bls12381g1:C' };
  };
  near.install();
  hasWallet(passkey);
});
// The day's Home derive count is shared by every test: each starts from none.
beforeEach(() => env.DB.exec('DELETE FROM home_usage'));
afterEach(() => vi.restoreAllMocks());

// ---- Home sign-ins ----

interface HomeSignIn {
  /** The `x-hana-home` header for one request, signed by the Home key with a fresh counter (or `counter`). */
  header: (method: string, path: string, body?: string, counter?: number) => string;
}

let counter = 0;

/** A Home sign-in whose `jwt` is `jwtFor(nonceText, nonceBytes)`. */
async function homeSignIn(jwtFor: (nonce: string, nonceBytes: Uint8Array) => Promise<string>, o: { expiresAtMs?: number } = {}): Promise<HomeSignIn> {
  const kp = KeyPair.fromRandom('ed25519');
  const key = Uint8Array.from(kp.getPublicKey().data);
  const expiresAtMs = o.expiresAtMs ?? Date.now() + 15 * 60_000;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const input = { signer: env.SIGNER_ACCOUNT, homePublicKey: key, expiresAtMs, salt };
  const jwt = await jwtFor(homeNonce(input), await sha256(homeNoncePreimage(input)));
  return {
    header: (method, path, body = '', c = ++counter) => {
      const sig = kp.sign(homeMessage({ signer: env.SIGNER_ACCOUNT, counter: c, method, path, body: new TextEncoder().encode(body) })).signature;
      return encodeHomeIdentity({ jwt, key, expiresAtMs, salt, counter: c, sig: Uint8Array.from(sig) });
    },
  };
}

interface HomeProofOptions {
  aud?: string;
  form?: 'registering' | 'ordinary';
  /** Sign another Home key's nonce. */
  otherNonce?: boolean;
  breakSignature?: boolean;
  expiresAtMs?: number;
  origin?: string;
  rpId?: string;
}

/** A passkey's Home sign-in: its ordinary proof for `hana-home` with the Home nonce, made on the auth origin. */
const passkeyHome = (p: TestPasskey = passkey, o: HomeProofOptions = {}): Promise<HomeSignIn> =>
  homeSignIn(async (_nonce, nonceBytes) =>
    proofFor(p, scope, o.otherNonce ? crypto.getRandomValues(new Uint8Array(32)) : nonceBytes, {
      form: o.form ?? 'ordinary',
      aud: o.aud ?? PASSKEY_HOME_AUD,
      ...(o.breakSignature ? { breakSignature: true } : {}),
      ...(o.expiresAtMs !== undefined ? { expiresAtMs: o.expiresAtMs } : {}),
      ...(o.origin ? { origin: o.origin } : {}),
      ...(o.rpId ? { rpId: o.rpId } : {}),
    }),
  );

/** A Google Home sign-in on the shared client. */
const googleHome = (sub = `g${uid()}`): Promise<HomeSignIn> => homeSignIn(async (nonce) => google.sign({ iss: GOOGLE_ISS, aud: SHARED, sub, nonce, exp: Math.floor(Date.now() / 1000) + 3600 }));

/** One request to a Home route as `who`. */
function send(method: string, path: string, who: HomeSignIn, o: { body?: string; env?: Partial<typeof env>; ip?: string; counter?: number; origin?: string } = {}): Promise<Response> {
  const body = o.body ?? (method === 'POST' ? '{}' : '');
  return call(path, {
    method,
    ...(method === 'POST' ? { rawBody: body } : {}),
    headers: { origin: o.origin ?? AUTH, 'x-hana-home': who.header(method, path, body, o.counter), 'content-type': 'application/json', 'cf-connecting-ip': o.ip ?? newIp() },
    env: o.env ?? ON,
  });
}

const PROBE = '/v1/home/profile';
const probe = (who: HomeSignIn, o: { env?: Partial<typeof env>; ip?: string; counter?: number } = {}): Promise<Response> => send('GET', PROBE, who, o);
const refusal = async (r: Response): Promise<[number, unknown]> => [r.status, (await json(r)).code];
const recordReads = (): number => near.viewCalls.filter((v) => v.method === 'get_passkey').length;
const derives = () => near.sent.filter((t) => t.method === 'create_session_and_derive');

// ---- Home derive bodies ----

interface DeriveOptions extends Omit<HomeProofOptions, 'otherNonce'> {
  /** The scope the proof's session nonce commits to; default the body's. */
  nonceScope?: string;
  /** Sign the token CKD payload instead of the passkey one. */
  plainPayload?: boolean;
  /** Replace body fields after signing. */
  overrides?: Json;
}

/** A Home derive body for `scope` whose `jwt` is `p`'s proof for this session, signed over the passkey CKD payload. */
async function deriveBody(p: TestPasskey = passkey, o: DeriveOptions = {}): Promise<string> {
  const session = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + 15 * 60_000, salt: bytes(16, 3), keyIndex: 0, maxUses: 1 };
  const nonce = await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: o.nonceScope ?? scope, ...session }));
  const jwt = await proofFor(p, scope, nonce, {
    form: o.form ?? 'ordinary',
    aud: o.aud ?? PASSKEY_HOME_AUD,
    ...(o.breakSignature ? { breakSignature: true } : {}),
    ...(o.expiresAtMs !== undefined ? { expiresAtMs: o.expiresAtMs } : {}),
    ...(o.origin ? { origin: o.origin } : {}),
  });
  const key = appKey(3n);
  const signature = await signSession(session.sessionPublicKey, 1, o.plainPayload ? ckdPayload(key.pk1, key.pk2) : passkeyCkdPayload(jwt, key.pk1, key.pk2));
  return JSON.stringify({ scopeId: scope, ...session, jwt, pk1: key.pk1, pk2: key.pk2, signature, ...(o.overrides ?? {}) });
}

const derive = async (who: HomeSignIn, body: string, o: { env?: Partial<typeof env>; ip?: string } = {}): Promise<Response> => send('POST', HOME_LOGIN_ENDPOINT, who, { body, ...o });

// =====================================================================================================================

describe('PASSKEYS off: every Home route answers a passkey exactly as before', () => {
  // Frozen from origin/next before this change (the gate's answer to a header whose `jwt` is not a token).
  const CORS = [
    ['access-control-allow-headers', 'content-type, x-hana-home'],
    ['access-control-allow-methods', 'GET, POST, OPTIONS'],
    ['access-control-allow-origin', AUTH],
    ['access-control-expose-headers', 'x-request-id, retry-after'],
    ['access-control-max-age', '7200'],
    ['cache-control', 'no-store'],
    ['content-type', 'application/json; charset=utf-8'],
    ['vary', 'Origin'],
  ];
  const ROUTES: [string, string, string][] = [
    ['GET', '/v1/home/apps', ''],
    ['GET', '/v1/home/devices', ''],
    ['GET', '/v1/home/profile', ''],
    ['POST', '/v1/home/profile', '{"givenName":"A","familyName":"B"}'],
    ['POST', '/v1/home/name-sharing', '{"appId":"app_x","share":true}'],
    ['POST', '/v1/home/consents/revoke', '{"consentId":"x"}'],
    ['POST', '/v1/home/shares/revoke', '{"shareId":"x"}'],
    ['POST', '/v1/home/email-sharing/revoke', '{"appId":"app_x"}'],
    ['POST', '/v1/home/address-mismatch', '{}'],
    ['POST', '/v1/home/fingerprint-withdraw', '{}'],
    ['POST', '/v1/home/link/cancel', '{}'],
    ['POST', HOME_LOGIN_ENDPOINT, '{}'],
  ];

  for (const bindings of [{}, { PASSKEYS: 'off' }, { PASSKEYS: 'ON' }] as Partial<typeof env>[]) {
    it(`a passkey's Home sign-in is a malformed header on every gated route, byte for byte, and nothing is read (PASSKEYS ${JSON.stringify(bindings.PASSKEYS ?? null)})`, async () => {
      const home = await passkeyHome();
      for (const [method, path, body] of ROUTES) {
        const r = await send(method, path, home, { body, env: bindings });
        const id = r.headers.get('x-request-id');
        expect(id, path).toMatch(/^[0-9a-f-]{36}$/u);
        expect(r.status, path).toBe(401);
        expect([...r.headers.entries()].filter(([k]) => k !== 'x-request-id'), path).toEqual(CORS);
        expect(await r.text(), path).toBe(`{"error":"Malformed x-hana-home header","code":"invalid_home_identity","requestId":"${id}"}`);
      }
      // Home's removal cancel does not exist with the switch off: the router's own 404.
      const r = await send('POST', '/v1/home/link/retire/cancel', home, { body: '{}', env: bindings });
      const id = r.headers.get('x-request-id');
      expect(r.status).toBe(404);
      expect([...r.headers.entries()].filter(([k]) => k !== 'x-request-id')).toEqual([
        ['cache-control', 'no-store'],
        ['content-type', 'application/json; charset=utf-8'],
      ]);
      expect(await r.text()).toBe(`{"error":"Not found","code":"not_found","requestId":"${id}"}`);
      expect(near.viewCalls).toEqual([]);
      expect(near.sent).toEqual([]);
    });
  }

  it('the same answer as any other header whose jwt is not a token', async () => {
    const junk = await homeSignIn(async () => 'not a token');
    for (const who of [await passkeyHome(), junk]) {
      const r = await probe(who, { env: {} });
      expect([r.status, (await r.text()).replace(/"requestId":"[^"]+"/u, '')]).toEqual([401, '{"error":"Malformed x-hana-home header","code":"invalid_home_identity",}']);
    }
  });

  it('a Google Home sign-in deriving with a passkey proof: the token check refuses it as before (401 invalid_token), nothing is relayed and no record is read', async () => {
    const r = await derive(await googleHome(), await deriveBody(), { env: {} });
    const id = r.headers.get('x-request-id');
    expect(r.status).toBe(401);
    expect(await r.text()).toBe(`{"error":"Malformed token","code":"invalid_token","requestId":"${id}"}`);
    expect(recordReads()).toBe(0);
    expect(derives()).toEqual([]);
  });

  it('a Google Home sign-in answers the same with the switch on and off', async () => {
    const offR = await probe(await googleHome('g-same'), { env: {} });
    const onR = await probe(await googleHome('g-same'), { env: ON });
    expect([onR.status, (await onR.text()).replace(/"requestId":"[^"]+"/u, '')]).toEqual([offR.status, (await offR.text()).replace(/"requestId":"[^"]+"/u, '')]);
    expect(onR.status).toBe(200);
  });
});

describe('the identity gate with a passkey (PASSKEYS on)', () => {
  it('admits the passkey’s ordinary proof for hana-home with the Home nonce, made on the auth origin; ES256 and RS256', async () => {
    const rsa = await rs256Passkey();
    records.set(...recordOf(rsa));
    for (const p of [passkey, rsa]) {
      const r = await probe(await passkeyHome(p));
      expect(r.status).toBe(200);
      expect(await json(r)).toMatchObject({ name: null, shares: [] });
    }
  });

  it('works for a passkey with no wallet yet (Home says "no wallets yet"); the record is read once, then the verified proof is remembered', async () => {
    near.identities.delete(`passkey#${passkey.sub}`);
    fresh();
    const home = await passkeyHome();
    const before = recordReads();
    expect((await probe(home)).status).toBe(200);
    expect((await probe(home)).status).toBe(200);
    expect(recordReads() - before).toBe(1);
  });

  it('an app’s proof (aud passkey:<scope>) is never a Home identity, and costs no chain read', async () => {
    const r = await probe(await passkeyHome(passkey, { aud: passkeyAud(scope) }));
    expect(await refusal(r)).toEqual([401, 'not_a_home_client']);
    expect(near.viewCalls).toEqual([]);
  });

  it('a registering proof (even for hana-home) is refused before any chain read: Home never sets a passkey up', async () => {
    const r = await probe(await passkeyHome(passkey, { form: 'registering' }));
    expect(await refusal(r)).toEqual([401, 'registering_proof']);
    expect(near.viewCalls).toEqual([]);
  });

  it('a proof for another Home key’s nonce is refused before any chain read', async () => {
    const r = await probe(await passkeyHome(passkey, { otherNonce: true }));
    expect(await refusal(r)).toEqual([401, 'nonce_mismatch']);
    expect(near.viewCalls).toEqual([]);
  });

  it('a text that is not a proof is refused before any chain read', async () => {
    const r = await probe(await homeSignIn(async () => 'passkey:AAAA'));
    expect(await refusal(r)).toEqual([401, 'invalid_passkey_proof']);
    expect(near.viewCalls).toEqual([]);
  });

  it('only while ("passkey", "hana-home") is on the exit list in force: not listed, an old contract (no list), or only Google’s exit', async () => {
    const lists: EmailChain['exit'][] = [[], null, ['hana-exit.apps.googleusercontent.com']];
    for (const exit of lists) {
      near.exit = exit;
      fresh();
      const r = await probe(await passkeyHome());
      expect(await refusal(r), JSON.stringify(exit)).toEqual([401, 'not_a_home_client']);
    }
    expect(recordReads()).toBe(0);
    // A pending addition counts once its time has come, as for every exit client.
    near.exit = [];
    near.pendingExit = [{ provider: 'passkey', aud: PASSKEY_HOME_AUD, effective_at_ms: Date.now() + 60_000 }];
    fresh();
    expect(await refusal(await probe(await passkeyHome()))).toEqual([401, 'not_a_home_client']);
    near.pendingExit = [{ provider: 'passkey', aud: PASSKEY_HOME_AUD, effective_at_ms: Date.now() - 1 }];
    fresh();
    expect((await probe(await passkeyHome())).status).toBe(200);
  });

  it('a broken signature, an expired proof and a passkey with no record are refused (401, the page signs in again)', async () => {
    expect(await refusal(await probe(await passkeyHome(passkey, { breakSignature: true })))).toEqual([401, 'invalid_passkey_proof']);
    expect(await refusal(await probe(await passkeyHome(passkey, { expiresAtMs: Date.now() - 1 })))).toEqual([401, 'invalid_passkey_proof']);
    const stranger = es256Passkey();
    expect(await refusal(await probe(await passkeyHome(stranger)))).toEqual([401, 'passkey_not_set_up']);
    // Another passkey's record under this passkey's place: the key the record names is not the one the proof names.
    records.set(`${hex(stranger.cred)}:${hex(stranger.keyId)}`, { alg: passkey.alg, key: hex(passkey.key) });
    expect((await probe(await passkeyHome(stranger))).status).toBe(401);
  });

  it('a proof made on another listed Journear address is not a Home proof: the browser must have signed it on this request’s Origin', async () => {
    origins = [
      [RP_ID, RP_ORIGIN],
      [RP_ID, OTHER_ORIGIN],
    ];
    fresh();
    expect(await refusal(await probe(await passkeyHome(passkey, { origin: OTHER_ORIGIN })))).toEqual([401, 'passkey_origin_mismatch']);
    // And an address the contract does not list at all.
    expect(await refusal(await probe(await passkeyHome(passkey, { origin: 'https://evil.test' })))).toEqual([401, 'invalid_passkey_proof']);
  });

  it('the Home key’s signature is checked before the record is read, and a counter is single use as for a token', async () => {
    const home = await passkeyHome();
    const header = home.header('GET', '/v1/home/devices');
    const r = await call(PROBE, { headers: { origin: AUTH, 'x-hana-home': header, 'cf-connecting-ip': newIp() }, env: ON });
    expect(await refusal(r)).toEqual([401, 'invalid_signature']);
    expect(recordReads()).toBe(0);
    expect((await probe(home, { counter: 9_000_001 })).status).toBe(200);
    expect(await refusal(await probe(home, { counter: 9_000_001 }))).toEqual([409, 'counter_reused']);
  });

  it('a request from another origin is refused first, before the proof is looked at', async () => {
    const r = await send('GET', PROBE, await passkeyHome(), { origin: OTHER_ORIGIN });
    expect(await refusal(r)).toEqual([403, 'origin_not_allowed']);
    expect(near.viewCalls).toEqual([]);
  });

  it('when the chain can’t be read the answer is an outage (5xx), not "sign in again"', async () => {
    near.views.get_passkey = () => {
      throw new Error('node down');
    };
    const r = await probe(await passkeyHome());
    expect(r.status).toBeGreaterThanOrEqual(500);
  });

  it('a passkey keeps no name: Home’s name and name-sharing writes are refused and nothing is stored; the read answers "no name"', async () => {
    const home = await passkeyHome();
    const set = await send('POST', '/v1/home/profile', home, { body: '{"givenName":"Ada","familyName":"L"}' });
    expect(await refusal(set)).toEqual([403, 'passkey_no_name']);
    const share = await send('POST', '/v1/home/name-sharing', home, { body: '{"appId":"app_x","share":true}' });
    expect(await refusal(share)).toEqual([403, 'passkey_no_name']);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM home_profiles WHERE provider = 'passkey'").first<{ n: number }>())?.n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM name_shares WHERE provider = 'passkey'").first<{ n: number }>())?.n).toBe(0);
  });

  it('Home’s link cancel stays Google only', async () => {
    const r = await send('POST', '/v1/home/link/cancel', await passkeyHome(), { body: '{}' });
    expect(await refusal(r)).toEqual([403, 'google_only']);
  });

  it('the app list’s route for a passkey is the exit while ("passkey", "hana-home") is listed, else none', async () => {
    const config = await getConfig({ ...env, ...ON } as typeof env);
    const view = { id: scope, owners: [], clients: [['passkey', passkeyAud(scope)]] as [string, string][], pending: [], action_nonce: 0, created_at_ms: 1, allow_shared: true };
    const input = { provider: 'passkey', scope: view as never, config, heldClients: [], preferredClients: [], now: Date.now() };
    expect(homeCoverage(input)).toEqual({ coverage: 'exit', googleClientId: null });
    expect(homeCoverage({ ...input, scope: null })).toEqual({ coverage: 'none', googleClientId: null });
    expect(homeCoverage({ ...input, config: { ...config, exit_clients: [], pending_exit_clients: [] } })).toEqual({ coverage: 'none', googleClientId: null });
  });

  it('nothing in an answer or a log line carries the proof, its sub or its key', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(String(l)));
    const home = await passkeyHome(passkey, { breakSignature: true });
    const header = home.header('GET', PROBE);
    const r = await call(PROBE, { headers: { origin: AUTH, 'x-hana-home': header, 'cf-connecting-ip': newIp() }, env: ON });
    const text = await r.text();
    const ok = await (await probe(await passkeyHome())).text();
    for (const secret of [passkey.sub, hex(passkey.key), hex(passkey.cred), header.slice(20, 80)]) {
      expect(text).not.toContain(secret);
      expect(ok).not.toContain(secret);
      for (const l of lines) expect(l).not.toContain(secret);
    }
  });
});

describe('homeProofProblem: the checks on the bytes alone', () => {
  it('refuses another audience, the registering form and another nonce; passes the Home proof', async () => {
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const text = (o: Parameters<typeof proofFor>[3]) => proofFor(passkey, scope, nonce, o);
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
    expect(homeProofProblem(await text({ form: 'ordinary', aud: PASSKEY_HOME_AUD }), b64(nonce))).toBeNull();
    expect(homeProofProblem(await text({ form: 'ordinary', aud: passkeyAud(scope) }), b64(nonce))?.code).toBe('not_a_home_client');
    expect(homeProofProblem(await text({ form: 'registering', aud: PASSKEY_HOME_AUD }), b64(nonce))?.code).toBe('registering_proof');
    expect(homeProofProblem(await text({ form: 'ordinary', aud: PASSKEY_HOME_AUD }), b64(new Uint8Array(32)))?.code).toBe('nonce_mismatch');
    expect(homeProofProblem('passkey:', b64(nonce))?.code).toBe('invalid_passkey_proof');
  });
});

describe('POST /v1/home/login with a passkey (PASSKEYS on)', () => {
  it('opens the passkey’s own wallet through the Home pool: the proof relayed as is, the passkey CKD payload, no directory row, no Support ID', async () => {
    const home = await passkeyHome();
    const body = await deriveBody();
    const r = await derive(home, body);
    expect(r.status).toBe(200);
    const b = await json(r);
    expect(b.result).toEqual({ big_y: 'bls12381g1:Y', big_c: 'bls12381g1:C' });
    expect(b).not.toHaveProperty('supportId');
    const [tx] = derives();
    expect(derives()).toHaveLength(1);
    expect(tx!.args.jwt).toBe((JSON.parse(body) as Json).jwt);
    expect(tx!.args.scope_id).toBe(scope);
    expect(tx!.args.key_index).toBe(0);
    expect(tx!.args).not.toHaveProperty('link_jwt');
    // No wallet directory row for a passkey (D972 choice 18).
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM end_user_identities WHERE scope_id = ?1").bind(scope).first<{ n: number }>())?.n).toBe(0);
  });

  it('a passkey with no wallet in the scope is refused before the relay (the contract’s "Nothing to open here")', async () => {
    // No wallet: `opened` false.
    near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: false });
    fresh();
    expect(await refusal(await derive(await passkeyHome(), await deriveBody()))).toEqual([404, 'home_no_wallet']);
    // Links not open on chain (`opened` unread): refused too, as the contract's `Nothing to open here` would.
    near.identities.set(`passkey#${passkey.sub}`, { status: 'own', opened: true });
    near.unrecordedWallets = true;
    fresh();
    expect(await refusal(await derive(await passkeyHome(), await deriveBody()))).toEqual([404, 'home_no_wallet']);
    expect(derives()).toEqual([]);
  });

  it('an app’s proof in the body (aud passkey:<scope>) never works at Home, and costs no record read', async () => {
    const home = await passkeyHome();
    const before = recordReads();
    const r = await derive(home, await deriveBody(passkey, { aud: passkeyAud(scope) }));
    expect(await refusal(r)).toEqual([403, 'not_a_home_client']);
    expect(recordReads() - before).toBe(1); // the gate's own read only
    expect(derives()).toEqual([]);
  });

  it('a registering proof, a proof for another scope’s session and a broken signature are refused before the relay', async () => {
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(passkey, { form: 'registering' })))).toEqual([403, 'registering_proof']);
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(passkey, { nonceScope: `${scope}x` })))).toEqual([400, 'nonce_mismatch']);
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(passkey, { breakSignature: true })))).toEqual([401, 'invalid_passkey_proof']);
    expect(derives()).toEqual([]);
  });

  it('the body’s proof must keep the relay’s margin (the gate’s does not need it)', async () => {
    const r = await derive(await passkeyHome(), await deriveBody(passkey, { expiresAtMs: Date.now() + 30_000 }));
    expect(await refusal(r)).toEqual([401, 'invalid_passkey_proof']);
    expect(derives()).toEqual([]);
  });

  it('the Home sign-in’s own proof is not a derive proof (its nonce is Home’s, not the session’s)', async () => {
    const home = await passkeyHome();
    const header = JSON.parse(atob(home.header('GET', PROBE).replace(/-/gu, '+').replace(/_/gu, '/'))) as { jwt: string };
    const body = JSON.parse(await deriveBody()) as Json;
    const r = await derive(home, JSON.stringify({ ...body, jwt: header.jwt }));
    expect(await refusal(r)).toEqual([400, 'nonce_mismatch']);
    expect(derives()).toEqual([]);
  });

  it('only the same passkey Home signed in with: another passkey, a Google Home sign-in with a passkey body, and a passkey Home sign-in with a Google body are refused', async () => {
    const other = es256Passkey();
    records.set(...recordOf(other));
    hasWallet(other);
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(other)))).toEqual([403, 'home_account_mismatch']);
    const googleBefore = recordReads();
    expect(await refusal(await derive(await googleHome(), await deriveBody()))).toEqual([403, 'home_account_mismatch']);
    expect(recordReads()).toBe(googleBefore);
    // A Google token body under a passkey Home sign-in.
    const session = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + 15 * 60_000, salt: bytes(16, 3), keyIndex: 0, maxUses: 1 };
    const nonce = btoa(String.fromCharCode(...(await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: scope, ...session })))))
      .replace(/\+/gu, '-')
      .replace(/\//gu, '_')
      .replace(/=+$/u, '');
    const jwt = await google.sign({ iss: GOOGLE_ISS, aud: SHARED, sub: 'g-x', nonce, exp: Math.floor(Date.now() / 1000) + 3600 });
    const key = appKey(3n);
    const googleBody = JSON.stringify({ scopeId: scope, ...session, jwt, pk1: key.pk1, pk2: key.pk2, signature: await signSession(session.sessionPublicKey, 1, ckdPayload(key.pk1, key.pk2)) });
    expect(await refusal(await derive(await passkeyHome(), googleBody))).toEqual([403, 'home_account_mismatch']);
    expect(derives()).toEqual([]);
  });

  it('the session key must sign the passkey CKD payload (which covers the proof), not the token one', async () => {
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(passkey, { plainPayload: true })))).toEqual([401, 'invalid_signature']);
    expect(derives()).toEqual([]);
  });

  it('the body’s proof made on another listed address is refused', async () => {
    origins = [
      [RP_ID, RP_ORIGIN],
      [RP_ID, OTHER_ORIGIN],
    ];
    fresh();
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(passkey, { origin: OTHER_ORIGIN })))).toEqual([403, 'passkey_origin_mismatch']);
    expect(derives()).toEqual([]);
  });

  it('a passkey reaches Home only through ("passkey", "hana-home"): never an app’s or a shared client (checkHomeClientScope)', async () => {
    const e = { ...env, ...ON } as typeof env;
    expect(await checkHomeClientScope(e, 'passkey', PASSKEY_HOME_AUD, scope, Date.now(), undefined)).toBeNull();
    near.exit = [];
    fresh();
    expect(await checkHomeClientScope(e, 'passkey', PASSKEY_HOME_AUD, scope, Date.now(), undefined)).toMatchObject({ code: 'not_a_home_client' });
    expect(await checkHomeClientScope(e, 'passkey', passkeyAud(scope), scope, Date.now(), undefined)).toMatchObject({ code: 'not_a_home_client' });
  });

  it('an address blocked for refused passkey proofs is refused before the chain is read (D972 rule 16)', async () => {
    const ip = newIp();
    expect(await ipLimiter(ip).reserve('passkey-mismatch-block', Date.now() + 3_600_000, Date.now())).toBe(true);
    const home = await passkeyHome();
    const r = await derive(home, await deriveBody(), { ip });
    expect(await refusal(r)).toEqual([429, 'rate_limited']);
    expect(near.viewCalls).toEqual([]);
    expect(derives()).toEqual([]);
    // Reading Home is not held by the block: it costs the relayer nothing.
    expect((await probe(await passkeyHome(), { ip })).status).toBe(200);
  });

  it('a proof the contract’s passkey check refuses is a verifier mismatch: the alarm line, and the address keeps its open-relay slot', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(String(l)));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    refuseWith = `Smart contract panicked: ${PASSKEY_VERIFIER_PANICS.find((t) => t === 'Invalid passkey signature')}`;
    const ip = newIp();
    for (let i = 0; i < PASSKEY_OPEN.perIp; i++) {
      // A wallet of its own each time, so its own per-wallet limits and pool don't stand in the way.
      const p = es256Passkey();
      records.set(...recordOf(p));
      hasWallet(p);
      const r = await derive(await passkeyHome(p), await deriveBody(p), { ip });
      expect(r.status).toBe(422);
    }
    expect(lines.filter((l) => l.includes('passkey_verifier_mismatch'))).toHaveLength(PASSKEY_OPEN.perIp);
    for (const l of lines) expect(l).not.toContain(passkey.sub);
    // The address's slots are kept for the hour: the next passkey derive from it is refused before the relay.
    const p = es256Passkey();
    records.set(...recordOf(p));
    hasWallet(p);
    const sent = derives().length;
    const busy = await derive(await passkeyHome(p), await deriveBody(p), { ip });
    expect([busy.status, (await json(busy)).reason]).toEqual([429, 'passkey_busy']);
    expect(derives()).toHaveLength(sent);
  });

  it('a refusal that is no verdict on the proof (the session key in use) gives the slot back', async () => {
    const ip = newIp();
    for (let i = 0; i < PASSKEY_OPEN.perIp + 1; i++) {
      refuseWith = 'Smart contract panicked: Session key already in use';
      const p = es256Passkey();
      records.set(...recordOf(p));
      hasWallet(p);
      const r = await derive(await passkeyHome(p), await deriveBody(p), { ip });
      expect(r.status).not.toBe(429);
    }
  });
});

describe('Home’s removal cancel with a passkey Home sign-in', () => {
  it('the gate admits the passkey’s Home sign-in; the body still needs the scope’s own proof, never the hana-home one', async () => {
    // A contract of layout v7 (retire_delay_ms listed), so the route exists.
    const config = near.views.get_config!;
    near.views.get_config = () => ({ ...(config({}) as Json), retire_delay_ms: 604_800_000, pending_retire_delay: null });
    fresh();
    const home = await passkeyHome();
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const jwt = await proofFor(passkey, scope, nonce, { form: 'ordinary', aud: PASSKEY_HOME_AUD });
    const body = JSON.stringify({ jwt, epoch: 0, salt: Array.from(crypto.getRandomValues(new Uint8Array(32))), scopeId: scope });
    const r = await send('POST', '/v1/home/link/retire/cancel', home, { body });
    // Past the gate (no 401): the body's hana-home proof is refused as for another app.
    expect(await refusal(r)).toEqual([403, 'scope_mismatch']);
    expect(near.sent).toEqual([]);
  });

  // D1042: Home's request route is for a backup (Google or email). A passkey signed in to Home can't ask through it,
  // whatever the body holds: refused right after the gate, before the body is read.
  it('Home’s request to remove a passkey refuses a passkey Home sign-in: 403 backup_only, nothing read from the body, nothing relayed', async () => {
    const config = near.views.get_config!;
    near.views.get_config = () => ({ ...(config({}) as Json), retire_delay_ms: 604_800_000, pending_retire_delay: null });
    fresh();
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const own = await proofFor(passkey, scope, nonce, { form: 'ordinary' });
    for (const body of ['{}', 'not json', JSON.stringify({ jwt: own, epoch: 0, salt: Array.from(crypto.getRandomValues(new Uint8Array(32))), scopeId: scope })]) {
      const r = await send('POST', '/v1/home/link/retire', await passkeyHome(), { body });
      expect(await refusal(r)).toEqual([403, 'backup_only']);
    }
    expect(near.sent).toEqual([]);
  });
});

// ---- the security review of PR 349 ----

describe('a passkey whose removal is in force gets nothing of its former wallet from Home (review HIGH)', () => {
  /** Two RPC providers, as in every env that turns passkeys on: both are asked and must agree. */
  const TWO: Partial<typeof env> = { ...ON, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) };
  let removal: { inForce: boolean; effectiveAtMs: number } | null;
  let app: Awaited<ReturnType<typeof seedApp>>;
  const IN_FORCE = () => ({ inForce: true, effectiveAtMs: Date.now() - 60_000 });
  const WAITING = () => ({ inForce: false, effectiveAtMs: Date.now() + 7 * 86_400_000 });
  const identityReads = (): number => near.viewCalls.filter((v) => v.method === 'get_identity').length;
  const ownPath = () => sha256(new TextEncoder().encode(`${scope}#passkey#${passkey.sub}#0`));
  const id16 = () => crypto.getRandomValues(new Uint8Array(16));

  beforeEach(async () => {
    removal = null;
    const base = near.views.get_identity!;
    near.views.get_identity = (a) => {
      const v = base(a) as Json;
      if (a.provider !== 'passkey' || a.sub !== passkey.sub || !removal) return v;
      const r = removal;
      return { ...v, retirement: { requested_by: 'ab'.repeat(32), requested_at_ms: 1, effective_at_ms: r.effectiveAtMs, in_force: r.inForce, in_force_at_ms: r.inForce ? r.effectiveAtMs : null, recorded: false } };
    };
    app = await seedApp({ scope });
  });

  /** One device of the passkey's own wallet in `app`, with one consent under it. */
  async function ownDevice(): Promise<{ shareId: Uint8Array; consentId: Uint8Array }> {
    const shareId = id16();
    const consentId = id16();
    const pk = crypto.getRandomValues(new Uint8Array(32));
    const now = Date.now();
    await env.DB.prepare("INSERT INTO vault_shares (share_id, app_id, session_pk, path_hash, partner_origin, share_enc, kek_id, created_at, idle_until, abs_expires_at) VALUES (?1, ?2, ?3, ?4, 'https://partner.test', x'00', 1, ?5, ?6, ?6)")
      .bind(shareId, app.id, pk, await ownPath(), now, now + 3_600_000)
      .run();
    await env.DB.prepare("INSERT INTO vault_consents (consent_id, app_id, share_id, session_pk, path_hash, partner_origin, policy_id, label, granted_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, 'https://partner.test', ?6, 'Policy', ?7, ?8)")
      .bind(consentId, app.id, shareId, pk, await ownPath(), new Uint8Array(32), now, now + 3_600_000)
      .run();
    return { shareId, consentId };
  }
  const shareRevoked = async (shareId: Uint8Array) => (await env.DB.prepare('SELECT revoked_at FROM vault_shares WHERE share_id = ?1').bind(shareId).first<{ revoked_at: number | null }>())?.revoked_at !== null;
  const consentRevoked = async (consentId: Uint8Array) => (await env.DB.prepare('SELECT revoked_at FROM vault_consents WHERE consent_id = ?1').bind(consentId).first<{ revoked_at: number | null }>())?.revoked_at !== null;

  it('the devices list of the scope, the name state for its app, and the three stops: refused 409 sign_in_removed, nothing changed', async () => {
    removal = IN_FORCE();
    const d = await ownDevice();
    const home = await passkeyHome();
    const o = { env: TWO };
    expect(await refusal(await send('GET', `/v1/home/devices?scopeId=${scope}`, home, o))).toEqual([409, 'sign_in_removed']);
    expect(await refusal(await send('GET', `/v1/home/profile?appId=${app.id}`, home, o))).toEqual([409, 'sign_in_removed']);
    expect(await refusal(await send('POST', '/v1/home/shares/revoke', home, { ...o, body: JSON.stringify({ shareId: base64UrlEncode(d.shareId) }) }))).toEqual([409, 'sign_in_removed']);
    expect(await refusal(await send('POST', '/v1/home/consents/revoke', home, { ...o, body: JSON.stringify({ consentId: base64UrlEncode(d.consentId) }) }))).toEqual([409, 'sign_in_removed']);
    expect(await refusal(await send('POST', '/v1/home/email-sharing/revoke', home, { ...o, body: JSON.stringify({ appId: app.id }) }))).toEqual([409, 'sign_in_removed']);
    expect(await shareRevoked(d.shareId)).toBe(false);
    expect(await consentRevoked(d.consentId)).toBe(false);
  });

  it('a removal that is only waiting changes nothing, as on chain: the same routes serve the passkey', async () => {
    removal = WAITING();
    const d = await ownDevice();
    const home = await passkeyHome();
    const o = { env: TWO };
    const list = await send('GET', `/v1/home/devices?scopeId=${scope}`, home, o);
    expect(list.status).toBe(200);
    expect(await json(list)).toMatchObject({ scopes: [{ scopeId: scope, canStop: true }] });
    expect((await send('GET', `/v1/home/profile?appId=${app.id}`, home, o)).status).toBe(200);
    const email = await send('POST', '/v1/home/email-sharing/revoke', home, { ...o, body: JSON.stringify({ appId: app.id }) });
    expect((await json(email)).code).not.toBe('sign_in_removed');
    expect(await refusal(await send('POST', '/v1/home/consents/revoke', home, { ...o, body: JSON.stringify({ consentId: base64UrlEncode(d.consentId) }) }))).toEqual([200, undefined]);
    expect(await refusal(await send('POST', '/v1/home/shares/revoke', home, { ...o, body: JSON.stringify({ shareId: base64UrlEncode(d.shareId) }) }))).toEqual([200, undefined]);
    expect(await shareRevoked(d.shareId)).toBe(true);
    expect(await consentRevoked(d.consentId)).toBe(true);
  });

  it('a removal whose time has come by the Worker’s clock counts as in force, before the chain’s block says so', async () => {
    removal = { inForce: false, effectiveAtMs: Date.now() - 1 };
    expect(await refusal(await send('GET', `/v1/home/devices?scopeId=${scope}`, await passkeyHome(), { env: TWO }))).toEqual([409, 'sign_in_removed']);
  });

  it('Home’s derive: refused 409 sign_in_removed before anything is counted or relayed; a waiting removal still derives', async () => {
    removal = IN_FORCE();
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(), { env: TWO }))).toEqual([409, 'sign_in_removed']);
    expect(derives()).toEqual([]);
    expect(await env.DB.prepare('SELECT derives FROM home_usage').first()).toBeNull();
    removal = WAITING();
    expect((await derive(await passkeyHome(), await deriveBody(), { env: TWO })).status).toBe(200);
    expect(derives()).toHaveLength(1);
  });

  it('a fingerprint withdrawal from a removed passkey reports nothing (the answer is the same, nothing past the removal read)', async () => {
    const body = JSON.stringify({ scopeId: scope, chain: 'near', address: '1a'.repeat(32) });
    removal = IN_FORCE();
    let before = identityReads();
    const r = await send('POST', '/v1/home/fingerprint-withdraw', await passkeyHome(), { env: TWO, body });
    expect(await json(r)).toMatchObject({ reported: true });
    // The two providers' reads of the removal, and not the standing read a withdrawal makes next.
    expect(identityReads() - before).toBe(2);
    removal = WAITING();
    before = identityReads();
    expect(await json(await send('POST', '/v1/home/fingerprint-withdraw', await passkeyHome(), { env: TWO, body }))).toMatchObject({ reported: true });
    expect(identityReads() - before).toBeGreaterThan(2);
  });

  it('fails closed: providers that disagree, or a read that fails, answer 503 near_unavailable and change nothing', async () => {
    const d = await ownDevice();
    let n = 0;
    removal = null;
    const base = near.views.get_identity!;
    near.views.get_identity = (a) => {
      removal = n++ % 2 === 0 ? IN_FORCE() : null;
      return base(a);
    };
    const share = JSON.stringify({ shareId: base64UrlEncode(d.shareId) });
    expect(await refusal(await send('POST', '/v1/home/shares/revoke', await passkeyHome(), { env: TWO, body: share }))).toEqual([503, 'near_unavailable']);
    near.views.get_identity = () => {
      throw new Error('node down');
    };
    expect(await refusal(await send('GET', `/v1/home/devices?scopeId=${scope}`, await passkeyHome(), { env: TWO }))).toEqual([503, 'near_unavailable']);
    expect(await refusal(await derive(await passkeyHome(), await deriveBody(), { env: TWO }))).toEqual([502, 'near_unavailable']);
    expect(await shareRevoked(d.shareId)).toBe(false);
    expect(derives()).toEqual([]);
  });

  it('the list that needs no scope shows a passkey nothing, without asking the chain (a passkey has no directory row)', async () => {
    removal = IN_FORCE();
    const before = identityReads();
    const r = await send('GET', '/v1/home/devices', await passkeyHome(), { env: TWO });
    expect(await json(r)).toMatchObject({ scopes: [], nextCursor: null });
    expect(identityReads() - before).toBe(0);
  });

  it('one provider configured: that one is asked', async () => {
    removal = IN_FORCE();
    const before = identityReads();
    expect(await refusal(await send('GET', `/v1/home/devices?scopeId=${scope}`, await passkeyHome(), { env: { ...ON, NEAR_RPC_FALLBACKS: '' } }))).toEqual([409, 'sign_in_removed']);
    expect(identityReads() - before).toBe(1);
  });
});

describe('a passkey derive counts in the daily share of identities Home does not know (review MEDIUM, D540)', () => {
  // The day's row keyed by the clock: start each test a second into a minute that isn't its hour's last (helpers.ts
  // startOfMinuteClock), or a UTC midnight between the seed and the derive counts the derive in the next day's row.
  // Date.now, not `new Date()`: the Worker's clock, which startOfMinuteClock moves (and `new Date()` doesn't follow).
  beforeEach(startOfMinuteClock);
  const day = () => new Date(Date.now()).toISOString().slice(0, 10);
  it('even when the passkey has opened its wallet: at the share’s ceiling a passkey derive is 429 home_busy, nothing relayed', async () => {
    const e = { ...ON, HOME_DERIVES_PER_DAY: '10' };
    // The share of 10 is 2 (20%): one used by anyone not known.
    await env.DB.prepare('INSERT INTO home_usage (day, derives, unrecorded) VALUES (?1, 1, 1)').bind(day()).run();
    expect((await derive(await passkeyHome(), await deriveBody(), { env: e })).status).toBe(200);
    expect(await env.DB.prepare('SELECT derives, unrecorded FROM home_usage WHERE day = ?1').bind(day()).first()).toEqual({ derives: 2, unrecorded: 2 });
    const r = await derive(await passkeyHome(), await deriveBody(), { env: e });
    expect(await refusal(r)).toEqual([429, 'home_busy']);
    expect(derives()).toHaveLength(1);
  });

  it('a passkey derive given back (here 429 passkey_busy) returns its slot of the share, not only of the total', async () => {
    const e = { ...ON, HOME_DERIVES_PER_DAY: '10' };
    await env.DB.prepare('INSERT INTO home_usage (day, derives, unrecorded) VALUES (?1, 1, 1)').bind(day()).run();
    // The address's open-relay slots are all taken.
    const ip = newIp();
    const until = Date.now() + 60_000;
    for (let i = 0; i < PASSKEY_OPEN.perIp; i++) await ipLimiter(ip).lease('passkey-open', PASSKEY_OPEN.perIp, `held-${i}`, until, Date.now());
    const busy = await derive(await passkeyHome(), await deriveBody(), { env: e, ip });
    expect([busy.status, (await json(busy)).reason]).toEqual([429, 'passkey_busy']);
    expect(await env.DB.prepare('SELECT derives, unrecorded FROM home_usage WHERE day = ?1').bind(day()).first()).toEqual({ derives: 1, unrecorded: 1 });
    // So the share's last slot is still there for the next one.
    expect((await derive(await passkeyHome(), await deriveBody(), { env: e })).status).toBe(200);
    expect(await env.DB.prepare('SELECT derives, unrecorded FROM home_usage WHERE day = ?1').bind(day()).first()).toEqual({ derives: 2, unrecorded: 2 });
  });
});

describe('the gate’s memory of a verified Home proof (review LOW)', () => {
  const envOn = { ...env, ...ON } as typeof env;
  async function gateProof(o: { breakSignature?: boolean } = {}): Promise<{ text: string; nonce: string }> {
    const nonceBytes = crypto.getRandomValues(new Uint8Array(32));
    const text = await proofFor(passkey, scope, nonceBytes, { form: 'ordinary', aud: PASSKEY_HOME_AUD, ...(o.breakSignature ? { breakSignature: true } : {}) });
    return { text, nonce: base64UrlEncode(nonceBytes) };
  }

  it('remembers a verified proof for at most a minute, per Origin; then reads the record again', async () => {
    const { text, nonce } = await gateProof();
    const now = Date.now();
    const before = recordReads();
    expect(await verifyHomeGatePasskey(envOn, text, now, { nonce, origin: AUTH })).toEqual({ ok: true, who: { provider: 'passkey', sub: passkey.sub } });
    expect(await verifyHomeGatePasskey(envOn, text, now + HOME_PROOF_CACHE_MS - 1, { nonce, origin: AUTH })).toMatchObject({ ok: true });
    expect(recordReads() - before).toBe(1);
    // Another Origin is never served from it (and is refused: the proof was made on the auth origin).
    expect(await verifyHomeGatePasskey(envOn, text, now, { nonce, origin: OTHER_ORIGIN })).toMatchObject({ ok: false });
    expect(recordReads() - before).toBe(2);
    expect(await verifyHomeGatePasskey(envOn, text, now + HOME_PROOF_CACHE_MS, { nonce, origin: AUTH })).toMatchObject({ ok: true });
    expect(recordReads() - before).toBe(3);
  });

  it('never remembers a refused proof, and never past the proof’s own end', async () => {
    const bad = await gateProof({ breakSignature: true });
    const before = recordReads();
    expect(await verifyHomeGatePasskey(envOn, bad.text, Date.now(), { nonce: bad.nonce, origin: AUTH })).toMatchObject({ ok: false });
    expect(await verifyHomeGatePasskey(envOn, bad.text, Date.now(), { nonce: bad.nonce, origin: AUTH })).toMatchObject({ ok: false });
    expect(recordReads() - before).toBe(2);
    const nonceBytes = crypto.getRandomValues(new Uint8Array(32));
    const end = Date.now() + 10_000;
    const text = await proofFor(passkey, scope, nonceBytes, { form: 'ordinary', aud: PASSKEY_HOME_AUD, expiresAtMs: end });
    const nonce = base64UrlEncode(nonceBytes);
    expect(await verifyHomeGatePasskey(envOn, text, end - 20_000, { nonce, origin: AUTH })).toMatchObject({ ok: true });
    // Past the proof's end: not served from memory, and the full check refuses it.
    expect(await verifyHomeGatePasskey(envOn, text, end, { nonce, origin: AUTH })).toMatchObject({ ok: false, code: 'invalid_passkey_proof' });
  });
});
