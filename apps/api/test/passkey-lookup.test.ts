// POST /v1/wallets/lookup with a passkey proof in the token's place (D1088, option A of the passkey instant sign-in
// study): the same lookup a Google sign-in makes, for the passkey wallet's own path `{scope}#passkey#{sub}#0`. What reads
// nothing is checked first (passkeys on, the app's login methods, the proof's form, its audience, its expiry, its nonce),
// then the session key's signature, and only then the proof as /v1/login verifies it; a passkey whose removal is in
// force gets `{known: false}`. The contract stand-in (passkey-helpers.ts) does not check proofs: the API's own check is
// the subject. Nothing here derives a key or an address: the rows are written as the record would have written them.
import { deriveWalletAddresses } from '@hana-id/core/derivation';
import { PASSKEY_PROVIDER, passkeyAud } from '@hana-id/core/passkey';
import { type FingerprintChain, walletLookupMessage } from '@hana-id/core/wallet-fingerprint';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../src/bytes.ts';
import { clearFingerprintChainCache } from '../src/fingerprints/chain.ts';
import { LOOKUP_IDENTITY_PER_HOUR, audienceKnownGood, clearLookupAlerts } from '../src/fingerprints/lookup.ts';
import { ipKey, limiter } from '../src/handlers.ts';
import { IP_BLOCK_MARK } from '../src/passkey/limits.ts';
import { identityKey } from '../src/session-crypto.ts';
import { runInDurableObject } from 'cloudflare:test';
import { clearInstantSigninCache } from '../src/fingerprints/settings.ts';
import { hexOf, pathWallet } from '../src/fingerprints/store.ts';
import { forgetPasskeyConfig } from '../src/passkey/chain.ts';
import { sessionNoncePreimage } from '../src/session-crypto.ts';
import { clearViewCaches } from '../src/views.ts';
import { bytes, call, newSessionKey, seedApp, sessionKeyPair, startOfMinuteClock, uid } from './helpers.ts';
import { PASSKEYS_ENV, type PasskeyChain, type TestPasskey, allowPasskeyLogin, es256Passkey, passkeyChain, proofFor } from './passkey-helpers.ts';
import { HOUR, vaultHeaders } from './vault-helpers.ts';

beforeEach(async () => {
  await startOfMinuteClock();
  clearFingerprintChainCache();
  clearLookupAlerts();
  clearInstantSigninCache();
  forgetPasskeyConfig();
  clearViewCaches();
  await env.DB.batch([env.DB.prepare('DELETE FROM env_settings'), env.DB.prepare('DELETE FROM wallet_lookups')]);
  await env.DB.prepare("INSERT INTO env_settings (name, value, changed_at, changed_by) VALUES ('instant_signin', 1, ?1, 'test')").bind(Date.now()).run();
});
afterEach(() => vi.restoreAllMocks());

type Json = Record<string, unknown>;
const json = async (res: Response): Promise<Json> => {
  const { requestId: _r, ...b } = (await res.json()) as Json;
  return b;
};

interface Setup {
  app: Awaited<ReturnType<typeof seedApp>>;
  near: PasskeyChain;
  passkey: TestPasskey;
  path: string;
  userId: string;
  /** What `get_identity` says of the passkey's removal; null for none. */
  removal: { inForce: boolean; effectiveAtMs: number } | null;
}

/** An app that signs in by passkey, on a v5 chain whose passkey record is `passkey`'s (unless `unknown`). */
async function setup(o: { unknown?: boolean; methods?: false } = {}): Promise<Setup> {
  const app = await seedApp({ scope: `s${uid()}` });
  if (o.methods !== false) await allowPasskeyLogin(app.id);
  const passkey = es256Passkey();
  const near = passkeyChain(app.scope, o.unknown ? [] : [passkey], { fingerprints: true });
  const path = `${app.scope}#${PASSKEY_PROVIDER}#${passkey.sub}#0`;
  const w = await pathWallet(env, app.scope, path);
  if (!w) throw new Error('no directory keys');
  const s: Setup = { app, near, passkey, path, userId: w.userId, removal: null };
  near.views.get_identity = (a) => {
    const r = a.provider === PASSKEY_PROVIDER && a.sub === passkey.sub ? s.removal : null;
    return {
      key: 'cd'.repeat(32),
      status: 'own',
      opened: true,
      root: null,
      effective_at_ms: null,
      account_epoch: 0,
      ...(r ? { retirement: { requested_by: 'ab'.repeat(32), requested_at_ms: 1, effective_at_ms: r.effectiveAtMs, in_force: r.inForce, in_force_at_ms: r.inForce ? r.effectiveAtMs : null, recorded: false } } : {}),
    };
  };
  return s;
}

/** A `confirmed` row of the wallet's record, as the record and a later confirm would have left it. */
async function confirmedRow(userId: string, chain: FingerprintChain, address: string, salt: Uint8Array): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO wallet_fingerprints (user_id, key_index, generation, derivation_version, chain, address, salt, state, writer_session_pk, confirmed_by_pk, prior_state, created_at, on_chain_at, confirmed_at, withdrawn_at, disputed_at)
     VALUES (?1, 0, 1, 1, ?2, ?3, ?4, 'confirmed', ?5, ?6, NULL, ?7, ?8, ?9, NULL, NULL)`,
  )
    .bind(userId, chain, address, salt, Uint8Array.from(Array(32).fill(9)), Uint8Array.from(Array(32).fill(8)), now - 3 * HOUR, now - 2 * HOUR, now - HOUR)
    .run();
}

interface BodyOpts {
  /** The proof's own options (its form, audience, expiry). */
  form?: 'ordinary' | 'registering';
  aud?: string;
  expiresAtMs?: number;
  /** The scope the proof's nonce commits to, when not the app's. */
  nonceScope?: string;
  /** Sign the lookup with another key than the session's. */
  otherSigner?: boolean;
  /** Replace the proof text after it is made (the signature still covers the text as replaced). */
  jwt?: string;
}

/** A lookup body whose `jwt` is the passkey's proof for this session, signed by the session key. */
async function lookupBody(s: Setup, o: BodyOpts = {}): Promise<Json> {
  const session = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + HOUR, salt: bytes(16, 3), keyIndex: 0, maxUses: 1 };
  const nonce = await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: o.nonceScope ?? s.app.scope, ...session }));
  const jwt = o.jwt ?? (await proofFor(s.passkey, s.app.scope, nonce, { form: o.form ?? 'ordinary', ...(o.aud ? { aud: o.aud } : {}), ...(o.expiresAtMs !== undefined ? { expiresAtMs: o.expiresAtMs } : {}) }));
  const issuedAtMs = Date.now();
  const signer = o.otherSigner ? newSessionKey() : session.sessionPublicKey;
  const message = walletLookupMessage({ env: env.ENV_NAME, signer: env.SIGNER_ACCOUNT, appId: s.app.id, scopeId: s.app.scope, sessionPublicKey: Uint8Array.from(session.sessionPublicKey), issuedAtMs }, jwt);
  const signature = [...sessionKeyPair(signer).sign(message).signature];
  return { jwt, ...session, issuedAtMs, signature };
}

const lookup = (s: Setup, body: Json, bindings: Partial<typeof env> = PASSKEYS_ENV, ip?: string) => call('/v1/wallets/lookup', { headers: { ...vaultHeaders(s.app), ...(ip ? { 'cf-connecting-ip': ip } : {}) }, body, env: bindings });
/** Two RPC providers, as in every env that turns passkeys on: the removal is read on both and they must agree. */
const TWO: Partial<typeof env> = { ...PASSKEYS_ENV, NEAR_RPC_FALLBACKS: JSON.stringify([`${env.NEAR_RPC}/second`]) };
/**
 * The `code` of every `{known: false}` the lookup logged (`no()`): which "no" it was, never sent to the caller. The
 * log line is the only place the reason exists, so the tests that need to tell two quiet answers apart read it here.
 */
function lookupCodes(): () => string[] {
  const spy = vi.spyOn(console, 'log');
  return () =>
    spy.mock.calls
      .map((c) => {
        try {
          return JSON.parse(String(c[0])) as Json;
        } catch {
          return null;
        }
      })
      .filter((l): l is Json => l !== null && l.event === 'wallet_lookup' && l.outcome === 'ok')
      .map((l) => l.code as string);
}
/**
 * `get_identity` on the second provider only (`${NEAR_RPC}/second`) answered by `second` (the mock's own answer passed
 * in), so the two providers can be made to disagree, or the second to fail, while every other read is the mock's.
 */
function secondProvider(second: (own: Json) => unknown): void {
  const inner = vi.mocked(globalThis.fetch).getMockImplementation()!;
  vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { id: string; params?: { method_name?: string } }) : null;
    if (url !== `${env.NEAR_RPC}/second` || body?.params?.method_name !== 'get_identity') return inner(input, init);
    const res = (await (await inner(input, init)).json()) as { result?: { result: number[] } };
    const own = JSON.parse(new TextDecoder().decode(Uint8Array.from(res.result!.result))) as Json;
    const answer = second(own);
    if (answer instanceof Response) return answer;
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { ...res.result, result: [...new TextEncoder().encode(JSON.stringify(answer))] } });
  });
}
const IN_FORCE_RETIREMENT = () => ({ requested_by: 'ab'.repeat(32), requested_at_ms: 1, effective_at_ms: Date.now() - 60_000, in_force: true, in_force_at_ms: Date.now() - 60_000, recorded: false });
let ipCounter = 0;
const newIp = (): string => `10.88.${Math.floor(ipCounter / 250) % 250}.${ipCounter++ % 250}`;
const passkeyReads = (s: Setup) => s.near.viewCalls.filter((v) => v.method === 'get_passkey' || v.method === 'get_passkey_config' || v.method === 'get_rsa_passkeys');
const fingerprintWork = (s: Setup) => s.near.viewCalls.filter((v) => ['get_identity', 'scope_for_client', 'get_scope', 'get_wallet_fingerprints'].includes(v.method));
const lookupsOf = async (spk: number[]) => (await env.DB.prepare('SELECT app_id, user_id, chains FROM wallet_lookups WHERE session_pk = ?1').bind(Uint8Array.from(spk)).all<Json>()).results;

async function withRecord(s: Setup): Promise<{ addresses: ReturnType<typeof deriveWalletAddresses>; salts: Record<FingerprintChain, Uint8Array> }> {
  const addresses = deriveWalletAddresses(crypto.getRandomValues(new Uint8Array(32)));
  const salts: Record<FingerprintChain, Uint8Array> = { stellar: new Uint8Array(32).fill(1), evm: new Uint8Array(32).fill(2), near: new Uint8Array(32).fill(3) };
  for (const c of ['stellar', 'evm', 'near'] as const) await confirmedRow(s.userId, c, addresses[c], salts[c]);
  return { addresses, salts };
}

describe('POST /v1/wallets/lookup with a passkey proof (D1088)', { retry: 0 }, () => {
  it('answers the passkey wallet’s own path and rows, and records the lookup; an ordinary proof is checked against the record on chain', async () => {
    const s = await setup();
    const { addresses, salts } = await withRecord(s);
    const body = await lookupBody(s);
    const res = await lookup(s, body);
    expect(res.status).toBe(200);
    const { timings, ...answer } = await json(res);
    // A pk_test_ app's wallet answer carries its own timings, the proof's check (`tokenCheck`) among them.
    expect(Object.keys((timings as { phases: Record<string, number> }).phases)).toEqual(expect.arrayContaining(['app', 'tokenCheck', 'budgets', 'standing', 'rowsRead', 'record']));
    expect(answer).toEqual({
      known: true,
      path: s.path,
      generation: 1,
      entries: (['stellar', 'evm', 'near'] as const).map((chain) => ({ chain, address: addresses[chain], salt: hexOf(salts[chain]), state: 'confirmed' })),
      memberPinRule: false,
    });
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([{ app_id: s.app.id, user_id: s.userId, chains: 'stellar,evm,near' }]);
    expect(s.near.viewCalls.filter((v) => v.method === 'get_passkey').map((v) => v.args)).toEqual([{ cred: Buffer.from(s.passkey.cred).toString('hex'), key_id: Buffer.from(s.passkey.keyId).toString('hex') }]);
    // Its removal is read (no removal here) and nothing is sent.
    expect(s.near.viewCalls.filter((v) => v.method === 'get_identity' && v.args.provider === PASSKEY_PROVIDER).length).toBeGreaterThanOrEqual(1);
    expect(s.near.sent).toEqual([]);
  });

  it('a registering proof (a sign-up: no record, no wallet) is `{known: false}` right after the session signature: no chain read, no budget, no lookup recorded', async () => {
    const codes = lookupCodes();
    for (const known of [false, true]) {
      const s = await setup({ unknown: !known });
      if (known) await withRecord(s);
      const body = await lookupBody(s, { form: 'registering' });
      const res = await lookup(s, body);
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ known: false });
      expect(passkeyReads(s)).toEqual([]);
      expect(fingerprintWork(s)).toEqual([]);
      expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([]);
      // Not one identity budget hit for the fresh key.
      const ik = hexOf(await identityKey(s.app.scope, PASSKEY_PROVIDER, s.passkey.sub));
      expect(await runInDurableObject(limiter(env, `lookup-id:${ik}`), async (_o, state) => [...(await state.storage.list()).keys()].length)).toBe(0);
    }
    expect(codes()).toEqual(['lookup_passkey_signup', 'lookup_passkey_signup']);
    // Its session signature is still checked first: a registering proof signed by another key is 401.
    const t = await setup({ unknown: true });
    expect((await lookup(t, await lookupBody(t, { form: 'registering', otherSigner: true }))).status).toBe(401);
  });

  it('an ordinary proof with no record on chain (the vault’s wrong candidate, D1152): the quiet `{known: false}`, not /v1/login’s 409; after the proof and signature checks, before any budget, path read or lookup row', async () => {
    const codes = lookupCodes();
    const s = await setup({ unknown: true });
    const body = await lookupBody(s);
    const res = await lookup(s, body);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ known: false });
    // The record was read (that is how "no record" is known), nothing after it.
    expect(s.near.viewCalls.some((v) => v.method === 'get_passkey')).toBe(true);
    expect(fingerprintWork(s)).toEqual([]);
    expect(await lookupsOf(body.sessionPublicKey as number[])).toEqual([]);
    const ik = hexOf(await identityKey(s.app.scope, PASSKEY_PROVIDER, s.passkey.sub));
    expect(await runInDurableObject(limiter(env, `lookup-id:${ik}`), async (_o, state) => [...(await state.storage.list()).keys()].length)).toBe(0);
    expect(codes()).toEqual(['lookup_passkey_no_record']);
    // Still signed first: the same proof signed by another key is 401, with no record read.
    const t = await setup({ unknown: true });
    expect((await lookup(t, await lookupBody(t, { otherSigner: true }))).status).toBe(401);
    expect(t.near.viewCalls.some((v) => v.method === 'get_passkey')).toBe(false);
  });

  it('passkeys off in the env, or the app not signing in by passkey: 403 login_method_disabled, no chain read', async () => {
    const s = await setup();
    await withRecord(s);
    for (const bindings of [{}, { PASSKEYS: 'ON' }] as Partial<typeof env>[]) {
      const res = await lookup(s, await lookupBody(s), bindings);
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('login_method_disabled');
    }
    const t = await setup({ methods: false });
    const res = await lookup(t, await lookupBody(t));
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('login_method_disabled');
    expect([...passkeyReads(s), ...passkeyReads(t), ...fingerprintWork(s), ...fingerprintWork(t)]).toEqual([]);
  });

  it('a bad proof, an expired one, one for another app or another session: refused before any chain read, each as /v1/login refuses it', async () => {
    const s = await setup();
    await withRecord(s);
    const cases: [string, BodyOpts, number, string][] = [
      ['no proof', { jwt: 'passkey:AAAA' }, 400, 'invalid_passkey_proof'],
      ['expired', { expiresAtMs: Date.now() - 1000 }, 401, 'invalid_passkey_proof'],
      ['another app’s audience', { aud: passkeyAud(`s${uid()}`) }, 403, 'scope_mismatch'],
      ['a nonce for another session (another scope)', { nonceScope: `s${uid()}` }, 400, 'nonce_mismatch'],
    ];
    for (const [name, o, status, code] of cases) {
      const res = await lookup(s, await lookupBody(s, o));
      expect([name, res.status, (await json(res)).code]).toEqual([name, status, code]);
    }
    expect(passkeyReads(s)).toEqual([]);
    expect(fingerprintWork(s)).toEqual([]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM wallet_lookups').first<{ n: number }>()).toEqual({ n: 0 });
  });

  it('a lookup not signed by the session key the proof names (a copied proof): 401 invalid_signature, no chain read', async () => {
    const s = await setup();
    await withRecord(s);
    const res = await lookup(s, await lookupBody(s, { otherSigner: true }));
    expect(res.status).toBe(401);
    expect((await json(res)).code).toBe('invalid_signature');
    expect(passkeyReads(s)).toEqual([]);
    expect(fingerprintWork(s)).toEqual([]);
  });

  it('a passkey whose removal is in force (or due) gets `{known: false}`; a removal only waiting changes nothing', async () => {
    const s = await setup();
    await withRecord(s);
    s.removal = { inForce: true, effectiveAtMs: Date.now() - 60_000 };
    const removed = await lookupBody(s);
    expect(await json(await lookup(s, removed))).toEqual({ known: false });
    expect(await lookupsOf(removed.sessionPublicKey as number[])).toEqual([]);
    s.removal = { inForce: false, effectiveAtMs: Date.now() - 1000 };
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    s.removal = { inForce: false, effectiveAtMs: Date.now() + 7 * 86_400_000 };
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
  });

  it('two providers agreeing on no removal: the lookup answers (the control for the two below)', async () => {
    const s = await setup();
    await withRecord(s);
    secondProvider((own) => own);
    expect((await json(await lookup(s, await lookupBody(s), TWO))).known).toBe(true);
    expect(s.near.rpcMethods.length).toBeGreaterThan(0);
  });

  it('the removal unreadable on one provider (the path still read): `{known: false}` for the removal, not for the path', async () => {
    const s = await setup();
    await withRecord(s);
    const codes = lookupCodes();
    secondProvider(() => new Response('<html>502</html>', { status: 502 }));
    expect(await json(await lookup(s, await lookupBody(s), TWO))).toEqual({ known: false });
    expect(codes()).toEqual(['lookup_removal_unread']);
  });

  it('the two providers disagreeing about the removal: `{known: false}` (never one provider alone)', async () => {
    const s = await setup();
    await withRecord(s);
    const codes = lookupCodes();
    secondProvider((own) => ({ ...own, retirement: IN_FORCE_RETIREMENT() }));
    expect(await json(await lookup(s, await lookupBody(s), TWO))).toEqual({ known: false });
    expect(codes()).toEqual(['lookup_removal_unread']);
    // Both agreeing it is in force: removed.
    s.removal = { inForce: true, effectiveAtMs: Date.now() - 60_000 };
    expect(await json(await lookup(s, await lookupBody(s), TWO))).toEqual({ known: false });
    expect(codes()).toEqual(['lookup_removal_unread', 'lookup_sign_in_removed']);
  });

  it('the app’s passkey stop (as /v1/login’s): `{known: false}` before any chain read; a stop that has ended stops nothing', async () => {
    const s = await setup();
    await withRecord(s);
    const codes = lookupCodes();
    const now = Date.now();
    await env.DB.prepare('INSERT INTO passkey_relay_stops (app_id, stopped_at, mismatches, expires_at) VALUES (?1, ?2, 5, ?3)').bind(s.app.id, now - 1000, now + 60_000).run();
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    expect([...passkeyReads(s), ...fingerprintWork(s)]).toEqual([]);
    expect(codes()).toEqual(['lookup_passkey_stopped']);
    await env.DB.prepare('UPDATE passkey_relay_stops SET expires_at = ?2 WHERE app_id = ?1').bind(s.app.id, now - 1).run();
    expect((await json(await lookup(s, await lookupBody(s)))).known).toBe(true);
  });

  it('the address blocked after a verifier mismatch (as /v1/login’s): `{known: false}` before any chain read; another address is answered', async () => {
    const s = await setup();
    await withRecord(s);
    const codes = lookupCodes();
    const ip = newIp();
    const now = Date.now();
    expect(await limiter(env, ipKey(new Request('https://api.test/', { headers: { 'cf-connecting-ip': ip } }))).reserve(IP_BLOCK_MARK, now + 60_000, now)).toBe(true);
    expect(await json(await lookup(s, await lookupBody(s), PASSKEYS_ENV, ip))).toEqual({ known: false });
    expect([...passkeyReads(s), ...fingerprintWork(s)]).toEqual([]);
    expect(codes()).toEqual(['lookup_passkey_ip_blocked']);
    expect((await json(await lookup(s, await lookupBody(s), PASSKEYS_ENV, newIp()))).known).toBe(true);
  });

  it('the stop or the block that cannot be read: `{known: false}` (fail closed, quietly), before any chain read', async () => {
    const s = await setup();
    await withRecord(s);
    const codes = lookupCodes();
    // D1 refusing the stop's one statement.
    const real = env.DB;
    const db = new Proxy(real, {
      get(t, k) {
        if (k === 'prepare') return (q: string) => (q.includes('passkey_relay_stops') ? { bind: () => ({ first: () => Promise.reject(new Error('D1_ERROR: Network connection lost.')) }) } : t.prepare(q));
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    expect(await json(await lookup(s, await lookupBody(s), { ...PASSKEYS_ENV, DB: db as D1Database }))).toEqual({ known: false });
    // The address's limiter object unreachable for the block's read (every other use of the binding as it is).
    const ns = env.RATE_LIMITER;
    const rateLimiter = new Proxy(ns, {
      get(t, k) {
        if (k === 'get')
          return (id: DurableObjectId) => {
            const stub = t.get(id);
            return new Proxy(stub, { get: (st, m) => (m === 'marked' ? () => Promise.reject(new Error('unreachable')) : (Reflect.get(st, m) as unknown)) });
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    expect(await json(await lookup(s, await lookupBody(s), { ...PASSKEYS_ENV, RATE_LIMITER: rateLimiter }))).toEqual({ known: false });
    expect(codes()).toEqual(['lookup_passkey_stop_unread', 'lookup_passkey_block_unread']);
    expect([...passkeyReads(s), ...fingerprintWork(s)]).toEqual([]);
  });

  it(`the passkey identity’s budget (${LOOKUP_IDENTITY_PER_HOUR} an hour, as a token’s): past it \`{known: false}\`; another passkey of the app is answered`, async () => {
    const s = await setup();
    await withRecord(s);
    const codes = lookupCodes();
    const ik = hexOf(await identityKey(s.app.scope, PASSKEY_PROVIDER, s.passkey.sub));
    for (let i = 0; i < LOOKUP_IDENTITY_PER_HOUR; i++) await limiter(env, `lookup-id:${ik}`).hit([{ name: 'lookup:hour', windowMs: HOUR, max: LOOKUP_IDENTITY_PER_HOUR }]);
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
    expect(codes().at(-1)).toMatch(/budget/u);
    // The budget is the identity's own: one more lookup by the same key changes nothing for the next identity.
    const other = await setup();
    await withRecord(other);
    expect((await json(await lookup(other, await lookupBody(other)))).known).toBe(true);
  });

  it('audienceKnownGood: a passkey audience is known good only for the app’s own scope', () => {
    const app = { scope_id: 'sA', google_web_client_id: 'x.apps.googleusercontent.com' };
    expect(audienceKnownGood(env, app, { provider: PASSKEY_PROVIDER, aud: passkeyAud('sA') })).toBe(true);
    expect(audienceKnownGood(env, app, { provider: PASSKEY_PROVIDER, aud: passkeyAud('sB') })).toBe(false);
    expect(audienceKnownGood(env, app, { provider: PASSKEY_PROVIDER, aud: 'x.apps.googleusercontent.com' })).toBe(false);
  });
});
