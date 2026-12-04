// Builds a proof from what `navigator.credentials.get()` returns (docs/passkey-spec.md "Flows" steps 5 and 6). The
// page makes the challenge with challenge.ts before the prompt, then hands the answer here: the signature is turned
// into the proof's form (ES256: DER → `r ‖ s`, low-S) and the proof written in its one byte form. The builder checks
// only the form; the caller verifies the result (verify.ts) before anything is sent.
import { type PasskeyClaims, passkeyCred, passkeyReserved } from './challenge.ts';
import { PASSKEY_ALG_ES256, type PasskeyAlg, passkeyKeyId } from './key.ts';
import { type PasskeyProof, passkeyProofText } from './proof.ts';
import { es256DerToRaw } from './signature.ts';

/** The parts of a WebAuthn sign-in answer the proof carries, each exactly as the browser returned it. */
export interface PasskeyAssertion {
  /** `PublicKeyCredential.rawId`. */
  credentialId: Uint8Array;
  /** `response.authenticatorData`. */
  authenticatorData: Uint8Array;
  /** `response.clientDataJSON`. */
  clientDataJSON: Uint8Array;
  /** `response.signature`: DER for ES256, the 256 raw bytes for RS256. */
  signature: Uint8Array;
}

/** The claims a proof commits to; `reserved` is always all zero in this version. */
export type PasskeyProofClaims = Omit<PasskeyClaims, 'reserved'>;

function fields(alg: PasskeyAlg, claims: PasskeyProofClaims, a: PasskeyAssertion) {
  return {
    cred: passkeyCred(a.credentialId),
    reserved: passkeyReserved(),
    aud: claims.aud,
    expiresAtMs: claims.expiresAtMs,
    nonce: Uint8Array.from(claims.nonce),
    authData: Uint8Array.from(a.authenticatorData),
    clientData: Uint8Array.from(a.clientDataJSON),
    sig: alg === PASSKEY_ALG_ES256 ? es256DerToRaw(a.signature) : Uint8Array.from(a.signature),
  };
}

/** A passkey's first proof, as text. `key` is the public key in the identity rule's form. Throws a PasskeyError. */
export function buildRegisteringProof(i: { alg: PasskeyAlg; key: Uint8Array; claims: PasskeyProofClaims; assertion: PasskeyAssertion }): string {
  const proof: PasskeyProof = { form: 'registering', alg: i.alg, key: Uint8Array.from(i.key), ...fields(i.alg, i.claims, i.assertion) };
  return passkeyProofText(proof);
}

/**
 * A later proof, as text: it names the record by the credential id and the key's fingerprint and carries no key.
 * `key` is the recorded key (or the candidate the record was found under). Throws a PasskeyError.
 */
export function buildOrdinaryProof(i: { alg: PasskeyAlg; key: Uint8Array; claims: PasskeyProofClaims; assertion: PasskeyAssertion }): string {
  const proof: PasskeyProof = { form: 'ordinary', keyId: passkeyKeyId(i.alg, i.key), ...fields(i.alg, i.claims, i.assertion) };
  return passkeyProofText(proof);
}
