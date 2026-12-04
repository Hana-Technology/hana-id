// The passkey identity rule (docs/passkey-spec.md "The identity rule", decision 3 of D966):
//
//   sub = lowercase_hex( SHA-256( "hana-id/passkey-sub/v1" ‖ alg ‖ key ) )
//
// ADDRESS INPUT. A passkey user's wallet path is `{scope}#passkey#{sub}#{key_index}`, so every byte below decides
// every passkey user's addresses. test/passkey-identity.test.ts pins test/vectors/passkey-v1.json (written by
// scripts/gen-passkey-vectors.mjs, an independent implementation) and fails with "address-changing edit" on any
// change. Nothing here touches the Google or email identities, the path format or derivation v1.
//
// A key has exactly one byte form, checked here and never assumed: two forms of one key would be two `sub`s, so two
// wallets for one passkey.
//
// - ES256 (alg 0x01): 33 bytes, the compressed SEC1 point: 0x02 or 0x03 (the parity of Y) ‖ X as 32 big-endian bytes,
//   with X below the field prime and on the curve. The point at infinity has no such form.
// - RS256 (alg 0x02): u32le(len(n)) ‖ n ‖ u32le(len(e)) ‖ e, with n exactly 256 bytes, its top bit set (2048 bits) and
//   odd, and e exactly 01 00 01: 267 bytes.
//
// Not used by any sign-in flow yet (piece 4 of the spec's build plan); not exported from the package's entries.
import { type Bytes, bytesEqual, concatBytes, fromHex, sha256, toBytes, toHex, u32le, utf8 } from '../bytes.ts';
import { type PasskeyRefusal, refusePasskey } from './errors.ts';

/** The provider name in every passkey path (frozen with the identity rule). */
export const PASSKEY_PROVIDER = 'passkey';
/** The identity rule's domain string: 22 ASCII bytes, no length prefix, no terminator. */
export const PASSKEY_SUB_DOMAIN = 'hana-id/passkey-sub/v1';
/** ECDSA on P-256 with SHA-256 (COSE −7). */
export const PASSKEY_ALG_ES256 = 0x01;
/** RSASSA-PKCS1-v1_5 with SHA-256 (COSE −257). */
export const PASSKEY_ALG_RS256 = 0x02;
export type PasskeyAlg = typeof PASSKEY_ALG_ES256 | typeof PASSKEY_ALG_RS256;

export const ES256_KEY_BYTES = 33;
export const RS256_MODULUS_BYTES = 256;
/** 65537, in its one accepted form. */
export const RS256_EXPONENT: readonly number[] = Object.freeze([0x01, 0x00, 0x01]);
/** 4 + 256 + 4 + 3. */
export const RS256_KEY_BYTES = 4 + RS256_MODULUS_BYTES + 4 + RS256_EXPONENT.length;
/** The 32-byte digest whose hex is the `sub`: the key's fingerprint, `key_id` in a proof and in the on-chain record. */
export const PASSKEY_KEY_ID_BYTES = 32;

/** A passkey's public key in the identity rule's form. */
export interface PasskeyKey {
  alg: PasskeyAlg;
  /** ES256: 33 bytes. RS256: 267 bytes. */
  key: Uint8Array;
}

// ---- P-256 (NIST FIPS 186-4 D.1.2.3) ----

/** The field prime. */
export const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
/** The order of the base point. */
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

export const bytesToBigInt = (b: Uint8Array): bigint => (b.length === 0 ? 0n : BigInt(`0x${toHex(b)}`));

/** Big-endian, exactly `length` bytes. `n` must fit. */
export function bigIntToBytes(n: bigint, length: number): Bytes {
  if (n < 0n || n >> BigInt(8 * length) !== 0n) throw new RangeError('The number does not fit');
  return fromHex(n.toString(16).padStart(2 * length, '0'));
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

/**
 * The Y of the curve point with this X and this parity, or null when no point has this X. The prime is 3 mod 4, so a
 * square root of `a` is `a^((p+1)/4)`; it is one only if its square is `a` again.
 */
function p256Y(x: bigint, odd: boolean): bigint | null {
  const rhs = (((x * x) % P256_P) * x + (P256_P - 3n) * x + P256_B) % P256_P;
  const root = modPow(rhs, (P256_P + 1n) >> 2n, P256_P);
  if ((root * root) % P256_P !== rhs) return null;
  // No point of this curve has Y = 0 (its order is prime), so the two roots always differ in parity.
  return (root & 1n) === (odd ? 1n : 0n) ? root : P256_P - root;
}

function es256Problem(key: Uint8Array): { problem: PasskeyRefusal } | { x: bigint; y: bigint } {
  if (key.length !== ES256_KEY_BYTES) return { problem: 'key_length' };
  if (key[0] !== 0x02 && key[0] !== 0x03) return { problem: 'key_prefix' };
  const x = bytesToBigInt(key.subarray(1));
  if (x >= P256_P) return { problem: 'key_range' };
  const y = p256Y(x, key[0] === 0x03);
  if (y === null) return { problem: 'key_not_on_curve' };
  return { x, y };
}

function rs256Problem(key: Uint8Array): PasskeyRefusal | null {
  // The two length prefixes are part of the one form: a modulus or an exponent of any other length has no form here.
  if (key.length < 4) return 'key_length';
  if (!bytesEqual(key.subarray(0, 4), u32le(RS256_MODULUS_BYTES))) return 'rsa_modulus_size';
  if (key.length < 4 + RS256_MODULUS_BYTES + 4) return 'key_length';
  const n = key.subarray(4, 4 + RS256_MODULUS_BYTES);
  if (n[0]! < 0x80) return 'rsa_modulus_size';
  if ((n[RS256_MODULUS_BYTES - 1]! & 1) === 0) return 'rsa_modulus_even';
  const eAt = 4 + RS256_MODULUS_BYTES;
  if (!bytesEqual(key.subarray(eAt, eAt + 4), u32le(RS256_EXPONENT.length))) return 'rsa_exponent';
  if (key.length !== RS256_KEY_BYTES) return 'key_length';
  if (!bytesEqual(key.subarray(eAt + 4), Uint8Array.from(RS256_EXPONENT))) return 'rsa_exponent';
  return null;
}

/** Why `key` is not the one byte form of a key of `alg`, or null when it is. Never throws. */
export function passkeyKeyProblem(alg: number, key: Uint8Array): PasskeyRefusal | null {
  if (alg === PASSKEY_ALG_ES256) {
    const r = es256Problem(key);
    return 'problem' in r ? r.problem : null;
  }
  if (alg === PASSKEY_ALG_RS256) return rs256Problem(key);
  return 'proof_alg';
}

/** Throws a PasskeyError unless `key` is the one byte form of a key of `alg`. */
export function assertPasskeyKey(alg: number, key: Uint8Array): asserts alg is PasskeyAlg {
  const problem = passkeyKeyProblem(alg, key);
  if (problem) refusePasskey(problem);
}

/**
 * The key's fingerprint: SHA-256("hana-id/passkey-sub/v1" ‖ alg ‖ key), 32 bytes. ADDRESS INPUT (its hex is the `sub`).
 * Throws a PasskeyError for a key that is not in its one byte form.
 */
export function passkeyKeyId(alg: number, key: Uint8Array): Bytes {
  assertPasskeyKey(alg, key);
  return sha256(concatBytes(utf8(PASSKEY_SUB_DOMAIN), Uint8Array.of(alg), key));
}

/** A passkey's `sub`: the fingerprint as 64 lowercase hex characters, nothing before or after. ADDRESS INPUT. */
export const passkeySub = (alg: number, key: Uint8Array): string => toHex(passkeyKeyId(alg, key));

/** Whether `sub` has the shape of a passkey `sub` (64 lowercase hex characters). */
export const isPasskeySub = (sub: string): boolean => /^[0-9a-f]{64}$/u.test(sub);

// ---- conversions ----

/** An ES256 key as the uncompressed point WebCrypto imports: 0x04 ‖ X ‖ Y, 65 bytes. Throws for a refused key. */
export function es256Uncompressed(key: Uint8Array): Bytes {
  const r = es256Problem(key);
  if ('problem' in r) refusePasskey(r.problem);
  return concatBytes(Uint8Array.of(0x04), bigIntToBytes(r.x, 32), bigIntToBytes(r.y, 32));
}

/** The identity rule's ES256 key from an uncompressed point (0x04 ‖ X ‖ Y, 65 bytes). Throws unless it is on the curve. */
export function es256KeyFromUncompressed(point: Uint8Array): Bytes {
  if (point.length !== 65) refusePasskey('key_length');
  if (point[0] !== 0x04) refusePasskey('key_prefix');
  const x = bytesToBigInt(point.subarray(1, 33));
  const y = bytesToBigInt(point.subarray(33));
  if (x >= P256_P || y >= P256_P) refusePasskey('key_range');
  const odd = (y & 1n) === 1n;
  if (p256Y(x, odd) !== y) refusePasskey('key_not_on_curve');
  return concatBytes(Uint8Array.of(odd ? 0x03 : 0x02), point.subarray(1, 33));
}

/** The identity rule's RS256 key from a modulus and an exponent as big-endian bytes. Throws for a refused key. */
export function rs256Key(n: Uint8Array, e: Uint8Array): Bytes {
  const key = concatBytes(u32le(n.length), n, u32le(e.length), e);
  assertPasskeyKey(PASSKEY_ALG_RS256, key);
  return key;
}

/** The modulus and exponent of an RS256 key in the identity rule's form. Throws for a refused key. */
export function rs256KeyParts(key: Uint8Array): { n: Bytes; e: Bytes } {
  assertPasskeyKey(PASSKEY_ALG_RS256, key);
  return { n: toBytes(key.subarray(4, 4 + RS256_MODULUS_BYTES)), e: toBytes(key.subarray(4 + RS256_MODULUS_BYTES + 4)) };
}

// What `AuthenticatorAttestationResponse.getPublicKey()` returns, a DER SubjectPublicKeyInfo. Only the one byte form
// every browser writes for each accepted key is read; anything else is refused, not parsed.
/** SEQUENCE { SEQUENCE { id-ecPublicKey, prime256v1 }, BIT STRING { 0x04 ‖ X ‖ Y } }: 26 bytes before the point. */
const SPKI_P256_PREFIX = fromHex('3059301306072a8648ce3d020106082a8648ce3d030107034200');
/** SEQUENCE { SEQUENCE { rsaEncryption, NULL }, BIT STRING { SEQUENCE { INTEGER (0x00 ‖ n, 257 bytes) … */
const SPKI_RSA2048_PREFIX = fromHex('30820122300d06092a864886f70d01010105000382010f003082010a0282010100');
/** … INTEGER 65537 } } */
const SPKI_RSA2048_SUFFIX = fromHex('0203010001');

/**
 * The identity rule's key from the DER SubjectPublicKeyInfo a browser returns when a passkey is created. Reads only a
 * P-256 key with an uncompressed point, or a 2048-bit RSA key with exponent 65537, each in its one DER form. Throws a
 * PasskeyError for anything else.
 */
export function passkeyKeyFromSpki(spki: Uint8Array): { alg: PasskeyAlg; key: Bytes } {
  const startsWith = (prefix: Uint8Array) => spki.length >= prefix.length && bytesEqual(spki.subarray(0, prefix.length), prefix);
  if (spki.length === SPKI_P256_PREFIX.length + 65 && startsWith(SPKI_P256_PREFIX)) {
    return { alg: PASSKEY_ALG_ES256, key: es256KeyFromUncompressed(spki.subarray(SPKI_P256_PREFIX.length)) };
  }
  const rsaLength = SPKI_RSA2048_PREFIX.length + RS256_MODULUS_BYTES + SPKI_RSA2048_SUFFIX.length;
  if (spki.length === rsaLength && startsWith(SPKI_RSA2048_PREFIX) && bytesEqual(spki.subarray(rsaLength - SPKI_RSA2048_SUFFIX.length), SPKI_RSA2048_SUFFIX)) {
    const n = spki.subarray(SPKI_RSA2048_PREFIX.length, SPKI_RSA2048_PREFIX.length + RS256_MODULUS_BYTES);
    return { alg: PASSKEY_ALG_RS256, key: rs256Key(n, Uint8Array.from(RS256_EXPONENT)) };
  }
  return refusePasskey('input_invalid');
}
