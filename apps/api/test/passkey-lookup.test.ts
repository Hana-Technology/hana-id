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
import { audienceKnownGood, clearLookupAlerts } from '../src/fingerprints/lookup.ts';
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

const lookup = (s: Setup, body: Json, bindings: Partial<typeof env> = PASSKEYS_ENV) => call('/v1/wallets/lookup', { headers: vaultHeaders(s.app), body, env: bindings });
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
    expect(await json(res)).toEqual({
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

  it('a registering proof (the key in the proof) answers too: a new passkey has no rows, `{known: false}`', async () => {
    const s = await setup({ unknown: true });
    const res = await lookup(s, await lookupBody(s, { form: 'registering' }));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ known: false });
  });

  it('an ordinary proof with no record on chain: refused as /v1/login refuses it (409 passkey_not_set_up)', async () => {
    const s = await setup({ unknown: true });
    const res = await lookup(s, await lookupBody(s));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('passkey_not_set_up');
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

  it('a removal that cannot be read gets `{known: false}` (never an answer on a guess)', async () => {
    const s = await setup();
    await withRecord(s);
    s.near.views.get_identity = () => ({ nonsense: true });
    expect(await json(await lookup(s, await lookupBody(s)))).toEqual({ known: false });
  });

  it('audienceKnownGood: a passkey audience is known good only for the app’s own scope', () => {
    const app = { scope_id: 'sA', google_web_client_id: 'x.apps.googleusercontent.com' };
    expect(audienceKnownGood(env, app, { provider: PASSKEY_PROVIDER, aud: passkeyAud('sA') })).toBe(true);
    expect(audienceKnownGood(env, app, { provider: PASSKEY_PROVIDER, aud: passkeyAud('sB') })).toBe(false);
    expect(audienceKnownGood(env, app, { provider: PASSKEY_PROVIDER, aud: 'x.apps.googleusercontent.com' })).toBe(false);
  });
});
