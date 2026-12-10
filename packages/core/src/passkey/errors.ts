// Why a passkey key, proof or signature is refused (docs/passkey-spec.md "What the contract verifies"). The codes are
// stable: the shared vectors (test/vectors/passkey-v1.json, passkey-proof-v1.json) name one for every refused case, so
// the contract's tests can map each to its own panic. A code never carries a value from the proof.

export type PasskeyRefusal =
  // ---- the proof's text and byte form (check 1) ----
  /** Not a string, or more than 4096 bytes as UTF-8 (the contract's count). */
  | 'text_too_long'
  /** Does not start with `passkey:`. */
  | 'text_prefix'
  /** Not canonical base64url: a character outside the alphabet, padding, an impossible length, unused bits set. */
  | 'text_base64'
  /** The borsh structure ends before its last field. */
  | 'proof_truncated'
  /** Bytes left over after the structure. */
  | 'proof_trailing'
  | 'proof_version'
  | 'proof_form'
  | 'proof_alg'
  /** `aud` is empty, over 128 bytes or not UTF-8. */
  | 'aud_invalid'
  /** `auth_data` is not 37 to 512 bytes. */
  | 'auth_data_size'
  /** `client_data` is over 1024 bytes. */
  | 'client_data_size'
  // ---- the key (check 2; the identity rule's byte forms) ----
  /** ES256: not 33 bytes. RS256: not the 267-byte form. */
  | 'key_length'
  /** ES256: the first byte is not 0x02 or 0x03. */
  | 'key_prefix'
  /** ES256: X is at or above the field prime. */
  | 'key_range'
  /** ES256: no point of the curve has this X. */
  | 'key_not_on_curve'
  /** RS256: the modulus is not exactly 256 bytes with its top bit set (2048 bits). */
  | 'rsa_modulus_size'
  | 'rsa_modulus_even'
  /** RS256: the exponent is not exactly the three bytes 01 00 01. */
  | 'rsa_exponent'
  /** Ordinary proof: no record under `(cred, key_id)` (`No such passkey`). */
  | 'no_record'
  /** Ordinary proof: the record handed in is not the key `key_id` names (a lying reader; the contract can't meet it). */
  | 'record_mismatch'
  // ---- the signature's form (check 2) ----
  /** ES256: not 64 bytes. RS256: not 256 bytes. */
  | 'sig_size'
  /** ES256: `r` or `s` is not between 1 and the curve's order minus 1. */
  | 'sig_range'
  /** ES256: `s` is in the upper half of the order. */
  | 'sig_high_s'
  /** A DER signature the page can't convert (not strict DER of two positive integers in range). */
  | 'sig_der'
  // ---- claims (check 3) ----
  /** `expires_at_ms` is not after now. */
  | 'expired'
  /** `expires_at_ms` is more than 1 hour ahead. */
  | 'expires_too_far'
  | 'reserved_not_zero'
  // ---- the browser's statement, clientDataJSON (check 5) ----
  /** Not valid UTF-8, or it starts with a byte-order mark. */
  | 'client_data_utf8'
  /** Not one JSON object in the accepted grammar, or a known field is repeated. */
  | 'client_data_json'
  | 'client_data_type'
  | 'client_data_challenge'
  | 'client_data_origin'
  | 'client_data_cross_origin'
  | 'client_data_top_origin'
  // ---- the authenticator's statement, authenticatorData (check 6) ----
  | 'rp_id_hash'
  | 'user_not_present'
  | 'user_not_verified'
  /** "Backed up" is set without "can be backed up". */
  | 'backup_flags'
  // ---- the signature (check 7) ----
  | 'signature_invalid'
  // ---- the caller's own expectations (what `open_session` and the link methods check next) ----
  | 'aud_mismatch'
  | 'nonce_mismatch'
  // ---- builders only: an input a builder refuses before it writes anything ----
  | 'input_invalid';

const MESSAGES: Record<PasskeyRefusal, string> = {
  text_too_long: 'The passkey proof is too long',
  text_prefix: 'Not a passkey proof',
  text_base64: 'The passkey proof is not canonical base64url',
  proof_truncated: 'The passkey proof ends early',
  proof_trailing: 'The passkey proof has bytes left over',
  proof_version: 'Unsupported passkey proof version',
  proof_form: 'Unknown passkey proof form',
  proof_alg: 'Unsupported passkey algorithm',
  aud_invalid: 'The passkey proof has an invalid aud',
  auth_data_size: 'The authenticator data has the wrong size',
  client_data_size: 'The client data is too large',
  key_length: 'The passkey public key has the wrong length',
  key_prefix: 'The passkey public key is not a compressed point',
  key_range: 'The passkey public key is out of range',
  key_not_on_curve: 'The passkey public key is not on the curve',
  rsa_modulus_size: 'The RSA modulus is not 2048 bits',
  rsa_modulus_even: 'The RSA modulus is even',
  rsa_exponent: 'The RSA exponent is not 65537 in its one form',
  no_record: 'No such passkey',
  record_mismatch: 'The passkey record does not match its fingerprint',
  sig_size: 'The passkey signature has the wrong size',
  sig_range: 'The passkey signature is out of range',
  sig_high_s: 'The passkey signature is not in its low-S form',
  sig_der: 'The passkey signature is not strict DER',
  expired: 'The passkey proof has expired',
  expires_too_far: 'The passkey proof expires too far ahead',
  reserved_not_zero: 'The reserved bytes are not zero',
  client_data_utf8: 'The client data is not UTF-8 without a byte-order mark',
  client_data_json: 'The client data is not one JSON object',
  client_data_type: 'The client data is not a sign-in statement',
  client_data_challenge: 'The client data carries another challenge',
  client_data_origin: 'The client data names a web address that is not allowed',
  client_data_cross_origin: 'The passkey was used inside a frame',
  client_data_top_origin: 'The passkey was used inside a frame',
  rp_id_hash: 'The authenticator data names another passkey domain',
  user_not_present: 'The authenticator did not report the user present',
  user_not_verified: 'The authenticator did not verify the user',
  backup_flags: 'The authenticator data has inconsistent backup flags',
  signature_invalid: 'Invalid passkey signature',
  aud_mismatch: 'The passkey proof is for another audience',
  nonce_mismatch: 'The passkey proof is for another purpose',
  input_invalid: 'Invalid input',
};

/** The fixed message of a refusal (it never carries a value). */
export const passkeyRefusalMessage = (code: PasskeyRefusal): string => MESSAGES[code];

/** Thrown by the builders and the key functions; the decoder and the verifier answer `{ ok: false, code }` instead. */
export class PasskeyError extends Error {
  readonly code: PasskeyRefusal;

  constructor(code: PasskeyRefusal) {
    super(MESSAGES[code]);
    this.name = 'PasskeyError';
    this.code = code;
  }
}

/** Throws a PasskeyError. */
export function refusePasskey(code: PasskeyRefusal): never {
  throw new PasskeyError(code);
}
