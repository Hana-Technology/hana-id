// A guard on `@noble/curves`' `p256.verify` (D972; a leftover of the core piece's review). verifyEs256 leans on three
// of its options: the caller's bytes are a hash already (`prehash: false`), an upper-half `s` is refused
// (`lowS: true`), and the signature is `r ‖ s`, never DER (`format: 'compact'`). They are passed explicitly, so a
// change of noble's DEFAULTS cannot change the verifier; this file fails when either an upgrade changes what the three
// options MEAN, or its defaults move (a prompt to read the release notes), or someone edits the options in the source.
// One fixed key, so every run asks the same questions.
import { p256 } from '@noble/curves/nist';
import { describe, expect, it } from 'vitest';
import { fromHex, sha256 } from '../src/bytes.ts';
import { P256_N } from '../src/passkey/key.ts';
import { verifyEs256 } from '../src/passkey/signature.ts';
import { readJson, readText } from './helpers.ts';

// A throwaway test key (the bytes 01…20): it signs nothing outside this file.
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const KEY33 = p256.getPublicKey(SECRET, true);
const KEY65 = p256.getPublicKey(SECRET, false);
const MESSAGE = new Uint8Array(69).fill(0x5a);
const DIGEST = sha256(MESSAGE);
const LOW = p256.sign(DIGEST, SECRET, { prehash: false, lowS: true });
const HIGH = new p256.Signature(LOW.r, P256_N - LOW.s);
const COMPACT = LOW.toCompactRawBytes();
const DER = LOW.toDERRawBytes();
const HIGH_COMPACT = HIGH.toCompactRawBytes();
const OURS = { prehash: false, lowS: true, format: 'compact' } as const;
/** noble's answer; a throw is its own outcome. */
const ask = (run: () => boolean): boolean | 'throws' => {
  try {
    return run();
  } catch {
    return 'throws';
  }
};

describe('noble p256.verify: the options verifyEs256 passes', () => {
  it('the source passes exactly { prehash: false, lowS: true, format: \'compact\' }, once, and nothing else calls p256.verify', () => {
    const source = readText('../src/passkey/signature.ts');
    const calls = source.match(/p256\.verify\([^\n]*/gu) ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("p256.verify(toBytes(sig), sha256(message), es256Uncompressed(key), { prehash: false, lowS: true, format: 'compact' })");
  });

  it('the version installed is the one package.json pins exactly (no range): an upgrade is a deliberate edit that runs this file', () => {
    const pkg = readJson<{ dependencies: Record<string, string> }>('../package.json');
    expect(pkg.dependencies['@noble/curves']).toMatch(/^\d+\.\d+\.\d+$/u);
    const installed = readJson<{ version: string }>('../node_modules/@noble/curves/package.json');
    expect(installed.version).toBe(pkg.dependencies['@noble/curves']);
  });

  it('with those options: a hash is not hashed again, an upper-half s is refused, DER is not read', () => {
    expect(SECRET.length + KEY33.length).toBe(65);
    expect(LOW.s <= P256_N >> 1n).toBe(true);
    expect(p256.verify(COMPACT, DIGEST, KEY65, OURS)).toBe(true);
    // prehash: false. Given the message where the hash belongs, it does not hash it for us.
    expect(ask(() => p256.verify(COMPACT, MESSAGE, KEY65, OURS))).toBe(false);
    expect(p256.verify(COMPACT, MESSAGE, KEY65, { ...OURS, prehash: true })).toBe(true);
    expect(ask(() => p256.verify(COMPACT, DIGEST, KEY65, { ...OURS, prehash: true }))).toBe(false);
    // lowS: true. The twin (order − s) is valid ECDSA and refused; with the rule off it verifies.
    expect(ask(() => p256.verify(HIGH_COMPACT, DIGEST, KEY65, OURS))).toBe(false);
    expect(p256.verify(HIGH_COMPACT, DIGEST, KEY65, { ...OURS, lowS: false })).toBe(true);
    // format: 'compact'. The same signature in DER is not accepted (noble throws; verifyEs256 answers false).
    expect(ask(() => p256.verify(DER, DIGEST, KEY65, OURS))).not.toBe(true);
    expect(p256.verify(DER, DIGEST, KEY65, { ...OURS, format: 'der' })).toBe(true);
    expect(ask(() => p256.verify(COMPACT, DIGEST, KEY65, { ...OURS, format: 'der' }))).not.toBe(true);
  });

  it('verifyEs256 gives the same answers', () => {
    expect(verifyEs256(KEY33, MESSAGE, COMPACT)).toBe(true);
    expect(verifyEs256(KEY33, DIGEST, COMPACT)).toBe(false);
    expect(verifyEs256(KEY33, MESSAGE, HIGH_COMPACT)).toBe(false);
    expect(verifyEs256(KEY33, MESSAGE, DER)).toBe(false);
    expect(verifyEs256(KEY65, MESSAGE, COMPACT)).toBe(false);
  });

  it('noble’s defaults today (1.9.7), written down: no hashing, no low-s rule for P-256, either format. A change here fails this test and asks for the release notes to be read; the verifier itself does not depend on them', () => {
    expect(p256.verify(COMPACT, DIGEST, KEY65)).toBe(true);
    expect(ask(() => p256.verify(COMPACT, MESSAGE, KEY65))).toBe(false);
    expect(p256.verify(HIGH_COMPACT, DIGEST, KEY65)).toBe(true);
    expect(p256.verify(DER, DIGEST, KEY65)).toBe(true);
    // Each option alone does what it does with the others set.
    expect(ask(() => p256.verify(HIGH_COMPACT, DIGEST, KEY65, { lowS: true }))).toBe(false);
    expect(ask(() => p256.verify(DER, DIGEST, KEY65, { format: 'compact' }))).not.toBe(true);
  });

  it('the key is used in the form the identity rule decompresses to; a fixed answer for the fixed key', () => {
    expect(fromHex('04').length + 64).toBe(KEY65.length);
    expect(p256.ProjectivePoint.fromHex(KEY33).toRawBytes(false)).toEqual(KEY65);
  });
});
