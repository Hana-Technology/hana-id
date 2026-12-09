// Passkey proofs against test/vectors/passkey-proof-v1.json (scripts/gen-passkey-vectors.mjs, an independent
// implementation: its own borsh and base64url encoders and its own ECDSA and RSA signers, every signature checked by
// OpenSSL). The contract's tests read the same file: what this verifier accepts and refuses, and why, is what the
// contract must (docs/passkey-spec.md "What the contract verifies", "Tests").
import { p256 } from '@noble/curves/nist';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { type Bytes, base64UrlEncode, bytesEqual, fromHex, sha256, toHex, utf8 } from '../src/bytes.ts';
import { sessionMessage } from '../src/layouts.ts';
import { verifyEd25519 } from '../src/session.ts';
import { type PasskeyOrigin, checkAuthData } from '../src/passkey/auth-data.ts';
import { buildOrdinaryProof, buildRegisteringProof } from '../src/passkey/build.ts';
import { PASSKEY_PROOF_PREFIX, ordinaryChallenge, passkeyChallengeText, passkeyCkdPayload, passkeyCreateProofPayload, passkeyCred, registeringChallenge } from '../src/passkey/challenge.ts';
import { PasskeyError, type PasskeyRefusal, passkeyRefusalMessage } from '../src/passkey/errors.ts';
import { PASSKEY_ALG_ES256, PASSKEY_ALG_RS256, P256_N, type PasskeyAlg, type PasskeyKey, bigIntToBytes, bytesToBigInt, passkeyKeyFromSpki, passkeyKeyId, passkeySub } from '../src/passkey/key.ts';
import {
  PASSKEY_PROOF_MAX_BYTES,
  type PasskeyProof,
  decodePasskeyProof,
  decodePasskeyProofBytes,
  encodePasskeyProof,
  isPasskeyProofText,
  passkeyProofBytes,
  passkeyProofText,
} from '../src/passkey/proof.ts';
import { P256_HALF_N, es256DerToRaw, es256LowS, es256SigProblem, passkeySignedMessage, recoverEs256Keys, verifyEs256, verifyRs256 } from '../src/passkey/signature.ts';
import { type PasskeyVerifyContext, verifyPasskeyProof, verifyPasskeyProofFor } from '../src/passkey/verify.ts';
import { readJson } from './helpers.ts';

interface Fields {
  public_key?: string;
  cred: string;
  key_id?: string;
  reserved: string;
  aud: string;
  expires_at_ms: number;
  nonce: string;
  a_data: string;
  client_data: string;
  sig: string;
}
interface Accepted {
  label: string;
  form: 'registering' | 'ordinary';
  alg: PasskeyAlg;
  now_ms?: number;
  credential_id: string;
  fields: Fields;
  client_data_text: string;
  challenge_b64url: string;
  borsh_hex: string;
  proof: string;
  expect: { provider: string; aud: string; sub: string; nonce: string; alg: number; public_key: string; key_id: string; cred: string; rp_id: string; origin: string; backup_eligible: boolean; backed_up: boolean };
  not_sub?: string;
}
interface Refused {
  label: string;
  refusal: PasskeyRefusal;
  now_ms?: number;
  client_data?: string;
  proof: string;
}
interface Payload {
  title: string;
  proof: string;
  parts: [string, string][];
  preimage_hex: string;
  counter: number;
  session_message_hex: string;
  signature_seed7_hex: string;
}
interface ProofFile {
  version: number;
  layout: string[];
  context: { now_ms: number; origins: { rp_id: string; origin: string }[] };
  records: { cred: string; key_id: string; alg: PasskeyAlg; public_key: string }[];
  accepted: Accepted[];
  refused: Refused[];
  der_to_raw: { label: string; der: string; raw?: string; refusal?: PasskeyRefusal }[];
  spki_to_key: { label: string; spki: string; alg?: number; public_key?: string; refusal?: PasskeyRefusal }[];
  recovery: { label: string; message: string; sig: string; signer?: string; candidates: string[] }[];
  payloads: { pk1: string; pk2: string; link_jwt: string; session_public_key_hex: string; ckd: Payload; ckd_with_backup: Payload; create: Payload };
}
interface RuleFile {
  session: { signer: string; scope_id: string; session_public_key_hex: string; expires_at_ms: number; key_index: number; max_uses: number; salt_hex: string; nonce_hex: string };
}

const V = readJson<ProofFile>('vectors/passkey-proof-v1.json');
const RULE = readJson<RuleFile>('vectors/passkey-v1.json');
const NOW_MS = V.context.now_ms;
const ORIGINS: PasskeyOrigin[] = V.context.origins.map((o) => ({ rpId: o.rp_id, origin: o.origin }));
const RECORDS = new Map(V.records.map((r) => [`${r.cred}/${r.key_id}`, { alg: r.alg, key: fromHex(r.public_key) }]));
const record = (cred: Bytes, keyId: Bytes): PasskeyKey | null => RECORDS.get(`${toHex(cred)}/${toHex(keyId)}`) ?? null;
const ctx = (nowMs = NOW_MS): PasskeyVerifyContext => ({ nowMs, origins: ORIGINS, record });
const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    if (e instanceof PasskeyError) return e.code;
    throw e;
  }
  return 'ok';
};
const proofOf = (a: Accepted): PasskeyProof => {
  const f = a.fields;
  const common = { cred: fromHex(f.cred), reserved: fromHex(f.reserved), aud: f.aud, expiresAtMs: f.expires_at_ms, nonce: fromHex(f.nonce), authData: fromHex(f.a_data), clientData: fromHex(f.client_data), sig: fromHex(f.sig) };
  return a.form === 'registering' ? { form: 'registering', alg: a.alg, key: fromHex(f.public_key!), ...common } : { form: 'ordinary', keyId: fromHex(f.key_id!), ...common };
};
const FIRST_ES_REGISTERING = V.accepted.find((a) => a.form === 'registering' && a.alg === PASSKEY_ALG_ES256)!;
const FIRST_ES_ORDINARY = V.accepted.find((a) => a.form === 'ordinary' && a.alg === PASSKEY_ALG_ES256)!;
const FIRST_RS_REGISTERING = V.accepted.find((a) => a.form === 'registering' && a.alg === PASSKEY_ALG_RS256)!;
const FIRST_RS_ORDINARY = V.accepted.find((a) => a.form === 'ordinary' && a.alg === PASSKEY_ALG_RS256)!;

describe('the vector files', () => {
  it('are exactly what their generator writes (run it again after any change to it)', () => {
    const script = fileURLToPath(new URL('../scripts/gen-passkey-vectors.mjs', import.meta.url));
    expect(execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })).toContain('up to date');
  }, 30_000);

});

describe('passkey proof byte form', () => {
  it.each(V.accepted.map((a) => [a.label, a] as const))('encodes and decodes: %s', (_label, a) => {
    const proof = proofOf(a);
    expect(toHex(encodePasskeyProof(proof))).toBe(a.borsh_hex);
    expect(passkeyProofText(proof)).toBe(a.proof);
    expect(a.proof).toBe(`${PASSKEY_PROOF_PREFIX}${Buffer.from(a.borsh_hex, 'hex').toString('base64url')}`);
    expect(isPasskeyProofText(a.proof)).toBe(true);
    const decoded = decodePasskeyProof(a.proof);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.proof).toEqual(proof);
    // One byte form: what was decoded encodes back to the same bytes and the same text.
    expect(toHex(encodePasskeyProof(decoded.proof))).toBe(a.borsh_hex);
    expect(decodePasskeyProofBytes(fromHex(a.borsh_hex))).toEqual(decoded);
    expect(a.proof.length).toBeLessThanOrEqual(PASSKEY_PROOF_MAX_BYTES);
  });

  it('lays the fields out as the vectors say: every field is where the layout puts it', () => {
    for (const a of [FIRST_ES_REGISTERING, FIRST_ES_ORDINARY, FIRST_RS_REGISTERING, FIRST_RS_ORDINARY]) {
      const f = a.fields;
      const u32 = (n: number) => toHex(Uint8Array.of(n & 0xff, (n >> 8) & 0xff, 0, 0));
      const expires = new Uint8Array(8);
      new DataView(expires.buffer).setBigUint64(0, BigInt(f.expires_at_ms), true);
      const expected = [
        '01',
        a.form === 'registering' ? `00${a.alg === PASSKEY_ALG_ES256 ? '01' : '02'}${f.public_key}` : '01',
        f.cred,
        a.form === 'ordinary' ? f.key_id : '',
        f.reserved,
        u32(utf8(f.aud).length),
        toHex(utf8(f.aud)),
        toHex(expires),
        f.nonce,
        u32(f.a_data.length / 2),
        f.a_data,
        u32(f.client_data.length / 2),
        f.client_data,
        u32(f.sig.length / 2),
        f.sig,
      ].join('');
      expect(a.borsh_hex).toBe(expected);
    }
  });

  it('the largest proof the limits allow is 2,310 bytes and 3,088 characters', () => {
    const largest = V.accepted.reduce((x, y) => (y.borsh_hex.length > x.borsh_hex.length ? y : x));
    expect(largest.borsh_hex.length / 2).toBe(2310);
    expect(largest.proof.length).toBe(3088);
    expect(largest.form).toBe('registering');
    expect(largest.alg).toBe(PASSKEY_ALG_RS256);
  });

  it('the encoder refuses what the decoder would refuse, and a reserved field that is not zero', () => {
    const p = proofOf(FIRST_ES_REGISTERING) as Extract<PasskeyProof, { form: 'registering' }>;
    const o = proofOf(FIRST_ES_ORDINARY) as Extract<PasskeyProof, { form: 'ordinary' }>;
    const high = Uint8Array.from(p.sig);
    high.set(bigIntToBytes(P256_N - bytesToBigInt(p.sig.subarray(32)), 32), 32);
    const cases: [PasskeyProof, string][] = [
      [{ ...p, reserved: new Uint8Array(32).fill(1) }, 'reserved_not_zero'],
      [{ ...p, reserved: new Uint8Array(31) }, 'input_invalid'],
      [{ ...p, cred: new Uint8Array(31) }, 'input_invalid'],
      [{ ...p, nonce: new Uint8Array(33) }, 'input_invalid'],
      [{ ...p, aud: '' }, 'aud_invalid'],
      [{ ...p, aud: 'a'.repeat(129) }, 'aud_invalid'],
      [{ ...p, expiresAtMs: -1 }, 'input_invalid'],
      [{ ...p, expiresAtMs: 2 ** 53 }, 'input_invalid'],
      [{ ...p, authData: p.authData.subarray(0, 36) }, 'auth_data_size'],
      [{ ...p, authData: new Uint8Array(513) }, 'auth_data_size'],
      [{ ...p, clientData: new Uint8Array(1025) }, 'client_data_size'],
      [{ ...p, key: p.key.subarray(1) }, 'key_length'],
      [{ ...p, key: Uint8Array.of(4, ...p.key.subarray(1)) }, 'key_prefix'],
      [{ ...p, alg: 3 as PasskeyAlg }, 'proof_alg'],
      [{ ...p, sig: p.sig.subarray(1) }, 'sig_size'],
      [{ ...p, sig: high }, 'sig_high_s'],
      [{ ...p, sig: new Uint8Array(64) }, 'sig_range'],
      [{ ...p, alg: PASSKEY_ALG_RS256 }, 'rsa_modulus_size'],
      [{ ...o, keyId: new Uint8Array(31) }, 'input_invalid'],
      [{ ...o, sig: new Uint8Array(65) }, 'sig_size'],
      [{ ...o, form: 'other' } as unknown as PasskeyProof, 'proof_form'],
    ];
    for (const [proof, code] of cases) expect(codeOf(() => encodePasskeyProof(proof)), code).toBe(code);
    expect(codeOf(() => encodePasskeyProof(p))).toBe('ok');
  });

  // docs/passkey-spec.md "The proof's byte form": "the whole argument, prefix included, is at most 4,096 bytes". The
  // contract counts a Rust string's bytes (`proof_bytes` in webauthn.rs; its test
  // `the_text_is_at_most_4096_bytes_and_starts_with_the_prefix` has the same texts), and this side counts the same.
  it('counts the text limit in UTF-8 bytes, as the contract does, and before everything else', () => {
    expect(PASSKEY_PROOF_MAX_BYTES).toBe(4096);
    const body = (length: number): string => 'A'.repeat(length - PASSKEY_PROOF_PREFIX.length);
    // At the limit the text is read (and refused for what it holds); one byte more and it is not read at all.
    const atLimit = passkeyProofBytes(`passkey:${body(4096)}`);
    expect(atLimit.ok && atLimit.bytes.length).toBe(3066);
    expect(decodePasskeyProof(`passkey:${body(4096)}`)).toEqual({ ok: false, code: 'proof_version' });
    expect(passkeyProofBytes(`passkey:${body(4097)}`)).toEqual({ ok: false, code: 'text_too_long' });
    // Bytes, not UTF-16 units: `é` is 1 unit and 2 bytes, `漢` 1 and 3, `😀` 2 and 4. Each text below is over 4,096
    // bytes and at or under 4,096 units; each of them one byte (or one character) shorter is within the limit and is
    // refused for what comes next, its prefix or its alphabet.
    const over: [string, string, number, number][] = [
      ['é, no prefix', 'é'.repeat(2049), 2049, 4098],
      ['é after the prefix', `passkey:${'é'.repeat(2045)}`, 2053, 4098],
      ['one é at the end of 4,095 ASCII characters', `passkey:${body(4095)}é`, 4096, 4097],
      ['漢', `passkey:${'漢'.repeat(1363)}`, 1371, 4097],
      ['😀', `passkey:${'😀'.repeat(1023)}`, 2054, 4100],
    ];
    for (const [name, text, units, bytes] of over) {
      expect([text.length, new TextEncoder().encode(text).length], name).toEqual([units, bytes]);
      expect(passkeyProofBytes(text), name).toEqual({ ok: false, code: 'text_too_long' });
      expect(decodePasskeyProof(text), name).toEqual({ ok: false, code: 'text_too_long' });
    }
    const within: [string, string, number, PasskeyRefusal][] = [
      ['é, no prefix, exactly 4,096 bytes', 'é'.repeat(2048), 4096, 'text_prefix'],
      ['é after the prefix, exactly 4,096 bytes', `passkey:${'é'.repeat(2044)}`, 4096, 'text_base64'],
      ['one é at the end, exactly 4,096 bytes', `passkey:${body(4094)}é`, 4096, 'text_base64'],
      ['漢, 4,094 bytes', `passkey:${'漢'.repeat(1362)}`, 4094, 'text_base64'],
      ['😀, exactly 4,096 bytes', `passkey:${'😀'.repeat(1022)}`, 4096, 'text_base64'],
    ];
    for (const [name, text, bytes, code] of within) {
      expect(new TextEncoder().encode(text).length, name).toBe(bytes);
      expect(passkeyProofBytes(text), name).toEqual({ ok: false, code });
    }
    // Too long comes first: over the limit, a missing prefix or a character outside the alphabet is not what is named.
    expect(passkeyProofBytes('x'.repeat(4097))).toEqual({ ok: false, code: 'text_too_long' });
    expect(passkeyProofBytes(`passkey:${body(4096)}=`)).toEqual({ ok: false, code: 'text_too_long' });
    // A lone surrogate is in no UTF-8 text; it counts as the 3 bytes it would be sent as (U+FFFD).
    expect(passkeyProofBytes(`passkey:${body(4093)}\ud800`)).toEqual({ ok: false, code: 'text_base64' });
    expect(passkeyProofBytes(`passkey:${body(4094)}\ud800`)).toEqual({ ok: false, code: 'text_too_long' });
  });

  it('a text over the limit in UTF-16 units is refused without being encoded, however long it is', () => {
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      expect(passkeyProofBytes('é'.repeat(4097))).toEqual({ ok: false, code: 'text_too_long' });
      expect(passkeyProofBytes(`passkey:${'A'.repeat(2_000_000)}`)).toEqual({ ok: false, code: 'text_too_long' });
      expect(encode).not.toHaveBeenCalled();
      // (The spy does see this module's encoder: a text within the limit in units is encoded to be counted.)
      expect(passkeyProofBytes('é'.repeat(2049))).toEqual({ ok: false, code: 'text_too_long' });
      expect(encode).toHaveBeenCalledTimes(1);
    } finally {
      encode.mockRestore();
    }
  });

  it('reads the text strictly', () => {
    expect(passkeyProofBytes(FIRST_ES_ORDINARY.proof)).toEqual({ ok: true, bytes: fromHex(FIRST_ES_ORDINARY.borsh_hex) });
    expect(passkeyProofBytes(42 as unknown as string)).toEqual({ ok: false, code: 'text_too_long' });
    expect(isPasskeyProofText(42 as unknown as string)).toBe(false);
    expect(isPasskeyProofText('eyJhbGciOiJSUzI1NiJ9.e30.sig')).toBe(false);
    expect(isPasskeyProofText('{"payload":""}')).toBe(false);
    // Each of the 64 characters is accepted, and nothing else.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    for (let c = 0; c < 128; c++) {
      const ch = String.fromCharCode(c);
      const r = passkeyProofBytes(`passkey:AAA${ch}`);
      expect(r.ok, `character ${c}`).toBe(alphabet.includes(ch));
    }
    // Unused bits: of the 64 last characters of a 2-character group only 4 are canonical; of a 3-character group, 16.
    expect([...alphabet].filter((ch) => passkeyProofBytes(`passkey:A${ch}`).ok)).toEqual(['A', 'Q', 'g', 'w']);
    expect([...alphabet].filter((ch) => passkeyProofBytes(`passkey:AA${ch}`).ok)).toHaveLength(16);
    expect(passkeyProofBytes('passkey:A')).toEqual({ ok: false, code: 'text_base64' });
    expect(passkeyProofBytes('passkey:')).toEqual({ ok: true, bytes: new Uint8Array(0) });
  });
});

describe('passkey proof verifier: accepted', () => {
  it.each(V.accepted.map((a) => [a.label, a] as const))('%s', async (_label, a) => {
    const result = await verifyPasskeyProof(a.proof, ctx(a.now_ms));
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const p = result.proof;
    expect({
      provider: p.provider,
      aud: p.aud,
      sub: p.sub,
      nonce: p.nonce,
      alg: p.alg,
      public_key: toHex(p.key),
      key_id: toHex(p.keyId),
      cred: toHex(p.cred),
      rp_id: p.rpId,
      origin: p.origin,
      backup_eligible: p.backupEligible,
      backed_up: p.backedUp,
    }).toEqual(a.expect);
    expect(p.form).toBe(a.form);
    expect(p.expiresAtMs).toBe(a.fields.expires_at_ms);
    expect(toHex(p.nonceBytes)).toBe(a.fields.nonce);
    expect(p.nonce).toBe(base64UrlEncode(fromHex(a.fields.nonce)));
    // The identity is the identity rule's, from the key the signature verified under.
    expect(p.sub).toBe(passkeySub(p.alg, p.key));
    expect(p.sub).toBe(toHex(p.keyId));
    expect(toHex(p.cred)).toBe(createHash('sha256').update(fromHex(a.credential_id)).digest('hex'));
    if (a.not_sub) expect(p.sub).not.toBe(a.not_sub);
    // The statement carries the challenge this file's own builders make for the proof's form.
    const claims = { aud: a.fields.aud, expiresAtMs: a.fields.expires_at_ms, nonce: fromHex(a.fields.nonce) };
    const challenge = a.form === 'registering' ? registeringChallenge(claims, { cred: p.cred, alg: p.alg, key: p.key }) : ordinaryChallenge(claims);
    expect(passkeyChallengeText(challenge)).toBe(a.challenge_b64url);
    // A second opinion on every ES256 signature: noble, which has no part in the verifier.
    if (p.alg === PASSKEY_ALG_ES256) {
      const message = passkeySignedMessage(fromHex(a.fields.a_data), fromHex(a.fields.client_data));
      expect(p256.verify(fromHex(a.fields.sig), sha256(message), p.key, { prehash: false, lowS: true })).toBe(true);
    }
    // With the caller's own expectations: the same answer.
    expect(await verifyPasskeyProofFor(a.proof, ctx(a.now_ms), { aud: a.fields.aud, nonce: fromHex(a.fields.nonce) })).toEqual(result);
  });

  it('covers both forms of both algorithms, Home, both allowed pairs and the edges of the time window', () => {
    const has = (pred: (a: Accepted) => boolean) => expect(V.accepted.some(pred)).toBe(true);
    for (const form of ['registering', 'ordinary'] as const) for (const alg of [PASSKEY_ALG_ES256, PASSKEY_ALG_RS256]) has((a) => a.form === form && a.alg === alg);
    has((a) => a.fields.aud === 'hana-home');
    for (const o of V.context.origins) has((a) => a.expect.origin === o.origin && a.expect.rp_id === o.rp_id);
    has((a) => a.fields.expires_at_ms === NOW_MS + 3_600_000);
    has((a) => a.fields.expires_at_ms === NOW_MS + 1);
    has((a) => a.expect.backup_eligible && a.expect.backed_up);
    has((a) => a.expect.backup_eligible && !a.expect.backed_up);
    has((a) => fromHex(a.fields.a_data).length === 512);
    has((a) => fromHex(a.fields.client_data).length === 1024);
  });

  it('the session nonce of the vectors is the sign-in nonce of the identity vectors', () => {
    expect(FIRST_ES_REGISTERING.fields.nonce).toBe(RULE.session.nonce_hex);
    expect(FIRST_ES_ORDINARY.fields.nonce).toBe(RULE.session.nonce_hex);
  });
});

describe('passkey proof verifier: refused', () => {
  it.each(V.refused.map((r) => [r.label, r] as const))('%s', async (_label, r) => {
    const result = await verifyPasskeyProof(r.proof, ctx(r.now_ms));
    expect(result).toEqual({ ok: false, code: r.refusal, reason: passkeyRefusalMessage(r.refusal) });
    // A refusal never says what was in the proof.
    if (!result.ok) expect(result.reason).not.toMatch(/[0-9a-f]{16}/u);
  });

  it('what can be told from the bytes alone is refused when they are read, before any key, clock or list is used', () => {
    const fromBytes = new Set<PasskeyRefusal>(['text_too_long', 'text_prefix', 'text_base64', 'proof_truncated', 'proof_trailing', 'proof_version', 'proof_form', 'proof_alg', 'aud_invalid', 'auth_data_size', 'client_data_size', 'key_prefix', 'key_range', 'key_not_on_curve', 'rsa_modulus_size', 'rsa_modulus_even', 'rsa_exponent']);
    // Refused when read in two cases only: the form of a signature, and an end time above 2^53 − 1 (no JavaScript
    // number holds it; the contract refuses it at check 3 with the same reason).
    const signature = new Set<PasskeyRefusal>(['sig_size', 'sig_range', 'sig_high_s', 'expires_too_far']);
    let early = 0;
    for (const r of V.refused) {
      const decoded = decodePasskeyProof(r.proof);
      if (fromBytes.has(r.refusal)) {
        expect(decoded, r.label).toEqual({ ok: false, code: r.refusal });
        early++;
      } else if (decoded.ok) {
        // Read without complaint: the fault is one only a key, the clock or the allowed list can show.
        expect(fromBytes.has(r.refusal), r.label).toBe(false);
      } else {
        // A signature's form is refused here when the proof carries its own key, and by the verifier otherwise.
        expect(signature.has(r.refusal), r.label).toBe(true);
        expect(decoded.code).toBe(r.refusal);
      }
    }
    expect(early).toBeGreaterThan(40);
  });

  it('an audience is UTF-8 and nothing more: a byte-order mark and characters of several bytes are kept as sent', async () => {
    const bom = V.accepted.find((a) => a.fields.aud.startsWith('\ufeff'))!;
    const wide = V.accepted.find((a) => a.fields.aud.includes('\u{1f600}'))!;
    for (const a of [bom, wide]) {
      const decoded = decodePasskeyProof(a.proof);
      expect(decoded.ok && decoded.proof.aud).toBe(a.fields.aud);
      expect(await verifyPasskeyProof(a.proof, ctx())).toMatchObject({ ok: true, proof: { aud: a.fields.aud } });
    }
    expect(utf8(bom.fields.aud).subarray(0, 3)).toEqual(Uint8Array.of(0xef, 0xbb, 0xbf));
  });

  it('has a case for every reason the contract can refuse a proof for', () => {
    const seen = new Set(V.refused.map((r) => r.refusal));
    const all: PasskeyRefusal[] = [
      'text_too_long',
      'text_prefix',
      'text_base64',
      'proof_truncated',
      'proof_trailing',
      'proof_version',
      'proof_form',
      'proof_alg',
      'aud_invalid',
      'auth_data_size',
      'client_data_size',
      'key_prefix',
      'key_range',
      'key_not_on_curve',
      'rsa_modulus_size',
      'rsa_modulus_even',
      'rsa_exponent',
      'no_record',
      'sig_size',
      'sig_range',
      'sig_high_s',
      'expired',
      'expires_too_far',
      'reserved_not_zero',
      'client_data_utf8',
      'client_data_json',
      'client_data_type',
      'client_data_challenge',
      'client_data_origin',
      'client_data_cross_origin',
      'client_data_top_origin',
      'rp_id_hash',
      'user_not_present',
      'user_not_verified',
      'backup_flags',
      'signature_invalid',
    ];
    for (const code of all) expect(seen.has(code), code).toBe(true);
    // The rest are never a contract's refusal of a proof: a builder's input, a DER signature before it is converted,
    // a lying record reader, the caller's own expectations, and a key length a proof's own layout can't express.
    const elsewhere: PasskeyRefusal[] = ['input_invalid', 'sig_der', 'record_mismatch', 'aud_mismatch', 'nonce_mismatch', 'key_length'];
    for (const code of seen) expect(all.includes(code), code).toBe(true);
    for (const code of elsewhere) expect(seen.has(code), code).toBe(false);
  });

  it('a signature the verifier refuses as invalid is one noble refuses too; an upper-half twin verifies and is refused for its form', async () => {
    for (const r of V.refused.filter((x) => x.refusal === 'signature_invalid' || x.refusal === 'sig_high_s')) {
      const decoded = decodePasskeyProof(r.proof);
      if (r.refusal === 'sig_high_s') {
        // The decoder itself refuses the form; read the raw fields by putting the low twin back.
        expect(decoded).toEqual({ ok: false, code: 'sig_high_s' });
        continue;
      }
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) continue;
      const p = decoded.proof;
      const key = p.form === 'registering' ? { alg: p.alg, key: p.key } : record(Uint8Array.from(p.cred), Uint8Array.from(p.keyId))!;
      if (key.alg !== PASSKEY_ALG_ES256) continue;
      const message = passkeySignedMessage(p.authData, p.clientData);
      expect(p256.verify(p.sig, sha256(message), key.key, { prehash: false, lowS: false }), r.label).toBe(false);
    }
  });

  it('the upper-half twin of a valid signature is valid ECDSA (noble, any s) and still refused', async () => {
    const a = FIRST_ES_ORDINARY;
    const sig = fromHex(a.fields.sig);
    const high = Uint8Array.from(sig);
    high.set(bigIntToBytes(P256_N - bytesToBigInt(sig.subarray(32)), 32), 32);
    const message = passkeySignedMessage(fromHex(a.fields.a_data), fromHex(a.fields.client_data));
    const key = fromHex(a.expect.public_key);
    expect(p256.verify(high, sha256(message), key, { prehash: false, lowS: false })).toBe(true);
    expect(es256SigProblem(high)).toBe('sig_high_s');
    expect(verifyEs256(key, message, high)).toBe(false);
    expect(verifyEs256(key, message, sig)).toBe(true);
    expect(toHex(es256LowS(high))).toBe(a.fields.sig);
    expect(toHex(es256LowS(sig))).toBe(a.fields.sig);
    expect(codeOf(() => es256LowS(new Uint8Array(64)))).toBe('sig_range');
    expect(codeOf(() => es256LowS(new Uint8Array(63)))).toBe('sig_size');
  });

  it('the time window is exactly now < expires_at_ms ≤ now + 1 hour, and a clock that is not a number refuses', async () => {
    const a = FIRST_ES_ORDINARY;
    const expires = a.fields.expires_at_ms;
    const at = async (nowMs: number) => {
      const r = await verifyPasskeyProof(a.proof, ctx(nowMs));
      return r.ok ? 'ok' : r.code;
    };
    expect(await at(expires - 1)).toBe('ok');
    expect(await at(expires)).toBe('expired');
    expect(await at(expires + 1)).toBe('expired');
    expect(await at(expires - 3_600_000)).toBe('ok');
    expect(await at(expires - 3_600_001)).toBe('expires_too_far');
    expect(await at(Number.NaN)).toBe('expired');
    expect(await at(Number.POSITIVE_INFINITY)).toBe('expired');
    expect(await at(Number.NEGATIVE_INFINITY)).toBe('expires_too_far');
  });

  it('an ordinary proof needs the record: none, no reader, a reader that throws, a reader that lies', async () => {
    const a = FIRST_ES_ORDINARY;
    const base = { nowMs: NOW_MS, origins: ORIGINS };
    expect(await verifyPasskeyProof(a.proof, base)).toMatchObject({ ok: false, code: 'no_record' });
    expect(await verifyPasskeyProof(a.proof, { ...base, record: () => null })).toMatchObject({ ok: false, code: 'no_record' });
    expect(await verifyPasskeyProof(a.proof, { ...base, record: async () => null })).toMatchObject({ ok: false, code: 'no_record' });
    await expect(verifyPasskeyProof(a.proof, { ...base, record: () => Promise.reject(new Error('NEAR RPC: unavailable')) })).rejects.toThrow('NEAR RPC: unavailable');
    // Another passkey's key in place of the record: refused before any signature check, whatever the key.
    const other = V.records.find((r) => r.key_id !== a.fields.key_id && r.alg === PASSKEY_ALG_ES256)!;
    expect(await verifyPasskeyProof(a.proof, { ...base, record: () => ({ alg: other.alg, key: fromHex(other.public_key) }) })).toMatchObject({ ok: false, code: 'record_mismatch' });
    const rsa = V.records.find((r) => r.alg === PASSKEY_ALG_RS256)!;
    expect(await verifyPasskeyProof(a.proof, { ...base, record: () => ({ alg: rsa.alg, key: fromHex(rsa.public_key) }) })).toMatchObject({ ok: false, code: 'record_mismatch' });
    // The right key in a refused form, or under the wrong algorithm.
    const key = fromHex(a.expect.public_key);
    expect(await verifyPasskeyProof(a.proof, { ...base, record: () => ({ alg: PASSKEY_ALG_RS256, key }) })).toMatchObject({ ok: false, code: 'record_mismatch' });
    expect(await verifyPasskeyProof(a.proof, { ...base, record: () => ({ alg: PASSKEY_ALG_ES256, key: key.subarray(1) }) })).toMatchObject({ ok: false, code: 'record_mismatch' });
    // The reader is asked for exactly the place the proof names, and a registering proof never asks.
    const asked: string[] = [];
    const spy = (cred: Bytes, keyId: Bytes) => {
      asked.push(`${toHex(cred)}/${toHex(keyId)}`);
      return record(cred, keyId);
    };
    expect(await verifyPasskeyProof(a.proof, { ...base, record: spy })).toMatchObject({ ok: true });
    expect(await verifyPasskeyProof(FIRST_ES_REGISTERING.proof, { ...base, record: spy })).toMatchObject({ ok: true });
    expect(asked).toEqual([`${a.fields.cred}/${a.fields.key_id}`]);
  });

  it('the record is read last: a proof refused for its claims or its statements costs no read of the chain', async () => {
    const afterTheRead = new Set<PasskeyRefusal>(['no_record', 'sig_size', 'sig_range', 'sig_high_s', 'signature_invalid']);
    let reads = 0;
    let refusedUnread = 0;
    for (const r of V.refused) {
      let asked = 0;
      const counting: PasskeyVerifyContext = { nowMs: r.now_ms ?? NOW_MS, origins: ORIGINS, record: (cred, keyId) => (asked++, record(cred, keyId)) };
      const result = await verifyPasskeyProof(r.proof, counting);
      expect(result).toMatchObject({ ok: false, code: r.refusal });
      expect(asked, r.label).toBeLessThanOrEqual(1);
      // Whenever the record was read, the claims and both statements had already passed.
      if (asked > 0) expect(afterTheRead.has(r.refusal), r.label).toBe(true);
      else if (decodePasskeyProof(r.proof).ok) refusedUnread++;
      reads += asked;
    }
    expect(reads).toBeGreaterThan(5);
    // Well-formed proofs refused before any read: expired, another challenge, another address, missing flags.
    expect(refusedUnread).toBeGreaterThan(60);

    // Two faults at once: expired and without a record. The contract reads the record first and says there is none;
    // this verifier says expired and never asks. Both refuse.
    const a = FIRST_ES_ORDINARY;
    let asked = 0;
    const none = { nowMs: a.fields.expires_at_ms, origins: ORIGINS, record: () => (asked++, null) };
    expect(await verifyPasskeyProof(a.proof, none)).toMatchObject({ ok: false, code: 'expired' });
    expect(asked).toBe(0);
    expect(await verifyPasskeyProof(a.proof, { ...none, nowMs: NOW_MS })).toMatchObject({ ok: false, code: 'no_record' });
    expect(asked).toBe(1);
  });

  it('a registering proof verifies with no record at all, and is refused by nothing a record says', async () => {
    const lying = () => ({ alg: PASSKEY_ALG_ES256 as PasskeyAlg, key: fromHex(V.records[1]!.public_key) });
    for (const a of [FIRST_ES_REGISTERING, FIRST_RS_REGISTERING]) {
      expect(await verifyPasskeyProof(a.proof, { nowMs: NOW_MS, origins: ORIGINS })).toMatchObject({ ok: true, proof: { sub: a.expect.sub } });
      expect(await verifyPasskeyProof(a.proof, { nowMs: NOW_MS, origins: ORIGINS, record: lying })).toMatchObject({ ok: true, proof: { sub: a.expect.sub } });
    }
  });

  it('the allowed list decides: no pair, the other pair only, a pair with the right address and another domain', async () => {
    const a = FIRST_ES_ORDINARY;
    const [web, local] = ORIGINS as [PasskeyOrigin, PasskeyOrigin];
    const withOrigins = async (origins: PasskeyOrigin[]) => {
      const r = await verifyPasskeyProof(a.proof, { nowMs: NOW_MS, origins, record });
      return r.ok ? 'ok' : r.code;
    };
    expect(await withOrigins([web])).toBe('ok');
    expect(await withOrigins([])).toBe('client_data_origin');
    expect(await withOrigins([local])).toBe('client_data_origin');
    expect(await withOrigins([{ rpId: 'other.example', origin: web.origin }])).toBe('rp_id_hash');
    expect(await withOrigins([{ rpId: web.rpId, origin: `${web.origin}/` }])).toBe('client_data_origin');
    // The same address listed for two domains: the one whose hash the authenticator signed.
    expect(await withOrigins([{ rpId: 'other.example', origin: web.origin }, web])).toBe('ok');
  });

  it("the caller's expectations: another audience or another nonce is refused after a proof that is otherwise good", async () => {
    const a = FIRST_ES_ORDINARY;
    const nonce = fromHex(a.fields.nonce);
    expect(await verifyPasskeyProofFor(a.proof, ctx(), { aud: a.fields.aud, nonce })).toMatchObject({ ok: true });
    expect(await verifyPasskeyProofFor(a.proof, ctx(), { aud: 'passkey:s2', nonce })).toEqual({ ok: false, code: 'aud_mismatch', reason: passkeyRefusalMessage('aud_mismatch') });
    expect(await verifyPasskeyProofFor(a.proof, ctx(), { aud: 'hana-home', nonce })).toMatchObject({ ok: false, code: 'aud_mismatch' });
    const other = Uint8Array.from(nonce);
    other[0]! ^= 1;
    expect(await verifyPasskeyProofFor(a.proof, ctx(), { aud: a.fields.aud, nonce: other })).toMatchObject({ ok: false, code: 'nonce_mismatch' });
    expect(await verifyPasskeyProofFor(a.proof, ctx(), { aud: a.fields.aud, nonce: nonce.subarray(1) })).toMatchObject({ ok: false, code: 'nonce_mismatch' });
    // A proof that is itself refused keeps its own reason.
    expect(await verifyPasskeyProofFor(a.proof, ctx(a.fields.expires_at_ms), { aud: 'passkey:s2', nonce })).toMatchObject({ ok: false, code: 'expired' });
  });
});

describe('passkey key swap and id swap (the review\'s H1)', () => {
  const a = FIRST_ES_ORDINARY;
  const reg = FIRST_ES_REGISTERING;
  const messageOf = (x: Accepted) => passkeySignedMessage(fromHex(x.fields.a_data), fromHex(x.fields.client_data));

  it("an ES256 signature verifies under a second key, and a proof moved to that key is refused", async () => {
    for (const x of [a, reg]) {
      const sig = fromHex(x.fields.sig);
      const others = recoverEs256Keys(sig, messageOf(x)).filter((k) => toHex(k) !== x.expect.public_key);
      expect(others).toHaveLength(1);
      const other = others[0]!;
      // The second key really does verify the same signature (WebCrypto and noble).
      expect(verifyEs256(other, messageOf(x), sig)).toBe(true);
      expect(p256.verify(sig, sha256(messageOf(x)), other, { prehash: false })).toBe(true);
      const proof = proofOf(x);
      const moved: PasskeyProof = proof.form === 'registering' ? { ...proof, key: other } : { ...proof, keyId: passkeyKeyId(PASSKEY_ALG_ES256, other) };
      const result = await verifyPasskeyProof(passkeyProofText(moved), ctx());
      // Registering: the challenge names the first key. Ordinary: the other key has no record.
      expect(result).toMatchObject({ ok: false, code: proof.form === 'registering' ? 'client_data_challenge' : 'no_record' });
    }
  });

  it('with a made-up record for the other key under the same id, the proof opens the other identity, never the first', async () => {
    const sig = fromHex(a.fields.sig);
    const other = recoverEs256Keys(sig, messageOf(a)).find((k) => toHex(k) !== a.expect.public_key)!;
    const proof = proofOf(a) as Extract<PasskeyProof, { form: 'ordinary' }>;
    const moved = passkeyProofText({ ...proof, keyId: passkeyKeyId(PASSKEY_ALG_ES256, other) });
    const result = await verifyPasskeyProof(moved, { nowMs: NOW_MS, origins: ORIGINS, record: () => ({ alg: PASSKEY_ALG_ES256, key: other }) });
    expect(result).toMatchObject({ ok: true, proof: { sub: passkeySub(PASSKEY_ALG_ES256, other) } });
    expect(result.ok && result.proof.sub).not.toBe(a.expect.sub);
    // The vectors hold the same case with the other key's own record.
    expect(V.accepted.some((x) => x.not_sub === a.expect.sub && x.fields.sig === a.fields.sig && x.expect.public_key === toHex(other))).toBe(true);
  });

  it('a changed credential id is refused in each form', async () => {
    for (const x of [a, reg, FIRST_RS_ORDINARY, FIRST_RS_REGISTERING]) {
      const proof = proofOf(x);
      const result = await verifyPasskeyProof(passkeyProofText({ ...proof, cred: passkeyCred(utf8('another credential')) }), ctx());
      expect(result).toMatchObject({ ok: false, code: proof.form === 'registering' ? 'client_data_challenge' : 'no_record' });
    }
  });
});

describe('ES256 DER signatures → r ‖ s, low-S', () => {
  it.each(V.der_to_raw.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    if (c.raw !== undefined) {
      const raw = es256DerToRaw(fromHex(c.der));
      expect(toHex(raw)).toBe(c.raw);
      expect(es256SigProblem(raw)).toBeNull();
      expect(bytesToBigInt(raw.subarray(32)) <= P256_HALF_N).toBe(true);
    } else {
      expect(codeOf(() => es256DerToRaw(fromHex(c.der)))).toBe(c.refusal);
    }
  });

  it('agrees with noble on every valid signature of the vectors, written as DER by noble', () => {
    for (const a of V.accepted.filter((x) => x.alg === PASSKEY_ALG_ES256)) {
      const sig = p256.Signature.fromCompact(fromHex(a.fields.sig));
      expect(toHex(es256DerToRaw(sig.toDERRawBytes()))).toBe(a.fields.sig);
      const twin = new p256.Signature(sig.r, P256_N - sig.s);
      expect(toHex(es256DerToRaw(twin.toDERRawBytes()))).toBe(a.fields.sig);
    }
  });

  it('half the order is the boundary', () => {
    expect(P256_HALF_N).toBe((P256_N - 1n) / 2n);
    expect(P256_HALF_N).toBe(p256.CURVE.n >> 1n);
  });
});

describe('SubjectPublicKeyInfo → the identity rule\'s key', () => {
  it.each(V.spki_to_key.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    if (c.public_key !== undefined) {
      const { alg, key } = passkeyKeyFromSpki(fromHex(c.spki));
      expect(alg).toBe(c.alg);
      expect(toHex(key)).toBe(c.public_key);
    } else {
      expect(codeOf(() => passkeyKeyFromSpki(fromHex(c.spki)))).toBe(c.refusal);
    }
  });

  it('reads what WebCrypto exports for a fresh key of each kind, and that key verifies its own signatures', async () => {
    const message = utf8('a message');
    const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const ecKey = passkeyKeyFromSpki(new Uint8Array(await crypto.subtle.exportKey('spki', ec.publicKey)));
    expect(ecKey.alg).toBe(PASSKEY_ALG_ES256);
    const ecSig = es256LowS(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, ec.privateKey, message)));
    expect(verifyEs256(ecKey.key, message, ecSig)).toBe(true);
    expect(recoverEs256Keys(ecSig, message).some((k) => bytesEqual(k, ecKey.key))).toBe(true);

    const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const rsaKey = passkeyKeyFromSpki(new Uint8Array(await crypto.subtle.exportKey('spki', rsa.publicKey)));
    expect(rsaKey.alg).toBe(PASSKEY_ALG_RS256);
    const rsaSig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', rsa.privateKey, message));
    expect(verifyRs256(rsaKey.key, message, rsaSig)).toBe(true);
    expect(verifyRs256(rsaKey.key, utf8('another message'), rsaSig)).toBe(false);
    expect(verifyEs256(rsaKey.key, message, ecSig)).toBe(false);
    expect(verifyRs256(ecKey.key, message, rsaSig)).toBe(false);
  });
});

describe('finding the key from an ES256 signature', () => {
  it.each(V.recovery.map((c) => [c.label, c] as const))('%s', async (_label, c) => {
    const message = fromHex(c.message);
    const sig = fromHex(c.sig);
    const candidates = recoverEs256Keys(sig, message);
    expect(candidates.map(toHex)).toEqual(c.candidates);
    if (c.signer) expect(c.candidates).toContain(c.signer);
    // Every candidate verifies: none can be trusted as "the" key.
    for (const key of candidates) {
      expect(verifyEs256(key, message, sig)).toBe(true);
      expect(p256.verify(sig, sha256(message), key, { prehash: false })).toBe(true);
    }
  });

  it('includes the rare four-candidate case, and two candidates otherwise', () => {
    expect(V.recovery.map((c) => c.candidates.length).sort()).toEqual([2, 2, 2, 2, 4]);
    for (const c of V.recovery) expect(new Set(c.candidates).size).toBe(c.candidates.length);
  });

  it('the recorded key is among the candidates for every ES256 proof of the vectors', () => {
    for (const a of V.accepted.filter((x) => x.alg === PASSKEY_ALG_ES256)) {
      const candidates = recoverEs256Keys(fromHex(a.fields.sig), passkeySignedMessage(fromHex(a.fields.a_data), fromHex(a.fields.client_data))).map(toHex);
      expect(candidates).toHaveLength(2);
      expect(candidates).toContain(a.expect.public_key);
    }
  });

  it('refuses a signature that is not in the proof\'s form', () => {
    const c = V.recovery[0]!;
    const sig = fromHex(c.sig);
    const high = Uint8Array.from(sig);
    high.set(bigIntToBytes(P256_N - bytesToBigInt(sig.subarray(32)), 32), 32);
    expect(codeOf(() => recoverEs256Keys(high, fromHex(c.message)))).toBe('sig_high_s');
    expect(codeOf(() => recoverEs256Keys(sig.subarray(1), fromHex(c.message)))).toBe('sig_size');
    expect(codeOf(() => recoverEs256Keys(new Uint8Array(64), fromHex(c.message)))).toBe('sig_range');
  });
});

describe('what the session key signs for a passkey session', () => {
  const P = V.payloads;
  const S = RULE.session;
  const session = { signer: S.signer, scopeId: S.scope_id, sessionPublicKey: fromHex(S.session_public_key_hex), expiresAtMs: S.expires_at_ms, keyIndex: S.key_index, maxUses: S.max_uses, salt: fromHex(S.salt_hex) };
  const joined = (p: Payload): string => p.parts.map(([, hex]) => hex).join('');

  it('the passkey CKD payload, without and with a sign-up backup', async () => {
    const plain = passkeyCkdPayload(P.ckd.proof, P.pk1, P.pk2);
    expect(toHex(plain)).toBe(P.ckd.preimage_hex);
    expect(P.ckd.preimage_hex).toBe(joined(P.ckd));
    const backup = passkeyCkdPayload(P.ckd_with_backup.proof, P.pk1, P.pk2, P.link_jwt);
    expect(toHex(backup)).toBe(P.ckd_with_backup.preimage_hex);
    expect(backup.length).toBe(plain.length + 32);
    for (const [payload, v] of [
      [plain, P.ckd],
      [backup, P.ckd_with_backup],
    ] as const) {
      expect(v.counter).toBe(1);
      expect(toHex(sessionMessage(1, payload))).toBe(v.session_message_hex);
      expect(await verifyEd25519(fromHex(P.session_public_key_hex), fromHex(v.signature_seed7_hex), sessionMessage(1, payload))).toBe(true);
    }
  });

  it('the proof-of-possession payload of a bare create_session', async () => {
    const payload = passkeyCreateProofPayload(session, P.create.proof);
    expect(toHex(payload)).toBe(P.create.preimage_hex);
    expect(P.create.preimage_hex).toBe(joined(P.create));
    expect(P.create.counter).toBe(0);
    expect(toHex(sessionMessage(0, payload))).toBe(P.create.session_message_hex);
    expect(await verifyEd25519(fromHex(P.session_public_key_hex), fromHex(P.create.signature_seed7_hex), sessionMessage(0, payload))).toBe(true);
    // It commits to the session's every parameter and to the proof.
    expect(toHex(passkeyCreateProofPayload({ ...session, maxUses: 4 }, P.create.proof))).not.toBe(P.create.preimage_hex);
    expect(toHex(passkeyCreateProofPayload(session, P.ckd.proof))).not.toBe(P.create.preimage_hex);
  });

  it('covers the proof exactly as sent: one changed character is another payload', () => {
    const proof = P.ckd.proof;
    const changed = `${proof.slice(0, -1)}${proof.endsWith('A') ? 'B' : 'A'}`;
    expect(toHex(passkeyCkdPayload(changed, P.pk1, P.pk2))).not.toBe(P.ckd.preimage_hex);
    expect(toHex(passkeyCkdPayload(proof, P.pk2, P.pk1))).not.toBe(P.ckd.preimage_hex);
    // Never reads as the token payloads: its own prefix, and the link byte before any text.
    expect(new TextDecoder().decode(passkeyCkdPayload(proof, P.pk1, P.pk2).subarray(0, 23))).toBe('hana-id-ckd-passkey-v1:');
    expect(passkeyCkdPayload(proof, P.pk1, P.pk2)[23 + 32]).toBe(0);
    expect(passkeyCkdPayload(proof, P.pk1, P.pk2, P.link_jwt)[23 + 32]).toBe(1);
  });

  it('refuses anything but a passkey proof as the proof, and a passkey proof as the backup token', () => {
    expect(codeOf(() => passkeyCkdPayload('eyJhbGciOiJSUzI1NiJ9.e30.sig', P.pk1, P.pk2))).toBe('text_prefix');
    expect(codeOf(() => passkeyCreateProofPayload(session, '{"payload":""}'))).toBe('text_prefix');
    expect(codeOf(() => passkeyCkdPayload(P.ckd.proof, P.pk1, P.pk2, P.ckd.proof))).toBe('input_invalid');
    expect(codeOf(() => passkeyCkdPayload(P.ckd.proof, P.pk1, P.pk2, ''))).toBe('input_invalid');
  });
});

describe('building a proof from a WebAuthn answer', () => {
  const derOf = (raw: string, high = false) => {
    const sig = p256.Signature.fromCompact(fromHex(raw));
    return (high ? new p256.Signature(sig.r, P256_N - sig.s) : sig).toDERRawBytes();
  };
  const assertionOf = (a: Accepted, signature: Uint8Array) => ({ credentialId: fromHex(a.credential_id), authenticatorData: fromHex(a.fields.a_data), clientDataJSON: fromHex(a.fields.client_data), signature });
  const claimsOf = (a: Accepted) => ({ aud: a.fields.aud, expiresAtMs: a.fields.expires_at_ms, nonce: fromHex(a.fields.nonce) });

  it('ES256: the DER signature of either half becomes the vector\'s proof', () => {
    for (const high of [false, true]) {
      const reg = FIRST_ES_REGISTERING;
      expect(buildRegisteringProof({ alg: PASSKEY_ALG_ES256, key: fromHex(reg.fields.public_key!), claims: claimsOf(reg), assertion: assertionOf(reg, derOf(reg.fields.sig, high)) })).toBe(reg.proof);
      const ord = FIRST_ES_ORDINARY;
      expect(buildOrdinaryProof({ alg: PASSKEY_ALG_ES256, key: fromHex(ord.expect.public_key), claims: claimsOf(ord), assertion: assertionOf(ord, derOf(ord.fields.sig, high)) })).toBe(ord.proof);
    }
  });

  it('RS256: the signature goes in as returned', () => {
    const reg = FIRST_RS_REGISTERING;
    expect(buildRegisteringProof({ alg: PASSKEY_ALG_RS256, key: fromHex(reg.fields.public_key!), claims: claimsOf(reg), assertion: assertionOf(reg, fromHex(reg.fields.sig)) })).toBe(reg.proof);
    const ord = FIRST_RS_ORDINARY;
    expect(buildOrdinaryProof({ alg: PASSKEY_ALG_RS256, key: fromHex(ord.expect.public_key), claims: claimsOf(ord), assertion: assertionOf(ord, fromHex(ord.fields.sig)) })).toBe(ord.proof);
  });

  it('refuses a raw ES256 signature, a short RS256 one, an empty credential id and a refused key', () => {
    const reg = FIRST_ES_REGISTERING;
    const base = { alg: PASSKEY_ALG_ES256 as PasskeyAlg, key: fromHex(reg.fields.public_key!), claims: claimsOf(reg) };
    expect(codeOf(() => buildRegisteringProof({ ...base, assertion: assertionOf(reg, fromHex(reg.fields.sig)) }))).toBe('sig_der');
    expect(codeOf(() => buildRegisteringProof({ ...base, assertion: { ...assertionOf(reg, derOf(reg.fields.sig)), credentialId: new Uint8Array(0) } }))).toBe('input_invalid');
    expect(codeOf(() => buildRegisteringProof({ ...base, key: base.key.subarray(1), assertion: assertionOf(reg, derOf(reg.fields.sig)) }))).toBe('key_length');
    expect(codeOf(() => buildOrdinaryProof({ ...base, key: base.key.subarray(1), assertion: assertionOf(reg, derOf(reg.fields.sig)) }))).toBe('key_length');
    const rs = FIRST_RS_REGISTERING;
    expect(codeOf(() => buildRegisteringProof({ alg: PASSKEY_ALG_RS256, key: fromHex(rs.fields.public_key!), claims: claimsOf(rs), assertion: assertionOf(rs, fromHex(rs.fields.sig).subarray(1)) }))).toBe('sig_size');
  });

  it('a proof built here always carries a reserved field of 32 zero bytes', () => {
    const reg = FIRST_ES_REGISTERING;
    const text = buildRegisteringProof({ alg: PASSKEY_ALG_ES256, key: fromHex(reg.fields.public_key!), claims: claimsOf(reg), assertion: assertionOf(reg, derOf(reg.fields.sig)) });
    const decoded = decodePasskeyProof(text);
    expect(decoded.ok && toHex(decoded.proof.reserved)).toBe('00'.repeat(32));
  });
});

describe('the authenticator\'s statement on its own', () => {
  it('refuses a statement of the wrong size before reading it', () => {
    expect(checkAuthData(new Uint8Array(36), ORIGINS[0]!.origin, ORIGINS)).toEqual({ ok: false, code: 'auth_data_size' });
    expect(checkAuthData(new Uint8Array(513), ORIGINS[0]!.origin, ORIGINS)).toEqual({ ok: false, code: 'auth_data_size' });
  });

  it('judges every value of the flags byte: UP and UV both set, BS only with BE', () => {
    const data = new Uint8Array(37);
    data.set(sha256(utf8(ORIGINS[0]!.rpId)));
    for (let flags = 0; flags < 256; flags++) {
      data[32] = flags;
      const r = checkAuthData(data, ORIGINS[0]!.origin, ORIGINS);
      const expected = (flags & 0x01) === 0 ? 'user_not_present' : (flags & 0x04) === 0 ? 'user_not_verified' : (flags & 0x10) !== 0 && (flags & 0x08) === 0 ? 'backup_flags' : 'ok';
      expect(r.ok ? 'ok' : r.code, `flags ${flags}`).toBe(expected);
      if (r.ok) expect(r).toEqual({ ok: true, rpId: ORIGINS[0]!.rpId, backupEligible: (flags & 0x08) !== 0, backedUp: (flags & 0x10) !== 0 });
    }
  });
});
