// Test helpers for passkey sign-in at POST /v1/login: a software authenticator (throwaway P-256 and RSA keys made per
// test, signing what a browser's `navigator.credentials.get()` would return), /v1/login bodies that carry a passkey
// proof, and a chain that knows the passkey views and runs the combined call for a passkey proof. The proofs are built
// with `@hana-id/core/passkey`'s builders, as the sign-in window will build them.
import { p256 } from '@noble/curves/nist';
import {
  type PasskeyAlg,
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  buildOrdinaryProof,
  buildRegisteringProof,
  ordinaryChallenge,
  passkeyAud,
  passkeyChallengeText,
  passkeyCkdPayload,
  passkeyCred,
  passkeyKeyId,
  passkeySignedMessage,
  passkeySub,
  registeringChallenge,
  rs256Key,
} from '@hana-id/core/passkey';
import { env } from 'cloudflare:workers';
import { hex, sha256 } from '../src/bytes.ts';
import { sessionNoncePreimage } from '../src/session-crypto.ts';
import { type Chain, bytes, chain, newSessionKey, signSession } from './helpers.ts';
import { type AppKey, appKey } from './login-helpers.ts';

/** The passkey domain and web address the test chain lists (the test env's auth origin). */
export const RP_ID = 'auth.test';
export const RP_ORIGIN = 'https://auth.test';
/** `PASSKEYS` on, for one request (only a manifest with a `passkey` block sets it, and none does). */
export const PASSKEYS_ENV = { PASSKEYS: 'on' } as const;
/** Names `passkey` in the app's `login_methods` (migration 0048), beside what is there: an app signs users in by passkey only then. */
export async function allowPasskeyLogin(appId: string, db: D1Database = env.DB): Promise<void> {
  await db.prepare("UPDATE apps SET login_methods = CASE login_methods WHEN 'google,email' THEN 'google,email,passkey' WHEN 'google' THEN 'google,passkey' ELSE login_methods END WHERE id = ?1").bind(appId).run();
}

export interface TestPasskey {
  alg: PasskeyAlg;
  /** The public key in the identity rule's form. */
  key: Uint8Array;
  keyId: Uint8Array;
  sub: string;
  credentialId: Uint8Array;
  cred: Uint8Array;
  /** What the authenticator returns for `message`: DER for ES256, the 256 raw bytes for RS256. */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

const random = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

/** A new ES256 passkey. */
export function es256Passkey(): TestPasskey {
  const secret = p256.utils.randomPrivateKey();
  const key = p256.getPublicKey(secret, true);
  const credentialId = random(20);
  return {
    alg: PASSKEY_ALG_ES256,
    key,
    keyId: passkeyKeyId(PASSKEY_ALG_ES256, key),
    sub: passkeySub(PASSKEY_ALG_ES256, key),
    credentialId,
    cred: passkeyCred(credentialId),
    // noble signs the 32-byte hash it is given; either half of `s` may come out, as from a real authenticator.
    sign: async (message) => p256.sign(await sha256(message), secret, { prehash: false, lowS: false }).toDERRawBytes(),
  };
}

const b64u = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0));

/** A new RS256 passkey (2048 bits, exponent 65537). */
export async function rs256Passkey(): Promise<TestPasskey> {
  const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as { n: string; e: string };
  const key = rs256Key(b64u(jwk.n), b64u(jwk.e));
  const credentialId = random(32);
  return {
    alg: PASSKEY_ALG_RS256,
    key,
    keyId: passkeyKeyId(PASSKEY_ALG_RS256, key),
    sub: passkeySub(PASSKEY_ALG_RS256, key),
    credentialId,
    cred: passkeyCred(credentialId),
    sign: async (message) => new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, message)),
  };
}

export interface ProofOptions {
  form?: 'registering' | 'ordinary';
  /** Default `passkey:<scope>`. */
  aud?: string;
  /** Default 10 minutes ahead, as the page sets it. */
  expiresAtMs?: number;
  /** Default the passkey domain's hash. */
  rpId?: string;
  origin?: string;
  /** authenticatorData's flags byte; default UP | UV (0x05). */
  flags?: number;
  /** clientDataJSON's `type`; default `webauthn.get`. */
  type?: string;
  crossOrigin?: boolean;
  /** Changes one byte of the signed statement after signing, so the signature no longer verifies. */
  breakSignature?: boolean;
}

/** A proof's text for `nonce` (32 bytes), signed by `passkey` as a browser on RP_ORIGIN would have it signed. */
export async function proofFor(passkey: TestPasskey, scope: string, nonce: Uint8Array, o: ProofOptions = {}): Promise<string> {
  const claims = { aud: o.aud ?? passkeyAud(scope), expiresAtMs: o.expiresAtMs ?? Date.now() + 600_000, nonce };
  const form = o.form ?? 'registering';
  const challenge = form === 'registering' ? registeringChallenge(claims, { cred: passkey.cred, alg: passkey.alg, key: passkey.key }) : ordinaryChallenge(claims);
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: o.type ?? 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: o.origin ?? RP_ORIGIN, crossOrigin: o.crossOrigin ?? false }));
  const authenticatorData = new Uint8Array(37);
  authenticatorData.set(await sha256(new TextEncoder().encode(o.rpId ?? RP_ID)), 0);
  authenticatorData[32] = o.flags ?? 0x05;
  const signature = await passkey.sign(passkeySignedMessage(authenticatorData, clientDataJSON));
  if (o.breakSignature) authenticatorData[36] = 1;
  const assertion = { credentialId: passkey.credentialId, authenticatorData, clientDataJSON, signature };
  return (form === 'registering' ? buildRegisteringProof : buildOrdinaryProof)({ alg: passkey.alg, key: passkey.key, claims, assertion });
}

export interface PasskeyLoginOptions extends ProofOptions {
  key?: AppKey;
  /** Replace body fields after everything is signed. */
  overrides?: Record<string, unknown>;
  /** The scope the proof's nonce commits to, when it is not the app's (a proof made for another app's session). */
  nonceScope?: string;
  /** How far ahead the session ends; default one hour. */
  sessionExpiresInMs?: number;
}

/** A /v1/login body whose `jwt` is `passkey`'s proof for this session, signed by the session key over the passkey CKD payload. */
export async function passkeyLoginBody(passkey: TestPasskey, scope: string, o: PasskeyLoginOptions = {}): Promise<Record<string, unknown>> {
  const session = { sessionPublicKey: newSessionKey(), expiresAtMs: Date.now() + (o.sessionExpiresInMs ?? 3_600_000), salt: bytes(16, 3), keyIndex: 0, maxUses: 1 };
  const nonce = await sha256(sessionNoncePreimage({ signer: env.SIGNER_ACCOUNT, scopeId: o.nonceScope ?? scope, ...session }));
  const jwt = await proofFor(passkey, scope, nonce, o);
  const key = o.key ?? appKey();
  return { ...session, jwt, pk1: key.pk1, pk2: key.pk2, signature: await signSession(session.sessionPublicKey, 1, passkeyCkdPayload(jwt, key.pk1, key.pk2)), ...(o.overrides ?? {}) };
}

export interface PasskeyChain extends Chain {
  /** `get_passkey_config().origins`. */
  passkeyOrigins: [string, string][];
  pendingPasskeyOrigins: unknown[];
  /** `(cred hex, key_id hex)` → the record, as `get_passkey` answers it. */
  passkeyRecords: Map<string, { alg: number; key: string }>;
  /** When set, the combined call panics with this text for a passkey proof (the contract refusing it). */
  refuseWith: string | null;
}

export const recordKey = (p: Pick<TestPasskey, 'cred' | 'keyId'>): string => `${hex(p.cred)}:${hex(p.keyId)}`;

/**
 * A chain whose scope `scope` accepts passkeys (the client `("passkey", "passkey:<scope>")`), with RP_ID and RP_ORIGIN
 * in force, the two passkey views in the shapes passkey/chain.ts reads, and the combined call for a passkey proof: the
 * session is stored (so `session_key_in_use` and a replay behave as on chain) and the CKD answers. It does not check
 * the proof: the API's own check is what these tests are about, and `refuseWith` stands in for a contract refusal.
 * `opts` are chain()'s (`fingerprints: true` for a v5 contract's fingerprint views, D1088).
 */
export function passkeyChain(scope: string, known: TestPasskey[] = [], opts: Parameters<typeof chain>[1] = {}): PasskeyChain {
  const near = Object.assign(chain({}, opts), {
    passkeyOrigins: [[RP_ID, RP_ORIGIN]] as [string, string][],
    pendingPasskeyOrigins: [] as unknown[],
    passkeyRecords: new Map<string, { alg: number; key: string }>(known.map((p) => [recordKey(p), { alg: p.alg, key: hex(p.key) }])),
    refuseWith: null as string | null,
  }) as PasskeyChain;
  near.views.scope_for_client = (a) => (a.provider === 'passkey' && a.aud === passkeyAud(scope) ? scope : null);
  near.views.get_passkey_config = () => ({ origins: near.passkeyOrigins, pending_origins: near.pendingPasskeyOrigins });
  near.views.get_passkey = (a) => near.passkeyRecords.get(`${a.cred as string}:${a.key_id as string}`) ?? null;
  near.contract.create_session_and_derive = (a) => {
    const existing = near.sessions.get(JSON.stringify(a.session_public_key));
    if (existing && (existing.expires_at_ms as number) > Date.now()) throw new Error('Session key already in use');
    if (near.refuseWith) throw new Error(near.refuseWith);
    near.sessions.set(JSON.stringify(a.session_public_key), { path: `${a.scope_id as string}#passkey#test#${a.key_index as number}`, scope_id: a.scope_id, expires_at_ms: a.expires_at_ms, max_uses: a.max_uses, used: 1 });
    return { big_y: 'bls12381g1:Y', big_c: 'bls12381g1:C' };
  };
  return near;
}
