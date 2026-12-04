// The passkey proof verifier (docs/passkey-spec.md "What the contract verifies"): the vault, the API and the tests
// run what the contract runs before a transaction is paid for. Only the contract's check counts; this one exists so
// that nothing is relayed that the contract would refuse, and the shared vectors
// (test/vectors/passkey-proof-v1.json) hold the two equal.
//
//   1  the text is the one form; version 1                                      (proof.ts)
//   2  the key: a registering proof's own, in its one byte form, and its signature's form
//   3  claims: `aud` valid; now < expires_at_ms ≤ now + 1 hour; `reserved` all zero
//   4  the expected challenge, by the proof's form                              (challenge.ts)
//   5  the browser's statement                                                  (client-data.ts)
//   6  the authenticator's statement                                            (auth-data.ts)
//   2' an ordinary proof's key: the record under (cred, key_id), `no_record` when there is none; the signature's
//      form for that key's algorithm
//   7  the signature over auth_data ‖ SHA-256(client_data)                      (signature.ts)
//   8  the identity: `sub` by the identity rule from the key the signature verified under (key.ts)
//
// ORDER. The contract reads an ordinary proof's record at its check 2; here that read is 2', after the checks that
// need no key (3 to 6), because here it is a call to the chain and a well-formed proof that is expired, for another
// challenge or from another address should not cost one. Only the signature needs the key. A proof with ONE fault is
// refused for the same reason either way (the vectors have one fault each); a proof with several faults may be
// refused for another of them than the contract names. Both always agree on accept or refuse.
//
// SECURITY: a proof is a credential while it is fresh. Nothing here logs it, and no result or message contains it.
import { type Bytes, base64UrlEncode, bytesEqual, toHex } from '../bytes.ts';
import { type PasskeyOrigin, checkAuthData } from './auth-data.ts';
import { PASSKEY_MAX_AHEAD_MS, ordinaryChallenge, passkeyChallengeText, registeringChallenge } from './challenge.ts';
import { checkClientData } from './client-data.ts';
import { type PasskeyRefusal, passkeyRefusalMessage } from './errors.ts';
import { PASSKEY_ALG_ES256, PASSKEY_PROVIDER, type PasskeyAlg, type PasskeyKey, passkeyKeyId, passkeyKeyProblem } from './key.ts';
import { decodePasskeyProof } from './proof.ts';
import { RS256_SIG_BYTES, es256SigProblem, passkeySignedMessage, verifyEs256, verifyRs256 } from './signature.ts';

export interface PasskeyVerifyContext {
  /** The time the proof is judged at, in ms (the block time's stand-in: the server-corrected clock). */
  nowMs: number;
  /** The passkey domains and web addresses in force (the contract's `get_passkey_config`). */
  origins: readonly PasskeyOrigin[];
  /**
   * The on-chain record under `(cred, key_id)` (the contract's `get_passkey`), or null when there is none. Needed for
   * an ordinary proof; without it every ordinary proof is refused `no_record`. If it throws (the network), the error
   * propagates, so a caller can tell "unavailable" from "refused".
   */
  record?: (cred: Bytes, keyId: Bytes) => PasskeyKey | null | Promise<PasskeyKey | null>;
}

/** What a passkey proof proves: the contract's `VerifiedToken {provider, aud, sub, nonce}` and the parts behind it. */
export interface VerifiedPasskeyProof {
  provider: typeof PASSKEY_PROVIDER;
  form: 'registering' | 'ordinary';
  aud: string;
  /** 64 lowercase hex characters, computed from the key the signature verified under. */
  sub: string;
  /** base64url(nonce) without padding: what a token's `nonce` claim would be. */
  nonce: string;
  /** The 32 nonce bytes. */
  nonceBytes: Bytes;
  expiresAtMs: number;
  alg: PasskeyAlg;
  /** The key the signature verified under, in the identity rule's form. */
  key: Bytes;
  /** The key's fingerprint (32 bytes; its hex is `sub`). */
  keyId: Bytes;
  /** SHA-256 of the credential id. */
  cred: Bytes;
  /** The passkey domain and the web address the two statements named. */
  rpId: string;
  origin: string;
  /** The authenticator's backup flags (the contract stores neither). */
  backupEligible: boolean;
  backedUp: boolean;
}

export type PasskeyVerifyResult = { ok: true; proof: VerifiedPasskeyProof } | { ok: false; code: PasskeyRefusal; reason: string };

const refused = (code: PasskeyRefusal): PasskeyVerifyResult => ({ ok: false, code, reason: passkeyRefusalMessage(code) });

/**
 * Verifies a passkey proof as the contract does (checks 1 to 8 above). Never throws for a bad proof; only a `record`
 * lookup that throws propagates.
 */
export async function verifyPasskeyProof(text: string, ctx: PasskeyVerifyContext): Promise<PasskeyVerifyResult> {
  // 1: the one byte form (and, for a registering proof, the key's and the signature's).
  const decoded = decodePasskeyProof(text);
  if (!decoded.ok) return refused(decoded.code);
  const p = decoded.proof;

  // 2: a registering proof's key is its own; its form and its signature's were checked as the proof was read.

  // 3: claims. (`aud` was checked with the form.) Written so that a `nowMs` that is not a number refuses.
  if (!(ctx.nowMs < p.expiresAtMs)) return refused('expired');
  if (!(p.expiresAtMs <= ctx.nowMs + PASSKEY_MAX_AHEAD_MS)) return refused('expires_too_far');
  if (p.reserved.some((b) => b !== 0)) return refused('reserved_not_zero');

  // 4: the expected challenge, by the proof's form. Only the registering one names a key, the proof's own.
  const claims = { aud: p.aud, expiresAtMs: p.expiresAtMs, nonce: p.nonce, reserved: p.reserved };
  const challenge = p.form === 'registering' ? registeringChallenge(claims, { cred: p.cred, alg: p.alg, key: p.key }) : ordinaryChallenge(claims);

  // 5: the browser's statement.
  const client = checkClientData(
    p.clientData,
    passkeyChallengeText(challenge),
    ctx.origins.map((o) => o.origin),
  );
  if (!client.ok) return refused(client.code);

  // 6: the authenticator's statement, for a passkey domain paired with that address.
  const auth = checkAuthData(p.authData, client.origin, ctx.origins);
  if (!auth.ok) return refused(auth.code);

  // 2': an ordinary proof's key, from the record. Read only now: everything above needed no key.
  let alg: PasskeyAlg;
  let key: Bytes;
  if (p.form === 'registering') {
    alg = p.alg;
    key = Uint8Array.from(p.key);
  } else {
    const record = ctx.record ? await ctx.record(Uint8Array.from(p.cred), Uint8Array.from(p.keyId)) : null;
    if (!record) return refused('no_record');
    // The contract files a record under the key's own fingerprint; a reader that hands back another key is lying.
    if (passkeyKeyProblem(record.alg, record.key) !== null) return refused('record_mismatch');
    alg = record.alg;
    key = Uint8Array.from(record.key);
    if (!bytesEqual(passkeyKeyId(alg, key), p.keyId)) return refused('record_mismatch');
  }
  const keyId = passkeyKeyId(alg, key);
  if (alg === PASSKEY_ALG_ES256) {
    const problem = es256SigProblem(p.sig);
    if (problem) return refused(problem);
  } else if (p.sig.length !== RS256_SIG_BYTES) {
    return refused('sig_size');
  }

  // 7: the signature.
  const message = passkeySignedMessage(p.authData, p.clientData);
  const valid = alg === PASSKEY_ALG_ES256 ? verifyEs256(key, message, p.sig) : verifyRs256(key, message, p.sig);
  if (!valid) return refused('signature_invalid');

  // 8: the identity, from the key the signature verified under.
  return {
    ok: true,
    proof: {
      provider: PASSKEY_PROVIDER,
      form: p.form,
      aud: p.aud,
      sub: toHex(keyId),
      nonce: base64UrlEncode(p.nonce),
      nonceBytes: Uint8Array.from(p.nonce),
      expiresAtMs: p.expiresAtMs,
      alg,
      key,
      keyId,
      cred: Uint8Array.from(p.cred),
      rpId: auth.rpId,
      origin: client.origin,
      backupEligible: auth.backupEligible,
      backedUp: auth.backedUp,
    },
  };
}

export interface PasskeyExpectations {
  /** The audience the proof must be for: `passkey:<scope_id>`, or `hana-home`. */
  aud: string;
  /** The 32-byte nonce the proof must carry (SHA-256 of the purpose's preimage). */
  nonce: Uint8Array;
}

/**
 * `verifyPasskeyProof`, then what the contract's caller checks next: the proof is for this audience and this purpose.
 * The vault and the API use this one; a proof for another session's nonce is `nonce_mismatch`.
 */
export async function verifyPasskeyProofFor(text: string, ctx: PasskeyVerifyContext, expect: PasskeyExpectations): Promise<PasskeyVerifyResult> {
  const result = await verifyPasskeyProof(text, ctx);
  if (!result.ok) return result;
  if (result.proof.aud !== expect.aud) return refused('aud_mismatch');
  if (!bytesEqual(result.proof.nonceBytes, expect.nonce)) return refused('nonce_mismatch');
  return result;
}
