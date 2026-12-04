// Passkey signatures (docs/passkey-spec.md "What the contract verifies" checks 2 and 7, "Low-S only", "How the
// contract gets the public key"):
//
// - ES256 in a proof is `r ‖ s`, exactly 64 bytes, each between 1 and the order minus 1, `s` at most half the order.
//   An authenticator returns DER and either half; the page converts with `es256DerToRaw`. One signature then has one
//   byte form.
// - RS256 is exactly 256 bytes, as returned.
// - Both are verified over `authenticatorData ‖ SHA-256(clientDataJSON)` with no part of the runtime's WebCrypto, so
//   Node, Workers and every browser engine give the contract's answer by construction: ES256 with `@noble/curves`
//   (the hash made here, the point decompressed by key.ts, low-S on); RS256 by hand as the contract's `verify_rs256`
//   does it (the signature below the modulus, raised to 65537, compared with the one expected padded block).
//   WebCrypto is only a second opinion in the tests.
// - `recoverEs256Keys`: the two (rarely four) keys an ES256 signature verifies under (SEC 1 §4.1.6), for a device
//   that has the passkey but not its key. Only ever used to find which on-chain record to read; the record decides.
import { p256 } from '@noble/curves/nist';
import { type Bytes, bytesEqual, concatBytes, fromHex, sha256, toBytes } from '../bytes.ts';
import { type PasskeyRefusal, refusePasskey } from './errors.ts';
import { ES256_KEY_BYTES, P256_N, P256_P, bigIntToBytes, bytesToBigInt, es256Uncompressed, rs256KeyParts } from './key.ts';

export const ES256_SIG_BYTES = 64;
export const RS256_SIG_BYTES = 256;
/** The largest `s` accepted: half the order, rounded down (the order is odd). */
export const P256_HALF_N = P256_N >> 1n;

/** What the passkey signs: `authenticatorData ‖ SHA-256(clientDataJSON)`. */
export const passkeySignedMessage = (authData: Uint8Array, clientData: Uint8Array): Bytes => concatBytes(authData, sha256(clientData));

/** Why `sig` is not the one byte form of an ES256 signature, or null when it is. */
export function es256SigProblem(sig: Uint8Array): PasskeyRefusal | null {
  if (sig.length !== ES256_SIG_BYTES) return 'sig_size';
  const r = bytesToBigInt(sig.subarray(0, 32));
  const s = bytesToBigInt(sig.subarray(32));
  if (r < 1n || r >= P256_N || s < 1n || s >= P256_N) return 'sig_range';
  if (s > P256_HALF_N) return 'sig_high_s';
  return null;
}

/** One DER INTEGER at `at`: positive, minimal, 1 to 33 bytes. Returns its value and the offset after it. */
function derInteger(der: Uint8Array, at: number): { value: bigint; next: number } {
  if (der[at] !== 0x02) refusePasskey('sig_der');
  const length = der[at + 1];
  // A P-256 integer is at most 33 bytes (a 0x00 before a set top bit), so its length is always in the short form.
  if (length === undefined || length < 1 || length > 33) refusePasskey('sig_der');
  const start = at + 2;
  const end = start + length;
  if (end > der.length) refusePasskey('sig_der');
  const first = der[start]!;
  if (first >= 0x80) refusePasskey('sig_der'); // negative
  if (first === 0x00 && length > 1 && der[start + 1]! < 0x80) refusePasskey('sig_der'); // not minimal
  return { value: bytesToBigInt(der.subarray(start, end)), next: end };
}

/**
 * An ES256 signature as an authenticator returns it (DER `SEQUENCE { INTEGER r, INTEGER s }`) → the proof's form:
 * `r ‖ s`, 64 bytes, with an upper-half `s` replaced by its twin (order − s). Only strict DER is read: one definite
 * short length, minimal positive integers, nothing left over. Throws a PasskeyError (`sig_der`, `sig_range`).
 */
export function es256DerToRaw(der: Uint8Array): Bytes {
  // 8 = the shortest (two 1-byte integers); 72 = the longest (two 33-byte integers).
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) refusePasskey('sig_der');
  const r = derInteger(der, 2);
  const s = derInteger(der, r.next);
  if (s.next !== der.length) refusePasskey('sig_der');
  if (r.value < 1n || r.value >= P256_N || s.value < 1n || s.value >= P256_N) refusePasskey('sig_range');
  const low = s.value > P256_HALF_N ? P256_N - s.value : s.value;
  return concatBytes(bigIntToBytes(r.value, 32), bigIntToBytes(low, 32));
}

/** `r ‖ s` (64 bytes) with an upper-half `s` replaced by its twin. Throws a PasskeyError (`sig_size`, `sig_range`). */
export function es256LowS(sig: Uint8Array): Bytes {
  const problem = es256SigProblem(sig);
  if (problem === null) return toBytes(sig);
  if (problem !== 'sig_high_s') refusePasskey(problem);
  return concatBytes(sig.subarray(0, 32), bigIntToBytes(P256_N - bytesToBigInt(sig.subarray(32)), 32));
}

/**
 * Whether `sig` (the proof's 64-byte form) is `key`'s ES256 signature over `message` (hashed here with SHA-256).
 * False for a key or a signature that is not in its one byte form, an upper-half `s` included. Never throws.
 */
export function verifyEs256(key: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  if (es256SigProblem(sig) !== null) return false;
  try {
    // noble is given X and Y from this module's own decompression (key.ts), the 32-byte hash and the signature's
    // format, so it guesses nothing: not the point's form, not whether to hash, not DER against `r ‖ s`.
    return p256.verify(toBytes(sig), sha256(message), es256Uncompressed(key), { prehash: false, lowS: true, format: 'compact' });
  } catch {
    return false;
  }
}

/** ASN.1 DigestInfo for SHA-256 (RFC 8017 §9.2 note 1): the 19 bytes before the digest. */
const SHA256_DIGEST_INFO = fromHex('3031300d060960864801650304020105000420');

/** The one padded block an RS256 signature over `message` opens to: 00 01 FF…FF 00 ‖ DigestInfo ‖ SHA-256(message). */
function rs256Block(message: Uint8Array): Bytes {
  const block = new Uint8Array(RS256_SIG_BYTES).fill(0xff);
  const tail = concatBytes(SHA256_DIGEST_INFO, sha256(message));
  block[0] = 0x00;
  block[1] = 0x01;
  block[RS256_SIG_BYTES - tail.length - 1] = 0x00;
  block.set(tail, RS256_SIG_BYTES - tail.length);
  return block;
}

/**
 * Whether `sig` (exactly 256 bytes) is `key`'s RS256 signature over `message`: RSASSA-PKCS1-v1_5 with SHA-256, checked
 * as the contract checks it. The signature must be below the modulus (so it has one spelling), and `sig^65537 mod n`
 * must be exactly the one expected block: nothing is parsed, so no other padding or DigestInfo can pass. False for a
 * key that is not in its one byte form. Never throws.
 */
export function verifyRs256(key: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  if (sig.length !== RS256_SIG_BYTES) return false;
  let n: bigint;
  try {
    // Only the modulus is read: the form check has already held the exponent to 65537.
    n = bytesToBigInt(rs256KeyParts(key).n);
  } catch {
    return false;
  }
  const s = bytesToBigInt(sig);
  if (s >= n) return false;
  // 65537 = 2^16 + 1: sixteen squarings, then one multiplication.
  let m = s;
  for (let i = 0; i < 16; i++) m = (m * m) % n;
  m = (m * s) % n;
  return bytesEqual(bigIntToBytes(m, RS256_SIG_BYTES), rs256Block(message));
}

/**
 * The public keys an ES256 signature over `message` verifies under, each in the identity rule's 33-byte form: two,
 * or four when `r` plus the order is still below the field prime (about one signature in 2^128). The candidates are
 * the same for a signature and its low-S twin. Throws a PasskeyError unless `sig` is in the proof's form.
 *
 * Every candidate verifies, so none is to be trusted as "the" key: this only tells a device which records to ask the
 * chain for.
 */
// docs/passkey-spec.md "How the contract gets the public key".
export function recoverEs256Keys(sig: Uint8Array, message: Uint8Array): Bytes[] {
  const problem = es256SigProblem(sig);
  if (problem) refusePasskey(problem);
  const r = bytesToBigInt(sig.subarray(0, 32));
  const s = bytesToBigInt(sig.subarray(32));
  const digest = sha256(message);
  const out: Bytes[] = [];
  for (let recovery = 0; recovery < 4; recovery++) {
    // Recovery ids 2 and 3 stand for the point whose X is r + order; it exists only below the field prime.
    if (recovery >= 2 && r + P256_N >= P256_P) break;
    let key: Bytes;
    try {
      key = toBytes(new p256.Signature(r, s).addRecoveryBit(recovery).recoverPublicKey(digest).toRawBytes(true));
    } catch {
      continue; // no curve point has this X, or the candidate is the point at infinity
    }
    if (key.length === ES256_KEY_BYTES && !out.some((k) => k.every((b, i) => b === key[i]))) out.push(key);
  }
  return out;
}
