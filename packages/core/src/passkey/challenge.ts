// What a passkey signs, and what the session key signs for a passkey session (docs/passkey-spec.md "What the passkey
// signs", "The session key signs the proof too"). NOT address inputs: these can change by a contract upgrade without
// moving an address. The contract recomputes each from the proof's fields; test/vectors/passkey-v1.json holds both
// challenge forms byte for byte.
//
//   nonce     = SHA-256(the purpose's preimage), 32 bytes: what a token's `nonce` claim is before base64url
//   ordinary  = SHA-256("hana-id/passkey/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved)
//   register  = SHA-256("hana-id/passkey-register/v1" ‖ borsh(aud) ‖ expires_at_ms u64le ‖ nonce ‖ reserved
//                       ‖ cred ‖ alg ‖ key)
//
// A page never asks a passkey to sign bytes it didn't build itself: a challenge is always made here, from a nonce
// whose preimage starts with a Journear domain string, never from a value a server or another window handed over.
import { type Bytes, base64UrlEncode, borshString, concatBytes, sha256, u64le, utf8, utf8Length } from '../bytes.ts';
import { type SessionNonceInput, sessionNoncePreimage } from '../layouts.ts';
import { refusePasskey } from './errors.ts';
import { type PasskeyAlg, assertPasskeyKey } from './key.ts';

/** 18 ASCII bytes. */
export const PASSKEY_CHALLENGE_DOMAIN = 'hana-id/passkey/v1';
/** 27 ASCII bytes. */
export const PASSKEY_REGISTER_DOMAIN = 'hana-id/passkey-register/v1';
export const PASSKEY_NONCE_BYTES = 32;
export const PASSKEY_CRED_BYTES = 32;
// Decision 5 of D966.
/** Reserved for a later use; all zero in this version, and anything else is refused. */
export const PASSKEY_RESERVED_BYTES = 32;
export const PASSKEY_AUD_MAX_BYTES = 128;
/** A proof's `expires_at_ms` may be at most this far ahead of the block time. */
export const PASSKEY_MAX_AHEAD_MS = 3_600_000;
/** The page sets `expires_at_ms` about this far ahead. */
export const PASSKEY_PROOF_TTL_MS = 600_000;
/** A WebAuthn credential id is at most 1023 bytes. */
export const PASSKEY_CREDENTIAL_ID_MAX_BYTES = 1023;
/** Passport Home's sign-in audience (an exit client). */
export const PASSKEY_HOME_AUD = 'hana-home';
/** What the session key signs (counter 1) in a combined login whose proof is a passkey's. */
export const CKD_PASSKEY_PREFIX = 'hana-id-ckd-passkey-v1:';
/** What the session key signs (counter 0) in a bare `create_session` whose proof is a passkey's. */
export const CREATE_PASSKEY_PREFIX = 'hana-id-create-passkey-v1:';
/** A passkey proof's text starts with this (a compact JWT starts with a base64url character, the email token with `{`). */
export const PASSKEY_PROOF_PREFIX = 'passkey:';

/** An app's passkey audience: `passkey:<scope_id>`. */
export const passkeyAud = (scopeId: string): string => `passkey:${scopeId}`;

/** A fresh `reserved` field: 32 zero bytes. */
export const passkeyReserved = (): Bytes => new Uint8Array(PASSKEY_RESERVED_BYTES);

/** `cred`: SHA-256 of the passkey's credential id (the raw id bytes, 1 to 1023 of them). */
export function passkeyCred(credentialId: Uint8Array): Bytes {
  if (credentialId.length < 1 || credentialId.length > PASSKEY_CREDENTIAL_ID_MAX_BYTES) refusePasskey('input_invalid');
  return sha256(credentialId);
}

// Without the `u` flag a regex sees UTF-16 code units, so this finds a surrogate that is not half of a pair.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Whether `aud` can be in a proof: 1 to 128 UTF-8 bytes of well-formed text. */
export const isPasskeyAud = (aud: string): boolean => {
  if (typeof aud !== 'string' || LONE_SURROGATE.test(aud)) return false;
  const length = utf8Length(aud);
  return length >= 1 && length <= PASSKEY_AUD_MAX_BYTES;
};

export interface PasskeyClaims {
  aud: string;
  /** u64, milliseconds. */
  expiresAtMs: number;
  /** 32 bytes: SHA-256 of the purpose's preimage. */
  nonce: Uint8Array;
  /** 32 bytes; all zero when omitted. */
  reserved?: Uint8Array;
}

function claimBytes(c: PasskeyClaims): Bytes {
  if (!isPasskeyAud(c.aud)) refusePasskey('aud_invalid');
  if (!Number.isSafeInteger(c.expiresAtMs) || c.expiresAtMs < 0) refusePasskey('input_invalid');
  if (c.nonce.length !== PASSKEY_NONCE_BYTES) refusePasskey('input_invalid');
  const reserved = c.reserved ?? passkeyReserved();
  if (reserved.length !== PASSKEY_RESERVED_BYTES) refusePasskey('input_invalid');
  return concatBytes(borshString(c.aud), u64le(c.expiresAtMs), c.nonce, reserved);
}

/** The preimage of an ordinary proof's challenge. */
export const ordinaryChallengePreimage = (c: PasskeyClaims): Bytes => concatBytes(utf8(PASSKEY_CHALLENGE_DOMAIN), claimBytes(c));

/** The challenge of an ordinary proof (the contract already holds this passkey's record): 32 bytes. */
export const ordinaryChallenge = (c: PasskeyClaims): Bytes => sha256(ordinaryChallengePreimage(c));

export interface PasskeyRegistration {
  /** 32 bytes: SHA-256 of the credential id. */
  cred: Uint8Array;
  alg: PasskeyAlg;
  /** The public key in the identity rule's form. */
  key: Uint8Array;
}

/** The preimage of a registering proof's challenge. Throws for a key that is not in its one byte form. */
export function registeringChallengePreimage(c: PasskeyClaims, r: PasskeyRegistration): Bytes {
  if (r.cred.length !== PASSKEY_CRED_BYTES) refusePasskey('input_invalid');
  assertPasskeyKey(r.alg, r.key);
  return concatBytes(utf8(PASSKEY_REGISTER_DOMAIN), claimBytes(c), r.cred, Uint8Array.of(r.alg), r.key);
}

/** The challenge of a registering proof (the passkey's first; it signs the passkey's own id and key): 32 bytes. */
export const registeringChallenge = (c: PasskeyClaims, r: PasskeyRegistration): Bytes => sha256(registeringChallengePreimage(c, r));

/** A challenge as `clientDataJSON` carries it: base64url without padding, 43 characters. */
export const passkeyChallengeText = (challenge: Uint8Array): string => {
  if (challenge.length !== 32) refusePasskey('input_invalid');
  return base64UrlEncode(challenge);
};

/** A sign-in's nonce: SHA-256 of the session nonce preimage (the bytes whose base64url is `sessionNonce`). The preimage is zeroed. */
export function passkeySessionNonce(i: SessionNonceInput): Bytes {
  const preimage = sessionNoncePreimage(i);
  try {
    return sha256(preimage);
  } finally {
    preimage.fill(0);
  }
}

// ---- what the session key signs for a passkey session ----

function proofHash(proofText: string): Bytes {
  if (typeof proofText !== 'string' || !proofText.startsWith(PASSKEY_PROOF_PREFIX)) refusePasskey('text_prefix');
  // "The SHA-256 of the proof exactly as sent": the text of the `jwt` argument, its `passkey:` prefix included.
  return sha256(utf8(proofText));
}

/**
 * The passkey CKD payload, signed with counter 1 in a combined login:
 * "hana-id-ckd-passkey-v1:" ‖ sha256(proof) ‖ link u8 ‖ [ sha256(link_jwt) ] ‖ pk1 ‖ ":" ‖ pk2. `link` is 1 when the
 * login carries a sign-up backup (`linkJwt`), whose token's hash follows; else 0 and nothing follows. A passkey proof
 * is never a `link_jwt`.
 */
export function passkeyCkdPayload(proofText: string, pk1: string, pk2: string, linkJwt?: string): Bytes {
  const head = concatBytes(utf8(CKD_PASSKEY_PREFIX), proofHash(proofText));
  const keys = utf8(`${pk1}:${pk2}`);
  if (linkJwt === undefined) return concatBytes(head, Uint8Array.of(0), keys);
  if (typeof linkJwt !== 'string' || linkJwt.length === 0 || linkJwt.startsWith(PASSKEY_PROOF_PREFIX)) refusePasskey('input_invalid');
  return concatBytes(head, Uint8Array.of(1), sha256(utf8(linkJwt)), keys);
}

/**
 * A bare create_session's proof-of-possession payload for a passkey session, signed with counter 0:
 * "hana-id-create-passkey-v1:" ‖ sha256(session nonce preimage) ‖ sha256(proof).
 */
export function passkeyCreateProofPayload(i: SessionNonceInput, proofText: string): Bytes {
  const hash = proofHash(proofText);
  return concatBytes(utf8(CREATE_PASSKEY_PREFIX), passkeySessionNonce(i), hash);
}
