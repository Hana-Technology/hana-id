// Passkey sign-in at POST /v1/login (docs/passkey-spec.md piece 5, first part; D972): the switch, verify-before-relay
// for every refusal, the session key's signature over the proof, the first-time limits counted on attempts, the
// verifier-mismatch alarm with its IP block and app stop, the panic cache's key, and what is never logged. The
// contract here is a stand-in that does not check proofs (passkey-helpers.ts): what the API itself refuses is the
// subject. Proofs come from throwaway keys made in each test.
import { PASSKEY_MAX_AHEAD_MS, passkeyAud } from '@hana-id/core/passkey';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hex } from '../src/bytes.ts';
import { ipKey, limiter } from '../src/handlers.ts';
import { clearPanicCache } from '../src/panic-cache.ts';
import { RateLimiter } from '../src/rate-limiter.ts';
import { PASSKEY_ORIGIN_MARGIN_MS, PasskeyViewError, addressVerdictTiming, forgetPasskeyConfig, parsePasskeyConfig, parsePasskeyRecord, passkeyAddressVerdict, passkeyOrigins } from '../src/passkey/chain.ts';
import { PASSKEY_REFUSAL_TEXTS } from '../src/passkey/verifier-panics.ts';
import { PASSKEY_AUTO_STOP_MS, PASSKEY_FIRST_TIME, PASSKEY_MISMATCH, PASSKEY_OPEN, PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN_IP_LEASE, PASSKEY_OPEN_LEASE_MS, PASSKEY_RELAY_DEADLINE_MS, PASSKEY_STATE_REFUSALS, PASSKEY_TIME_REFUSALS, PASSKEY_UNCOUNTED_REFUSALS, PASSKEY_VERIFIER_PANICS, isListedPasskeyRefusal, isPasskeyStateRefusal, isPasskeyVerifierMismatch, passkeyFirstLimiterKey, passkeyOpenLimiterKey, passkeySeenKey, passkeyStopped, recordPasskeyAddressRefusal, recordPasskeyMismatch, reservePasskeyRelay, settledPasskeyRelay } from '../src/passkey/limits.ts';
import { env as startupEnv } from 'cloudflare:workers';
import { PASSKEY_WARM, passkeyKnownAnswer, warmPasskeyVerifier } from '../src/passkey/warm.ts';
import { SIGNER_PANICS_BEFORE_PASSKEYS } from '../src/passkey/signer-panics.ts';
import { PASSKEY_RELAY_MARGIN_MS, passkeyRequestKey } from '../src/passkey/verify.ts';
import { ckdPayload } from '../src/session-crypto.ts';
import { RELAY_DEADLINE_GRACE_MS } from '../src/relayer-pool.ts';
import { clearViewCaches } from '../src/views.ts';
import { ORIGIN, call, chain, google, seedApp, seedPlan, signSession, startOfMinuteClock, uid } from './helpers.ts';
import { AUTH, hanaHeaders, loginBody, withCombinedCall } from './login-helpers.ts';
import { receiptFailure } from './near-mock.ts';
import { PASSKEYS_ENV, RP_ID, allowPasskeyLogin, type PasskeyChain, type TestPasskey, es256Passkey, passkeyChain, passkeyLoginBody, recordKey, rs256Passkey } from './passkey-helpers.ts';
import { usageOf } from './usage-ledger.ts';

beforeEach(() => {
  // The second look's one retry waits a real second in production; a millisecond here.
  addressVerdictTiming.retryWaitMs = 1;
  forgetPasskeyConfig();
  clearViewCaches();
  clearPanicCache();
});
afterEach(() => vi.restoreAllMocks());

type Json = Record<string, unknown>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;
let ipCounter = 0;
/** The RateLimiter object of an IP address, as the Worker names it. */
const ipLimiter = (ip: string) => limiter(env, ipKey(new Request('https://api.test/', { headers: { 'cf-connecting-ip': ip } })));
const newIp = (): string => `10.77.${Math.floor(ipCounter / 250) % 250}.${ipCounter++ % 250}`;
/** POST /v1/login from the vault, with passkeys on unless `bindings` says otherwise. */
const login = (app: { key: string }, body: unknown, o: { ip?: string; bindings?: Partial<typeof env>; headers?: Record<string, string> } = {}): Promise<Response> =>
  call('/v1/login', { headers: { ...(o.headers ?? hanaHeaders(app)), 'cf-connecting-ip': o.ip ?? newIp() }, body, env: o.bindings ?? PASSKEYS_ENV });
const usage = (appId: string): string[] => usageOf(appId).map((e) => [e.endpoint, e.outcome, e.code, e.relayed ? 'relayed' : '-'].filter(Boolean).join(' '));
const events = async (appId: string, kind: string): Promise<{ id: string; org_id: string | null; scope_id: string | null; detail: Json }[]> =>
  (await env.DB.prepare('SELECT id, org_id, scope_id, detail_json FROM security_events WHERE app_id = ?1 AND kind = ?2 ORDER BY detected_at, id').bind(appId, kind).all<{ id: string; org_id: string | null; scope_id: string | null; detail_json: string }>()).results.map((r) => ({
    id: r.id,
    org_id: r.org_id,
    scope_id: r.scope_id,
    detail: JSON.parse(r.detail_json) as Json,
  }));
const seenRows = async (appId: string) => (await env.DB.prepare('SELECT key_hash, first_ok_day, returned_at FROM passkey_seen WHERE app_id = ?1').bind(appId).all<{ key_hash: string; first_ok_day: string; returned_at: number | null }>()).results;

async function setup(known: TestPasskey[] = []): Promise<{ app: Awaited<ReturnType<typeof seedApp>>; near: PasskeyChain }> {
  const app = await seedApp();
  await allowPasskeyLogin(app.id);
  return { app, near: passkeyChain(app.scope, known) };
}

describe('POST /v1/login with a passkey proof: the switch', () => {
  it('without PASSKEYS (every generated config): refused 403 login_method_disabled before the proof is read; no passkey view is read, nothing is relayed', async () => {
    const { app, near } = await setup();
    const body = await passkeyLoginBody(es256Passkey(), app.scope);
    for (const bindings of [{}, { PASSKEYS: '1' }, { PASSKEYS: 'true' }, { PASSKEYS: 'ON' }, { PASSKEYS: '' }] as Partial<typeof env>[]) {
      const res = await login(app, body, { bindings });
      expect(res.status).toBe(403);
      expect(await json(res)).toMatchObject({ code: 'login_method_disabled', error: 'Passkey sign-in is not turned on' });
    }
    // Even a text that is no proof at all is not read with the switch off.
    const junk = await login(app, { ...body, jwt: 'passkey:AAAA' }, { bindings: {} });
    expect(await json(junk)).toMatchObject({ code: 'login_method_disabled' });
    expect(near.viewCalls.filter((v) => v.method.includes('passkey'))).toEqual([]);
    expect(near.sent).toEqual([]);
    expect(await seenRows(app.id)).toEqual([]);
  });

  it('POST /v1/sessions never takes a passkey proof, with the switch on or off', async () => {
    const { app, near } = await setup();
    const { pk1: _1, pk2: _2, ...session } = await passkeyLoginBody(es256Passkey(), app.scope);
    for (const bindings of [{}, PASSKEYS_ENV] as Partial<typeof env>[]) {
      const res = await call('/v1/sessions', { headers: { 'x-hana-key': app.key, origin: ORIGIN }, body: session, env: bindings });
      expect(res.status).toBe(400);
      expect(await json(res)).toMatchObject({ code: 'bad_request', error: 'jwt must be an ID token' });
    }
    expect(near.sent).toEqual([]);
  });

  it('without PASSKEYS a passkey login with linkJwt or linkImmediate answers byte for byte as before the sign-up backup (D1030): refused 400, never dropped, nothing read or relayed', async () => {
    const { app, near } = await setup();
    const body = await passkeyLoginBody(es256Passkey(), app.scope);
    const emailForm = '{"payload":"x","signatures":[]}';
    const compact = await google.sign({ iss: 'https://accounts.google.com', aud: 'a.apps.googleusercontent.com', sub: 'g', nonce: 'n', exp: Math.floor(Date.now() / 1000) + 600 });
    const cases: [Record<string, unknown>, string][] = [
      [{ linkJwt: emailForm }, '{"error":"A passkey sign-in does not carry linkJwt","code":"bad_request"}'],
      [{ linkJwt: emailForm, linkImmediate: false }, '{"error":"A passkey sign-in does not carry linkJwt","code":"bad_request"}'],
      [{ linkJwt: emailForm, linkImmediate: true }, '{"error":"A passkey sign-in does not carry linkJwt","code":"bad_request"}'],
      [{ linkJwt: compact }, '{"error":"linkJwt must be an email token","code":"bad_request"}'],
      [{ linkJwt: 'passkey:AAAA' }, '{"error":"linkJwt must be an email token","code":"bad_request"}'],
      [{ linkJwt: 7 }, '{"error":"linkJwt must be an email token","code":"bad_request"}'],
      [{ linkJwt: emailForm, linkImmediate: 'yes' }, '{"error":"linkImmediate must be a boolean","code":"bad_request"}'],
      [{ linkImmediate: true }, '{"error":"linkImmediate needs a linkJwt","code":"bad_request"}'],
    ];
    for (const bindings of [{}, { PASSKEYS: '1' }, { PASSKEYS: 'ON' }, { PASSKEYS: '' }] as Partial<typeof env>[]) {
      for (const [overrides, text] of cases) {
        const res = await login(app, { ...body, ...overrides }, { bindings });
        // The body's text with only its request id taken out (a new one per request).
        const got = (await res.text()).replace(/,"requestId":"[0-9a-f-]{36}"\}$/u, '}');
        expect([res.status, res.headers.get('content-type'), got], JSON.stringify(overrides)).toEqual([400, 'application/json; charset=utf-8', text]);
      }
    }
    expect(near.viewCalls).toEqual([]);
    expect(near.sent).toEqual([]);
    expect(await seenRows(app.id)).toEqual([]);
  });
});

describe("POST /v1/login with a passkey proof: the app's own login_methods (P5-a)", () => {
  const LOGIN_METHODS_READ = 'SELECT login_methods FROM apps WHERE id = ?1';
  const methodsOf = async (appId: string): Promise<string> => (await env.DB.prepare('SELECT login_methods FROM apps WHERE id = ?1').bind(appId).first<{ login_methods: string }>())!.login_methods;

  it('an app whose login_methods does not name passkey: refused 403 login_method_disabled before the chain is read; nothing relayed, counted or stored', async () => {
    for (const methods of ['google', 'google,email']) {
      const app = await seedApp();
      await env.DB.prepare('UPDATE apps SET login_methods = ?2 WHERE id = ?1').bind(app.id, methods).run();
      const near = passkeyChain(app.scope);
      const ip = newIp();
      const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip });
      expect(res.status).toBe(403);
      expect(await json(res)).toMatchObject({ code: 'login_method_disabled', error: 'Passkey sign-in is not turned on for this app' });
      expect(near.viewCalls).toEqual([]);
      expect(near.sent).toEqual([]);
      expect(await seenRows(app.id)).toEqual([]);
      // No first-time attempt was taken from the address.
      const window = [{ name: 'passkey-first:hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perIpHour }];
      expect((await ipLimiter(ip).hit(window, Date.now(), PASSKEY_FIRST_TIME.perIpHour)).ok).toBe(true);
      expect(usage(app.id)).toEqual(['login rejected login_method_disabled -']);
    }
  });

  it('a shared scope: the passkey client in force for app A does not sign users in to app B, which never named passkey', async () => {
    const a = await seedApp({ sharedScope: true });
    await allowPasskeyLogin(a.id);
    const b = await seedApp({ scope: a.scope });
    const near = passkeyChain(a.scope);
    expect((await login(a, await passkeyLoginBody(es256Passkey(), a.scope))).status).toBe(200);
    const refused = await login(b, await passkeyLoginBody(es256Passkey(), b.scope));
    expect([refused.status, (await json(refused)).code]).toEqual([403, 'login_method_disabled']);
    expect(near.sent).toHaveLength(1);
    expect(await seenRows(b.id)).toEqual([]);
  });

  it('an app that names passkey is taken, beside Google alone or beside Google and email', async () => {
    for (const methods of ['google,passkey', 'google,email,passkey']) {
      const app = await seedApp();
      await env.DB.prepare('UPDATE apps SET login_methods = ?2 WHERE id = ?1').bind(app.id, methods).run();
      const near = passkeyChain(app.scope);
      const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
      expect(near.sent).toHaveLength(1);
      expect(await methodsOf(app.id)).toBe(methods);
    }
  });

  it('login_methods that cannot be read: 503 config_unavailable, before the chain is read; nothing relayed', async () => {
    const { app, near } = await setup();
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      if (sql === LOGIN_METHODS_READ) throw new Error('D1 down');
      return prepare(sql);
    });
    const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect([res.status, (await json(res)).code]).toEqual([503, 'config_unavailable']);
    expect(near.viewCalls).toEqual([]);
    expect(near.sent).toEqual([]);
  });

  it('with the switch off the answer is what it was, whatever login_methods says, and login_methods is not read', async () => {
    for (const methods of ['google', 'google,passkey']) {
      const app = await seedApp();
      await env.DB.prepare('UPDATE apps SET login_methods = ?2 WHERE id = ?1').bind(app.id, methods).run();
      const near = passkeyChain(app.scope);
      const prepare = env.DB.prepare.bind(env.DB);
      const reads: string[] = [];
      const spy = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
        reads.push(sql);
        return prepare(sql);
      });
      const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { bindings: {} });
      spy.mockRestore();
      expect(res.status).toBe(403);
      expect(await json(res)).toMatchObject({ code: 'login_method_disabled', error: 'Passkey sign-in is not turned on' });
      expect(reads).not.toContain(LOGIN_METHODS_READ);
      expect(near.viewCalls.filter((v) => v.method.includes('passkey'))).toEqual([]);
      expect(near.sent).toEqual([]);
    }
  });
});

describe('POST /v1/login with a passkey proof: verified, then relayed', () => {
  it('a registering ES256 proof: relays create_session_and_derive with the proof text as `jwt`, exactly as sent, and answers as any login', async () => {
    await startOfMinuteClock(); // the success's UTC day (`first_ok_day`), read back after it: never a day's last minute
    const { app, near } = await setup();
    const passkey = es256Passkey();
    const body = await passkeyLoginBody(passkey, app.scope);
    const res = await login(app, body);
    const out = await json(res);
    expect(res.status).toBe(200);
    expect(out).toMatchObject({ result: { big_y: 'bls12381g1:Y', big_c: 'bls12381g1:C' }, session: { scope_id: app.scope, expires_at_ms: body.expiresAtMs, max_uses: 1, used: 1 }, nearTx: expect.any(String) });
    expect(near.sent).toHaveLength(1);
    const tx = near.sent[0]!;
    expect([tx.receiverId, tx.method]).toEqual([env.SIGNER_ACCOUNT, 'create_session_and_derive']);
    expect(tx.args).toEqual({ jwt: body.jwt, scope_id: app.scope, session_public_key: body.sessionPublicKey, expires_at_ms: body.expiresAtMs, salt: body.salt, key_index: 0, max_uses: 1, signature: body.signature, pk1: body.pk1, pk2: body.pk2 });
    expect(String(body.jwt).startsWith('passkey:')).toBe(true);
    // A registering proof needs no record: the chain was asked for the settings and the registry, not for a passkey.
    expect(near.viewCalls.map((v) => v.method)).toContain('get_passkey_config');
    expect(near.viewCalls.map((v) => v.method)).not.toContain('get_passkey');
    expect(near.viewCalls.find((v) => v.method === 'scope_for_client')!.args).toEqual({ provider: 'passkey', aud: passkeyAud(app.scope) });
    expect(usage(app.id)).toEqual(['login ok relayed']);
    // The passkey is known in the app from now on, under a hash: no fingerprint, `sub` or credential id is stored.
    const rows = await seenRows(app.id);
    expect(rows).toEqual([{ key_hash: await passkeySeenKey(app.id, passkey.keyId), first_ok_day: new Date(Date.now()).toISOString().slice(0, 10), returned_at: null }]);
    expect(rows[0]!.key_hash).not.toBe(passkey.sub);
    expect(rows[0]!.key_hash).not.toBe(hex(passkey.cred));
  });

  it('an ordinary proof is checked against the record read from the chain (cred and key_id as hex); an RS256 passkey works the same', async () => {
    const es = es256Passkey();
    const rs = await rs256Passkey();
    const { app, near } = await setup([es, rs]);
    for (const passkey of [es, rs]) {
      near.viewCalls.length = 0;
      const res = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }));
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
      expect(near.viewCalls.filter((v) => v.method === 'get_passkey').map((v) => v.args)).toEqual([{ cred: hex(passkey.cred), key_id: hex(passkey.keyId) }]);
    }
    expect((await login(app, await passkeyLoginBody(rs, app.scope))).status).toBe(200);
    expect(near.sent).toHaveLength(3);
  });

  it('with two RPC endpoints the record is read from both, and they must agree: a record only one shows is refused 502, nothing relayed', async () => {
    const passkey = es256Passkey();
    const { app, near } = await setup([passkey]);
    const bindings = { ...PASSKEYS_ENV, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) };
    const ok = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }), { bindings });
    expect(ok.status).toBe(200);
    expect(near.viewCalls.filter((v) => v.method === 'get_passkey')).toHaveLength(2);
    // Now one provider shows the record and the other none; then two different keys.
    const record = near.passkeyRecords.get(recordKey(passkey))!;
    for (const other of [null, { alg: record.alg, key: hex(es256Passkey().key) }]) {
      let n = 0;
      near.views.get_passkey = () => (n++ % 2 === 0 ? record : other);
      const res = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }), { bindings });
      expect(res.status).toBe(502);
      expect(await json(res)).toMatchObject({ code: 'passkey_record_unconfirmed' });
    }
    expect(near.sent).toHaveLength(1);
  });

  it('the export window signs in the same way (a passkey export is a sign-in), under the export limit', async () => {
    const passkey = es256Passkey();
    const { app, near } = await setup([passkey]);
    const res = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary', overrides: { exportChain: 'evm' } }), { headers: hanaHeaders(app, AUTH) });
    expect(res.status).toBe(200);
    expect(near.sent).toHaveLength(1);
  });
});

describe('POST /v1/login with a passkey proof: the session’s own times and what a success stores', () => {
  it('a session that ends less than a minute from now, or within a minute of 24 hours, is refused 400 before anything is read or relayed (the contract judges it by the block’s time)', async () => {
    const { app, near } = await setup();
    const HOUR_24 = 24 * 3_600_000;
    for (const ahead of [1_500, 30_000, 59_000, HOUR_24 - 59_000, HOUR_24 - 1_000, HOUR_24 + 60_000]) {
      const body = await passkeyLoginBody(es256Passkey(), app.scope, { sessionExpiresInMs: ahead });
      const res = await login(app, body);
      expect(res.status, String(ahead)).toBe(400);
      // The rule and its sentence are every sign-in method's since D973 (validate.ts).
      expect(await json(res)).toMatchObject({ code: 'bad_request', error: 'expiresAtMs must be at least 1 minute and at most 23 hours 59 minutes from now' });
    }
    expect(near.viewCalls.filter((v) => v.method.includes('passkey'))).toEqual([]);
    expect(near.sent).toEqual([]);
    expect(await events(app.id, 'passkey_verifier_mismatch')).toEqual([]);
    // Just inside each edge it is taken.
    for (const ahead of [75_000, HOUR_24 - 75_000]) expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope, { sessionExpiresInMs: ahead }))).status, String(ahead)).toBe(200);
    expect(near.sent).toHaveLength(2);
  });

  it('a passkey sign-in writes no wallet directory row (the directory keeps a `sub` in clear) and answers no Support ID; a Google sign-in to the same app still does both', async () => {
    const { app } = await setup();
    const passkey = es256Passkey();
    const res = await login(app, await passkeyLoginBody(passkey, app.scope));
    const out = await json(res);
    expect(res.status).toBe(200);
    expect(out).not.toHaveProperty('supportId');
    const rows = async () => ({
      identities: (await env.DB.prepare('SELECT provider, sub FROM end_user_identities WHERE scope_id = ?1').bind(app.scope).all<{ provider: string; sub: string }>()).results,
      users: (await env.DB.prepare('SELECT COUNT(*) AS n FROM end_users WHERE scope_id = ?1').bind(app.scope).first<{ n: number }>())!.n,
    });
    expect(await rows()).toEqual({ identities: [], users: 0 });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM end_user_identities WHERE provider = 'passkey' OR sub = ?1").bind(passkey.sub).first<{ n: number }>())!.n).toBe(0);
    // The control: the directory is writable here, and a token sign-in to this app is recorded as before.
    const aud = `aud-${uid()}.apps.googleusercontent.com`;
    withCombinedCall(chain({ [aud]: app.scope }));
    const google = await call('/v1/login', { headers: hanaHeaders(app), body: await loginBody(app.scope, aud) });
    expect(google.status).toBe(200);
    expect(await json(google)).toHaveProperty('supportId');
    const after = await rows();
    expect(after.users).toBe(1);
    expect(after.identities.map((r) => r.provider)).toEqual(['google']);
  });

  it('a stopped app and a blocked address are refused before the chain is read: no passkey view, no record read', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, 1, 5)').bind(app.id).run();
    const stopped = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }));
    expect([stopped.status, (await json(stopped)).code]).toEqual([503, 'passkey_relays_stopped']);
    await env.DB.prepare('DELETE FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).run();
    const ip = newIp();
    expect(await ipLimiter(ip).reserve('passkey-mismatch-block', Date.now() + 3_600_000, Date.now())).toBe(true);
    const blocked = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip });
    expect([blocked.status, (await json(blocked)).code]).toEqual([429, 'rate_limited']);
    // D972 rule 16: nothing at all is read from the chain (no passkey view, and not D979's early get_config/get_issuer).
    expect(near.viewCalls.map((v) => v.method)).toEqual([]);
    expect(near.sent).toEqual([]);
    // With the switch off neither is even looked up: the answer is the switch's, and the chain isn't read either.
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches) VALUES (?1, 1, 5)').bind(app.id).run();
    const off = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: {} });
    expect((await json(off)).code).toBe('login_method_disabled');
    expect(near.viewCalls.map((v) => v.method)).toEqual([]);
  });
});

describe('POST /v1/login with a passkey proof: what is refused before a relay', () => {
  type Options = Parameters<typeof passkeyLoginBody>[2];
  // An expiry is made from the clock when the request is made (`(now) => …`), never when the file is collected: a
  // margin of 30 s or 60 s can pass between the two on a busy machine.
  const refusedCases: [string, Options | ((now: number) => Options), number, string, string | undefined][] = [
    ['a signature that does not verify', { breakSignature: true }, 401, 'invalid_passkey_proof', 'signature_invalid'],
    ['“user verified” not set', { flags: 0x01 }, 400, 'invalid_passkey_proof', 'user_not_verified'],
    ['“user present” not set', { flags: 0x04 }, 400, 'invalid_passkey_proof', 'user_not_present'],
    ['“backed up” without “can be backed up”', { flags: 0x15 }, 400, 'invalid_passkey_proof', 'backup_flags'],
    ['another passkey domain', { rpId: 'evil.test' }, 400, 'invalid_passkey_proof', 'rp_id_hash'],
    ['a web address that is not on the list', { origin: 'https://x.auth.test' }, 400, 'invalid_passkey_proof', 'client_data_origin'],
    ['a creation statement', { type: 'webauthn.create' }, 400, 'invalid_passkey_proof', 'client_data_type'],
    ['a prompt inside a frame', { crossOrigin: true }, 400, 'invalid_passkey_proof', 'client_data_cross_origin'],
    ['a proof already past its end', (now) => ({ expiresAtMs: now - 1 }), 401, 'invalid_passkey_proof', 'expired'],
    ['a proof with less than the relay margin left', (now) => ({ expiresAtMs: now + PASSKEY_RELAY_MARGIN_MS - 5_000 }), 401, 'invalid_passkey_proof', 'expired'],
    ['a proof dated more than an hour ahead', (now) => ({ expiresAtMs: now + PASSKEY_MAX_AHEAD_MS + 60_000 }), 400, 'invalid_passkey_proof', 'expires_too_far'],
    ['a proof inside the margin before the hour’s edge', (now) => ({ expiresAtMs: now + PASSKEY_MAX_AHEAD_MS - PASSKEY_RELAY_MARGIN_MS + 30_000 }), 400, 'invalid_passkey_proof', 'expires_too_far'],
    ['a proof for another app’s audience', { aud: 'passkey:someoneelse' }, 403, 'scope_mismatch', 'aud_mismatch'],
    ['a proof for Passport Home’s audience', { aud: 'hana-home' }, 403, 'scope_mismatch', 'aud_mismatch'],
    ['a proof whose nonce commits to another scope’s session', { nonceScope: 'otherscope' }, 400, 'nonce_mismatch', 'nonce_mismatch'],
  ];
  it.each(refusedCases)('%s: refused, nothing relayed, nothing counted or stored', async (_what, options, status, code, reason) => {
    const { app, near } = await setup();
    for (const form of ['registering', 'ordinary'] as const) {
      const passkey = es256Passkey();
      near.passkeyRecords.set(recordKey(passkey), { alg: passkey.alg, key: hex(passkey.key) });
      const res = await login(app, await passkeyLoginBody(passkey, app.scope, { ...(typeof options === 'function' ? options(Date.now()) : options), form }));
      const out = await json(res);
      expect([res.status, out.code, (out.data as Json | undefined)?.reason], form).toEqual([status, code, reason]);
    }
    expect(near.sent).toEqual([]);
    expect(await seenRows(app.id)).toEqual([]);
    expect(usage(app.id)).toEqual([`login rejected ${code} -`, `login rejected ${code} -`]);
  });

  it('a proof within both margins is taken (10 minutes ahead, as the page sets it; and just inside each edge)', async () => {
    const { app, near } = await setup();
    for (const expiresAtMs of [Date.now() + PASSKEY_RELAY_MARGIN_MS + 30_000, Date.now() + PASSKEY_MAX_AHEAD_MS - PASSKEY_RELAY_MARGIN_MS - 30_000]) {
      expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope, { expiresAtMs }))).status).toBe(200);
    }
    expect(near.sent).toHaveLength(2);
  });

  it('an ordinary proof with no record on chain: 409 passkey_not_set_up; a record that cannot be read: 502; a record that is not the key its fingerprint names: refused', async () => {
    const passkey = es256Passkey();
    const { app, near } = await setup();
    const none = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }));
    expect(none.status).toBe(409);
    expect(await json(none)).toMatchObject({ code: 'passkey_not_set_up', error: 'This passkey is not set up yet', data: { reason: 'no_record' } });
    // The view fails (an RPC error), then answers something that is not a record.
    for (const view of [
      () => {
        throw new Error('boom');
      },
      () => ({ alg: 3, key: 'zz' }),
      () => 'yes',
    ]) {
      near.views.get_passkey = view;
      const res = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }));
      expect(res.status).toBe(502);
      expect(await json(res)).toMatchObject({ code: 'near_unavailable', error: 'We couldn’t read this passkey just now, try again' });
    }
    // A reader that hands back someone else's key under this passkey's place.
    near.views.get_passkey = () => ({ alg: 1, key: hex(es256Passkey().key) });
    const lying = await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }));
    expect([lying.status, ((await json(lying)).data as Json).reason]).toEqual([400, 'record_mismatch']);
    expect(near.sent).toEqual([]);
  });

  it('a text that is not a proof in its one byte form is refused: by its shape (400 bad_request) or by the reader (400 invalid_passkey_proof)', async () => {
    const { app, near } = await setup();
    const good = await passkeyLoginBody(es256Passkey(), app.scope);
    const text = String(good.jwt);
    // Changes made to the proof's bytes, then written in the one base64url form (an ES256 signature's DER length
    // varies, so cutting the text itself would sometimes leave stray bits and be refused for that instead).
    const raw = Uint8Array.from(atob(text.slice(8).replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0));
    const asText = (b: Uint8Array): string => `passkey:${btoa(String.fromCharCode(...b)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')}`;
    const shapes: [string, string, string | undefined][] = [
      ['passkey:', 'bad_request', undefined],
      [`${text}=`, 'bad_request', undefined],
      [`${text} `, 'bad_request', undefined],
      [`passkey:${'A'.repeat(4096)}`, 'bad_request', undefined],
      [`Passkey:${text.slice(8)}`, 'bad_request', undefined],
      ['passkey:A', 'invalid_passkey_proof', 'text_base64'],
      [asText(Uint8Array.of(...raw, 0, 0, 0)), 'invalid_passkey_proof', 'proof_trailing'],
      [asText(raw.subarray(0, raw.length - 6)), 'invalid_passkey_proof', 'proof_truncated'],
      ['passkey:Ag', 'invalid_passkey_proof', 'proof_version'],
    ];
    for (const [jwt, code, reason] of shapes) {
      const res = await login(app, { ...good, jwt });
      const out = await json(res);
      expect([res.status, out.code, (out.data as Json | undefined)?.reason], jwt.slice(0, 24)).toEqual([400, code, reason]);
    }
    expect(near.sent).toEqual([]);
  });

  it('the session key must have signed the passkey CKD payload, which covers the proof’s exact text: the plain CKD payload, or another proof’s, is refused 401', async () => {
    const { app, near } = await setup();
    const passkey = es256Passkey();
    const body = await passkeyLoginBody(passkey, app.scope);
    const plain = await signSession(body.sessionPublicKey as number[], 1, ckdPayload(body.pk1 as string, body.pk2 as string));
    const res = await login(app, { ...body, signature: plain });
    expect(res.status).toBe(401);
    expect(await json(res)).toMatchObject({ code: 'invalid_signature' });
    // The untouched request passes: the refusal above was the signature's alone.
    expect((await login(app, body)).status).toBe(200);
    expect(near.sent).toHaveLength(1);
  });

  it('an app whose scope has no passkey client on chain: refused 403 by the registry check, nothing relayed', async () => {
    const { app, near } = await setup();
    near.views.scope_for_client = () => null;
    const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: 'unregistered_client' });
    // The passkey client of another scope: the audience is this app's, the registry says it is someone else's.
    clearViewCaches();
    near.views.scope_for_client = () => 'someoneelse';
    const other = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect([other.status, (await json(other)).code]).toEqual([403, 'scope_mismatch']);
    expect(near.sent).toEqual([]);
  });

  it('while the contract is paused: 503 paused, nothing relayed', async () => {
    const { app, near } = await setup();
    near.paused = true;
    const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect([res.status, (await json(res)).code]).toEqual([503, 'paused']);
    expect(near.sent).toEqual([]);
  });
});

describe('the passkey settings read from the chain (get_passkey_config)', () => {
  it('a contract with no such view, an RPC failure or an answer in another shape: 502 near_unavailable; an empty list: 403 login_method_disabled', async () => {
    const { app, near } = await setup();
    const body = () => passkeyLoginBody(es256Passkey(), app.scope);
    const answers: [unknown, number, string][] = [
      [undefined, 502, 'near_unavailable'],
      [() => null, 502, 'near_unavailable'],
      [() => ({ origins: 'https://auth.test' }), 502, 'near_unavailable'],
      [() => ({ origins: [[RP_ID]] }), 502, 'near_unavailable'],
      [() => ({ origins: [{ rp_id: RP_ID, origin: 'https://auth.test' }] }), 502, 'near_unavailable'],
      [() => ({ origins: [[RP_ID, 'https://auth.test']], pending_origins: [{ rp_id: 'a', origin: 'b' }] }), 502, 'near_unavailable'],
      [() => ({ origins: Array.from({ length: 5 }, () => [RP_ID, 'https://auth.test']) }), 502, 'near_unavailable'],
      [() => ({ origins: [], pending_origins: [] }), 403, 'login_method_disabled'],
    ];
    for (const [view, status, code] of answers) {
      forgetPasskeyConfig();
      if (view === undefined) delete near.views.get_passkey_config;
      else near.views.get_passkey_config = view as () => unknown;
      const res = await login(app, await body());
      expect([res.status, (await json(res)).code]).toEqual([status, code]);
    }
    expect(near.sent).toEqual([]);
  });

  it('is cached for a minute; an address still waiting does not count until its time has come', async () => {
    const { app, near } = await setup();
    near.passkeyOrigins = [];
    near.pendingPasskeyOrigins = [{ rp_id: RP_ID, origin: 'https://auth.test', effective_at_ms: Date.now() + 3_000_000 }];
    const early = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect([early.status, (await json(early)).code]).toEqual([403, 'login_method_disabled']);
    forgetPasskeyConfig();
    // Its time has come, but less than the margin ago: the block that would judge it may not be there yet.
    near.pendingPasskeyOrigins = [{ rp_id: RP_ID, origin: 'https://auth.test', effective_at_ms: Date.now() - PASSKEY_ORIGIN_MARGIN_MS + 20_000 }];
    const soon = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect([soon.status, (await json(soon)).code]).toEqual([403, 'login_method_disabled']);
    forgetPasskeyConfig();
    near.pendingPasskeyOrigins = [{ rp_id: RP_ID, origin: 'https://auth.test', effective_at_ms: Date.now() - PASSKEY_ORIGIN_MARGIN_MS - 1 }];
    near.viewCalls.length = 0;
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
    expect(near.viewCalls.filter((v) => v.method === 'get_passkey_config')).toHaveLength(1);
  });

  it('the parsers take only the documented shapes', () => {
    expect(parsePasskeyConfig({ origins: [['a.test', 'https://a.test']] })).toEqual({ origins: [{ rpId: 'a.test', origin: 'https://a.test' }], pending: [] });
    expect(parsePasskeyConfig({ origins: [], pending_origins: [{ rp_id: 'a.test', origin: 'https://a.test', effective_at_ms: 7 }] })).toEqual({ origins: [], pending: [{ rpId: 'a.test', origin: 'https://a.test', effectiveAtMs: 7 }] });
    for (const bad of [null, [], {}, { origins: [['a', 'b', 'c']] }, { origins: [['', 'b']] }, { origins: [[1, 'b']] }, { origins: [], pending_origins: {} }, { origins: [], pending_origins: [{ rp_id: 'a', origin: 'b', effective_at_ms: -1 }] }, { origins: [], pending_origins: [{ rp_id: 'a', origin: 'b', effective_at_ms: 1.5 }] }]) {
      expect(() => parsePasskeyConfig(bad), JSON.stringify(bad)).toThrow(PasskeyViewError);
    }
    expect(parsePasskeyRecord(null)).toBeNull();
    expect(parsePasskeyRecord({ alg: 1, key: '02ab' })).toEqual({ alg: 1, key: Uint8Array.of(2, 0xab) });
    for (const bad of [undefined, 'x', {}, { alg: 0, key: '02' }, { alg: 3, key: '02' }, { alg: '1', key: '02' }, { alg: 1, key: '2' }, { alg: 1, key: '02AB' }, { alg: 1, key: '' }, { alg: 1, key: [2] }, { alg: 1, key: 'ab'.repeat(600) }]) {
      expect(() => parsePasskeyRecord(bad), JSON.stringify(bad)).toThrow(PasskeyViewError);
    }
  });
});

describe('first-time passkey identities: counted when a relay is attempted', () => {
  it('per IP address: the limit’s worth of new passkeys from one address pass, the next is refused 429 with Retry-After; another address and a known passkey are not affected', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    const ip = newIp();
    const first = es256Passkey();
    expect((await login(app, await passkeyLoginBody(first, app.scope), { ip })).status).toBe(200);
    near.passkeyRecords.set(recordKey(first), { alg: first.alg, key: hex(first.key) });
    // The rest of the hour's allowance but two is counted directly: the app's own per-address limit (20 a minute by
    // default) is lower than this hour's figure, so that many real sign-ups cannot be sent inside one minute.
    await ipLimiter(ip).hit([{ name: 'passkey-first:hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perIpHour }], Date.now(), PASSKEY_FIRST_TIME.perIpHour - 3);
    for (let i = 0; i < 2; i++) expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip })).status, String(i)).toBe(200);
    const over = await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip });
    expect(over.status).toBe(429);
    expect(await json(over)).toMatchObject({ code: 'rate_limited', reason: 'passkey_first_time', error: 'Too many new passkeys from this network, try again later' });
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(near.sent).toHaveLength(3);
    expect(PASSKEY_FIRST_TIME.perIpHour).toBe(30);
    // A passkey that has signed in to this app before is not first-time: its ordinary proof passes from the same address.
    expect((await login(app, await passkeyLoginBody(first, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
    // Its registering proof again (a sign-up sent twice) is first-time by rule, and is refused there.
    expect((await login(app, await passkeyLoginBody(first, app.scope), { ip })).status).toBe(429);
    // Another address still signs up.
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
  });

  it('a passkey known on chain but new to this app is first-time until its first success here', async () => {
    await startOfMinuteClock();
    const passkey = es256Passkey();
    const { app } = await setup([passkey]);
    const ip = newIp();
    await ipLimiter(ip).hit([{ name: 'passkey-first:hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perIpHour }], Date.now(), PASSKEY_FIRST_TIME.perIpHour - 1);
    expect((await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
    // The address's limit is now used up; the passkey, seen here once, still signs in from it.
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip })).status).toBe(429);
    expect((await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
  });

  it('per app: past 80% of the hour one passkey_first_time_high event; at the limit new sign-ups are refused and existing users are not; the refused address’s own count is given back', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
    const sent = near.sent.length;
    const appLimiter = limiter(env, passkeyFirstLimiterKey(app.id));
    const threshold = Math.floor((PASSKEY_FIRST_TIME.perAppHour * PASSKEY_FIRST_TIME.alarmPct) / 100);
    const windows = [
      { name: 'hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perAppHour },
      { name: 'day', windowMs: 86_400_000, max: PASSKEY_FIRST_TIME.perAppDay },
      { name: 'hour:alarm', windowMs: 3_600_000, max: threshold, soft: true },
    ];
    // The app's hour already holds one (the known passkey's first sign-in here). Fill it to the threshold.
    await appLimiter.hit(windows, Date.now(), threshold - 1);
    expect(await events(app.id, 'passkey_first_time_high')).toEqual([]);
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
    const alarms = await events(app.id, 'passkey_first_time_high');
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toMatchObject({ org_id: 'org_legacy', scope_id: app.scope, detail: { window: 'hour', max: PASSKEY_FIRST_TIME.perAppHour, thresholdPct: PASSKEY_FIRST_TIME.alarmPct, windowStart: expect.any(Number) } });
    expect(Object.keys(alarms[0]!.detail).sort()).toEqual(['max', 'thresholdPct', 'window', 'windowStart']);
    // Fill the hour.
    await appLimiter.hit(windows, Date.now(), PASSKEY_FIRST_TIME.perAppHour - threshold - 2);
    const ip = newIp();
    const over = await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip });
    expect(over.status).toBe(429);
    expect(await json(over)).toMatchObject({ code: 'rate_limited', reason: 'passkey_first_time', error: 'Too many new passkeys for this app right now, try again later' });
    expect(near.sent).toHaveLength(sent + 2);
    // The refusal cost that address nothing: its whole hour is still there.
    expect(await ipLimiter(ip).hit([{ name: 'passkey-first:hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perIpHour }], Date.now(), PASSKEY_FIRST_TIME.perIpHour)).toEqual({ ok: true });
    // An existing user of the app signs in as before.
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
    expect(await events(app.id, 'passkey_first_time_high')).toHaveLength(1);
  });

  it('a proof the contract refuses still uses the limit up (attempts count, not successes); one the app’s own quota refuses does not', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    const ip = newIp();
    near.refuseWith = 'Invalid passkey signature';
    for (let i = 0; i < 2; i++) expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip })).status).toBe(422);
    near.refuseWith = null;
    // Two of the address's hour are gone: exactly max - 2 more fit.
    const window = [{ name: 'passkey-first:hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perIpHour }];
    expect((await ipLimiter(ip).hit(window, Date.now(), PASSKEY_FIRST_TIME.perIpHour - 1)).ok).toBe(false);
    expect((await ipLimiter(ip).hit(window, Date.now(), PASSKEY_FIRST_TIME.perIpHour - 2)).ok).toBe(true);

    // An app whose plan allows one relay a minute: the second sign-up is refused by the quota and is not counted.
    const plan = `plan_${uid()}`;
    await seedPlan(plan, 1, 1000, 100);
    const small = await seedApp({ plan });
    await allowPasskeyLogin(small.id);
    passkeyChain(small.scope);
    const ip2 = newIp();
    expect((await login(small, await passkeyLoginBody(es256Passkey(), small.scope), { ip: ip2 })).status).toBe(200);
    const refused = await login(small, await passkeyLoginBody(es256Passkey(), small.scope), { ip: ip2 });
    expect([refused.status, (await json(refused)).error]).toEqual([429, 'Rate limit exceeded (app per minute)']);
    expect((await ipLimiter(ip2).hit(window, Date.now(), PASSKEY_FIRST_TIME.perIpHour - 1)).ok).toBe(true);
  });

  it('a later sign-in on another UTC day sets returned_at once; the same day does not', async () => {
    const passkey = es256Passkey();
    const { app, near } = await setup();
    expect((await login(app, await passkeyLoginBody(passkey, app.scope))).status).toBe(200);
    near.passkeyRecords.set(recordKey(passkey), { alg: passkey.alg, key: hex(passkey.key) });
    expect((await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }))).status).toBe(200);
    expect((await seenRows(app.id))[0]!.returned_at).toBeNull();
    // As if the first sign-in had been yesterday.
    await env.DB.prepare("UPDATE passkey_seen SET first_ok_day = '2026-01-01' WHERE app_id = ?1").bind(app.id).run();
    expect((await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }))).status).toBe(200);
    const returned = (await seenRows(app.id))[0]!.returned_at;
    expect(returned).toEqual(expect.any(Number));
    expect((await login(app, await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }))).status).toBe(200);
    expect(await seenRows(app.id)).toEqual([{ key_hash: await passkeySeenKey(app.id, passkey.keyId), first_ok_day: '2026-01-01', returned_at: returned }]);
  });
});

describe('a proof the API accepted and the contract refused (verifier mismatch)', () => {
  it('each one: the contract’s refusal as the answer, one passkey_verifier_mismatch event with the transaction and no part of the proof, and the passkey settings read again', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    near.refuseWith = 'Invalid passkey signature';
    const passkey = es256Passkey();
    const res = await login(app, await passkeyLoginBody(passkey, app.scope));
    const out = await json(res);
    expect([res.status, out.code]).toEqual([422, 'contract_rejected']);
    const found = await events(app.id, 'passkey_verifier_mismatch');
    expect(found).toEqual([{ id: expect.stringMatching(/^se_/u), org_id: 'org_legacy', scope_id: app.scope, detail: { nearTx: out.nearTx, overThreshold: false, threshold: PASSKEY_MISMATCH.perAppHour, stopped: false } }]);
    expect(await seenRows(app.id)).toEqual([]);
    near.viewCalls.length = 0;
    await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
    expect(near.viewCalls.filter((v) => v.method === 'get_passkey_config')).toHaveLength(1);
  });

  it('from one address: after the third in an hour that address’s passkey sign-ins are refused 429; other addresses are not', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    near.refuseWith = 'Invalid passkey signature';
    for (let i = 0; i < PASSKEY_MISMATCH.perIpHour; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(422);
    near.refuseWith = null;
    const sent = near.sent.length;
    const blocked = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip });
    expect(blocked.status).toBe(429);
    expect(await json(blocked)).toMatchObject({ code: 'rate_limited', error: 'Too many passkey sign-ins were refused, try again later' });
    expect(near.sent).toHaveLength(sent);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
    expect(await events(app.id, 'passkey_verifier_mismatch')).toHaveLength(PASSKEY_MISMATCH.perIpHour);
  });

  it('from one address, when the block can’t be kept (its marker’s sweep alarm fails): the mismatches still answer 422, the failure is logged, and the address isn’t blocked (no marker left behind; its held relay slots still slow it)', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    const reserve = RateLimiter.prototype.reserve;
    vi.spyOn(RateLimiter.prototype, 'reserve').mockImplementation(function (this: RateLimiter, ...a: Parameters<RateLimiter['reserve']>) {
      return a[0] === 'passkey-mismatch-block' ? Promise.reject(new Error('storage down')) : reserve.apply(this, a);
    });
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    near.refuseWith = 'Invalid passkey signature';
    for (let i = 0; i < PASSKEY_MISMATCH.perIpHour; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(422);
    near.refuseWith = null;
    expect(lines.filter((l) => l.includes('"passkey_alarm_failed"') && l.includes('"ip_mismatch_count"'))).toHaveLength(1);
    expect(await ipLimiter(ip).marked('passkey-mismatch-block', Date.now())).toBe(false);
    // Not the block's refusal: only the mismatches' held relay slots still slow the address.
    const after = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip });
    expect([after.status, (await json(after)).reason]).toEqual([429, 'passkey_busy']);
  });

  it('five refusals by the contract’s passkey check for one app in a clock hour stop its passkey sign-ins for an hour, through the handler: the stop row and its end, 503 for everyone, then it lifts by itself', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    expect(PASSKEY_VERIFIER_PANICS).toContain('Invalid passkey signature');
    const row = () => env.DB.prepare('SELECT stopped_at, mismatches, expires_at FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first<{ stopped_at: number; mismatches: number; expires_at: number | null }>();
    near.refuseWith = 'Invalid passkey signature';
    // Each from another address (three from one would block that address first).
    for (let i = 0; i < PASSKEY_MISMATCH.perAppHour - 1; i++) expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(422);
    expect(await row()).toBeNull();
    const before = Date.now();
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(422);
    const stop = (await row())!;
    expect(stop.stopped_at).toBeGreaterThanOrEqual(before);
    expect(stop).toEqual({ stopped_at: stop.stopped_at, mismatches: PASSKEY_MISMATCH.perAppHour, expires_at: stop.stopped_at + PASSKEY_AUTO_STOP_MS });
    const found = await events(app.id, 'passkey_verifier_mismatch');
    expect(found.map((e) => [e.detail.overThreshold, e.detail.stopped])).toEqual([[false, false], [false, false], [false, false], [false, false], [true, true]]);
    expect(found.every((e) => e.detail.threshold === PASSKEY_MISMATCH.perAppHour)).toBe(true);
    // Stopped: nothing more is relayed for this app, whoever asks and whatever the contract would now say.
    near.refuseWith = null;
    const sent = near.sent.length;
    for (const body of [await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), await passkeyLoginBody(es256Passkey(), app.scope)]) {
      const res = await login(app, body);
      expect(res.status).toBe(503);
      expect(await json(res)).toMatchObject({ code: 'passkey_relays_stopped', error: 'Passkey sign-in is paused for this app, try again later or use another way to sign in' });
    }
    expect(near.sent).toHaveLength(sent);
    // Another app goes on.
    const other = await setup();
    expect((await login(other.app, await passkeyLoginBody(es256Passkey(), other.app.scope))).status).toBe(200);
    // It lifts by itself at its end, with no one deleting the row.
    passkeyChain(app.scope, [known]);
    // (The clock is moved on, still running: ten seconds short of the stop's end, then to its end.)
    const clock = (Date.now as unknown as { getMockImplementation(): () => number }).getMockImplementation();
    const short = stop.expires_at! - 10_000 - clock();
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + short);
    expect(await passkeyStopped(env.DB, app.id, Date.now())).toBe(true);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(503);
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + short + 10_000);
    expect(Date.now()).toBeGreaterThanOrEqual(stop.expires_at!);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
    // The mismatches used none of the app's open relays up.
    expect(await limiter(env, passkeyOpenLimiterKey(app.id)).leases(PASSKEY_OPEN_APP_LEASE, Date.now())).toBe(0);
  });

  // An address refusal is settled by a second look at the contract's list (chain.ts passkeyAddressVerdict): two
  // providers, each answering from a block at or after the refusal's.
  const TWO = { ...PASSKEYS_ENV, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) };
  const reasons = async (appId: string): Promise<unknown[]> => (await events(appId, 'passkey_verifier_mismatch')).map((e) => (e.detail as { reason?: string }).reason);
  const noStop = async (appId: string): Promise<void> => expect(await env.DB.prepare('SELECT 1 AS x FROM passkey_relay_stops WHERE app_id = ?1').bind(appId).first()).toBeNull();

  it('refused for the web address or passkey domain while both providers, read after the refusal, still hold the pair in force: a verifier mismatch like any other (event, the address blocked at three, the app stopped at five)', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    for (const panic of [PASSKEY_STATE_REFUSALS[0]!, PASSKEY_STATE_REFUSALS[1]!, PASSKEY_STATE_REFUSALS[0]!]) {
      near.refuseWith = panic;
      near.viewCalls.length = 0;
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status, panic).toBe(422);
      // The list: once for the proof, then once from each provider after the refusal.
      expect(near.viewCalls.filter((v) => v.method === 'get_passkey_config'), panic).toHaveLength(3);
    }
    const found = await events(app.id, 'passkey_verifier_mismatch');
    expect(found.map((e) => e.detail)).toEqual([0, 1, 2].map(() => ({ nearTx: expect.any(String), overThreshold: false, threshold: PASSKEY_MISMATCH.perAppHour, stopped: false })));
    // Counted against the address: its next passkey sign-in is refused.
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status).toBe(429);
    // And against the app: two more from other addresses make five, and the fifth writes the stop.
    near.refuseWith = PASSKEY_STATE_REFUSALS[1]!;
    for (let i = 0; i < 2; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    expect(((await events(app.id, 'passkey_verifier_mismatch')).at(-1)!.detail as { stopped: boolean }).stopped).toBe(true);
    expect(await env.DB.prepare('SELECT 1 AS x FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first()).not.toBeNull();
  });

  it('refused for the web address after the owner dropped it inside the cached read: an uncounted record each time, never a block or a stop, and the next proof is judged on the list in force', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    const inForce = near.passkeyOrigins;
    const n = PASSKEY_MISMATCH.perAppHour + 2;
    for (let i = 0; i < n; i++) {
      // This isolate's read holds the pair (a sign-in that works warms it); then the owner drops it on chain.
      near.passkeyOrigins = inForce;
      near.refuseWith = null;
      forgetPasskeyConfig();
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(200);
      near.passkeyOrigins = [];
      near.refuseWith = PASSKEY_STATE_REFUSALS[i % 2]!;
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status).toBe(422);
      // The cached read was dropped: the next proof is refused by this API, nothing relayed.
      const sent = near.sent.length;
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(403);
      expect(near.sent).toHaveLength(sent);
    }
    const found = await events(app.id, 'passkey_verifier_mismatch');
    expect(found.map((e) => e.detail)).toEqual(Array.from({ length: n }, () => ({ nearTx: expect.any(String), counted: false, reason: 'address_not_in_force', overThreshold: false, threshold: PASSKEY_MISMATCH.perAppHour, stopped: false })));
    await noStop(app.id);
    // All seven are in the list; only the hour's first is left for the admin feed to email (one alert per app per
    // reason per hour), the rest are written already marked notified. A counted mismatch is always left for the feed.
    const notified = async (appId: string): Promise<boolean[]> =>
      (await env.DB.prepare("SELECT notified_at FROM security_events WHERE app_id = ?1 AND kind = 'passkey_verifier_mismatch' ORDER BY detected_at, id").bind(appId).all<{ notified_at: number | null }>()).results.map((r) => r.notified_at !== null);
    // (Here all seven have one reason.)
    expect((await notified(app.id)).filter((x) => !x)).toHaveLength(1);
    expect((await notified(app.id)).filter((x) => x)).toHaveLength(n - 1);
    // Another app's first is its own alert. Each reason has its own: a harmless first row does not silence a more
    // telling one in the same hour. The next clock hour's first of a reason is one again. (All on the test's
    // clock, which starts at the top of a minute well inside its hour and is moved on by exactly an hour.)
    const other = await setup([known]);
    const target = { id: other.app.id, org_id: null, scope_id: other.app.scope };
    const hourOf = (t: number): number => Math.floor(t / 3_600_000);
    // Each row a time of its own, later than the one before: the list is read in time order, and two rows written in
    // the same millisecond (1 or 2 ms apart is usual) would come back in their ids' order, which is random.
    let last = 0;
    const at = (): number => (last = Math.max(Date.now(), last + 1));
    const startedIn = hourOf(Date.now());
    const rows: [string, Parameters<typeof recordPasskeyAddressRefusal>[3]][] = [
      ['a', 'address_not_in_force'],
      ['b', 'address_not_in_force'],
      ['c', 'address_list_disagrees'],
      ['d', 'address_read_before_refusal'],
      ['e', 'address_list_disagrees'],
      ['f', 'address_not_in_force'],
    ];
    for (const [tx, reason] of rows) await recordPasskeyAddressRefusal(env, target, `tx_other_${tx}`, reason, at(), `req_${tx}`);
    expect(hourOf(last)).toBe(startedIn);
    expect(await notified(other.app.id)).toEqual([false, true, false, false, true, true]);
    const clock = (Date.now as unknown as { getMockImplementation(): () => number }).getMockImplementation();
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + 3_600_000);
    expect(hourOf(Date.now())).toBe(startedIn + 1);
    await recordPasskeyAddressRefusal(env, target, 'tx_other_g', 'address_not_in_force', at(), 'req_g');
    await recordPasskeyAddressRefusal(env, target, 'tx_other_h', 'address_not_in_force', at(), 'req_h');
    await recordPasskeyAddressRefusal(env, target, 'tx_other_i', 'address_list_disagrees', at(), 'req_i');
    vi.spyOn(Date, 'now').mockImplementation(clock);
    expect(await notified(other.app.id)).toEqual([false, true, false, false, true, true, false, true, false]);
    // The same address, more than three times over: not blocked.
    near.passkeyOrigins = inForce;
    near.refuseWith = null;
    forgetPasskeyConfig();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status).toBe(200);
  });

  it('a pair that is only waiting again on the second look is not in force; a pair this API took as an addition just come due is never counted either', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const [rp_id, origin] = near.passkeyOrigins[0]!;
    for (const effective_at_ms of [Date.now() + 3_600_000, Date.now() - 1_000]) {
      near.passkeyOrigins = [[rp_id, origin]];
      near.pendingPasskeyOrigins = [];
      near.refuseWith = null;
      forgetPasskeyConfig();
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(200);
      // Removed and added back: on chain it now waits.
      near.passkeyOrigins = [];
      near.pendingPasskeyOrigins = [{ rp_id, origin, effective_at_ms }];
      near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    }
    expect(await reasons(app.id)).toEqual(['address_not_in_force', 'address_not_in_force']);
    // The API's read shows the pair as an addition whose time came two minutes ago (past its margin): the API
    // accepts the proof. The contract refuses (its block's clock decides). Whatever the second look shows, even
    // the pair in force on both providers, this is a matter of time and is not counted.
    const ip = newIp();
    for (let i = 0; i < PASSKEY_MISMATCH.perIpHour + 1; i++) {
      near.passkeyOrigins = [];
      near.pendingPasskeyOrigins = [{ rp_id, origin, effective_at_ms: Date.now() - 120_000 }];
      near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
      forgetPasskeyConfig();
      let reads = 0;
      const view = near.views.get_passkey_config!;
      near.views.get_passkey_config = (args) => {
        if (reads++ > 0) [near.passkeyOrigins, near.pendingPasskeyOrigins] = [[[rp_id, origin]], []];
        return view(args);
      };
      expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status).toBe(422);
      near.views.get_passkey_config = view;
    }
    expect((await reasons(app.id)).slice(2)).toEqual(Array.from({ length: PASSKEY_MISMATCH.perIpHour + 1 }, () => 'address_newly_in_force'));
    await noStop(app.id);
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status).toBe(200);
  });

  // (In three tests: one app's ordinary sign-in limit for a minute is not what is tested.)
  it.each([
    ['a read that fails or is out of shape, or one provider only', 0, 4],
    ['providers that differ', 4, 7],
    ['a read from before the refusal’s block, or a block that is not known', 7, 10],
  ])('every doubt about the second look is an uncounted record that names it, however often: %s', async (_name, from, to) => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    let ip = newIp();
    const view = near.views.get_passkey_config!;
    const [rp_id, origin] = near.passkeyOrigins[0]!;
    const refusedBlock = near.receiptBlockHash!;
    const older = 'ho1derB1ock11111111111111111111111111111111';
    type Doubt = { reason: string; bindings?: typeof TWO; arrange: () => void };
    const all: Doubt[] = [
      { reason: 'address_list_unreadable', arrange: () => (near.views.get_passkey_config = () => { throw new Error('rpc down'); }) },
      { reason: 'address_list_unreadable', arrange: () => (near.views.get_passkey_config = (() => ({ origins: 'x' })) as unknown as typeof view) },
      // One provider failing is enough: the other's word alone is not taken.
      { reason: 'address_list_unreadable', arrange: () => { let n = 0; near.views.get_passkey_config = (args) => { if (n++ === 1) throw new Error('rpc down'); return view(args); }; } },
      // No second provider configured: the pair is in force on the only one, and that is not enough.
      { reason: 'address_list_one_provider', bindings: PASSKEYS_ENV as typeof TWO, arrange: () => undefined },
      // One provider still shows the pair, the other shows it dropped (in either order).
      { reason: 'address_list_disagrees', arrange: () => { let n = 0; near.views.get_passkey_config = () => ({ origins: n++ === 0 ? [[rp_id, origin]] : [], pending_origins: [] }); } },
      { reason: 'address_list_disagrees', arrange: () => { let n = 0; near.views.get_passkey_config = () => ({ origins: n++ === 0 ? [] : [[rp_id, origin]], pending_origins: [] }); } },
      // The same list in force but a different waiting list: still not one answer.
      { reason: 'address_list_disagrees', arrange: () => { let n = 0; near.views.get_passkey_config = () => ({ origins: [[rp_id, origin]], pending_origins: n++ === 0 ? [] : [{ rp_id, origin: `${origin}:8443`, effective_at_ms: 1 }] }); } },
      // Both show the pair in force, but one answered from a block before the one the refusal ran in (a node
      // that is behind, or a read that raced the owner's removal): it may not show the removal yet. Still so on
      // the one retry. (One reading of the clock for all of a case's block times: it runs on between two readings,
      // so `older` read a millisecond later would be the refusal's own time, not before it.)
      { reason: 'address_read_before_refusal', arrange: () => { const t = Date.now(); near.blockTimes.set(refusedBlock, t + 5_000).set(older, t + 4_999).set(near.blockHash, t + 5_000); near.passkeyConfigBlockHashes.push(near.blockHash, older, near.blockHash, older); } },
      { reason: 'address_read_before_refusal', arrange: () => { const t = Date.now(); near.blockTimes.set(refusedBlock, t + 5_000).set(older, t + 4_999).set(near.blockHash, t + 6_000); near.passkeyConfigBlockHashes.push(older, near.blockHash, older, near.blockHash); } },
      // The outcome does not say which block the refusal ran in.
      { reason: 'address_refusal_block_unknown', arrange: () => (near.receiptBlockHash = null) },
    ];
    expect(all).toHaveLength(10);
    const doubts = all.slice(from, to);
    for (const doubt of doubts) {
      // (Its own address for each doubt: the ordinary sign-in limit for one address is not what is tested.)
      ip = newIp();
      // (Four from one address for each doubt: more than would block it, were they counted.)
      for (let i = 0; i < PASSKEY_MISMATCH.perIpHour + 1; i++) {
        near.views.get_passkey_config = view;
        near.receiptBlockHash = refusedBlock;
        near.blockTimes.clear();
        near.passkeyConfigBlockHashes.length = 0;
        near.refuseWith = null;
        forgetPasskeyConfig();
        const bindings = doubt.bindings ?? TWO;
        expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings })).status, doubt.reason).toBe(200);
        doubt.arrange();
        near.refuseWith = PASSKEY_STATE_REFUSALS[i % 2]!;
        expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings })).status, doubt.reason).toBe(422);
      }
    }
    near.views.get_passkey_config = view;
    near.receiptBlockHash = refusedBlock;
    near.blockTimes.clear();
    near.passkeyConfigBlockHashes.length = 0;
    near.refuseWith = null;
    const found = await events(app.id, 'passkey_verifier_mismatch');
    expect(found.every((e) => e.detail.counted === false && e.detail.stopped === false && e.detail.overThreshold === false)).toBe(true);
    expect(await reasons(app.id)).toEqual(doubts.flatMap((d) => Array.from({ length: PASSKEY_MISMATCH.perIpHour + 1 }, () => d.reason)));
    await noStop(app.id);
    forgetPasskeyConfig();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings: TWO })).status).toBe(200);
  });

  it('whether the pair was in force is said of the read the proof was judged against, not of the shared cache later: the cache dropped or replaced while the relay is in flight changes neither verdict', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const [rp_id, origin] = near.passkeyOrigins[0]!;
    // Judged against a read that held the pair IN FORCE. While the relay is in flight the cached read is dropped
    // (another request's refusal does that): asked then, the cache would say nothing and a real mismatch would be
    // missed. The contract refuses; both providers still hold the pair in force: counted.
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    near.onSendTx = () => {
      forgetPasskeyConfig();
      return undefined;
    };
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    expect(await reasons(app.id)).toEqual([undefined]);
    // And replaced by a read that shows the pair only waiting: still counted, on the same grounds (the second
    // look, not the cache, says what the contract holds: here the pair in force on both providers).
    near.onSendTx = undefined;
    let reads = 0;
    const view = near.views.get_passkey_config!;
    near.views.get_passkey_config = (args) => (reads++ === 1 ? { origins: [], pending_origins: [{ rp_id, origin, effective_at_ms: Date.now() - 120_000 }] } : view(args));
    near.onSendTx = async () => {
      forgetPasskeyConfig();
      // Another request's read fills the shared cache with a list in which the pair is a waiting addition come due.
      expect(await passkeyOrigins(TWO as unknown as typeof env, Date.now())).toEqual([{ rpId: rp_id, origin }]);
      return undefined;
    };
    forgetPasskeyConfig();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    expect(reads).toBe(4);
    expect(await reasons(app.id)).toEqual([undefined, undefined]);

    // The other way round: judged against a read in which the pair was a waiting addition come due. While the
    // relay is in flight the cache is replaced by a read that holds the pair in force, and the second look shows
    // it in force on both providers. Asked of the cache then, this would be counted; it is a matter of time.
    reads = 0;
    near.views.get_passkey_config = (args) => (reads++ === 0 ? { origins: [], pending_origins: [{ rp_id, origin, effective_at_ms: Date.now() - 120_000 }] } : view(args));
    near.onSendTx = async () => {
      forgetPasskeyConfig();
      expect(await passkeyOrigins(TWO as unknown as typeof env, Date.now())).toEqual([{ rpId: rp_id, origin }]);
      return undefined;
    };
    forgetPasskeyConfig();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    // (No second look is needed for that: two reads, the proof's and the other request's.)
    expect(reads).toBe(2);
    expect(await reasons(app.id)).toEqual([undefined, undefined, 'address_newly_in_force']);
    near.onSendTx = undefined;
    near.views.get_passkey_config = view;
  });

  it('a provider that answered from a block before the refusal’s is asked once more after about a second: caught up, the pair in force on both is a counted mismatch; still behind, the doubt stands; never a third read', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const [rp_id, origin] = near.passkeyOrigins[0]!;
    const older = 'ho1derB1ock11111111111111111111111111111111';
    const arrange = (): void => {
      near.blockTimes.clear();
      // One reading of the clock (it runs on between readings): `older` exactly a millisecond before the refusal's
      // block, and the latest block at it.
      const t = Date.now();
      near.blockTimes.set(near.receiptBlockHash!, t + 5_000).set(older, t + 4_999).set(near.blockHash, t + 5_000);
      near.passkeyConfigBlockHashes.length = 0;
      near.viewCalls.length = 0;
    };
    const lists = (): number => near.viewCalls.filter((v) => v.method === 'get_passkey_config').length;
    // Through the sign-in: the fallback provider is a block behind on the first read and has caught up on the second.
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(200);
    arrange();
    near.passkeyConfigBlockHashes.push(near.blockHash, older);
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    expect(lists()).toBe(4);
    expect(await reasons(app.id)).toEqual([undefined]);
    // Caught up, and the list it now shows no longer holds the pair (the owner's removal landed): not in force.
    near.refuseWith = null;
    forgetPasskeyConfig();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(200);
    arrange();
    near.passkeyConfigBlockHashes.push(older, older);
    const view = near.views.get_passkey_config!;
    let reads = 0;
    near.views.get_passkey_config = (args) => (reads++ < 2 ? view(args) : { origins: [], pending_origins: [] });
    near.refuseWith = PASSKEY_STATE_REFUSALS[1]!;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    expect(await reasons(app.id)).toEqual([undefined, 'address_not_in_force']);
    near.views.get_passkey_config = view;
    near.refuseWith = null;

    // The function itself, with the wait in hand: it waits once, for the configured time (a second), and only for
    // this doubt. The wait moves the test clock on; the second read is taken after it.
    addressVerdictTiming.retryWaitMs = 1_000;
    const pair = { rpId: rp_id, origin };
    const E = { ...env, ...TWO } as unknown as typeof env;
    const waits: number[] = [];
    const waited = (onWait: () => void) => async (ms: number): Promise<void> => {
      waits.push(ms);
      expect(lists()).toBe(2);
      onWait();
    };
    arrange();
    near.passkeyConfigBlockHashes.push(older, near.blockHash);
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, true, waited(() => undefined))).toBe('in_force');
    expect([waits, lists()]).toEqual([[1_000], 4]);
    // Still behind after the wait: the doubt, and no third read.
    arrange();
    near.passkeyConfigBlockHashes.push(near.blockHash, older, near.blockHash, older, near.blockHash, near.blockHash);
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, true, waited(() => undefined))).toBe('address_read_before_refusal');
    expect([waits, lists()]).toEqual([[1_000, 1_000], 4]);
    // The retry's read failing, or the providers differing on it, is that doubt, not a count.
    arrange();
    near.passkeyConfigBlockHashes.push(older, older);
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, true, waited(() => (near.views.get_passkey_config = () => { throw new Error('rpc down'); })))).toBe('address_list_unreadable');
    near.views.get_passkey_config = view;
    arrange();
    near.passkeyConfigBlockHashes.push(older, older);
    let n = 0;
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, true, waited(() => (near.views.get_passkey_config = () => ({ origins: n++ === 0 ? [[rp_id, origin]] : [], pending_origins: [] }))))).toBe('address_list_disagrees');
    near.views.get_passkey_config = view;
    // No wait for any other answer: both at or after the block, or a doubt of another kind.
    waits.length = 0;
    arrange();
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, true, waited(() => undefined))).toBe('in_force');
    expect(await passkeyAddressVerdict(E, pair, null, true, waited(() => undefined))).toBe('address_refusal_block_unknown');
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, false, waited(() => undefined))).toBe('address_newly_in_force');
    expect(await passkeyAddressVerdict({ ...env, ...PASSKEYS_ENV, NEAR_RPC_FALLBACKS: undefined } as unknown as typeof env, pair, near.receiptBlockHash, true, waited(() => undefined))).toBe('address_list_one_provider');
    expect(waits).toEqual([]);
    // The whole look ends by its deadline, as a doubt: a wait that never ends does not hold the slot for ever.
    addressVerdictTiming.deadlineMs = 20;
    arrange();
    near.passkeyConfigBlockHashes.push(older, older);
    expect(await passkeyAddressVerdict(E, pair, near.receiptBlockHash, true, () => new Promise<void>(() => undefined))).toBe('address_list_unreadable');
    addressVerdictTiming.deadlineMs = 20_000;
    near.blockTimes.clear();
    near.passkeyConfigBlockHashes.length = 0;
  });

  it('a read at exactly the refusal’s block counts as at or after it: the pair in force there on both providers is a mismatch', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    // One reading of the clock, so the two blocks' times are exactly equal (two readings could be a millisecond apart).
    const t = Date.now();
    near.blockTimes.set(near.receiptBlockHash!, t + 5_000).set(near.blockHash, t + 5_000);
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings: TWO })).status).toBe(422);
    expect(await reasons(app.id)).toEqual([undefined]);
    near.blockTimes.clear();
  });

  it('a refusal about the proof’s time, or one this API does not know, is no mismatch however often: no event, no block, no stop', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    // One address per text: an address's ordinary sign-in limit is not what is tried here.
    let ip = newIp();
    for (const panic of [...PASSKEY_TIME_REFUSALS, 'The passkey proof is refused']) {
      near.refuseWith = panic;
      ip = newIp();
      // More than would block an address (three) from one address, then more than would stop the app from others.
      for (let i = 0; i < PASSKEY_MISMATCH.perIpHour + 1; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status, panic).toBe(422);
      for (let i = 0; i < PASSKEY_MISMATCH.perAppHour; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status, panic).toBe(422);
    }
    near.refuseWith = null;
    expect(await events(app.id, 'passkey_verifier_mismatch')).toEqual([]);
    expect(await env.DB.prepare('SELECT 1 AS x FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first()).toBeNull();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
  });

  it('a stop a person writes holds until it is deleted (503 for everyone, other sign-in methods and other apps go on); one with an end lifts by itself', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    // As staff write it: no end.
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at) VALUES (?1, ?2)').bind(app.id, Date.now()).run();
    for (const body of [await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), await passkeyLoginBody(es256Passkey(), app.scope)]) {
      const res = await login(app, body);
      expect(res.status).toBe(503);
      expect(await json(res)).toMatchObject({ code: 'passkey_relays_stopped', error: 'Passkey sign-in is paused for this app, try again later or use another way to sign in' });
    }
    expect(near.sent).toEqual([]);
    expect(await passkeyStopped(env.DB, app.id, Date.now() + 365 * 86_400_000)).toBe(true);
    const other = await setup();
    expect((await login(other.app, await passkeyLoginBody(es256Passkey(), other.app.scope))).status).toBe(200);
    passkeyChain(app.scope, [known]);
    await env.DB.prepare('DELETE FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).run();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
    // One with an end: in force until then, gone after, with no one deleting it.
    const now = Date.now();
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, ?2, 5, ?3)').bind(app.id, now - 1000, now + 60_000).run();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(503);
    await env.DB.prepare('UPDATE passkey_relay_stops SET stopped_at = ?2, expires_at = ?3 WHERE app_id = ?1').bind(app.id, now - 10_000, now - 1).run();
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
  });

  it('the automatic stop, with a list of its own: five listed refusals in an hour write a stop that ends an hour later; unlisted ones never do; a person’s stop is never replaced, an ended automatic one is', async () => {
    await startOfMinuteClock();
    const { app } = await setup();
    const listed = ['Passkey signature is not valid'];
    const request = () => new Request('https://api.test/v1/login', { headers: { 'cf-connecting-ip': newIp() } });
    const target = { id: app.id, org_id: 'org_legacy', scope_id: app.scope };
    const row = () => env.DB.prepare('SELECT stopped_at, mismatches, expires_at FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first<{ stopped_at: number; mismatches: number; expires_at: number | null }>();
    expect(isListedPasskeyRefusal('Smart contract panicked: Passkey signature is not valid')).toBe(false);
    expect(isListedPasskeyRefusal('Smart contract panicked: Invalid passkey signature')).toBe(true);
    expect(isListedPasskeyRefusal('Smart contract panicked: Passkey signature is not valid', listed)).toBe(true);
    // Unlisted mismatches, however many: no stop.
    for (let i = 0; i < PASSKEY_MISMATCH.perAppHour + 3; i++) await recordPasskeyMismatch(env, request(), target, `tx_u${i}`, 'Smart contract panicked: something else', Date.now(), `req_u${i}`, listed);
    expect(await row()).toBeNull();
    // Listed ones: the fifth stops, for an hour.
    for (let i = 0; i < PASSKEY_MISMATCH.perAppHour - 1; i++) await recordPasskeyMismatch(env, request(), target, `tx_l${i}`, 'Smart contract panicked: Passkey signature is not valid', Date.now(), `req_l${i}`, listed);
    expect(await row()).toBeNull();
    const at = Date.now();
    await recordPasskeyMismatch(env, request(), target, 'tx_l_last', 'Smart contract panicked: Passkey signature is not valid', at, 'req_l_last', listed);
    expect(await row()).toEqual({ stopped_at: at, mismatches: PASSKEY_MISMATCH.perAppHour, expires_at: at + PASSKEY_AUTO_STOP_MS });
    expect(await passkeyStopped(env.DB, app.id, at + PASSKEY_AUTO_STOP_MS - 1)).toBe(true);
    expect(await passkeyStopped(env.DB, app.id, at + PASSKEY_AUTO_STOP_MS)).toBe(false);
    const last = (await events(app.id, 'passkey_verifier_mismatch')).at(-1)!;
    expect(last.detail).toMatchObject({ nearTx: 'tx_l_last', overThreshold: true, stopped: true });
    // A live stop is left as it is by a further one.
    await recordPasskeyMismatch(env, request(), target, 'tx_l_more', 'Smart contract panicked: Passkey signature is not valid', at + 5, 'req_l_more', listed);
    expect((await row())!.stopped_at).toBe(at);
    // Its event does not claim a stop it did not write.
    expect((await events(app.id, 'passkey_verifier_mismatch')).find((e) => e.detail.nearTx === 'tx_l_more')!.detail).toMatchObject({ overThreshold: true, stopped: false });
    // An ended automatic stop is replaced by a new one.
    await env.DB.prepare('UPDATE passkey_relay_stops SET stopped_at = ?2, expires_at = ?3 WHERE app_id = ?1').bind(app.id, at - 2 * PASSKEY_AUTO_STOP_MS, at - PASSKEY_AUTO_STOP_MS).run();
    await recordPasskeyMismatch(env, request(), target, 'tx_l_again', 'Smart contract panicked: Passkey signature is not valid', at + 10, 'req_l_again', listed);
    expect(await row()).toEqual({ stopped_at: at + 10, mismatches: PASSKEY_MISMATCH.perAppHour, expires_at: at + 10 + PASSKEY_AUTO_STOP_MS });
    // A person's stop (no end) is never touched.
    await env.DB.prepare('UPDATE passkey_relay_stops SET stopped_at = 7, mismatches = 0, expires_at = NULL WHERE app_id = ?1').bind(app.id).run();
    await recordPasskeyMismatch(env, request(), target, 'tx_l_staff', 'Smart contract panicked: Passkey signature is not valid', at + 20, 'req_l_staff', listed);
    expect(await row()).toEqual({ stopped_at: 7, mismatches: 0, expires_at: null });
    expect((await events(app.id, 'passkey_verifier_mismatch')).find((e) => e.detail.nearTx === 'tx_l_staff')!.detail).toMatchObject({ stopped: false });
    expect((await events(app.id, 'passkey_verifier_mismatch')).find((e) => e.detail.nearTx === 'tx_l_again')!.detail).toMatchObject({ stopped: true });
  });

  it('is not raised for a refusal that is no verdict on the proof: a session key in use, a pause, a link state, the MPC’s receipt, a relay that never ran', async () => {
    await startOfMinuteClock();
    const { app, near } = await setup();
    for (const panic of ['Session key already in use', 'Paused', 'Sign-in method link is pending', 'Account is full']) {
      clearPanicCache();
      near.refuseWith = panic;
      const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope));
      expect(res.status, panic).toBeGreaterThanOrEqual(400);
    }
    near.refuseWith = null;
    near.contract.create_session_and_derive = () => receiptFailure(env.MPC_ACCOUNT, 'MPC failed');
    expect((await json(await login(app, await passkeyLoginBody(es256Passkey(), app.scope)))).code).toBe('ckd_failed');
    expect(await events(app.id, 'passkey_verifier_mismatch')).toEqual([]);
    expect(await env.DB.prepare('SELECT 1 AS x FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first()).toBeNull();

    const failure = (error: string, executor: string | null = env.SIGNER_ACCOUNT, code = 'contract_rejected') => ({ ok: false as const, status: 422, code, error, executor }) as unknown as Parameters<typeof isPasskeyVerifierMismatch>[1];
    expect(isPasskeyVerifierMismatch(env, failure('Smart contract panicked: Invalid passkey signature'))).toBe(true);
    expect(isPasskeyVerifierMismatch(env, failure('Smart contract panicked: No such passkey'))).toBe(true);
    expect(isPasskeyVerifierMismatch(env, failure('Smart contract panicked: Paused'))).toBe(false);
    expect(isPasskeyVerifierMismatch(env, failure('Smart contract panicked: Session key already in use'))).toBe(false);
    expect(isPasskeyVerifierMismatch(env, failure('Smart contract panicked: Wrong epoch'))).toBe(false);
    expect(isPasskeyVerifierMismatch(env, failure('anything', env.MPC_ACCOUNT))).toBe(false);
    expect(isPasskeyVerifierMismatch(env, failure('anything', null))).toBe(false);
    expect(isPasskeyVerifierMismatch(env, failure('anything', env.SIGNER_ACCOUNT, 'near_unavailable'))).toBe(false);
  });
});

describe('open relays: requests sent side by side cannot outrun the mismatch counts', () => {
  it('six at once from one address, all refused by the contract’s passkey check: at most three are relayed, the rest are answered 429 without a relay, and the address is then blocked', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    near.refuseWith = 'Invalid passkey signature';
    const bodies = await Promise.all(Array.from({ length: 6 }, () => passkeyLoginBody(known, app.scope, { form: 'ordinary' })));
    const answers = await Promise.all(bodies.map((b) => login(app, b, { ip })));
    expect(near.sent.length).toBeLessThanOrEqual(PASSKEY_OPEN.perIp);
    expect(near.sent.length).toBe(PASSKEY_MISMATCH.perIpHour);
    expect(answers.filter((r) => r.status === 422)).toHaveLength(PASSKEY_OPEN.perIp);
    expect(answers.filter((r) => r.status === 429)).toHaveLength(6 - PASSKEY_OPEN.perIp);
    expect(await events(app.id, 'passkey_verifier_mismatch')).toHaveLength(PASSKEY_OPEN.perIp);
    // Three mismatches from one address never stop an app.
    expect(await env.DB.prepare('SELECT 1 AS x FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first()).toBeNull();
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(429);
    expect(near.sent).toHaveLength(PASSKEY_OPEN.perIp);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
  });

  it('six at once from one address, all refused for the web address with the pair still in force: the same rule holds (three relayed, three 429, the address blocked)', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const bindings = { ...PASSKEYS_ENV, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) };
    const ip = newIp();
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    const bodies = await Promise.all(Array.from({ length: 6 }, () => passkeyLoginBody(known, app.scope, { form: 'ordinary' })));
    const answers = await Promise.all(bodies.map((b) => login(app, b, { ip, bindings })));
    expect(near.sent.length).toBe(PASSKEY_MISMATCH.perIpHour);
    expect(answers.filter((r) => r.status === 422)).toHaveLength(PASSKEY_OPEN.perIp);
    expect(answers.filter((r) => r.status === 429)).toHaveLength(6 - PASSKEY_OPEN.perIp);
    const found = await events(app.id, 'passkey_verifier_mismatch');
    expect(found.map((e) => e.detail.counted)).toEqual([undefined, undefined, undefined]);
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings })).status).toBe(429);
    expect(near.sent).toHaveLength(PASSKEY_OPEN.perIp);
  });

  it('while the second look at the list is still being read, the address’s slots stay taken: more proofs from it are answered 429 without a relay, and once the look confirms the mismatch they stay refused', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const bindings = { ...PASSKEYS_ENV, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) };
    const ip = newIp();
    // The proof's own read of the list is this isolate's already (a sign-in that works warms it).
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { bindings })).status).toBe(200);
    near.sent.length = 0;
    near.viewCalls.length = 0;
    // The second look's reads (two for each of three refusals) are held open.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = 0;
    near.onView = (method) => (method === 'get_passkey_config' && held++ < 2 * PASSKEY_OPEN.perIp ? gate : undefined);
    near.refuseWith = PASSKEY_STATE_REFUSALS[1]!;
    const first = (await Promise.all(Array.from({ length: PASSKEY_OPEN.perIp }, () => passkeyLoginBody(known, app.scope, { form: 'ordinary' })))).map((b) => login(app, b, { ip, bindings }));
    await vi.waitFor(() => expect(near.viewCalls.filter((v) => v.method === 'get_passkey_config')).toHaveLength(2 * PASSKEY_OPEN.perIp));
    expect(near.sent).toHaveLength(PASSKEY_OPEN.perIp);
    // Refused by the contract, verdict not in yet: nothing more from this address is relayed.
    for (let i = 0; i < 3; i++) {
      const res = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings });
      expect(res.status).toBe(429);
    }
    expect(near.sent).toHaveLength(PASSKEY_OPEN.perIp);
    // Another address is not held up by it (its own second look is not held: the gate's count is used up).
    release();
    expect((await Promise.all(first)).map((r) => r.status)).toEqual([422, 422, 422]);
    near.onView = undefined;
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip, bindings })).status).toBe(429);
    expect(near.sent).toHaveLength(PASSKEY_OPEN.perIp);
    expect(await events(app.id, 'passkey_verifier_mismatch')).toHaveLength(PASSKEY_OPEN.perIp);
  });

  it('a second look that ends in a doubt gives the slots back: the address signs in again at once', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    // One provider only: every address refusal is a doubt.
    near.refuseWith = PASSKEY_STATE_REFUSALS[0]!;
    const bodies = await Promise.all(Array.from({ length: PASSKEY_OPEN.perIp }, () => passkeyLoginBody(known, app.scope, { form: 'ordinary' })));
    expect((await Promise.all(bodies.map((b) => login(app, b, { ip })))).map((r) => r.status)).toEqual([422, 422, 422]);
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
  });

  it('a slot is given back after a success, after a refusal that is no verdict on the proof, and after the app’s quota refuses: many sign-ins in a row from one address pass', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    for (let i = 0; i < PASSKEY_OPEN.perIp + 3; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status, String(i)).toBe(200);
    near.refuseWith = 'Session expiry must be within 7 days';
    for (let i = 0; i < PASSKEY_OPEN.perIp + 3; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status, String(i)).toBe(422);
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
    // Both objects are back at nothing open: the whole allowance is there.
    expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now())).toBe(0);
    expect(await limiter(env, passkeyOpenLimiterKey(app.id)).leases(PASSKEY_OPEN_APP_LEASE, Date.now())).toBe(0);

    const plan = `plan_${uid()}`;
    await seedPlan(plan, 1, 1000, 100);
    const small = await seedApp({ plan });
    await allowPasskeyLogin(small.id);
    const smallKnown = es256Passkey();
    passkeyChain(small.scope, [smallKnown]);
    const ip2 = newIp();
    expect((await login(small, await passkeyLoginBody(smallKnown, small.scope, { form: 'ordinary' }), { ip: ip2 })).status).toBe(200);
    for (let i = 0; i < PASSKEY_OPEN.perIp + 2; i++) expect((await login(small, await passkeyLoginBody(smallKnown, small.scope, { form: 'ordinary' }), { ip: ip2 })).status).toBe(429);
    expect(await ipLimiter(ip2).leases(PASSKEY_OPEN_IP_LEASE, Date.now())).toBe(0);
  });

  it('an app with its open relays used up refuses a further passkey relay 429 `passkey_busy`, and takes nothing from the caller', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    for (let i = 0; i < PASSKEY_OPEN.perApp; i++) expect(await limiter(env, passkeyOpenLimiterKey(app.id)).lease(PASSKEY_OPEN_APP_LEASE, PASSKEY_OPEN.perApp, `held_${i}`, Date.now() + PASSKEY_OPEN_LEASE_MS, Date.now())).toBe(true);
    const ip = newIp();
    const res = await login(app, await passkeyLoginBody(es256Passkey(), app.scope), { ip });
    expect(res.status).toBe(429);
    expect(await json(res)).toMatchObject({ code: 'rate_limited', reason: 'passkey_busy', error: 'Too many passkey sign-ins for this app at once, try again shortly' });
    expect(res.headers.get('retry-after')).toBe('5');
    expect(near.sent).toEqual([]);
    expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now())).toBe(0);
    expect((await ipLimiter(ip).hit([{ name: 'passkey-first:hour', windowMs: 3_600_000, max: PASSKEY_FIRST_TIME.perIpHour }], Date.now(), PASSKEY_FIRST_TIME.perIpHour)).ok).toBe(true);
  });
});

describe('an open-relay slot is a lease, settled on every path (the review of PR 213’s second push)', () => {
  const requestFrom = (ip: string) => new Request('https://api.test/v1/login', { headers: { 'cf-connecting-ip': ip } });
  const open = async (appId: string, ip: string, at = Date.now()) => ({ ip: await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, at), app: await limiter(env, passkeyOpenLimiterKey(appId)).leases(PASSKEY_OPEN_APP_LEASE, at) });
  const take = async (appId: string, ip: string, at = Date.now()) => {
    void at;
    const slot = await reservePasskeyRelay(env, requestFrom(ip), { id: appId }, 'req_test');
    if (!slot.ok) throw new Error(`no slot: ${slot.limit}`);
    return slot;
  };

  it('a throw between the reserve and the settle: the relay rejecting, or the mismatch test itself throwing, gives both slots back and throws on; settling twice counts once', async () => {
    await startOfMinuteClock();
    const { app } = await setup();
    const ip = newIp();
    await expect(settledPasskeyRelay(await take(app.id, ip), undefined, Promise.reject(new Error('relay broke')), () => true)).rejects.toThrow('relay broke');
    expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
    await expect(
      settledPasskeyRelay(await take(app.id, ip), undefined, Promise.resolve('answer'), () => {
        throw new Error('judge broke');
      }),
    ).rejects.toThrow('judge broke');
    expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
    // What runs after the settle (the mismatch's record) may throw: the answer still comes back, the slot is settled.
    expect(await settledPasskeyRelay(await take(app.id, ip), undefined, Promise.resolve('answer'), () => false, () => Promise.reject(new Error('record broke')))).toEqual({ result: 'answer', mismatch: false });
    expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
    const slot = await take(app.id, ip);
    const other = await take(app.id, ip);
    await slot.settle(false);
    await slot.settle(true);
    await slot.settle(false);
    expect(await open(app.id, ip)).toEqual({ ip: 1, app: 1 });
    await other.settle(false);
    expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
  });

  it('a settle that lands after the slot’s lease ended: "no verdict" changes nothing; a mismatch still takes the address’s slot for the hour from then; in between the address had its slot back', async () => {
    await startOfMinuteClock();
    const clock = (Date.now as unknown as { getMockImplementation(): () => number }).getMockImplementation();
    for (const mismatch of [false, true]) {
      // (Its own app each time: the test's clock goes back between the two, which a limiter object's clock does not.)
      const { app } = await setup();
      const ip = newIp();
      const slots = [];
      for (let i = 0; i < PASSKEY_OPEN.perIp; i++) slots.push(await take(app.id, ip));
      expect(await open(app.id, ip)).toEqual({ ip: PASSKEY_OPEN.perIp, app: PASSKEY_OPEN.perIp });
      expect((await reservePasskeyRelay(env, requestFrom(ip), { id: app.id }, 'req_full')).ok).toBe(false);
      // Nobody settles in time (the Worker stalled): the leases end by themselves.
      vi.spyOn(Date, 'now').mockImplementation(() => clock() + (PASSKEY_OPEN_LEASE_MS + 1_000));
      expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
      // In the gap the address can take a slot again (and gives it back).
      const gap = await take(app.id, ip);
      await gap.settle(false);
      // The late settles land now.
      for (const slot of slots) await slot.settle(mismatch);
      // The app's slot is never kept. A late "no verdict" leaves nothing; a late mismatch holds the address's slot
      // for PASSKEY_IP_BLOCK_MS from the moment it lands, as an on-time one does.
      expect(await open(app.id, ip)).toEqual({ ip: mismatch ? PASSKEY_OPEN.perIp : 0, app: 0 });
      expect((await reservePasskeyRelay(env, requestFrom(ip), { id: app.id }, 'req_after')).ok).toBe(!mismatch);
      if (mismatch) {
        expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + 3_600_000 - 1_000)).toBe(PASSKEY_OPEN.perIp);
        expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + 3_600_000 + 1_000)).toBe(0);
      }
      vi.spyOn(Date, 'now').mockImplementation(clock);
    }
  });

  it('the caller hangs up mid-relay: nobody awaits the answer, and the chain handed to waitUntil still settles the slot when the relay answers; a mismatch is still recorded and still keeps the address’s slot', async () => {
    await startOfMinuteClock();
    const { app } = await setup();
    const target = { id: app.id, org_id: 'org_legacy', scope_id: app.scope };
    for (const refused of [false, true]) {
      const ip = newIp();
      const kept: Promise<unknown>[] = [];
      const exec = { waitUntil: (p: Promise<unknown>) => void kept.push(p) };
      let answer!: (r: { ok: boolean; nearTx: string; error: string }) => void;
      const relayed = new Promise<{ ok: boolean; nearTx: string; error: string }>((r) => (answer = r));
      // The handler's own await is dropped with the request: the returned promise is deliberately not awaited.
      void settledPasskeyRelay(
        await take(app.id, ip),
        exec,
        relayed,
        (r) => !r.ok,
        async (r, mismatch) => {
          if (mismatch) await recordPasskeyMismatch(env, requestFrom(ip), target, r.nearTx, r.error, Date.now(), `req_${r.nearTx}`);
        },
      ).catch(() => undefined);
      expect(kept).toHaveLength(1);
      expect(await open(app.id, ip)).toEqual({ ip: 1, app: 1 });
      const nearTx = `tx_hangup_${refused ? 'refused' : 'ok'}`;
      answer({ ok: !refused, nearTx, error: refused ? 'Smart contract panicked: a passkey refusal' : '' });
      await Promise.all(kept);
      // The app's slot is always back; the address's is kept only by the mismatch, for an hour.
      expect(await open(app.id, ip)).toEqual({ ip: refused ? 1 : 0, app: 0 });
      expect((await events(app.id, 'passkey_verifier_mismatch')).filter((e) => e.detail.nearTx === nearTx)).toHaveLength(refused ? 1 : 0);
      if (refused) {
        expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + PASSKEY_OPEN_LEASE_MS + 1)).toBe(1);
        expect(await ipLimiter(ip).leases(PASSKEY_OPEN_IP_LEASE, Date.now() + 3_600_000 + 1000)).toBe(0);
      }
    }
  });

  it('the login handler hands the relay’s chain to waitUntil, so a hang-up cannot stop the settle', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app } = await setup([known]);
    const ip = newIp();
    const kept: Promise<unknown>[] = [];
    const exec = { waitUntil: (p: Promise<unknown>) => void kept.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
    const before = kept.length;
    const res = await call('/v1/login', { headers: { ...hanaHeaders(app), 'cf-connecting-ip': ip }, body: await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), env: PASSKEYS_ENV, exec });
    expect(res.status).toBe(200);
    expect(kept.length).toBeGreaterThan(before);
    await Promise.all(kept);
    expect(await open(app.id, ip)).toEqual({ ip: 0, app: 0 });
  });

  it('requests that never settle (cancelled, or their Worker evicted): one address holds at most its own three slots, another address and the app go on, and the slots free themselves after the lease', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const abuser = newIp();
    const started = Date.now();
    // Many requests from one address, each abandoned after its reserve: only three get a slot at all.
    const got = await Promise.all(Array.from({ length: 30 }, () => reservePasskeyRelay(env, requestFrom(abuser), { id: app.id }, 'req_abandoned')));
    expect(got.filter((g) => g.ok)).toHaveLength(PASSKEY_OPEN.perIp);
    expect(got.filter((g) => !g.ok).every((g) => !g.ok && g.limit === 'ip')).toBe(true);
    expect(await open(app.id, abuser)).toEqual({ ip: PASSKEY_OPEN.perIp, app: PASSKEY_OPEN.perIp });
    // That address is refused meanwhile, without a relay; everyone else signs in, in this app and in others.
    const busy = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip: abuser });
    expect([busy.status, (await json(busy)).reason]).toEqual([429, 'passkey_busy']);
    expect(near.sent).toEqual([]);
    for (let i = 0; i < 5; i++) expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status, String(i)).toBe(200);
    expect((await login(app, await passkeyLoginBody(es256Passkey(), app.scope))).status).toBe(200);
    // Nothing gave the three back. Just before the lease ends they are still held; after it they are gone, with no
    // one settling them, and the address signs in again.
    expect(await open(app.id, abuser, started + PASSKEY_OPEN_LEASE_MS - 1000)).toEqual({ ip: PASSKEY_OPEN.perIp, app: PASSKEY_OPEN.perIp });
    const later = started + PASSKEY_OPEN_LEASE_MS + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(await open(app.id, abuser, later)).toEqual({ ip: 0, app: 0 });
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip: abuser })).status).toBe(200);
    expect(PASSKEY_OPEN_LEASE_MS).toBe(180_000);
  });

  it('the reviewer’s case: three slots taken and never settled, 91 s later the same address is still refused, up to the lease’s end; the lease is longer than the relay can be waited for', { retry: 0 }, async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    const started = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(started);
    const slots = await Promise.all(Array.from({ length: PASSKEY_OPEN.perIp }, () => take(app.id, ip)));
    // Each relay's deadline is counted from the reserve, and the lease outlasts it and the caller's grace.
    expect(slots.map((s) => s.notAfterMs)).toEqual(slots.map(() => started + PASSKEY_RELAY_DEADLINE_MS));
    expect(PASSKEY_OPEN_LEASE_MS).toBeGreaterThan(PASSKEY_RELAY_DEADLINE_MS + RELAY_DEADLINE_GRACE_MS);
    for (const after of [91_000, PASSKEY_RELAY_DEADLINE_MS + RELAY_DEADLINE_GRACE_MS, PASSKEY_OPEN_LEASE_MS - 1000]) {
      vi.spyOn(Date, 'now').mockReturnValue(started + after);
      expect((await reservePasskeyRelay(env, requestFrom(ip), { id: app.id }, 'req_more')).ok, String(after)).toBe(false);
      const res = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip });
      expect([res.status, (await json(res)).reason], String(after)).toEqual([429, 'passkey_busy']);
    }
    expect(near.sent).toEqual([]);
    vi.spyOn(Date, 'now').mockReturnValue(started + PASSKEY_OPEN_LEASE_MS + 1000);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
  });

  it('the lease runs from the moment the slot is taken, not from the request’s start', async () => {
    await startOfMinuteClock();
    const { app } = await setup();
    const ip = newIp();
    const requestStarted = Date.now();
    // The request's checks took 40 s (a slow chain read) before the slot is taken.
    const reservedAt = requestStarted + 40_000;
    vi.spyOn(Date, 'now').mockReturnValue(reservedAt);
    const slot = await take(app.id, ip);
    expect(slot.notAfterMs).toBe(reservedAt + PASSKEY_RELAY_DEADLINE_MS);
    expect(await open(app.id, ip, requestStarted + PASSKEY_OPEN_LEASE_MS + 1000)).toEqual({ ip: 1, app: 1 });
    expect(await open(app.id, ip, reservedAt + PASSKEY_OPEN_LEASE_MS - 1)).toEqual({ ip: 1, app: 1 });
    expect(await open(app.id, ip, reservedAt + PASSKEY_OPEN_LEASE_MS)).toEqual({ ip: 0, app: 0 });
  });

  it('even twenty abandoned requests from seven addresses hold an app’s slots only for the lease, never the hour', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app } = await setup([known]);
    const started = Date.now();
    const addresses = Array.from({ length: 7 }, () => newIp());
    let held = 0;
    for (const a of addresses) for (let i = 0; i < PASSKEY_OPEN.perIp && held < PASSKEY_OPEN.perApp; i++, held++) await take(app.id, a, started);
    expect(held).toBe(PASSKEY_OPEN.perApp);
    const res = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }));
    expect([res.status, (await json(res)).error]).toEqual([429, 'Too many passkey sign-ins for this app at once, try again shortly']);
    vi.spyOn(Date, 'now').mockReturnValue(started + PASSKEY_OPEN_LEASE_MS + 1000);
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }))).status).toBe(200);
  });
});

describe('what counts as a verifier mismatch: only a refusal of the contract’s own passkey check', () => {
  it('the reviewer’s case and its relatives, relayed and refused more often than the stop’s count: no event, no block, no stop', async () => {
    await startOfMinuteClock();
    const known = es256Passkey();
    const { app, near } = await setup([known]);
    const ip = newIp();
    const notAboutTheProof = ['JWT must have three parts', 'Invalid token signature', 'Session expiry must be within 7 days', 'Token is for an unregistered app', 'Client is not in this scope', 'Scope does not allow shared login', 'Salt must be 16-64 bytes', 'Invalid session signature', 'max_uses must be 1-500'];
    for (const panic of notAboutTheProof) {
      near.refuseWith = panic;
      const res = await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip });
      expect([res.status, (await json(res)).code], panic).toEqual([422, 'contract_rejected']);
    }
    expect(near.sent.length).toBeGreaterThan(PASSKEY_MISMATCH.perAppHour);
    expect(await events(app.id, 'passkey_verifier_mismatch')).toEqual([]);
    expect(await env.DB.prepare('SELECT 1 AS x FROM passkey_relay_stops WHERE app_id = ?1').bind(app.id).first()).toBeNull();
    near.refuseWith = null;
    expect((await login(app, await passkeyLoginBody(known, app.scope, { form: 'ordinary' }), { ip })).status).toBe(200);
  });

  it('every other refusal text of the contract is “not a mismatch”, and so are the two about a proof’s time and a text nobody knows; each text of the passkey check is one', () => {
    const failure = (error: string) => ({ ok: false as const, status: 422, code: 'contract_rejected', error: `Smart contract panicked: ${error}`, executor: env.SIGNER_ACCOUNT }) as unknown as Parameters<typeof isPasskeyVerifierMismatch>[1];
    expect(SIGNER_PANICS_BEFORE_PASSKEYS.length).toBeGreaterThan(100);
    for (const text of [...SIGNER_PANICS_BEFORE_PASSKEYS, 'Paused']) expect(isPasskeyVerifierMismatch(env, failure(text)), text).toBe(false);
    for (const text of ['Session expiry must be within 7 days', 'Session key already in use', 'Token is for an unregistered app', 'Token is for another app', 'Client is not in this scope', 'No such scope', 'Wrong epoch', 'A passkey proof is not accepted here', 'A sign-up backup needs a new wallet', 'A sign-up backup takes no link_immediate', 'Nothing to open here']) expect(SIGNER_PANICS_BEFORE_PASSKEYS, text).toContain(text);
    for (const text of [...PASSKEY_TIME_REFUSALS, ...PASSKEY_STATE_REFUSALS, 'Passkey proof expired', 'anything else']) expect(isPasskeyVerifierMismatch(env, failure(text)), text).toBe(false);
    // The positive list: the passkey check's 37 texts less the two about time and the two about the address list,
    // each a mismatch.
    expect(PASSKEY_VERIFIER_PANICS).toHaveLength(33);
    expect(PASSKEY_UNCOUNTED_REFUSALS).toEqual([...PASSKEY_TIME_REFUSALS, ...PASSKEY_STATE_REFUSALS]);
    expect([...PASSKEY_VERIFIER_PANICS, ...PASSKEY_UNCOUNTED_REFUSALS].sort()).toEqual([...PASSKEY_REFUSAL_TEXTS].sort());
    // The address refusals are told apart from everything else: in the signer's own receipt only.
    for (const text of PASSKEY_STATE_REFUSALS) {
      expect(isPasskeyStateRefusal(env, failure(text)), text).toBe(true);
      expect(isPasskeyStateRefusal(env, { ...failure(text), executor: 'someone.else' } as ReturnType<typeof failure>), text).toBe(false);
      expect(isPasskeyStateRefusal(env, { ...failure(text), code: 'relay_failed' } as ReturnType<typeof failure>), text).toBe(false);
    }
    for (const text of [...PASSKEY_VERIFIER_PANICS, ...PASSKEY_TIME_REFUSALS, 'Paused']) expect(isPasskeyStateRefusal(env, failure(text)), text).toBe(false);
    for (const text of PASSKEY_VERIFIER_PANICS) expect(isPasskeyVerifierMismatch(env, failure(text)), text).toBe(true);
    for (const text of ['Invalid passkey signature', 'No such passkey', 'The client data carries another challenge']) expect(PASSKEY_VERIFIER_PANICS, text).toContain(text);
    for (const text of PASSKEY_UNCOUNTED_REFUSALS) expect(PASSKEY_VERIFIER_PANICS, text).not.toContain(text);
    expect(PASSKEY_STATE_REFUSALS).toEqual(['The client data names a web address that is not allowed', 'The authenticator data names another passkey domain']);
    // The contract reuses no text between the two lists, and no text of one sits inside a text of the other (they
    // are matched as substrings of the receipt's failure).
    const others = [...SIGNER_PANICS_BEFORE_PASSKEYS, 'Paused'];
    for (const mine of [...PASSKEY_VERIFIER_PANICS, ...PASSKEY_UNCOUNTED_REFUSALS]) for (const other of others) expect(mine.includes(other) || other.includes(mine), `${mine} / ${other}`).toBe(false);
    // No listed text sits inside another listed text of the other kind (a time refusal is never read as a verdict).
    for (const time of PASSKEY_UNCOUNTED_REFUSALS) for (const listed of PASSKEY_VERIFIER_PANICS) expect(time.includes(listed) || listed.includes(time), `${time} / ${listed}`).toBe(false);
    // The list's texts are matched as substrings and case-sensitively: `Invalid aud` (lib.rs's assert_aud) does not
    // swallow the passkey check's own aud refusal.
    expect(SIGNER_PANICS_BEFORE_PASSKEYS).toContain('Invalid aud');
    expect(isPasskeyVerifierMismatch(env, failure('The passkey proof has an invalid aud'))).toBe(true);
  });
});

describe('the first ES256 check is made when the Worker starts, where passkeys are on', () => {
  it('runs only with the switch on; a right answer is `warm`; a wrong answer or a throw is `failed`, logged once, and never thrown', () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    let calls = 0;
    const counting = (...a: Parameters<Parameters<typeof warmPasskeyVerifier>[1] & object>) => {
      calls++;
      return a[2][40] === 0xff ? false : false;
    };
    for (const off of [undefined, '', '1', 'true', 'ON']) expect(warmPasskeyVerifier(off, counting)).toBe('off');
    expect(calls).toBe(0);
    expect(warmPasskeyVerifier('on')).toBe('warm');
    expect(passkeyKnownAnswer()).toBe(true);
    expect(lines).toEqual([]);
    // A verifier that refuses everything, one that accepts everything, one that throws.
    expect(warmPasskeyVerifier('on', () => false)).toBe('failed');
    expect(warmPasskeyVerifier('on', () => true)).toBe('failed');
    expect(
      warmPasskeyVerifier('on', () => {
        throw new Error('boom');
      }),
    ).toBe('failed');
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l).toContain('passkey_warm_failed');
  });

  it('this test Worker starts with passkeys off, so nothing ran at its start (no env pays for it until the switch is on)', () => {
    expect((env as { PASSKEYS?: string }).PASSKEYS).toBeUndefined();
    expect(PASSKEY_WARM).toBe('off');
    // What the startup check reads the switch from: the runtime's module-level `env`, which holds the Worker's
    // bindings before any request (so a Worker with `PASSKEYS = "on"` is seen as on there).
    expect((startupEnv as { RELAYER_ACCOUNT?: string }).RELAYER_ACCOUNT).toBe((env as { RELAYER_ACCOUNT?: string }).RELAYER_ACCOUNT);
    expect(Object.keys(startupEnv as object).length).toBeGreaterThan(3);
  });
});

describe('the panic cache and the logs', () => {
  it('a refusal for a link state is remembered under the verified content: the same request again is answered without a relay', async () => {
    const { app, near } = await setup();
    near.refuseWith = 'Sign-in method link is pending';
    const body = await passkeyLoginBody(es256Passkey(), app.scope);
    const first = await login(app, body);
    expect([first.status, (await json(first)).code]).toEqual([409, 'link_pending']);
    near.sessions.clear();
    const again = await login(app, body);
    expect([again.status, (await json(again)).code]).toEqual([409, 'link_pending']);
    expect(near.sent).toHaveLength(1);
  });

  it('the cache key depends on the method, the scope, the passkey’s id, its key and the nonce, and on nothing else', async () => {
    const base = { cred: new Uint8Array(32).fill(1), keyId: new Uint8Array(32).fill(2), nonceBytes: new Uint8Array(32).fill(3) };
    const key = await passkeyRequestKey('create_session_and_derive', 's1', base);
    expect(key).toMatch(/^[0-9a-f]{64}$/u);
    expect(await passkeyRequestKey('create_session_and_derive', 's1', { ...base })).toBe(key);
    expect(await passkeyRequestKey('create_session', 's1', base)).not.toBe(key);
    expect(await passkeyRequestKey('create_session_and_derive', 's2', base)).not.toBe(key);
    for (const field of ['cred', 'keyId', 'nonceBytes'] as const) expect(await passkeyRequestKey('create_session_and_derive', 's1', { ...base, [field]: new Uint8Array(32).fill(9) }), field).not.toBe(key);
  });

  it('nothing of a proof reaches the logs or an answer: not its text, its key, the fingerprint (`sub`) or the credential id', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    const passkey = es256Passkey();
    const { app, near } = await setup();
    const answers: string[] = [];
    const run = async (body: Record<string, unknown>): Promise<void> => {
      const res = await login(app, body);
      answers.push(await res.text());
    };
    const ok = await passkeyLoginBody(passkey, app.scope);
    await run(ok);
    await run(await passkeyLoginBody(passkey, app.scope, { breakSignature: true }));
    await run(await passkeyLoginBody(passkey, app.scope, { form: 'ordinary' }));
    near.refuseWith = 'Invalid passkey signature';
    await run(await passkeyLoginBody(passkey, app.scope));
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.some((l) => l.includes('passkey_verifier_mismatch'))).toBe(true);
    const secrets = [String(ok.jwt), String(ok.jwt).slice(8, 60), passkey.sub, hex(passkey.key), hex(passkey.cred), hex(passkey.credentialId)];
    for (const text of [...lines, ...answers]) for (const s of secrets) expect(text.includes(s), text.slice(0, 80)).toBe(false);
    const stored = JSON.stringify([await seenRows(app.id), await events(app.id, 'passkey_verifier_mismatch')]);
    for (const s of secrets) expect(stored.includes(s)).toBe(false);
  });
});
