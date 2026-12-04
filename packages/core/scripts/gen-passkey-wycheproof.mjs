#!/usr/bin/env node
// Converts three Project Wycheproof test-vector files into the trimmed files under test/vectors/wycheproof/, which the
// passkey signature checks are tested against (docs/passkey-spec.md "Tests"): src/passkey/signature.ts here, and the
// contract's P-256 and RSA checks, which read the same files unchanged.
//
//   Source    https://github.com/C2SP/wycheproof, directory testvectors_v1/
//   Commit    c0cfeee0654850a5f407628a00381e6e685227cd
//   Licence   Apache License 2.0 (test/vectors/wycheproof/LICENSE is the upstream LICENSE file, unchanged)
//
// The upstream files are NOT stored in this repository. To regenerate, download the three files named in UPSTREAM
// below at that commit into a directory and run:
//
//   node packages/core/scripts/gen-passkey-wycheproof.mjs <directory>            write the files
//   node packages/core/scripts/gen-passkey-wycheproof.mjs <directory> --check    exit 1 unless they are up to date
//
// Each upstream file must hash to the SHA-256 pinned below, so the output is a function of this script alone.
//
// WHAT CHANGES (the Apache licence asks that changes be stated; every output file says the same in `changes`):
//   - Each key is kept once, as the passkey identity rule writes it (a compressed P-256 point; an RSA modulus and
//     exponent); the DER, PEM and JWK copies of the key are dropped. No private key is in the upstream files or here.
//   - Each case keeps upstream's number, comment, flags, message, signature and result, and gains `expect`: what a
//     passkey verifier must answer. It is NARROWER than upstream's result in three places, each marked on the case:
//       ES256   a valid signature whose s is above half the order is refused (`narrowed: "high_s"`): the proof form
//               allows one of the two twins only.
//       RS256   upstream's one "acceptable" signature (a DigestInfo without its NULL) is refused
//               (`narrowed: "missing_null"`): the contract rebuilds the one expected padding and compares.
//       RS256   the keys with exponent 3 can't be written in the identity rule's form (`key_refusal`), so every
//               signature under them is refused (`narrowed: "exponent"`).
//   - The DER file gains, for every signature, what strict DER decoding gives (`raw`, with s in the lower half) or
//     why it is refused (`refusal`).
//
// INDEPENDENCE: nothing here imports src/. `expect` comes from upstream's result and from arithmetic written in this
// file (a BigInt comparison with half the order; an RSA check by modular exponentiation and a byte comparison with the
// one expected padding; a strict DER reader), and every one of those is checked against OpenSSL (node:crypto) below.
import { createHash, createPublicKey, verify as nodeVerify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://github.com/C2SP/wycheproof';
const COMMIT = 'c0cfeee0654850a5f407628a00381e6e685227cd';
const UPSTREAM = {
  p1363: { file: 'ecdsa_secp256r1_sha256_p1363_test.json', sha256: 'c60de693930e386c3a5472d08081623ef8504decc54b38ac01ec6b2a2575c986' },
  der: { file: 'ecdsa_secp256r1_sha256_test.json', sha256: '182db4f3e230f6f9fa9f800d2a614dede30284b8e8438bbfe1171905402e9332' },
  rsa: { file: 'rsa_signature_2048_sha256_test.json', sha256: '94a917b01ff50fb874cfc05bf29b4af44868d944a6558201cf18380da93fb393' },
};
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'vectors', 'wycheproof');

const must = (ok, what) => {
  if (!ok) throw new Error(`gen-passkey-wycheproof: ${what}`);
};
const sha256 = (b) => createHash('sha256').update(b).digest();
const unhex = (h) => Buffer.from(h, 'hex');
const big = (b) => (b.length === 0 ? 0n : BigInt(`0x${Buffer.from(b).toString('hex')}`));
const fixed = (v, length) => unhex(v.toString(16).padStart(length * 2, '0'));
const b64u = (b) => Buffer.from(b).toString('base64url');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const check = process.argv.includes('--check');
must(args.length === 1, 'usage: gen-passkey-wycheproof.mjs <directory with the three upstream files> [--check]');

function upstream({ file, sha256: pinned }) {
  const bytes = readFileSync(join(args[0], file));
  must(sha256(bytes).toString('hex') === pinned, `${file} is not the file at commit ${COMMIT} (its SHA-256 differs)`);
  return JSON.parse(bytes.toString('utf8'));
}

// ---------------------------------------------------------------------------------------------------------------
// P-256

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_N = N / 2n;

/** 04 ‖ X ‖ Y → 02 or 03 (the parity of Y) ‖ X. */
function compressed(uncompressedHex) {
  const point = unhex(uncompressedHex);
  must(point.length === 65 && point[0] === 0x04, 'an upstream P-256 key is not an uncompressed point');
  return Buffer.concat([Buffer.of(point[64] & 1 ? 0x03 : 0x02), point.subarray(1, 33)]).toString('hex');
}
const ecKey = (uncompressedHex) => {
  const point = unhex(uncompressedHex);
  return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33)) }, format: 'jwk' });
};
const opensslEs256 = (key, msg, raw) => nodeVerify('sha256', msg, { key, dsaEncoding: 'ieee-p1363' }, raw);

function convertP1363(src) {
  let accept = 0;
  let high = 0;
  const groups = src.testGroups.map((g) => {
    must(g.sha === 'SHA-256' && g.publicKey.curve === 'secp256r1', 'an upstream group is not P-256 with SHA-256');
    const key = ecKey(g.publicKey.uncompressed);
    const tests = g.tests.map((t) => {
      must(t.result === 'valid' || t.result === 'invalid', `case ${t.tcId}: an unexpected result`);
      const sig = unhex(t.sig);
      const out = { tc_id: t.tcId, comment: t.comment, flags: t.flags, msg: t.msg, sig: t.sig, result: t.result };
      const formOk = sig.length === 64 && big(sig.subarray(0, 32)) >= 1n && big(sig.subarray(0, 32)) < N && big(sig.subarray(32)) >= 1n && big(sig.subarray(32)) < N;
      // OpenSSL agrees with upstream on every signature it can be asked about.
      if (formOk) must(opensslEs256(key, unhex(t.msg), sig) === (t.result === 'valid'), `case ${t.tcId}: OpenSSL disagrees with upstream`);
      else must(t.result === 'invalid', `case ${t.tcId}: valid upstream, but not 64 bytes with r and s in range`);
      if (t.result === 'valid' && big(sig.subarray(32)) > HALF_N) {
        high++;
        return { ...out, expect: 'refuse', narrowed: 'high_s' };
      }
      if (t.result === 'valid') accept++;
      return { ...out, expect: t.result === 'valid' ? 'accept' : 'refuse' };
    });
    return { public_key: compressed(g.publicKey.uncompressed), tests };
  });
  return {
    header: {
      what: 'ES256 (ECDSA, P-256, SHA-256) signatures as r ‖ s (IEEE P1363), the form a passkey proof carries',
      upstream_file: `testvectors_v1/${UPSTREAM.p1363.file}`,
      upstream_sha256: UPSTREAM.p1363.sha256,
      fields: 'groups[].public_key: the compressed point (33 bytes, hex). tests[]: tc_id, comment, flags, msg (hex; hashed with SHA-256 by the verifier), sig (hex), result (upstream), expect (accept or refuse), narrowed (why expect is stricter than result).',
      counts: { tests: src.numberOfTests, accept, refuse: src.numberOfTests - accept, narrowed_high_s: high },
    },
    groups,
  };
}

/**
 * A strict DER reader for `SEQUENCE { INTEGER r, INTEGER s }`: one short definite length, each INTEGER 1 to 33 bytes,
 * not negative, in its shortest form, nothing left over. Returns [r, s] or null.
 */
function strictDer(der) {
  let at = 0;
  const byte = () => (at < der.length ? der[at++] : -1);
  if (byte() !== 0x30) return null;
  const total = byte();
  if (total < 0 || total >= 0x80 || total !== der.length - 2) return null;
  const out = [];
  for (let i = 0; i < 2; i++) {
    if (byte() !== 0x02) return null;
    const length = byte();
    if (length < 1 || length > 33 || at + length > der.length) return null;
    const body = der.subarray(at, at + length);
    at += length;
    if (body[0] & 0x80) return null;
    if (body[0] === 0 && length > 1 && !(body[1] & 0x80)) return null;
    out.push(big(body));
  }
  return at === der.length ? out : null;
}

function convertDer(src) {
  const counts = { tests: src.numberOfTests, raw_verifies: 0, raw_does_not_verify: 0, sig_der: 0, sig_range: 0, lower_half_twin_taken: 0 };
  const groups = src.testGroups.map((g) => {
    must(g.sha === 'SHA-256' && g.publicKey.curve === 'secp256r1', 'an upstream group is not P-256 with SHA-256');
    const key = ecKey(g.publicKey.uncompressed);
    const tests = g.tests.map((t) => {
      must(t.result === 'valid' || t.result === 'invalid', `case ${t.tcId}: an unexpected result`);
      const der = unhex(t.sig);
      const out = { tc_id: t.tcId, comment: t.comment, flags: t.flags, msg: t.msg, sig: t.sig, result: t.result };
      const parsed = strictDer(der);
      // OpenSSL reading the DER itself agrees with upstream on every case.
      let direct = false;
      try {
        direct = nodeVerify('sha256', unhex(t.msg), { key, dsaEncoding: 'der' }, der);
      } catch {
        direct = false;
      }
      must(direct === (t.result === 'valid'), `case ${t.tcId}: OpenSSL (DER) disagrees with upstream`);
      if (!parsed) {
        must(t.result === 'invalid', `case ${t.tcId}: valid upstream, but not strict DER`);
        counts.sig_der++;
        return { ...out, expect: 'refuse', refusal: 'sig_der' };
      }
      const [r, s] = parsed;
      if (r < 1n || r >= N || s < 1n || s >= N) {
        must(t.result === 'invalid', `case ${t.tcId}: valid upstream, but r or s is out of range`);
        counts.sig_range++;
        return { ...out, expect: 'refuse', refusal: 'sig_range' };
      }
      const verifies = opensslEs256(key, unhex(t.msg), Buffer.concat([fixed(r, 32), fixed(s, 32)]));
      must(verifies === (t.result === 'valid'), `case ${t.tcId}: OpenSSL (r ‖ s) disagrees with upstream`);
      const low = s > HALF_N ? N - s : s;
      if (low !== s) counts.lower_half_twin_taken++;
      // The twin verifies exactly when the signature does.
      must(opensslEs256(key, unhex(t.msg), Buffer.concat([fixed(r, 32), fixed(low, 32)])) === verifies, `case ${t.tcId}: the twin disagrees`);
      if (verifies) counts.raw_verifies++;
      else counts.raw_does_not_verify++;
      return { ...out, expect: verifies ? 'accept' : 'refuse', raw: Buffer.concat([fixed(r, 32), fixed(low, 32)]).toString('hex') };
    });
    return { public_key: compressed(g.publicKey.uncompressed), tests };
  });
  return {
    header: {
      what: 'ES256 signatures in DER, as an authenticator returns them: what the conversion to the proof form (r ‖ s, s in the lower half) must give',
      upstream_file: `testvectors_v1/${UPSTREAM.der.file}`,
      upstream_sha256: UPSTREAM.der.sha256,
      fields:
        'groups[].public_key: the compressed point. tests[]: tc_id, comment, flags, msg, sig (the DER bytes, hex), result (upstream), then either refusal (sig_der: not strict DER of two INTEGERs of 1 to 33 bytes; sig_range: r or s is 0 or not below the order) or raw (r ‖ s with s in the lower half, 64 bytes) with expect: whether raw verifies under the key.',
      counts,
    },
    groups,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// RSA

const DIGEST_INFO = unhex('3031300d060960864801650304020105000420');
function modPow(base, exponent, modulus) {
  let result = 1n;
  let b = base % modulus;
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
  }
  return result;
}
/** The contract's check: sig is exactly 256 bytes, below n, and sig^e mod n is the one expected padded digest. */
function strictRs256(n, e, msg, sig) {
  if (sig.length !== 256 || big(sig) >= n) return false;
  const expected = Buffer.concat([Buffer.of(0x00, 0x01), Buffer.alloc(256 - 3 - DIGEST_INFO.length - 32, 0xff), Buffer.of(0x00), DIGEST_INFO, sha256(msg)]);
  return fixed(modPow(big(sig), e, n), 256).equals(expected);
}

function convertRsa(src) {
  const counts = { tests: src.numberOfTests, accept: 0, refuse: 0, narrowed_missing_null: 0, narrowed_exponent: 0 };
  const groups = src.testGroups.map((g) => {
    must(g.sha === 'SHA-256' && g.keySize === 2048, 'an upstream group is not RSA-2048 with SHA-256');
    const nBytes = unhex(g.publicKey.modulus.length % 2 ? `0${g.publicKey.modulus}` : g.publicKey.modulus);
    const n = big(nBytes);
    const e = big(unhex(g.publicKey.publicExponent));
    must(n >> 2047n === 1n, 'an upstream modulus is not 2048 bits');
    const nHex = fixed(n, 256).toString('hex');
    const eHex = e.toString(16).length % 2 ? `0${e.toString(16)}` : e.toString(16);
    const key = createPublicKey({ key: { kty: 'RSA', n: b64u(fixed(n, 256)), e: b64u(unhex(eHex)) }, format: 'jwk' });
    const exponentOk = e === 65537n;
    const tests = g.tests.map((t) => {
      must(['valid', 'invalid', 'acceptable'].includes(t.result), `case ${t.tcId}: an unexpected result`);
      const msg = unhex(t.msg);
      const sig = unhex(t.sig);
      const strict = strictRs256(n, e, msg, sig);
      // The strict check is upstream's "valid" exactly: its one "acceptable" case and every "invalid" one fail it.
      must(strict === (t.result === 'valid'), `case ${t.tcId}: the strict check disagrees with upstream`);
      // OpenSSL agrees with the strict check on every case (it refuses the "acceptable" one too).
      let openssl = false;
      try {
        openssl = nodeVerify('sha256', msg, key, sig);
      } catch {
        openssl = false;
      }
      must(openssl === strict, `case ${t.tcId}: OpenSSL disagrees with the strict check`);
      const out = { tc_id: t.tcId, comment: t.comment, flags: t.flags, msg: t.msg, sig: t.sig, result: t.result };
      const accept = strict && exponentOk;
      if (accept) counts.accept++;
      else counts.refuse++;
      if (t.result === 'acceptable') {
        counts.narrowed_missing_null++;
        return { ...out, expect: 'refuse', narrowed: 'missing_null' };
      }
      if (strict && !exponentOk) {
        counts.narrowed_exponent++;
        return { ...out, expect: 'refuse', narrowed: 'exponent' };
      }
      return { ...out, expect: accept ? 'accept' : 'refuse' };
    });
    return { n: nHex, e: eHex, ...(exponentOk ? {} : { key_refusal: 'rsa_exponent' }), tests };
  });
  return {
    header: {
      what: 'RS256 (RSASSA-PKCS1-v1_5, 2048 bits, SHA-256) signatures',
      upstream_file: `testvectors_v1/${UPSTREAM.rsa.file}`,
      upstream_sha256: UPSTREAM.rsa.sha256,
      fields:
        'groups[]: n (256 bytes, hex), e (hex), key_refusal (set when the identity rule has no form for the key: its exponent is not 65537). tests[]: tc_id, comment, flags, msg (hex; hashed with SHA-256 by the verifier), sig (hex), result (upstream), expect (accept or refuse), narrowed (why expect is stricter than result).',
      counts,
    },
    groups,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Writing: the header pretty-printed, then one case per line (so a changed case is a one-line diff).

const CHANGES =
  'MODIFIED from the upstream file: each key is kept once in the passkey identity rule\'s form (its DER, PEM and JWK copies are dropped); the notes and schema fields are dropped; each case gains `expect` (and `narrowed`, `refusal` or `raw` where they apply), computed by packages/core/scripts/gen-passkey-wycheproof.mjs. tc_id, comment, flags, msg, sig and result are upstream\'s, unchanged.';

function render(name, body) {
  const head = {
    _comment: `Generated by packages/core/scripts/gen-passkey-wycheproof.mjs from Project Wycheproof. Do not edit by hand. Test vectors only: no private key is in this file.`,
    source: SOURCE,
    commit: COMMIT,
    licence: 'Apache License 2.0 (the LICENSE file in this directory is the upstream LICENSE, unchanged)',
    changes: CHANGES,
    ...body.header,
  };
  const lines = [];
  const headText = JSON.stringify(head, null, 2);
  lines.push(`${headText.slice(0, -2)},`);
  lines.push('  "groups": [');
  body.groups.forEach((g, gi) => {
    const { tests, ...key } = g;
    lines.push('    {');
    for (const [k, v] of Object.entries(key)) lines.push(`      ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
    lines.push('      "tests": [');
    tests.forEach((t, ti) => lines.push(`        ${JSON.stringify(t)}${ti === tests.length - 1 ? '' : ','}`));
    lines.push('      ]');
    lines.push(`    }${gi === body.groups.length - 1 ? '' : ','}`);
  });
  lines.push('  ]');
  lines.push('}');
  const text = `${lines.join('\n')}\n`;
  // The hand-laid lines are the JSON they claim to be.
  must(JSON.stringify(JSON.parse(text)) === JSON.stringify({ ...head, groups: body.groups }), `${name}: the written text is not the data`);
  return text;
}

const files = {
  'ecdsa-p256-sha256-p1363.json': render('p1363', convertP1363(upstream(UPSTREAM.p1363))),
  'ecdsa-p256-sha256-der.json': render('der', convertDer(upstream(UPSTREAM.der))),
  'rsa-2048-sha256-pkcs1v15.json': render('rsa', convertRsa(upstream(UPSTREAM.rsa))),
};

if (check) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(OUT_DIR, name);
    must(existsSync(path) && readFileSync(path, 'utf8') === text, `${name} is not what this script writes: run it without --check and review the diff`);
  }
  console.log('gen-passkey-wycheproof: the files on disk are up to date');
} else {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(OUT_DIR, name), text);
    const { counts } = JSON.parse(text);
    console.log(`Wrote ${join(OUT_DIR, name)} ${JSON.stringify(counts)}`);
  }
}
