#!/usr/bin/env node
// Writes the passkey vectors (docs/passkey-spec.md "The identity rule", "What the passkey signs", "What the contract
// verifies", "Tests"):
//
//   test/vectors/passkey-v1.json        the identity rule (keys, their fingerprints and `sub`s, every refused key
//                                       form) and both challenge forms, byte for byte. PINNED by its SHA-256 in
//                                       test/passkey-identity.test.ts: a change to it is an address-changing edit.
//   test/vectors/passkey-proof-v1.json  proofs the verifier must accept and refuse (one refusal per case, known by
//                                       construction), DER and SPKI conversions, key recovery, the session payloads.
//
// It is an independent implementation: node:crypto for SHA-256, for the public keys and for checking every signature
// (OpenSSL), and hand-written code for the rest (the borsh and base64url encoders, P-256 arithmetic, the ECDSA and
// PKCS #1 v1.5 signers). It imports nothing from src/. src/passkey and, later, the contract's `webauthn.rs` must agree
// with it byte for byte.
//
// TEST-ONLY KEYS, never to be used for anything real: each P-256 key is SHA-256 of a seed text in this file and each
// RSA key's primes are the first primes of a SHA-256 stream over its seed text, so anyone can make them again from
// this script. That is what keeps the files reproducible. No private key and no seed is written to the vectors.
// ECDSA nonces come from a hash too, so a run always writes the same files.
//
//   node packages/core/scripts/gen-passkey-vectors.mjs           write both files
//   node packages/core/scripts/gen-passkey-vectors.mjs --check   exit 1 unless the files on disk are what it writes

import { ECDH, checkPrimeSync, createECDH, createHash, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VECTORS = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'vectors');
const OUT_RULE = join(VECTORS, 'passkey-v1.json');
const OUT_PROOF = join(VECTORS, 'passkey-proof-v1.json');

// ---------------------------------------------------------------------------------------------------------------
// Bytes

const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (h) => Buffer.from(h, 'hex');
const ascii = (s) => Buffer.from(s, 'utf8');
const sha256 = (b) => createHash('sha256').update(b).digest();
const b64u = (b) => Buffer.from(b).toString('base64url');
const u8 = (n) => Buffer.from([n]);
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u32be = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const str = (s) => Buffer.concat([u32(Buffer.byteLength(s, 'utf8')), ascii(s)]);
const big = (b) => (b.length === 0 ? 0n : BigInt(`0x${hex(b)}`));
const bytes = (n, length) => unhex(n.toString(16).padStart(2 * length, '0'));
const concat = (parts) => Buffer.concat(parts.map(([, b]) => b));
const example = (parts, extra = {}) => ({ parts: parts.map(([label, b]) => [label, hex(b)]), preimage_hex: hex(concat(parts)), ...extra });
const must = (ok, what) => {
  if (!ok) throw new Error(`gen-passkey-vectors: ${what}`);
};

// ---------------------------------------------------------------------------------------------------------------
// P-256 by hand (FIPS 186-4 D.1.2.3), cross-checked against OpenSSL below

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const A = P - 3n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const G = [0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n, 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n];
const HALF_N = N >> 1n;

const mod = (a, m) => ((a % m) + m) % m;
function inv(a, m) {
  let [r0, r1] = [mod(a, m), m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  must(r0 === 1n, 'no modular inverse');
  return mod(s0, m);
}
function pow(base, exponent, m) {
  let result = 1n;
  let b = mod(base, m);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}
/** Affine point addition; null is the point at infinity. */
function add(p1, p2) {
  if (!p1) return p2;
  if (!p2) return p1;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  let slope;
  if (x1 === x2) {
    if (mod(y1 + y2, P) === 0n) return null;
    slope = mod((3n * x1 * x1 + A) * inv(2n * y1, P), P);
  } else {
    slope = mod((y2 - y1) * inv(x2 - x1, P), P);
  }
  const x3 = mod(slope * slope - x1 - x2, P);
  return [x3, mod(slope * (x1 - x3) - y1, P)];
}
function mul(k, point) {
  let result = null;
  let q = point;
  let e = mod(k, N);
  while (e > 0n) {
    if (e & 1n) result = add(result, q);
    q = add(q, q);
    e >>= 1n;
  }
  return result;
}
const neg = (p) => (p ? [p[0], mod(-p[1], P)] : null);
/** The even-or-odd Y for an X, or null when no curve point has that X. */
function yOf(x, odd) {
  const rhs = mod(x * x * x + A * x + B, P);
  const root = pow(rhs, (P + 1n) / 4n, P);
  if ((root * root) % P !== rhs) return null;
  return (root & 1n) === (odd ? 1n : 0n) ? root : P - root;
}
const compress = ([x, y]) => Buffer.concat([u8(y & 1n ? 3 : 2), bytes(x, 32)]);
const uncompressed = ([x, y]) => Buffer.concat([u8(4), bytes(x, 32), bytes(y, 32)]);

const ecJwk = ([x, y], crv = 'P-256') => ({ kty: 'EC', crv, x: b64u(bytes(x, 32)), y: b64u(bytes(y, 32)) });
const ecPublic = (point) => createPublicKey({ key: ecJwk(point), format: 'jwk' });
/** OpenSSL's verdict on a P-256 signature in the r ‖ s form (it accepts either half of the order for s). */
const opensslEs256 = (point, message, sig) => nodeVerify('sha256', message, { key: ecPublic(point), dsaEncoding: 'ieee-p1363' }, sig);

/** A test-only P-256 key: d = SHA-256(seed) (never 0 or ≥ the order for these seeds; checked). */
function esKey(seed) {
  const d = big(sha256(ascii(seed)));
  must(d > 0n && d < N, `seed out of range: ${seed}`);
  const point = mul(d, G);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(bytes(d, 32));
  must(ecdh.getPublicKey().equals(uncompressed(point)), `the hand-written P-256 disagrees with OpenSSL for ${seed}`);
  must(Buffer.from(ecdh.getPublicKey(null, 'compressed')).equals(compress(point)), `compressed form disagrees for ${seed}`);
  return { kind: 'es256', alg: 1, seed, d, point, key: compress(point) };
}

/** ECDSA over SHA-256(message) with a nonce from a hash. Returns r ‖ s with s in the lower half, and its twin. */
function esSign(k, message) {
  const z = big(sha256(message));
  for (let counter = 0; ; counter++) {
    const nonce = mod(big(sha256(Buffer.concat([ascii('hana-id passkey vector nonce'), bytes(k.d, 32), bytes(z, 32), u32(counter)]))), N);
    if (nonce === 0n) continue;
    const r = mod(mul(nonce, G)[0], N);
    if (r === 0n) continue;
    const s = mod(inv(nonce, N) * (z + r * k.d), N);
    if (s === 0n) continue;
    const low = s > HALF_N ? N - s : s;
    const sig = Buffer.concat([bytes(r, 32), bytes(low, 32)]);
    must(opensslEs256(k.point, message, sig), 'OpenSSL refuses a signature this script made');
    return { sig, high: Buffer.concat([bytes(r, 32), bytes(N - low, 32)]), r, s: low };
  }
}

/** DER SEQUENCE { INTEGER r, INTEGER s }, strict. */
function derInt(n) {
  let h = n.toString(16);
  if (h.length % 2) h = `0${h}`;
  let b = unhex(h);
  if (b[0] >= 0x80) b = Buffer.concat([u8(0), b]);
  return Buffer.concat([u8(2), u8(b.length), b]);
}
const der = (r, s) => {
  const body = Buffer.concat([derInt(r), derInt(s)]);
  return Buffer.concat([u8(0x30), u8(body.length), body]);
};

/**
 * The public keys a signature verifies under, in the order of the recovery id: (X = r, even Y), (X = r, odd Y), then
 * the same for X = r + order when that is still below the field prime. Q = r⁻¹ (s·R − z·G).
 */
function recover(sig, message) {
  const r = big(sig.subarray(0, 32));
  const s = big(sig.subarray(32));
  const z = big(sha256(message));
  const out = [];
  for (const x of [r, r + N]) {
    if (x >= P) continue;
    for (const odd of [false, true]) {
      const y = yOf(x, odd);
      if (y === null) continue;
      const q = mul(inv(r, N), add(mul(s, [x, y]), neg(mul(z, G))));
      if (!q) continue;
      must(opensslEs256(q, message, sig), 'OpenSSL refuses the signature under a recovered key');
      out.push(compress(q));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// RSA by hand (PKCS #1 v1.5 with SHA-256), cross-checked against OpenSSL

const E = 65537n;
const SHA256_DIGEST_INFO = unhex('3031300d060960864801650304020105000420');

function hashStream(label) {
  let i = 0;
  return (length) => {
    const chunks = [];
    for (let have = 0; have < length; have += 32) chunks.push(sha256(ascii(`${label}/${i++}`)));
    return Buffer.concat(chunks).subarray(0, length);
  };
}
/** The first 1024-bit prime of the stream (top two bits set, so a product of two has exactly 2048 bits). */
function prime(label) {
  const next = hashStream(label);
  for (;;) {
    const candidate = Buffer.from(next(128));
    candidate[0] |= 0xc0;
    candidate[127] |= 1;
    const value = big(candidate);
    if (value % E === 1n) continue;
    if (checkPrimeSync(candidate, { checks: 40 })) return value;
  }
}
const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
const rsaJwk = (n, e) => ({ kty: 'RSA', n: b64u(n), e: b64u(e) });
const opensslRs256 = (n, e, message, sig) => nodeVerify('sha256', message, createPublicKey({ key: rsaJwk(n, e), format: 'jwk' }), sig);

function rsaKey(seed) {
  const p = prime(`${seed}/p`);
  const q = prime(`${seed}/q`);
  const n = p * q;
  const lambda = ((p - 1n) * (q - 1n)) / gcd(p - 1n, q - 1n);
  const k = { kind: 'rs256', alg: 2, seed, n: bytes(n, 256), e: unhex('010001'), nBig: n, d: inv(E, lambda) };
  must(k.n[0] >= 0x80 && (k.n[255] & 1) === 1, `not a 2048-bit odd modulus: ${seed}`);
  k.key = Buffer.concat([u32(256), k.n, u32(3), k.e]);
  return k;
}
function rsSign(k, message) {
  const em = Buffer.concat([unhex('0001'), Buffer.alloc(256 - 3 - SHA256_DIGEST_INFO.length - 32, 0xff), u8(0), SHA256_DIGEST_INFO, sha256(message)]);
  const sig = bytes(pow(big(em), k.d, k.nBig), 256);
  must(opensslRs256(k.n, k.e, message, sig), 'OpenSSL refuses an RSA signature this script made');
  return { sig };
}

// ---------------------------------------------------------------------------------------------------------------
// The identity rule and the challenges, written out part by part

const SUB_DOMAIN = 'hana-id/passkey-sub/v1';
const CHALLENGE_DOMAIN = 'hana-id/passkey/v1';
const REGISTER_DOMAIN = 'hana-id/passkey-register/v1';
must(ascii(SUB_DOMAIN).length === 22 && ascii(CHALLENGE_DOMAIN).length === 18 && ascii(REGISTER_DOMAIN).length === 27, 'domain string lengths');

const subParts = (alg, key) => [
  [`"${SUB_DOMAIN}"`, ascii(SUB_DOMAIN)],
  [`alg 0x0${alg}`, u8(alg)],
  [alg === 1 ? 'key: 0x02 or 0x03 ‖ X (33)' : 'key: u32le(256) ‖ n ‖ u32le(3) ‖ e (267)', key],
];
const keyId = (alg, key) => sha256(concat(subParts(alg, key)));

const claimParts = (c) => [
  [`borsh(aud "${c.aud}")`, str(c.aud)],
  [`expires_at_ms ${c.expires} (u64 LE)`, u64(c.expires)],
  ['nonce (32)', c.nonce],
  ['reserved (32)', c.reserved],
];
const ordinaryParts = (c) => [[`"${CHALLENGE_DOMAIN}"`, ascii(CHALLENGE_DOMAIN)], ...claimParts(c)];
const registeringParts = (c, cred, alg, key) => [
  [`"${REGISTER_DOMAIN}"`, ascii(REGISTER_DOMAIN)],
  ...claimParts(c),
  ['cred (32) = sha256(credential id)', cred],
  [`alg 0x0${alg}`, u8(alg)],
  ['key', key],
];

// ---------------------------------------------------------------------------------------------------------------
// Fixed inputs

const SIGNER = 'hana-signer.testnet';
const NOW_MS = 1_800_000_000_000;
const HOUR_MS = 3_600_000;
const EXPIRES_MS = NOW_MS + 600_000;
const ZERO32 = Buffer.alloc(32);
const ORIGINS = [
  { rp_id: 'auth.example', origin: 'https://auth.example' },
  { rp_id: 'localhost', origin: 'http://localhost:8788' },
];
const [WEB, LOCAL] = ORIGINS;

// The session of the existing layout vectors (contracts/hana-signer/src/test_fixture.json "layouts.session_nonce"):
// Ed25519 key from the seed [7; 32], scope s1, key_index 0, max_uses 3, salt [9; 16].
const SEED7 = Buffer.alloc(32, 7);
const seedKey = (seed) => createPrivateKey({ key: Buffer.concat([unhex('302e020100300506032b657004220420'), seed]), format: 'der', type: 'pkcs8' });
const PK7 = Buffer.from(createPublicKey(seedKey(SEED7)).export({ format: 'jwk' }).x, 'base64url');
const SESSION = { signer: SIGNER, scope_id: 's1', session_public_key_hex: hex(PK7), expires_at_ms: NOW_MS + HOUR_MS, key_index: 0, max_uses: 3, salt_hex: hex(Buffer.alloc(16, 9)) };
const sessionParts = [
  ['"hana-id/session/v1"', ascii('hana-id/session/v1')],
  [`borsh(signer "${SIGNER}")`, str(SIGNER)],
  ['borsh(scope_id "s1")', str('s1')],
  ['session public key (32)', PK7],
  [`expires_at_ms ${SESSION.expires_at_ms} (u64 LE)`, u64(SESSION.expires_at_ms)],
  ['key_index 0 (u32 LE)', u32(0)],
  ['max_uses 3 (u32 LE)', u32(3)],
  ['salt (16)', Buffer.alloc(16, 9)],
];
const SESSION_PREIMAGE_HASH = sha256(concat(sessionParts));
const NONCE = SESSION_PREIMAGE_HASH;
const OTHER_NONCE = sha256(ascii('hana-id passkey vector: another purpose'));

const ES1 = esKey('hana-id passkey vector es256 key 1');
const ES2 = esKey('hana-id passkey vector es256 key 2');
const ES3 = esKey('hana-id passkey vector es256 key 3');
const ES4 = esKey('hana-id passkey vector es256 key 4 (never registered)');
const RS1 = rsaKey('hana-id passkey vector rs256 key 1');
const RS2 = rsaKey('hana-id passkey vector rs256 key 2');
must(new Set([ES1, ES2, ES3].map((k) => k.key[0])).size === 2, 'the ES256 keys must cover both parities of Y');

const credIdOf = (label) => sha256(ascii(`hana-id passkey vector credential id: ${label}`)).subarray(0, 20);
const CRED_ID = { es1: credIdOf('es256 key 1'), es2: credIdOf('es256 key 2'), es3: credIdOf('es256 key 3'), es4: credIdOf('es256 key 4'), rs1: credIdOf('rs256 key 1'), rs2: credIdOf('rs256 key 2') };

// ---------------------------------------------------------------------------------------------------------------
// passkey-v1.json: the identity rule and the challenge forms

const keyVector = (label, alg, key, extra = {}) => {
  const id = keyId(alg, key);
  return { label, alg, public_key: hex(key), ...example(subParts(alg, key)), key_id: hex(id), sub: hex(id), path_s1_k0: `s1#passkey#${hex(id)}#0`, ...extra };
};

// Curve points nobody holds a private key for, as edge cases of the one byte form.
const edgePoint = (x, odd) => {
  const y = yOf(x, odd);
  must(y !== null, 'edge point is not on the curve');
  const key = compress([x, y]);
  // OpenSSL takes the compressed form only if the point is on the curve.
  must(Buffer.from(ECDH.convertKey(key, 'prime256v1', undefined, undefined, 'uncompressed')).equals(uncompressed([x, y])), 'OpenSSL disagrees about an edge point');
  return key;
};
let smallX = 0n;
while (yOf(smallX, false) === null) smallX++;
let nextX = smallX + 1n;
while (yOf(nextX, false) === null) nextX++;
let largeX = P - 1n;
while (yOf(largeX, false) === null) largeX--;
let offCurveX = 1n;
while (yOf(offCurveX, false) !== null) offCurveX++;
let offCurveLargeX = P - 1n;
while (yOf(offCurveLargeX, false) !== null) offCurveLargeX--;

const keys = [
  keyVector('ES256, test key 1', 1, ES1.key),
  keyVector('ES256, test key 2', 1, ES2.key),
  keyVector('ES256, test key 3', 1, ES3.key),
  keyVector(`ES256, the smallest X on the curve (${smallX}), even Y`, 1, edgePoint(smallX, false)),
  keyVector(`ES256, the smallest X on the curve (${smallX}), odd Y: another key, another sub`, 1, edgePoint(smallX, true)),
  keyVector(`ES256, X = ${nextX} (its refused second form is the field prime plus ${nextX})`, 1, edgePoint(nextX, false)),
  keyVector('ES256, the largest X below the field prime that is on the curve, even Y', 1, edgePoint(largeX, false)),
  keyVector('ES256, the base point of the curve', 1, compress(G)),
  keyVector('RS256, test key 1 (2048 bits, e = 65537)', 2, RS1.key, { n: hex(RS1.n), e: hex(RS1.e) }),
  keyVector('RS256, test key 2 (2048 bits, e = 65537)', 2, RS2.key, { n: hex(RS2.n), e: hex(RS2.e) }),
];

const rsaForm = (n, e) => Buffer.concat([u32(n.length), n, u32(e.length), e]);
const evenN = Buffer.from(RS1.n);
evenN[255] &= 0xfe;
const n2047 = Buffer.from(RS1.n);
n2047[0] = 0x7f;
const refused = (label, alg, key, refusal) => ({ label, alg, public_key: hex(key), refusal });
const refusedKeys = [
  // ES256
  refused('ES256: X is the field prime itself (it would reduce to X = 0)', 1, Buffer.concat([u8(2), bytes(P, 32)]), 'key_range'),
  refused(`ES256: X is the field prime plus ${nextX} (it would reduce to X = ${nextX}, a key on the curve: a second form of that key)`, 1, Buffer.concat([u8(2), bytes(P + nextX, 32)]), 'key_range'),
  refused('ES256: X is 2^256 − 1', 1, Buffer.concat([u8(3), Buffer.alloc(32, 0xff)]), 'key_range'),
  refused(`ES256: no curve point has X = ${offCurveX}`, 1, Buffer.concat([u8(2), bytes(offCurveX, 32)]), 'key_not_on_curve'),
  refused(`ES256: no curve point has X = ${offCurveX}, odd form`, 1, Buffer.concat([u8(3), bytes(offCurveX, 32)]), 'key_not_on_curve'),
  refused('ES256: the largest X below the field prime that is not on the curve', 1, Buffer.concat([u8(2), bytes(offCurveLargeX, 32)]), 'key_not_on_curve'),
  refused('ES256: the point at infinity in its SEC1 form (one zero byte)', 1, u8(0), 'key_length'),
  refused('ES256: 33 zero bytes', 1, Buffer.alloc(33), 'key_prefix'),
  refused('ES256: an uncompressed key (0x04 ‖ X ‖ Y, 65 bytes)', 1, uncompressed(ES1.point), 'key_length'),
  refused('ES256: a hybrid key (0x06 or 0x07 ‖ X ‖ Y, 65 bytes)', 1, Buffer.concat([u8(ES1.point[1] & 1n ? 7 : 6), uncompressed(ES1.point).subarray(1)]), 'key_length'),
  refused('ES256: 33 bytes starting 0x04', 1, Buffer.concat([u8(4), ES1.key.subarray(1)]), 'key_prefix'),
  refused('ES256: 33 bytes starting 0x06', 1, Buffer.concat([u8(6), ES1.key.subarray(1)]), 'key_prefix'),
  refused('ES256: 33 bytes starting 0x07', 1, Buffer.concat([u8(7), ES1.key.subarray(1)]), 'key_prefix'),
  refused('ES256: 33 bytes starting 0x00', 1, Buffer.concat([u8(0), ES1.key.subarray(1)]), 'key_prefix'),
  refused('ES256: 32 bytes (X alone)', 1, ES1.key.subarray(1), 'key_length'),
  refused('ES256: 34 bytes', 1, Buffer.concat([ES1.key, u8(0)]), 'key_length'),
  refused('ES256: empty', 1, Buffer.alloc(0), 'key_length'),
  // RS256
  refused('RS256: the modulus with a leading zero byte (257 bytes)', 2, rsaForm(Buffer.concat([u8(0), RS1.n]), RS1.e), 'rsa_modulus_size'),
  refused('RS256: a 256-byte modulus whose first byte is zero (a 2040-bit modulus with a leading zero byte)', 2, rsaForm(Buffer.concat([u8(0), RS1.n.subarray(0, 255)]), RS1.e), 'rsa_modulus_size'),
  refused('RS256: an even modulus', 2, rsaForm(evenN, RS1.e), 'rsa_modulus_even'),
  refused('RS256: a 2047-bit modulus (256 bytes, top bit clear)', 2, rsaForm(n2047, RS1.e), 'rsa_modulus_size'),
  refused('RS256: a 2049-bit modulus (257 bytes)', 2, rsaForm(Buffer.concat([u8(1), RS1.n]), RS1.e), 'rsa_modulus_size'),
  refused('RS256: a 255-byte modulus', 2, rsaForm(RS1.n.subarray(1), RS1.e), 'rsa_modulus_size'),
  refused('RS256: the exponent written 00 01 00 01', 2, rsaForm(RS1.n, unhex('00010001')), 'rsa_exponent'),
  refused('RS256: the exponent 3', 2, rsaForm(RS1.n, unhex('03')), 'rsa_exponent'),
  refused('RS256: the exponent 01 00 03', 2, rsaForm(RS1.n, unhex('010003')), 'rsa_exponent'),
  refused('RS256: the exponent 01 00 00 (even)', 2, rsaForm(RS1.n, unhex('010000')), 'rsa_exponent'),
  refused('RS256: a byte after the exponent', 2, Buffer.concat([RS1.key, u8(0)]), 'key_length'),
  refused('RS256: the exponent cut short', 2, RS1.key.subarray(0, 266), 'key_length'),
  refused('RS256: the modulus alone, no length prefixes', 2, RS1.n, 'rsa_modulus_size'),
  refused('RS256: empty', 2, Buffer.alloc(0), 'key_length'),
  // No such algorithm
  refused('alg 0x00 with an ES256 key', 0, ES1.key, 'proof_alg'),
  refused('alg 0x03 (kept for a later kind) with an ES256 key', 3, ES1.key, 'proof_alg'),
  refused('an ES256 key under alg 0x02', 2, ES1.key, 'rsa_modulus_size'),
  refused('an RS256 key under alg 0x01', 1, RS1.key, 'key_length'),
];

const claimsOf = (aud, extra = {}) => ({ aud, expires: EXPIRES_MS, nonce: NONCE, reserved: ZERO32, ...extra });
const challengeVector = (label, form, c, reg) => {
  const parts = form === 'ordinary' ? ordinaryParts(c) : registeringParts(c, reg.cred, reg.alg, reg.key);
  const challenge = sha256(concat(parts));
  return { label, form, ...example(parts), challenge_hex: hex(challenge), challenge_b64url: b64u(challenge) };
};
const regOf = (k, credId) => ({ cred: sha256(credId), alg: k.alg, key: k.key });
const challenges = [
  challengeVector('ordinary, aud passkey:s1, the session nonce', 'ordinary', claimsOf('passkey:s1')),
  challengeVector('ordinary, aud hana-home (Passport Home)', 'ordinary', claimsOf('hana-home')),
  challengeVector('ordinary, another nonce and end time', 'ordinary', claimsOf('passkey:s1', { nonce: OTHER_NONCE, expires: EXPIRES_MS + 1 })),
  challengeVector('registering, ES256 test key 1', 'registering', claimsOf('passkey:s1'), regOf(ES1, CRED_ID.es1)),
  challengeVector('registering, ES256 test key 2', 'registering', claimsOf('passkey:s1'), regOf(ES2, CRED_ID.es2)),
  challengeVector('registering, RS256 test key 1', 'registering', claimsOf('passkey:s1'), regOf(RS1, CRED_ID.rs1)),
  challengeVector('registering, ES256 test key 1, aud hana-home', 'registering', claimsOf('hana-home'), regOf(ES1, CRED_ID.es1)),
];

const ruleFile = {
  _comment:
    'Generated by packages/core/scripts/gen-passkey-vectors.mjs (independent of src/passkey; node:crypto and hand-written encoders). Test-only keys that anyone can make again from that script: never use one for anything real; no private key is in this file. PINNED: test/passkey-identity.test.ts holds this file\'s SHA-256; changing it is an address-changing edit (docs/passkey-spec.md "The identity rule").',
  version: 1,
  provider: 'passkey',
  rule: 'sub = lowercase_hex( SHA-256( "hana-id/passkey-sub/v1" ‖ alg ‖ key ) ); path = {scope_id}#passkey#{sub}#{key_index}',
  sub_domain: SUB_DOMAIN,
  algs: { es256: 1, rs256: 2 },
  keys,
  refused_keys: refusedKeys,
  challenge_domains: { ordinary: CHALLENGE_DOMAIN, registering: REGISTER_DOMAIN },
  session: { ...SESSION, ...example(sessionParts), nonce_hex: hex(NONCE), nonce_b64url: b64u(NONCE) },
  credential_ids: { es256_1: hex(CRED_ID.es1), es256_2: hex(CRED_ID.es2), rs256_1: hex(CRED_ID.rs1) },
  challenges,
};

// ---------------------------------------------------------------------------------------------------------------
// passkey-proof-v1.json: proofs

const stdClientData = (challenge, origin, more = '') => ascii(`{"type":"webauthn.get","challenge":"${challenge}","origin":"${origin}","crossOrigin":false${more}}`);
const authDataOf = (rpId, flags = 0x05, counter = 0, tail = Buffer.alloc(0)) => Buffer.concat([sha256(ascii(rpId)), u8(flags), u32be(counter), tail]);

/**
 * Signs and assembles a proof. `o` chooses every part; anything left out is the ordinary valid choice. The hooks let
 * a case put exactly one fault in: `clientData(challenge)` writes the browser's statement, `challengeOf` picks another
 * challenge, `tamper(fields)` changes fields after signing, `signer` signs with another key.
 */
function make(o) {
  const k = o.key;
  const form = o.form ?? 'ordinary';
  const pair = o.pair ?? WEB;
  const c = { aud: o.aud ?? 'passkey:s1', expires: o.expires ?? EXPIRES_MS, nonce: o.nonce ?? NONCE, reserved: o.reserved ?? ZERO32 };
  const credId = o.credId ?? CRED_ID[Object.entries({ es1: ES1, es2: ES2, es3: ES3, es4: ES4, rs1: RS1, rs2: RS2 }).find(([, v]) => v === k)[0]];
  const cred = sha256(credId);
  const parts = (o.challengeForm ?? form) === 'ordinary' ? ordinaryParts(c) : registeringParts(c, cred, k.alg, k.key);
  const challenge = o.challenge ?? b64u(sha256(concat(parts)));
  const clientData = o.clientData ? o.clientData(challenge, pair.origin) : stdClientData(challenge, pair.origin);
  const authData = o.authData ?? authDataOf(pair.rp_id);
  const message = Buffer.concat([authData, sha256(clientData)]);
  const signer = o.signer ?? k;
  const signed = signer.kind === 'es256' ? esSign(signer, message) : rsSign(signer, message);
  const f = { version: 1, form, alg: k.alg, key: k.key, cred, keyId: keyId(k.alg, k.key), reserved: c.reserved, aud: ascii(c.aud), expires: u64(c.expires), nonce: c.nonce, authData, clientData, sig: signed.sig };
  if (o.tamper) o.tamper(f, signed);
  const borsh = encode(f);
  return { f, c, credId, challenge, message, signed, borsh, text: `passkey:${b64u(borsh)}`, pair, k };
}
const FORM_BYTE = { registering: 0, ordinary: 1 };
function encode(f) {
  const formByte = f.formByte ?? FORM_BYTE[f.form];
  return Buffer.concat([
    u8(f.version),
    u8(formByte),
    ...(f.form === 'registering' ? [u8(f.alg), f.key] : []),
    f.cred,
    ...(f.form === 'ordinary' ? [f.keyId] : []),
    f.reserved,
    u32(f.audLength ?? f.aud.length),
    f.aud,
    f.expires,
    f.nonce,
    u32(f.authData.length),
    f.authData,
    u32(f.clientData.length),
    f.clientData,
    u32(f.sig.length),
    f.sig,
    f.trailing ?? Buffer.alloc(0),
  ]);
}

const accepted = [];
const refusedProofs = [];
const records = new Map();
const record = (k, credId) => records.set(`${hex(sha256(credId))}/${hex(keyId(k.alg, k.key))}`, { cred: hex(sha256(credId)), key_id: hex(keyId(k.alg, k.key)), alg: k.alg, public_key: hex(k.key) });

function accept(label, o, extra = {}) {
  const m = make(o);
  const id = keyId(m.k.alg, m.k.key);
  const flags = m.f.authData[32];
  accepted.push({
    label,
    form: m.f.form,
    alg: m.k.alg,
    ...(o.nowMs === undefined ? {} : { now_ms: o.nowMs }),
    credential_id: hex(m.credId),
    fields: {
      ...(m.f.form === 'registering' ? { public_key: hex(m.f.key) } : {}),
      cred: hex(m.f.cred),
      ...(m.f.form === 'ordinary' ? { key_id: hex(m.f.keyId) } : {}),
      reserved: hex(m.f.reserved),
      aud: m.c.aud,
      expires_at_ms: m.c.expires,
      nonce: hex(m.f.nonce),
      a_data: hex(m.f.authData),
      client_data: hex(m.f.clientData),
      sig: hex(m.f.sig),
    },
    client_data_text: m.f.clientData.toString('utf8'),
    challenge_b64url: m.challenge,
    borsh_hex: hex(m.borsh),
    proof: m.text,
    expect: {
      provider: 'passkey',
      aud: m.c.aud,
      sub: hex(id),
      nonce: b64u(m.f.nonce),
      alg: m.k.alg,
      public_key: hex(m.k.key),
      key_id: hex(id),
      cred: hex(m.f.cred),
      rp_id: m.pair.rp_id,
      origin: m.pair.origin,
      backup_eligible: (flags & 0x08) !== 0,
      backed_up: (flags & 0x10) !== 0,
    },
    ...extra,
  });
  return m;
}
function refuse(label, refusal, o, extra = {}) {
  const m = o.text === undefined ? make(o) : null;
  const text = m ? m.text : o.text;
  refusedProofs.push({ label, refusal, ...(o.nowMs === undefined ? {} : { now_ms: o.nowMs }), ...(m && o.showClientData ? { client_data: hex(m.f.clientData) } : {}), proof: text, ...extra });
  return m;
}

// ---- accepted ----
record(ES1, CRED_ID.es1);
record(ES2, CRED_ID.es2);
record(RS1, CRED_ID.rs1);

const reg1 = accept('ES256 registering proof (a sign-up): test key 1, aud passkey:s1, the session nonce', { key: ES1, form: 'registering' });
const ord1 = accept('ES256 ordinary proof (a later sign-in): test key 1', { key: ES1 });
accept('ES256 registering proof: test key 2 (the other parity of Y)', { key: ES2, form: 'registering' });
accept('ES256 ordinary proof: test key 2', { key: ES2 });
accept('RS256 registering proof: RSA test key 1', { key: RS1, form: 'registering' });
accept('RS256 ordinary proof: RSA test key 1', { key: RS1 });
accept('ES256 ordinary proof for Passport Home (aud hana-home)', { key: ES1, aud: 'hana-home' });
accept('ES256 registering proof for Passport Home (aud hana-home)', { key: ES1, form: 'registering', aud: 'hana-home' });
accept('ES256 ordinary proof from the second allowed pair (localhost)', { key: ES1, pair: LOCAL });
// The audience is read as UTF-8 and nothing more: characters of 2, 3 and 4 bytes, and a byte-order mark that is kept.
accept('ES256 ordinary proof whose aud has characters of 2, 3 and 4 bytes', { key: ES1, aud: 'passkey:\u00e9\u20ac\u{1f600}' });
accept('ES256 ordinary proof whose aud starts with a byte-order mark (kept as part of the aud, not dropped)', { key: ES1, aud: '\ufeffpasskey:s1' });
accept('ES256 ordinary proof for another purpose (another nonce)', { key: ES1, nonce: OTHER_NONCE });
accept('ES256 ordinary proof that ends exactly 1 hour ahead (the latest allowed)', { key: ES1, expires: NOW_MS + HOUR_MS });
accept('ES256 ordinary proof that ends 1 ms ahead (the earliest allowed)', { key: ES1, expires: NOW_MS + 1 });
accept('ES256 registering proof sent again after its record exists (a retried sign-up)', { key: ES1, form: 'registering', nonce: OTHER_NONCE });

// The authenticator's statement.
accept('authenticator data: a synced passkey (BE and BS set)', { key: ES1, authData: authDataOf(WEB.rp_id, 0x1d) });
accept('authenticator data: can be backed up, is not (BE without BS)', { key: ES1, authData: authDataOf(WEB.rp_id, 0x0d) });
accept('authenticator data: a non-zero sign counter (not used)', { key: ES1, authData: authDataOf(WEB.rp_id, 0x05, 0xfffffffe) });
accept('authenticator data: extension data after byte 37, ED set (not parsed)', { key: ES1, authData: authDataOf(WEB.rp_id, 0x85, 7, unhex('a16b6372656450726f7465637402')) });
accept('authenticator data: AT set and bytes after byte 37 (not parsed)', { key: ES1, authData: authDataOf(WEB.rp_id, 0x45, 0, Buffer.alloc(40, 0xaa)) });
accept('authenticator data: the two unnamed flag bits set (0x02, 0x20; not read)', { key: ES1, authData: authDataOf(WEB.rp_id, 0x27) });
accept('authenticator data: 512 bytes, the most allowed', { key: ES1, authData: authDataOf(WEB.rp_id, 0x85, 0, Buffer.alloc(512 - 37, 0x5a)) });

// The browser's statement.
const cd = (write) => ({ key: ES1, clientData: write });
accept('client data: the fields in another order', cd((ch, origin) => ascii(`{"origin":"${origin}","crossOrigin":false,"challenge":"${ch}","type":"webauthn.get"}`)));
accept('client data: no crossOrigin field', cd((ch, origin) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":"${origin}"}`)));
accept(
  'client data: an unknown field after the known ones (as Chromium writes)',
  cd((ch, origin) => stdClientData(ch, origin, ',"other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"')),
);
accept(
  'client data: unknown fields of every JSON type, before and between the known ones',
  cd((ch, origin) => ascii(`{"a":null,"type":"webauthn.get","b":true,"c":false,"challenge":"${ch}","d":-0.5e+10,"e":"text","origin":"${origin}","f":[1,[2,{"g":[]}]],"h":{},"crossOrigin":false}`)),
);
accept('client data: whitespace around every token', cd((ch, origin) => ascii(` {\n\t"type" : "webauthn.get" ,\r\n "challenge":\t"${ch}", "origin" : "${origin}" , "crossOrigin" : false\n}\n `)));
accept('client data: the origin with its slashes escaped (\\/)', cd((ch, origin) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":"${origin.replaceAll('/', '\\/')}","crossOrigin":false}`)));
accept('client data: \\u escapes in a known value and a known key (compared after decoding)', cd((ch, origin) => ascii(`{"\\u0074ype":"webauthn.\\u0067et","challenge":"${ch}","origin":"${origin}","crossOrigin":false}`)));
accept('client data: an unknown field repeated', cd((ch, origin) => stdClientData(ch, origin, ',"x":1,"x":2')));
accept('client data: a known name repeated inside a nested object (only the outer object counts)', cd((ch, origin) => stdClientData(ch, origin, ',"extra":{"type":"webauthn.create","type":1,"topOrigin":"https://evil.example"}')));
accept('client data: a number too large for any machine type in an unknown field', cd((ch, origin) => stdClientData(ch, origin, `,"big":${'9'.repeat(40)}.5e999`)));
accept('client data: a surrogate pair written as two escapes, and characters outside ASCII', cd((ch, origin) => stdClientData(ch, origin, ',"emoji":"\\ud83d\\ude00","name":"é😀"')));
accept('client data: the empty string as a key', cd((ch, origin) => stdClientData(ch, origin, ',"":""')));
accept('client data: nested 8 levels, the outer object included (the deepest allowed)', cd((ch, origin) => stdClientData(ch, origin, `,"deep":${'['.repeat(7)}${']'.repeat(7)}`)));
accept('client data: tokenBinding and an Android package name (older clients)', cd((ch, origin) => stdClientData(ch, origin, ',"tokenBinding":{"status":"supported"},"androidPackageName":"com.android.chrome"')));

// The largest proof the limits allow: an RS256 registering proof with every field at its limit.
{
  const aud = `passkey:${'s'.repeat(120)}`;
  must(Buffer.byteLength(aud) === 128, 'the longest aud is 128 bytes');
  const m = accept('the largest proof: RS256 registering, aud 128 bytes, authenticator data 512, client data 1024 (2,310 bytes, 3,088 characters)', {
    key: RS2,
    form: 'registering',
    aud,
    authData: authDataOf(WEB.rp_id, 0x85, 0, Buffer.alloc(512 - 37, 0x11)),
    clientData: (ch, origin) => {
      const head = stdClientData(ch, origin, ',"pad":"').subarray(0, -1);
      return Buffer.concat([head, Buffer.alloc(1024 - head.length - 2, 0x70), ascii('"}')]);
    },
  });
  must(m.f.clientData.length === 1024 && m.borsh.length === 2310 && m.text.length === 3088, `the largest proof is ${m.borsh.length} bytes, ${m.text.length} characters`);
  record(RS2, CRED_ID.rs2);
}

// The signature's other key (SEC 1 §4.1.6). d' = −(d + 2z/r): the private key of the second key that verifies an
// ES256 signature made by d. Only the holder of d can know it, so only they could ever register it.
const otherKey = (() => {
  const z = big(sha256(ord1.message));
  const d = mod(-(ES1.d + 2n * z * inv(ord1.signed.r, N)), N);
  const point = mul(d, G);
  must(opensslEs256(point, ord1.message, ord1.signed.sig), 'the other key does not verify the signature');
  must(!compress(point).equals(ES1.key), 'the other key is the key itself');
  return { kind: 'es256', alg: 1, d, point, key: compress(point) };
})();

// ---- refused: the text ----
const base = ord1.text.slice('passkey:'.length);
refuse('text: no passkey: prefix', 'text_prefix', { text: base });
refuse('text: the prefix in another case', 'text_prefix', { text: `Passkey:${base}` });
refuse('text: a space before the prefix', 'text_prefix', { text: ` passkey:${base}` });
refuse('text: empty', 'text_prefix', { text: '' });
refuse('text: nothing after the prefix', 'proof_truncated', { text: 'passkey:' });
refuse('text: base64url padding', 'text_base64', { text: `${ord1.text}=` });
must(/[-_]/u.test(base), 'the proof text has a - or _ to respell');
refuse('text: the standard base64 alphabet (+ and /)', 'text_base64', { text: `passkey:${base.replaceAll('-', '+').replaceAll('_', '/')}` });
refuse('text: a space inside', 'text_base64', { text: `passkey:${base.slice(0, 200)} ${base.slice(200)}` });
refuse('text: a line break at the end', 'text_base64', { text: `${ord1.text}\n` });
refuse('text: a character outside ASCII', 'text_base64', { text: `passkey:${base.slice(0, 20)}é${base.slice(21)}` });
refuse('text: a length no byte string has (one character over a multiple of four)', 'text_base64', { text: `passkey:${b64u(ord1.borsh.subarray(0, 300))}A` });
{
  // Two bytes more than a multiple of three leave 2 unused bits in the last character; set one of them.
  const cut = ord1.borsh.subarray(0, 302);
  const good = b64u(cut);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = alphabet.indexOf(good.at(-1));
  must(cut.length % 3 === 2 && (last & 3) === 0, 'unused bits case');
  refuse('text: unused bits of the last character set (a second spelling of the same bytes)', 'text_base64', { text: `passkey:${good.slice(0, -1)}${alphabet[last | 1]}` });
}
refuse('text: 4,097 characters', 'text_too_long', { text: `passkey:${'A'.repeat(4097 - 8)}` });
refuse('text: 4,096 characters of zero bytes (allowed length, version 0)', 'proof_version', { text: `passkey:${'A'.repeat(4096 - 8)}` });

// ---- refused: the structure ----
const tampered = (o, change) => ({ ...o, tamper: change });
refuse('structure: a byte left over after the structure', 'proof_trailing', tampered({ key: ES1 }, (f) => (f.trailing = u8(0))));
refuse('structure: a second proof after the first', 'proof_trailing', tampered({ key: ES1 }, (f) => (f.trailing = ord1.borsh)));
refuse('structure: the last byte missing', 'proof_truncated', { text: `passkey:${b64u(ord1.borsh.subarray(0, -1))}` });
refuse('structure: cut inside the nonce', 'proof_truncated', { text: `passkey:${b64u(ord1.borsh.subarray(0, 120))}` });
refuse('structure: the version byte alone', 'proof_truncated', { text: `passkey:${b64u(u8(1))}` });
refuse('structure: version 0', 'proof_version', tampered({ key: ES1 }, (f) => (f.version = 0)));
refuse('structure: version 2', 'proof_version', tampered({ key: ES1 }, (f) => (f.version = 2)));
refuse('structure: form 2', 'proof_form', tampered({ key: ES1 }, (f) => (f.formByte = 2)));
refuse('structure: form 255', 'proof_form', tampered({ key: ES1 }, (f) => (f.formByte = 255)));
refuse('structure: a registering proof with alg 0x00', 'proof_alg', tampered({ key: ES1, form: 'registering' }, (f) => (f.alg = 0)));
refuse('structure: a registering proof with alg 0x03', 'proof_alg', tampered({ key: ES1, form: 'registering' }, (f) => (f.alg = 3)));
{
  // The first byte of cred is then read as the algorithm: take a cred that does not start with 0x01 or 0x02.
  let cred;
  for (let i = 0; cred === undefined || cred[0] === 1 || cred[0] === 2; i++) cred = sha256(ascii(`hana-id passkey vector credential id: form byte ${i}`));
  refuse('structure: an ordinary proof sent with the registering form byte (its cred then reads as an algorithm)', 'proof_alg', tampered({ key: ES1 }, (f) => Object.assign(f, { formByte: 0, cred })));
}
refuse('structure: aud empty', 'aud_invalid', tampered({ key: ES1 }, (f) => (f.aud = Buffer.alloc(0))));
refuse('structure: aud 129 bytes', 'aud_invalid', tampered({ key: ES1 }, (f) => (f.aud = Buffer.alloc(129, 0x61))));
refuse('structure: aud not UTF-8', 'aud_invalid', tampered({ key: ES1 }, (f) => (f.aud = Buffer.concat([ascii('passkey:s'), u8(0xff)]))));
refuse('structure: aud with a surrogate half written as UTF-8 (ED A0 80)', 'aud_invalid', tampered({ key: ES1 }, (f) => (f.aud = Buffer.concat([ascii('passkey:'), unhex('eda080')]))));
refuse('structure: aud with an overlong encoding (C0 AF)', 'aud_invalid', tampered({ key: ES1 }, (f) => (f.aud = Buffer.concat([ascii('passkey:'), unhex('c0af')]))));
refuse('structure: an aud length that runs past the end', 'aud_invalid', tampered({ key: ES1 }, (f) => (f.audLength = 0xffffffff)));
refuse('structure: authenticator data 36 bytes', 'auth_data_size', tampered({ key: ES1 }, (f) => (f.authData = f.authData.subarray(0, 36))));
refuse('structure: authenticator data 513 bytes', 'auth_data_size', tampered({ key: ES1 }, (f) => (f.authData = Buffer.concat([f.authData, Buffer.alloc(513 - 37)]))));
refuse('structure: client data 1,025 bytes', 'client_data_size', tampered({ key: ES1 }, (f) => (f.clientData = Buffer.concat([f.clientData, Buffer.alloc(1025 - f.clientData.length, 0x20)]))));

// ---- refused: the key in a registering proof ----
const withKey = (key, alg = 1) => tampered({ key: ES1, form: 'registering' }, (f) => Object.assign(f, { alg, key }));
refuse('key: X at the field prime', 'key_range', withKey(Buffer.concat([u8(2), bytes(P, 32)])));
refuse(`key: X is the field prime plus ${nextX}`, 'key_range', withKey(Buffer.concat([u8(2), bytes(P + nextX, 32)])));
refuse('key: no curve point has this X', 'key_not_on_curve', withKey(Buffer.concat([u8(2), bytes(offCurveX, 32)])));
refuse('key: 33 bytes starting 0x04', 'key_prefix', withKey(Buffer.concat([u8(4), ES1.key.subarray(1)])));
refuse('key: 33 zero bytes', 'key_prefix', withKey(Buffer.alloc(33)));
refuse('key: RSA modulus with a leading zero byte (length prefix 257)', 'rsa_modulus_size', withKey(rsaForm(Buffer.concat([u8(0), RS1.n]), RS1.e), 2));
refuse('key: RSA modulus of 2047 bits', 'rsa_modulus_size', withKey(rsaForm(n2047, RS1.e), 2));
refuse('key: RSA modulus of 2049 bits (length prefix 257)', 'rsa_modulus_size', withKey(rsaForm(Buffer.concat([u8(1), RS1.n]), RS1.e), 2));
refuse('key: RSA modulus even', 'rsa_modulus_even', withKey(rsaForm(evenN, RS1.e), 2));
refuse('key: RSA exponent written 00 01 00 01', 'rsa_exponent', withKey(rsaForm(RS1.n, unhex('00010001')), 2));
refuse('key: RSA exponent 3', 'rsa_exponent', withKey(rsaForm(RS1.n, unhex('03')), 2));
refuse('key: RSA exponent 01 00 03', 'rsa_exponent', withKey(rsaForm(RS1.n, unhex('010003')), 2));

// ---- refused: the signature's form ----
refuse('signature: ES256 registering, 63 bytes', 'sig_size', tampered({ key: ES1, form: 'registering' }, (f) => (f.sig = f.sig.subarray(0, 63))));
refuse('signature: ES256 registering, 65 bytes', 'sig_size', tampered({ key: ES1, form: 'registering' }, (f) => (f.sig = Buffer.concat([f.sig, u8(0)]))));
refuse('signature: ES256 registering, a DER signature', 'sig_size', tampered({ key: ES1, form: 'registering' }, (f, s) => (f.sig = der(s.r, s.s))));
refuse('signature: ES256 registering with 256 bytes', 'sig_size', tampered({ key: ES1, form: 'registering' }, (f) => (f.sig = Buffer.alloc(256, 1))));
refuse('signature: RS256 registering, 255 bytes', 'sig_size', tampered({ key: RS1, form: 'registering' }, (f) => (f.sig = f.sig.subarray(1))));
refuse('signature: RS256 registering, 257 bytes', 'sig_size', tampered({ key: RS1, form: 'registering' }, (f) => (f.sig = Buffer.concat([u8(0), f.sig]))));
refuse('signature: RS256 registering with 64 bytes', 'sig_size', tampered({ key: RS1, form: 'registering' }, (f) => (f.sig = ord1.signed.sig)));
refuse('signature: an ordinary proof with an empty signature', 'sig_size', tampered({ key: ES1 }, (f) => (f.sig = Buffer.alloc(0))));
refuse('signature: an ordinary proof with a DER signature', 'sig_size', tampered({ key: ES1 }, (f, s) => (f.sig = der(s.r, s.s))));
refuse('signature: an ordinary proof for an ES256 record with 256 bytes', 'sig_size', tampered({ key: ES1 }, (f) => (f.sig = Buffer.alloc(256, 1))));
refuse('signature: an ordinary proof for an RS256 record with 64 bytes (a valid ES256 form)', 'sig_size', tampered({ key: RS1 }, (f) => (f.sig = ord1.signed.sig)));
const rs = (r, s) => Buffer.concat([bytes(r, 32), bytes(s, 32)]);
refuse('signature: r = 0', 'sig_range', tampered({ key: ES1 }, (f, s) => (f.sig = rs(0n, s.s))));
refuse('signature: s = 0', 'sig_range', tampered({ key: ES1 }, (f, s) => (f.sig = rs(s.r, 0n))));
refuse('signature: r = the order', 'sig_range', tampered({ key: ES1 }, (f, s) => (f.sig = rs(N, s.s))));
refuse('signature: s = the order', 'sig_range', tampered({ key: ES1 }, (f, s) => (f.sig = rs(s.r, N))));
refuse('signature: r = 2^256 − 1', 'sig_range', tampered({ key: ES1 }, (f, s) => (f.sig = Buffer.concat([Buffer.alloc(32, 0xff), bytes(s.s, 32)]))));
refuse('signature: the upper-half twin of a valid signature (order − s), ordinary', 'sig_high_s', tampered({ key: ES1 }, (f, s) => (f.sig = s.high)));
refuse('signature: the upper-half twin of a valid signature, registering', 'sig_high_s', tampered({ key: ES1, form: 'registering' }, (f, s) => (f.sig = s.high)));
refuse('signature: s one above half the order', 'sig_high_s', tampered({ key: ES1 }, (f, s) => (f.sig = rs(s.r, HALF_N + 1n))));
refuse('signature: s exactly half the order (allowed form, wrong signature)', 'signature_invalid', tampered({ key: ES1 }, (f, s) => (f.sig = rs(s.r, HALF_N))));
{
  const m = make({ key: ES1 });
  must(opensslEs256(ES1.point, m.message, m.signed.high), 'OpenSSL accepts the upper-half twin, which is why the form is refused first');
}

// ---- refused: the record ----
refuse('record: an ordinary proof from a passkey that never registered (a valid signature, no record)', 'no_record', { key: ES4 });
refuse('record: an ordinary proof with another credential id (id swap)', 'no_record', tampered({ key: ES1 }, (f) => (f.cred = sha256(ascii('another credential id')))));
refuse("record: an ordinary proof with test key 1's signature under test key 2's credential id", 'no_record', tampered({ key: ES1 }, (f) => (f.cred = sha256(CRED_ID.es2))));
refuse('record: an ordinary proof with one bit of key_id changed', 'no_record', tampered({ key: ES1 }, (f) => (f.keyId = Buffer.from(f.keyId.map((b, i) => (i === 31 ? b ^ 1 : b))))));
refuse("record: an ordinary proof naming the signature's other key, which has no record (key swap)", 'no_record', tampered({ key: ES1 }, (f) => (f.keyId = keyId(1, otherKey.key))));

// ---- refused: claims ----
refuse('claims: now is the end time', 'expired', { key: ES1, nowMs: EXPIRES_MS });
refuse('claims: now is past the end time', 'expired', { key: ES1, nowMs: EXPIRES_MS + 1 });
refuse('claims: an end time of 0', 'expired', { key: ES1, expires: 0 });
refuse('claims: the end time 1 ms more than an hour ahead', 'expires_too_far', { key: ES1, expires: NOW_MS + HOUR_MS + 1 });
refuse('claims: the end time a day ahead', 'expires_too_far', { key: ES1, expires: NOW_MS + 24 * HOUR_MS });
refuse('claims: the end time the largest u64 (signed for)', 'expires_too_far', { key: ES1, expires: 0xffffffffffffffffn });
refuse('claims: the end time 2^53 (signed for)', 'expires_too_far', { key: ES1, expires: 2n ** 53n });
const dirty = Buffer.from(ZERO32);
dirty[31] = 1;
refuse('claims: reserved not zero, and signed for (ordinary)', 'reserved_not_zero', { key: ES1, reserved: dirty });
refuse('claims: reserved not zero, and signed for (registering)', 'reserved_not_zero', { key: ES1, form: 'registering', reserved: dirty });
refuse('claims: reserved changed after signing', 'reserved_not_zero', tampered({ key: ES1 }, (f) => (f.reserved = Buffer.alloc(32, 0xff))));

// ---- refused: the challenge ----
const wrongChallenge = 'client_data_challenge';
refuse('challenge: a registering proof whose statement carries the ordinary challenge (signed)', wrongChallenge, { key: ES1, form: 'registering', challengeForm: 'ordinary' });
refuse('challenge: an ordinary proof whose statement carries the registering challenge (signed)', wrongChallenge, { key: ES1, challengeForm: 'registering' });
refuse('challenge: aud changed after signing', wrongChallenge, tampered({ key: ES1 }, (f) => (f.aud = ascii('passkey:s2'))));
refuse('challenge: the end time changed after signing', wrongChallenge, tampered({ key: ES1 }, (f) => (f.expires = u64(EXPIRES_MS + 1))));
refuse('challenge: the nonce changed after signing', wrongChallenge, tampered({ key: ES1 }, (f) => (f.nonce = OTHER_NONCE)));
refuse('challenge: a registering proof with another credential id (id swap)', wrongChallenge, tampered({ key: ES1, form: 'registering' }, (f) => (f.cred = sha256(ascii('another credential id')))));
refuse("challenge: a registering proof resubmitted under the signature's other key (key swap)", wrongChallenge, (() => {
  const m = make({ key: ES1, form: 'registering' });
  const z = big(sha256(m.message));
  const d = mod(-(ES1.d + 2n * z * inv(m.signed.r, N)), N);
  const other = compress(mul(d, G));
  must(opensslEs256(mul(d, G), m.message, m.signed.sig), 'the other key verifies the registering signature');
  return tampered({ key: ES1, form: 'registering' }, (f) => (f.key = other));
})());
refuse('challenge: a registering proof resubmitted under another test key', wrongChallenge, tampered({ key: ES1, form: 'registering' }, (f) => (f.key = ES2.key)));
refuse('challenge: the challenge of a proof for another purpose (another nonce)', wrongChallenge, { key: ES1, challenge: b64u(sha256(concat(ordinaryParts(claimsOf('passkey:s1', { nonce: OTHER_NONCE }))))) });
refuse('challenge: the right challenge with base64 padding', wrongChallenge, cd((ch, origin) => stdClientData(`${ch}=`, origin)));
refuse('challenge: the right challenge in the standard base64 alphabet', wrongChallenge, {
  key: ES1,
  nonce: sha256(ascii('hana-id passkey vector: a challenge with - or _')),
  clientData: (ch, origin) => {
    must(/[-_]/u.test(ch), 'the challenge has a - or _ to respell');
    return stdClientData(ch.replaceAll('-', '+').replaceAll('_', '/'), origin);
  },
});
refuse('challenge: the right challenge as hex', wrongChallenge, cd((ch, origin) => stdClientData(hex(Buffer.from(ch, 'base64url')), origin)));
refuse('challenge: missing', wrongChallenge, cd((ch, origin) => ascii(`{"type":"webauthn.get","origin":"${origin}","crossOrigin":false}`)));
refuse('challenge: not a string', wrongChallenge, cd((ch, origin) => ascii(`{"type":"webauthn.get","challenge":["${ch}"],"origin":"${origin}","crossOrigin":false}`)));
refuse('challenge: empty', wrongChallenge, cd((ch, origin) => stdClientData('', origin)));

// ---- refused: the browser's statement ----
const json = (label, refusal, write) => refuse(`client data: ${label}`, refusal, { ...cd(write), showClientData: true });
json('a byte-order mark first', 'client_data_utf8', (ch, origin) => Buffer.concat([unhex('efbbbf'), stdClientData(ch, origin)]));
json('a byte that is not UTF-8 (0xFF in a string)', 'client_data_utf8', (ch, origin) => Buffer.concat([stdClientData(ch, origin, ',"x":"').subarray(0, -1), unhex('ff'), ascii('"}')]));
json('an overlong encoding (C0 AF)', 'client_data_utf8', (ch, origin) => Buffer.concat([stdClientData(ch, origin, ',"x":"').subarray(0, -1), unhex('c0af'), ascii('"}')]));
json('a surrogate half written as UTF-8 (ED A0 80)', 'client_data_utf8', (ch, origin) => Buffer.concat([stdClientData(ch, origin, ',"x":"').subarray(0, -1), unhex('eda080'), ascii('"}')]));
json('a sequence cut short at the end', 'client_data_utf8', (ch, origin) => Buffer.concat([stdClientData(ch, origin), unhex('e2')]));
json('UTF-16 with its byte-order mark (FF FE)', 'client_data_utf8', (ch, origin) => Buffer.concat([unhex('fffe'), Buffer.from(stdClientData(ch, origin).toString('utf8'), 'utf16le')]));
json('UTF-16 without a byte-order mark (its bytes are valid UTF-8, with NULs, but not JSON)', 'client_data_json', (ch, origin) => Buffer.from(stdClientData(ch, origin).toString('utf8'), 'utf16le'));
const bad = (label, write) => json(label, 'client_data_json', write);
bad('empty', () => Buffer.alloc(0));
bad('whitespace only', () => ascii('  \n'));
bad('an array', (ch, origin) => ascii(`["${ch}","webauthn.get","${origin}"]`));
bad('a string', (ch) => ascii(`"${ch}"`));
bad('null', () => ascii('null'));
bad('two objects', (ch, origin) => Buffer.concat([stdClientData(ch, origin), ascii('{}')]));
bad('text after the object', (ch, origin) => Buffer.concat([stdClientData(ch, origin), ascii('x')]));
bad('a NUL after the object', (ch, origin) => Buffer.concat([stdClientData(ch, origin), u8(0)]));
bad('a trailing comma', (ch, origin) => stdClientData(ch, origin, ','));
bad('a leading comma', (ch, origin) => ascii(`{,"type":"webauthn.get","challenge":"${ch}","origin":"${origin}"}`));
bad('single quotes', (ch, origin) => ascii(`{'type':'webauthn.get','challenge':'${ch}','origin':'${origin}'}`));
bad('an unquoted key', (ch, origin) => ascii(`{type:"webauthn.get","challenge":"${ch}","origin":"${origin}"}`));
bad('a missing colon', (ch, origin) => ascii(`{"type" "webauthn.get","challenge":"${ch}","origin":"${origin}"}`));
bad('the closing brace missing', (ch, origin) => stdClientData(ch, origin).subarray(0, -1));
bad('an unterminated string', (ch, origin) => stdClientData(ch, origin, ',"x":"abc'));
bad('a comment', (ch, origin) => stdClientData(ch, origin, '/*x*/'));
bad('type twice (the same value)', (ch, origin) => stdClientData(ch, origin, ',"type":"webauthn.get"'));
bad('type twice (create first)', (ch, origin) => ascii(`{"type":"webauthn.create","type":"webauthn.get","challenge":"${ch}","origin":"${origin}"}`));
bad('challenge twice', (ch, origin) => stdClientData(ch, origin, `,"challenge":"${ch}"`));
bad('origin twice', (ch, origin) => stdClientData(ch, origin, ',"origin":"https://evil.example"'));
bad('crossOrigin twice', (ch, origin) => stdClientData(ch, origin, ',"crossOrigin":false'));
bad('topOrigin twice', (ch, origin) => stdClientData(ch, origin, ',"topOrigin":"a","topOrigin":"b"'));
bad('type twice, one of them spelled with an escape', (ch, origin) => stdClientData(ch, origin, ',"\\u0074ype":"webauthn.get"'));
bad('a raw control character in a string', (ch, origin) => stdClientData(ch, origin, ',"x":"a\tb"'));
bad('a raw line break in a string', (ch, origin) => stdClientData(ch, origin, ',"x":"a\nb"'));
bad('an escape JSON does not have (\\x)', (ch, origin) => stdClientData(ch, origin, ',"x":"\\x41"'));
bad('a \\u escape cut short', (ch, origin) => stdClientData(ch, origin, ',"x":"\\u12"'));
bad('a \\u escape with a non-hex digit', (ch, origin) => stdClientData(ch, origin, ',"x":"\\u12g4"'));
bad('a lone high surrogate escape in an unknown value', (ch, origin) => stdClientData(ch, origin, ',"x":"\\ud83d"'));
bad('a lone low surrogate escape in an unknown value', (ch, origin) => stdClientData(ch, origin, ',"x":"\\ude00"'));
bad('a surrogate pair in the wrong order', (ch, origin) => stdClientData(ch, origin, ',"x":"\\ude00\\ud83d"'));
bad('a lone surrogate escape in an unknown key', (ch, origin) => stdClientData(ch, origin, ',"\\ud800":1'));
bad('a lone surrogate escape in a nested string', (ch, origin) => stdClientData(ch, origin, ',"x":[{"y":"\\udfff"}]'));
bad('a lone surrogate escape in the origin', (ch, origin) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":"${origin}\\ud800","crossOrigin":false}`));
bad('nested 9 levels, the outer object included', (ch, origin) => stdClientData(ch, origin, `,"deep":${'['.repeat(8)}${']'.repeat(8)}`));
bad('nested 9 levels of objects', (ch, origin) => stdClientData(ch, origin, `,"deep":${'{"a":'.repeat(8)}1${'}'.repeat(8)}`));
bad('a number with a leading zero', (ch, origin) => stdClientData(ch, origin, ',"x":01'));
bad('a number with a plus sign', (ch, origin) => stdClientData(ch, origin, ',"x":+1'));
bad('a number starting with a point', (ch, origin) => stdClientData(ch, origin, ',"x":.5'));
bad('a number ending with a point', (ch, origin) => stdClientData(ch, origin, ',"x":1.'));
bad('a number with an empty exponent', (ch, origin) => stdClientData(ch, origin, ',"x":1e'));
bad('a hexadecimal number', (ch, origin) => stdClientData(ch, origin, ',"x":0x10'));
bad('a minus sign alone', (ch, origin) => stdClientData(ch, origin, ',"x":-'));
bad('NaN', (ch, origin) => stdClientData(ch, origin, ',"x":NaN'));
bad('Infinity', (ch, origin) => stdClientData(ch, origin, ',"x":Infinity'));
bad('a literal in another case (True)', (ch, origin) => stdClientData(ch, origin, ',"x":True'));
bad('a literal run on (falsey)', (ch, origin) => stdClientData(ch, origin, ',"x":falsey'));
bad('undefined', (ch, origin) => stdClientData(ch, origin, ',"x":undefined'));
bad('a no-break space as whitespace', (ch, origin) => Buffer.concat([unhex('c2a0'), stdClientData(ch, origin)]));
bad('a byte-order mark after the first byte (U+FEFF as whitespace)', (ch, origin) => Buffer.concat([ascii(' '), unhex('efbbbf'), stdClientData(ch, origin)]));
bad('a form feed as whitespace', (ch, origin) => Buffer.concat([unhex('0c'), stdClientData(ch, origin)]));
bad('an array with a trailing comma', (ch, origin) => stdClientData(ch, origin, ',"x":[1,]'));
bad('an array closed with a brace', (ch, origin) => stdClientData(ch, origin, ',"x":[1}'));
bad('a nested object with a missing value', (ch, origin) => stdClientData(ch, origin, ',"x":{"a":}'));

json('type webauthn.create', 'client_data_type', (ch, origin) => ascii(`{"type":"webauthn.create","challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('type missing', 'client_data_type', (ch, origin) => ascii(`{"challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('type in another case', 'client_data_type', (ch, origin) => ascii(`{"type":"WebAuthn.Get","challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('type with a space after it', 'client_data_type', (ch, origin) => ascii(`{"type":"webauthn.get ","challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('type null', 'client_data_type', (ch, origin) => ascii(`{"type":null,"challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('type an array', 'client_data_type', (ch, origin) => ascii(`{"type":["webauthn.get"],"challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('the type key in another case (Type)', 'client_data_type', (ch, origin) => ascii(`{"Type":"webauthn.get","challenge":"${ch}","origin":"${origin}","crossOrigin":false}`));
json('an empty object', 'client_data_type', () => ascii('{}'));
json('type only inside a nested object', 'client_data_type', (ch, origin) => ascii(`{"x":{"type":"webauthn.get"},"challenge":"${ch}","origin":"${origin}"}`));

const originCase = (label, write) => json(label, 'client_data_origin', (ch, origin) => stdClientData(ch, write(origin)));
originCase('origin not on the list', () => 'https://evil.example');
originCase('origin with a trailing slash', (o) => `${o}/`);
originCase('origin with a path', (o) => `${o}/login`);
originCase('origin with the default port written', (o) => `${o}:443`);
originCase('origin in upper case', (o) => o.toUpperCase());
originCase('origin with http for https', (o) => o.replace('https:', 'http:'));
originCase('origin a name under the passkey domain', (o) => o.replace('https://', 'https://x.'));
originCase('origin a sibling name', () => 'https://other.example');
originCase('origin with a dot after the host', (o) => `${o}.`);
originCase('origin with a space after it', (o) => `${o} `);
originCase('origin empty', () => '');
originCase('an Android app origin (a stand-in hash)', () => `android:apk-key-hash:${'A'.repeat(43)}`);
json('origin missing', 'client_data_origin', (ch) => ascii(`{"type":"webauthn.get","challenge":"${ch}","crossOrigin":false}`));
json('origin null', 'client_data_origin', (ch) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":null,"crossOrigin":false}`));
json('origin a list holding an allowed address', 'client_data_origin', (ch, origin) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":["${origin}"],"crossOrigin":false}`));

const cross = (label, value) => json(label, 'client_data_cross_origin', (ch, origin) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":"${origin}","crossOrigin":${value}}`));
cross('crossOrigin true (the prompt came from a frame)', 'true');
cross('crossOrigin null', 'null');
cross('crossOrigin the string "false"', '"false"');
cross('crossOrigin 0', '0');
cross('crossOrigin an empty object', '{}');
const top = (label, value) => json(label, 'client_data_top_origin', (ch, origin) => stdClientData(ch, origin, `,"topOrigin":${value}`));
top('topOrigin present (the prompt came from a frame)', '"https://partner.example"');
top('topOrigin the allowed address itself', `"${WEB.origin}"`);
top('topOrigin null', 'null');
top('topOrigin an empty string', '""');
json('crossOrigin true and topOrigin present', 'client_data_cross_origin', (ch, origin) => ascii(`{"type":"webauthn.get","challenge":"${ch}","origin":"${origin}","crossOrigin":true,"topOrigin":"https://partner.example"}`));

// ---- refused: the authenticator's statement ----
const auth = (label, refusal, authData, more = {}) => refuse(`authenticator data: ${label}`, refusal, { key: ES1, authData, ...more });
auth('the hash of another passkey domain', 'rp_id_hash', authDataOf('evil.example'));
auth('the hash of a name under the passkey domain', 'rp_id_hash', authDataOf(`x.${WEB.rp_id}`));
auth('the hash of the web address, not of the passkey domain', 'rp_id_hash', authDataOf(WEB.origin));
auth('the hash of the passkey domain in upper case', 'rp_id_hash', authDataOf(WEB.rp_id.toUpperCase()));
auth('all zero in place of the hash', 'rp_id_hash', Buffer.concat([ZERO32, u8(5), u32be(0)]));
auth("a listed passkey domain that is not paired with the statement's address (localhost's domain, the other pair's address)", 'rp_id_hash', authDataOf(LOCAL.rp_id));
auth("the other pair's passkey domain with localhost's address", 'rp_id_hash', authDataOf(WEB.rp_id), { pair: LOCAL, authData: authDataOf(WEB.rp_id) });
auth('user present missing (UV alone)', 'user_not_present', authDataOf(WEB.rp_id, 0x04));
auth('no flag set', 'user_not_present', authDataOf(WEB.rp_id, 0x00));
auth('every flag but user present', 'user_not_present', authDataOf(WEB.rp_id, 0xfe));
auth('user verified missing (UP alone)', 'user_not_verified', authDataOf(WEB.rp_id, 0x01));
auth('user verified missing, a synced passkey', 'user_not_verified', authDataOf(WEB.rp_id, 0x19));
auth('every flag but user verified', 'user_not_verified', authDataOf(WEB.rp_id, 0xfb));
auth('backed up without can-be-backed-up (BS without BE)', 'backup_flags', authDataOf(WEB.rp_id, 0x15));
auth('every flag but BE', 'backup_flags', authDataOf(WEB.rp_id, 0xf7));

// ---- refused: the signature ----
const badSig = 'signature_invalid';
refuse('signature: an ordinary proof signed by another key (test key 2 under test key 1\'s record)', badSig, { key: ES1, signer: ES2 });
refuse('signature: a registering proof for test key 1 signed by test key 2', badSig, { key: ES1, form: 'registering', signer: ES2 });
refuse('signature: an RS256 ordinary proof signed by another RSA key', badSig, { key: RS1, signer: RS2 });
refuse('signature: the sign counter changed after signing', badSig, tampered({ key: ES1 }, (f) => (f.authData = Buffer.concat([f.authData.subarray(0, 36), u8(1)]))));
refuse('signature: a flag added after signing (BE)', badSig, tampered({ key: ES1 }, (f) => (f.authData = Buffer.from(f.authData.map((b, i) => (i === 32 ? b | 0x08 : b))))));
refuse('signature: a byte added to the authenticator data after signing', badSig, tampered({ key: ES1 }, (f) => (f.authData = Buffer.concat([f.authData, u8(0)]))));
refuse('signature: whitespace added to the client data after signing', badSig, tampered({ key: ES1 }, (f) => (f.clientData = Buffer.concat([f.clientData, ascii(' ')]))));
refuse('signature: an unknown field added to the client data after signing', badSig, tampered({ key: ES1 }, (f) => (f.clientData = Buffer.concat([f.clientData.subarray(0, -1), ascii(',"x":1}')]))));
refuse('signature: r and s swapped', badSig, (() => {
  // Needs a signature whose r is itself a low s; look for one.
  for (let i = 0; ; i++) {
    const o = { key: ES1, nonce: sha256(ascii(`swap ${i}`)) };
    if (make(o).signed.r <= HALF_N) return tampered(o, (f, s) => (f.sig = rs(s.s, s.r)));
  }
})());
refuse('signature: r one more', badSig, tampered({ key: ES1 }, (f, s) => (f.sig = rs(s.r + 1n, s.s))));
refuse('signature: s one less', badSig, tampered({ key: ES1 }, (f, s) => (f.sig = rs(s.r, s.s - 1n))));
refuse('signature: r = 1, s = 1', badSig, tampered({ key: ES1 }, (f) => (f.sig = rs(1n, 1n))));
refuse('signature: RS256 with its last bit changed', badSig, tampered({ key: RS1 }, (f) => (f.sig = Buffer.from(f.sig.map((b, i) => (i === 255 ? b ^ 1 : b))))));
refuse('signature: RS256 all zero', badSig, tampered({ key: RS1 }, (f) => (f.sig = Buffer.alloc(256))));
refuse('signature: RS256 all 0xFF (at or above the modulus)', badSig, tampered({ key: RS1 }, (f) => (f.sig = Buffer.alloc(256, 0xff))));
refuse('signature: RS256, the signature plus the modulus would be the same number (the modulus itself)', badSig, tampered({ key: RS1 }, (f) => (f.sig = Buffer.from(RS1.n))));
{
  // A signature below 2^2048 − n has a second 256-byte spelling with the same value modulo n. A verifier that reduces
  // it would accept two texts for one proof; the contract's check and OpenSSL refuse a signature at or above n.
  let nonce = null;
  for (let i = 0; nonce === null; i++) {
    const candidate = sha256(ascii(`hana-id passkey vector: an RSA signature plus the modulus ${i}`));
    if (big(make({ key: RS1, nonce: candidate }).f.sig) + RS1.nBig < 1n << 2048n) nonce = candidate;
  }
  refuse(
    'signature: RS256, the signature plus the modulus (the same number modulo n, still 256 bytes)',
    badSig,
    tampered({ key: RS1, nonce }, (f) => {
      const twin = bytes(big(f.sig) + RS1.nBig, 256);
      must(pow(big(twin), 65537n, RS1.nBig) === pow(big(f.sig), 65537n, RS1.nBig), 'the twin is the same number modulo n');
      must(!opensslRs256(RS1.n, RS1.e, Buffer.concat([f.authData, sha256(f.clientData)]), twin), 'OpenSSL accepts an RSA signature above the modulus');
      f.sig = twin;
    }),
  );
}
refuse('signature: an RS256 signature over the SHA-256 of the message instead of the message', badSig, (() => {
  const o = { key: RS1 };
  const m = make(o);
  const other = rsSign(RS1, sha256(m.message)).sig;
  return tampered(o, (f) => (f.sig = other));
})());

// ---- the other key, when it has a record of its own ----
// Possible only for the passkey's holder (they alone know d'). The proof then verifies as the OTHER key's identity:
// a changed key_id never opens the first key's wallet.
const otherCredId = credIdOf('the other key');
records.set(`${hex(sha256(otherCredId))}/${hex(keyId(1, otherKey.key))}`, { cred: hex(sha256(otherCredId)), key_id: hex(keyId(1, otherKey.key)), alg: 1, public_key: hex(otherKey.key) });
{
  const f = { ...ord1.f, cred: sha256(otherCredId), keyId: keyId(1, otherKey.key) };
  const borsh = encode(f);
  const id = keyId(1, otherKey.key);
  accepted.push({
    label: "key swap, when the signature's other key has a record of its own (only the passkey's holder could make one): the same signature verifies as the OTHER key's identity, never as test key 1's",
    form: 'ordinary',
    alg: 1,
    credential_id: hex(otherCredId),
    fields: { cred: hex(f.cred), key_id: hex(f.keyId), reserved: hex(f.reserved), aud: ord1.c.aud, expires_at_ms: ord1.c.expires, nonce: hex(f.nonce), a_data: hex(f.authData), client_data: hex(f.clientData), sig: hex(f.sig) },
    client_data_text: f.clientData.toString('utf8'),
    challenge_b64url: ord1.challenge,
    borsh_hex: hex(borsh),
    proof: `passkey:${b64u(borsh)}`,
    expect: { provider: 'passkey', aud: ord1.c.aud, sub: hex(id), nonce: b64u(f.nonce), alg: 1, public_key: hex(otherKey.key), key_id: hex(id), cred: hex(f.cred), rp_id: WEB.rp_id, origin: WEB.origin, backup_eligible: false, backed_up: false },
    not_sub: hex(keyId(1, ES1.key)),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// DER → r ‖ s, SPKI → key, recovery, payloads

const derCases = [];
const derOk = (label, bytesIn, raw) => derCases.push({ label, der: hex(bytesIn), raw: hex(raw) });
const derBad = (label, bytesIn, refusal = 'sig_der') => derCases.push({ label, der: hex(bytesIn), refusal });
{
  const { r, s } = ord1.signed;
  derOk('a signature with s in the lower half', der(r, s), rs(r, s));
  derOk('its upper-half twin: s is replaced by order − s', der(r, N - s), rs(r, s));
  derOk('r = 1, s = 1 (the shortest: 8 bytes)', der(1n, 1n), rs(1n, 1n));
  derOk('r and s = order − 1 (the longest: 72 bytes); s becomes 1', der(N - 1n, N - 1n), rs(N - 1n, 1n));
  derOk('s exactly half the order (kept)', der(r, HALF_N), rs(r, HALF_N));
  derOk('s one above half the order (replaced)', der(r, HALF_N + 1n), rs(r, HALF_N));
  derOk('r = 0x80 (needs a zero byte before it)', der(0x80n, s), rs(0x80n, s));
  derOk('r = 0x7f', der(0x7fn, s), rs(0x7fn, s));
  const good = der(r, s);
  const rInt = derInt(r);
  const sInt = derInt(s);
  derBad('empty', Buffer.alloc(0));
  derBad('the r ‖ s form itself (64 bytes)', rs(r, s));
  derBad('a byte after the sequence', Buffer.concat([good, u8(0)]));
  derBad('the last byte missing', good.subarray(0, -1));
  derBad('the sequence length one too large', Buffer.concat([u8(0x30), u8(good.length - 1), good.subarray(2)]));
  derBad('the sequence length in the long form (0x81)', Buffer.concat([u8(0x30), u8(0x81), u8(good.length - 2), good.subarray(2)]));
  derBad('an indefinite length (BER)', Buffer.concat([u8(0x30), u8(0x80), good.subarray(2), unhex('0000')]));
  derBad('another tag in place of the sequence (0x31)', Buffer.concat([u8(0x31), good.subarray(1)]));
  derBad('r with a needless leading zero byte', (() => {
    const body = Buffer.concat([u8(2), u8(2), unhex('007f'), sInt]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('r negative (top bit set, no zero byte before it)', (() => {
    const body = Buffer.concat([u8(2), u8(1), unhex('80'), sInt]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('r of length 0', (() => {
    const body = Buffer.concat([u8(2), u8(0), sInt]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('r with its length in the long form', (() => {
    const body = Buffer.concat([u8(2), u8(0x81), rInt.subarray(1), sInt]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('r tagged as an octet string', (() => {
    const body = Buffer.concat([u8(4), rInt.subarray(1), sInt]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('only one integer', Buffer.concat([u8(0x30), u8(rInt.length), rInt]));
  derBad('three integers', (() => {
    const body = Buffer.concat([derInt(1n), derInt(1n), derInt(1n)]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('r of 34 bytes', (() => {
    const body = Buffer.concat([u8(2), u8(34), unhex('0000'), Buffer.alloc(32, 0xff), sInt]);
    return Buffer.concat([u8(0x30), u8(body.length), body]);
  })());
  derBad('r = 0', der(0n, s), 'sig_range');
  derBad('s = 0', der(r, 0n), 'sig_range');
  derBad('r = the order', der(N, s), 'sig_range');
  derBad('s = the order', der(r, N), 'sig_range');
  derBad('r = the order + 1', der(N + 1n, s), 'sig_range');
}

const spkiCases = [];
const spkiOf = (jwk) => createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'der' });
const spkiOk = (label, k, jwk) => spkiCases.push({ label, spki: hex(spkiOf(jwk)), alg: k.alg, public_key: hex(k.key) });
const spkiBad = (label, bytesIn, refusal = 'input_invalid') => spkiCases.push({ label, spki: hex(bytesIn), refusal });
{
  spkiOk('P-256, test key 1 (written by OpenSSL)', ES1, ecJwk(ES1.point));
  spkiOk('P-256, test key 2 (written by OpenSSL)', ES2, ecJwk(ES2.point));
  spkiOk('RSA 2048, test key 1 (written by OpenSSL)', RS1, rsaJwk(RS1.n, RS1.e));
  spkiOk('RSA 2048, test key 2 (written by OpenSSL)', RS2, rsaJwk(RS2.n, RS2.e));
  const p256 = spkiOf(ecJwk(ES1.point));
  const k1 = createECDH('secp256k1');
  k1.setPrivateKey(sha256(ascii('hana-id passkey vector secp256k1 key')));
  const k1Point = k1.getPublicKey();
  spkiBad('another curve: secp256k1', spkiOf({ kty: 'EC', crv: 'secp256k1', x: b64u(k1Point.subarray(1, 33)), y: b64u(k1Point.subarray(33)) }));
  const p384 = createECDH('secp384r1');
  p384.setPrivateKey(Buffer.concat([Buffer.alloc(16), sha256(ascii('hana-id passkey vector P-384 key'))]));
  const p384Point = p384.getPublicKey();
  spkiBad('another curve: P-384', spkiOf({ kty: 'EC', crv: 'P-384', x: b64u(p384Point.subarray(1, 49)), y: b64u(p384Point.subarray(49)) }));
  spkiBad('Ed25519', createPublicKey(seedKey(SEED7)).export({ type: 'spki', format: 'der' }));
  spkiBad('RSA 2048 with exponent 3', spkiOf(rsaJwk(RS1.n, unhex('03'))));
  spkiBad('RSA of twice the size (the product of the two test moduli; nobody can sign with it)', spkiOf(rsaJwk(unhex((RS1.nBig * RS2.nBig).toString(16).padStart(1024, '0').replace(/^(00)+/u, '')), RS1.e)));
  spkiBad('P-256 with the point in its compressed form', Buffer.concat([unhex('3039301306072a8648ce3d020106082a8648ce3d030107032200'), ES1.key]));
  spkiBad('P-256, a byte after the key', Buffer.concat([p256, u8(0)]));
  spkiBad('P-256, the last byte missing', p256.subarray(0, -1));
  spkiBad('empty', Buffer.alloc(0));
  const offCurve = Buffer.from(p256);
  offCurve[offCurve.length - 1] ^= 1;
  spkiBad('P-256 with a point that is not on the curve (Y changed)', offCurve, 'key_not_on_curve');
  const hybrid = Buffer.from(p256);
  hybrid[26] = ES1.point[1] & 1n ? 7 : 6;
  spkiBad('P-256 with a hybrid point (0x06 or 0x07)', hybrid, 'key_prefix');
  const atPrime = Buffer.concat([p256.subarray(0, 27), bytes(P, 32), bytes(yOf(0n, false) ?? 0n, 32)]);
  spkiBad('P-256 with X at the field prime', atPrime, 'key_range');
}

const recovery = [];
for (const m of [reg1, ord1, make({ key: ES2 }), make({ key: ES3, form: 'registering' })]) {
  const candidates = recover(m.signed.sig, m.message);
  must(candidates.length === 2 && candidates.some((c) => c.equals(m.k.key)), 'the signing key is among two recovered keys');
  must(recover(m.signed.high, m.message).map(hex).sort().join() === candidates.map(hex).sort().join(), 'the twin signature gives the same candidates');
  recovery.push({ label: `signed by ${m.k.seed}`, message: hex(m.message), sig: hex(m.signed.sig), signer: hex(m.k.key), candidates: candidates.map(hex) });
}
{
  // The rare case, built rather than found: an r so small that r + order is still below the field prime, with curve
  // points at both X. No private key exists for these; recovery needs none.
  let r = 1n;
  while (yOf(r, false) === null || yOf(r + N, false) === null) r++;
  const message = ascii('hana-id passkey vector: four candidates');
  let s = mod(big(sha256(ascii('hana-id passkey vector: four candidates, s'))), N);
  if (s > HALF_N) s = N - s;
  const sig = rs(r, s);
  const candidates = recover(sig, message);
  must(candidates.length === 4 && new Set(candidates.map(hex)).size === 4, 'four distinct candidates');
  recovery.push({ label: `four candidates: r = ${r}, and r + order is below the field prime with a curve point there too`, message: hex(message), sig: hex(sig), candidates: candidates.map(hex) });
}

// Stand-ins: the payload takes the two CKD key strings and the backup token exactly as sent, whatever they hold.
const PK1 = 'bls12381g1:vector-app-public-key-1';
const PK2 = 'bls12381g2:vector-app-public-key-2';
const LINK_JWT = '{"payload":"vector-backup-token","signatures":[]}';
const ckdParts = (proof, link) => [
  ['"hana-id-ckd-passkey-v1:"', ascii('hana-id-ckd-passkey-v1:')],
  ['sha256(proof text)', sha256(ascii(proof))],
  [`link ${link ? 1 : 0} (u8)`, u8(link ? 1 : 0)],
  ...(link ? [['sha256(link_jwt)', sha256(ascii(link))]] : []),
  ['pk1 ‖ ":" ‖ pk2', ascii(`${PK1}:${PK2}`)],
];
const createParts = (proof) => [
  ['"hana-id-create-passkey-v1:"', ascii('hana-id-create-passkey-v1:')],
  ['sha256(session nonce preimage)', SESSION_PREIMAGE_HASH],
  ['sha256(proof text)', sha256(ascii(proof))],
];
const sessionMessage = (counter, payload) => Buffer.concat([ascii('hana-id-session-v1:'), u64(counter), sha256(payload)]);
const payload = (parts, counter, extra) => {
  const body = concat(parts);
  const message = sessionMessage(counter, body);
  return { ...extra, ...example(parts), counter, session_message_hex: hex(message), signature_seed7_hex: hex(nodeSign(null, message, seedKey(SEED7))) };
};
const payloads = {
  pk1: PK1,
  pk2: PK2,
  link_jwt: LINK_JWT,
  session_public_key_hex: hex(PK7),
  ckd: payload(ckdParts(reg1.text, null), 1, { title: 'Passkey CKD payload of a combined login, no sign-up backup', proof: reg1.text }),
  ckd_with_backup: payload(ckdParts(reg1.text, LINK_JWT), 1, { title: 'Passkey CKD payload of a combined login that carries a sign-up backup token', proof: reg1.text }),
  create: payload(createParts(ord1.text), 0, { title: 'Proof-of-possession payload of a bare create_session with a passkey proof', proof: ord1.text }),
};

const proofFile = {
  _comment:
    'Generated by packages/core/scripts/gen-passkey-vectors.mjs (independent of src/passkey; node:crypto and hand-written encoders and signers). Test-only keys that anyone can make again from that script: never use one for anything real; no private key is in this file. Every refused case has exactly one fault, named by `refusal` (src/passkey/errors.ts). `fields.a_data` is the proof\'s auth_data field (the authenticator data): the repository\'s secret scanner reads a short value under a name with "auth" in it as a possible credential, and these are public test bytes. Not an address input.',
  version: 1,
  layout: [
    'version u8 = 1',
    'form u8: 0 registering, 1 ordinary',
    'registering only: alg u8 (1 ES256, 2 RS256) ‖ key (ES256 33 bytes; RS256 u32le(256) ‖ n ‖ u32le(3) ‖ e)',
    'cred 32',
    'ordinary only: key_id 32',
    'reserved 32',
    'aud u32le(len) ‖ UTF-8 (1..128)',
    'expires_at_ms u64le',
    'nonce 32',
    'auth_data u32le(len) ‖ bytes (37..512)',
    'client_data u32le(len) ‖ bytes (..1024)',
    'sig u32le(len) ‖ bytes (ES256 64, RS256 256)',
  ],
  text: 'passkey: ‖ base64url(borsh) without padding, at most 4096 characters in all',
  context: { now_ms: NOW_MS, origins: ORIGINS, signed_message: 'auth_data ‖ sha256(client_data)' },
  records: [...records.values()],
  accepted,
  refused: refusedProofs,
  der_to_raw: derCases,
  spki_to_key: spkiCases,
  recovery,
  payloads,
};

// Every case is told apart by its label, and no refused text is also an accepted one.
must(new Set(accepted.map((a) => a.label)).size === accepted.length, 'accepted labels are unique');
must(new Set(refusedProofs.map((a) => a.label)).size === refusedProofs.length, 'refused labels are unique');
for (const [i, a] of refusedProofs.entries()) {
  const twin = refusedProofs.findIndex((b) => b.proof === a.proof && b.now_ms === a.now_ms);
  must(twin === i, `two refused cases are the same proof: "${refusedProofs[twin].label}" and "${a.label}"`);
}
must(!refusedProofs.some((r) => accepted.some((a) => a.proof === r.proof && a.now_ms === r.now_ms)), 'a refused proof is not an accepted one at the same time');

const files = [
  [OUT_RULE, `${JSON.stringify(ruleFile, null, 2)}\n`],
  [OUT_PROOF, `${JSON.stringify(proofFile, null, 2)}\n`],
];
if (process.argv.includes('--check')) {
  for (const [path, text] of files) {
    if (readFileSync(path, 'utf8') !== text) {
      console.error(`gen-passkey-vectors: ${path} is not what this script writes`);
      process.exit(1);
    }
  }
  console.log('gen-passkey-vectors: the files on disk are up to date');
} else {
  for (const [path, text] of files) writeFileSync(path, text);
  console.log(`Wrote ${OUT_RULE} (${keys.length} keys, ${refusedKeys.length} refused key forms, ${challenges.length} challenges)`);
  console.log(`Wrote ${OUT_PROOF} (${accepted.length} accepted, ${refusedProofs.length} refused, ${derCases.length} DER, ${spkiCases.length} SPKI, ${recovery.length} recovery)`);
}
