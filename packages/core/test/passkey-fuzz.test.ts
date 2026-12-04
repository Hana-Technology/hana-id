// Property and fuzz tests for the passkey code (docs/passkey-spec.md "Tests": "fuzzing of the proof parser, the JSON
// scanner and the DER conversion"; this is the TypeScript side). Everything is drawn from a seeded generator, so a
// failure is reproducible: the seed and the round are in the failure message. PASSKEY_FUZZ_ROUNDS multiplies the
// number of rounds (default 1) for a longer run, e.g. `PASSKEY_FUZZ_ROUNDS=50 pnpm --filter @hana-id/core test
// passkey-fuzz`.
//
// The properties:
//   1  encode → decode gives the proof back, and the bytes and the text have one spelling;
//   2  every shorter or longer form of a valid proof is refused;
//   3  every single-bit change of a valid proof, and every changed, dropped or added character of its text, is
//      refused: none verifies, so none can open the same identity (or any other);
//   4  no input makes the parsers throw anything but their own refusals;
//   5  the JSON scanner accepts nothing JSON.parse refuses, and reads the known fields as JSON.parse does;
//   6  a fresh passkey of each kind, built and verified end to end on a relative clock.
import { p256 } from '@noble/curves/nist';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { type Bytes, base64UrlEncode, bytesEqual, fromHex, sha256, toHex, utf8 } from '../src/bytes.ts';
import { type PasskeyOrigin, checkAuthData } from '../src/passkey/auth-data.ts';
import { buildOrdinaryProof, buildRegisteringProof } from '../src/passkey/build.ts';
import { PASSKEY_PROOF_TTL_MS, ordinaryChallenge, passkeyChallengeText, passkeyCred, registeringChallenge } from '../src/passkey/challenge.ts';
import { CLIENT_DATA_MAX_BYTES, CLIENT_DATA_MAX_DEPTH, checkClientData, parseClientData } from '../src/passkey/client-data.ts';
import { PasskeyError } from '../src/passkey/errors.ts';
import {
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  PASSKEY_SUB_DOMAIN,
  P256_N,
  type PasskeyAlg,
  type PasskeyKey,
  bigIntToBytes,
  bytesToBigInt,
  passkeyKeyFromSpki,
  passkeyKeyId,
  passkeyKeyProblem,
  passkeySub,
} from '../src/passkey/key.ts';
import { type PasskeyProof, decodePasskeyProof, decodePasskeyProofBytes, encodePasskeyProof, passkeyProofBytes, passkeyProofText } from '../src/passkey/proof.ts';
import { P256_HALF_N, es256DerToRaw, es256SigProblem, passkeySignedMessage, recoverEs256Keys, verifyEs256 } from '../src/passkey/signature.ts';
import { type PasskeyVerifyContext, verifyPasskeyProof } from '../src/passkey/verify.ts';
import { readJson } from './helpers.ts';

const ROUNDS = Math.max(1, Number(process.env.PASSKEY_FUZZ_ROUNDS ?? '1') || 1);
// Every test of this file gets time for its rounds: 2 minutes, and a minute more per multiple of the default run
// (a 50-fold run takes minutes, most of it in the tests that verify signatures).
vi.setConfig({ testTimeout: 120_000 + 60_000 * ROUNDS });
const SEED = 0x70a55e7;

/** mulberry32: small, fast, and the same numbers on every machine. */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const bytes = (length: number): Bytes => Uint8Array.from({ length }, () => int(0, 255));
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)]!;
  return { next, int, bytes, pick };
}
type Rng = ReturnType<typeof generator>;

interface Accepted {
  label: string;
  form: 'registering' | 'ordinary';
  alg: PasskeyAlg;
  borsh_hex: string;
  proof: string;
  expect: { sub: string; public_key: string };
}
interface ProofFile {
  context: { now_ms: number; origins: { rp_id: string; origin: string }[] };
  records: { cred: string; key_id: string; alg: PasskeyAlg; public_key: string }[];
  accepted: Accepted[];
  der_to_raw: { der: string; raw?: string }[];
  spki_to_key: { spki: string; public_key?: string }[];
}
const V = readJson<ProofFile>('vectors/passkey-proof-v1.json');
const KEYS = readJson<{ keys: { alg: PasskeyAlg; public_key: string }[] }>('vectors/passkey-v1.json').keys;
const ORIGINS: PasskeyOrigin[] = V.context.origins.map((o) => ({ rpId: o.rp_id, origin: o.origin }));
const RECORDS = new Map(V.records.map((r) => [`${r.cred}/${r.key_id}`, { alg: r.alg, key: fromHex(r.public_key) }]));
const record = (cred: Bytes, keyId: Bytes): PasskeyKey | null => RECORDS.get(`${toHex(cred)}/${toHex(keyId)}`) ?? null;
const CTX: PasskeyVerifyContext = { nowMs: V.context.now_ms, origins: ORIGINS, record };

/** One valid proof of each form of each algorithm: the first of its kind in the vectors. */
const BASES = (['registering', 'ordinary'] as const).flatMap((form) => [PASSKEY_ALG_ES256, PASSKEY_ALG_RS256].map((alg) => V.accepted.find((a) => a.form === form && a.alg === alg)!));
const kind = (a: Accepted): string => `${a.alg === PASSKEY_ALG_ES256 ? 'ES256' : 'RS256'} ${a.form}`;
const textOf = (bytes: Uint8Array): string => `passkey:${base64UrlEncode(bytes)}`;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Runs `run` and returns 'ok' or the refusal; anything else thrown fails the test. */
const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    if (e instanceof PasskeyError) return e.code;
    throw e;
  }
  return 'ok';
};

function randomAud(rng: Rng): string {
  const target = rng.int(1, 128);
  let out = '';
  for (;;) {
    const kindOf = rng.int(0, 9);
    // Mostly ASCII, some two-, three- and four-byte characters; never a surrogate.
    const cp = kindOf < 6 ? rng.int(0x20, 0x7e) : kindOf < 8 ? rng.int(0x80, 0x7ff) : kindOf < 9 ? rng.pick([rng.int(0x800, 0xd7ff), rng.int(0xe000, 0xffff)]) : rng.int(0x10000, 0x10ffff);
    const next = out + String.fromCodePoint(cp);
    if (utf8(next).length > target) return out.length > 0 ? out : 'a';
    out = next;
  }
}
function randomEs256Sig(rng: Rng): Bytes {
  const scalar = (max: bigint): bigint => (bytesToBigInt(rng.bytes(40)) % max) + 1n;
  return Uint8Array.of(...bigIntToBytes(scalar(P256_N - 1n), 32), ...bigIntToBytes(scalar(P256_HALF_N), 32));
}
function randomProof(rng: Rng): PasskeyProof {
  const fields = {
    cred: rng.bytes(32),
    reserved: new Uint8Array(32),
    aud: randomAud(rng),
    expiresAtMs: rng.pick([0, 1, Number.MAX_SAFE_INTEGER, Math.floor(rng.next() * Number.MAX_SAFE_INTEGER), 1_800_000_000_000 + rng.int(0, 3_600_000)]),
    nonce: rng.bytes(32),
    authData: rng.bytes(rng.pick([37, 37, 512, rng.int(37, 512)])),
    clientData: rng.bytes(rng.pick([0, 1, 1024, rng.int(0, 1024)])),
  };
  if (rng.next() < 0.5) {
    const k = rng.pick(KEYS);
    return { form: 'registering', alg: k.alg, key: fromHex(k.public_key), ...fields, sig: k.alg === PASSKEY_ALG_ES256 ? randomEs256Sig(rng) : rng.bytes(256) };
  }
  return { form: 'ordinary', keyId: rng.bytes(32), ...fields, sig: rng.next() < 0.5 ? randomEs256Sig(rng) : rng.bytes(256) };
}

describe('property 1: a proof has one byte form and one text', () => {
  it('encode → decode gives every random proof back, and re-encoding gives the same bytes', () => {
    const rng = generator(SEED);
    for (let round = 0; round < 400 * ROUNDS; round++) {
      const proof = randomProof(rng);
      const bytes = encodePasskeyProof(proof);
      const text = passkeyProofText(proof);
      const decoded = decodePasskeyProof(text);
      expect(decoded.ok, `seed ${SEED} round ${round}`).toBe(true);
      if (!decoded.ok) return;
      expect(decoded.proof).toEqual(proof);
      expect(bytesEqual(encodePasskeyProof(decoded.proof), bytes)).toBe(true);
      expect(text).toBe(textOf(bytes));
      expect(passkeyProofBytes(text)).toEqual({ ok: true, bytes });
      expect(text.length).toBeLessThanOrEqual(3088);
    }
  });

  it('whatever decodes encodes back to exactly the bytes it was read from', () => {
    // From the other side: bytes that happen to decode (mutated valid proofs) have no second spelling.
    const rng = generator(SEED + 1);
    let decodedCount = 0;
    for (let round = 0; round < 3000 * ROUNDS; round++) {
      const bytes = Uint8Array.from(fromHex(rng.pick(BASES).borsh_hex));
      for (let i = rng.int(1, 3); i > 0; i--) bytes[rng.int(0, bytes.length - 1)] = rng.int(0, 255);
      const decoded = decodePasskeyProofBytes(bytes);
      if (!decoded.ok) continue;
      decodedCount++;
      // A reserved field that is not zero decodes (the verifier refuses it) and the encoder won't write it.
      if (decoded.proof.reserved.some((b) => b !== 0)) {
        expect(codeOf(() => encodePasskeyProof(decoded.proof))).toBe('reserved_not_zero');
        continue;
      }
      expect(bytesEqual(encodePasskeyProof(decoded.proof), bytes), `seed ${SEED + 1} round ${round}`).toBe(true);
    }
    expect(decodedCount).toBeGreaterThan(500 * ROUNDS);
  });
});

describe('property 2: no shorter and no longer form of a valid proof is a proof', () => {
  it.each(BASES.map((a) => [kind(a), a] as const))('%s: every prefix is refused as cut short, every extension as too long', async (_kind, a) => {
    const bytes = fromHex(a.borsh_hex);
    for (let length = 0; length < bytes.length; length++) {
      expect(decodePasskeyProofBytes(bytes.subarray(0, length)), `prefix of ${length}`).toEqual({ ok: false, code: 'proof_truncated' });
    }
    const rng = generator(SEED + 2);
    for (const extra of [1, 2, 3, 4, 32, 64, 255]) {
      const longer = Uint8Array.of(...bytes, ...rng.bytes(extra));
      expect(decodePasskeyProofBytes(longer), `${extra} more`).toEqual({ ok: false, code: 'proof_trailing' });
      expect(await verifyPasskeyProof(textOf(longer), CTX)).toMatchObject({ ok: false, code: 'proof_trailing' });
    }
    expect(await verifyPasskeyProof(a.proof, CTX)).toMatchObject({ ok: true, proof: { sub: a.expect.sub } });
  });
});

describe('property 3: every small change of a valid proof is refused', () => {
  it.each(BASES.map((a) => [kind(a), a] as const))(
    '%s: every bit of every byte',
    async (_kind, a) => {
      const original = fromHex(a.borsh_hex);
      const tally = new Map<string, number>();
      const verified: string[] = [];
      for (let at = 0; at < original.length; at++) {
        for (let bit = 0; bit < 8; bit++) {
          const changed = Uint8Array.from(original);
          changed[at]! ^= 1 << bit;
          const result = await verifyPasskeyProof(textOf(changed), CTX);
          if (result.ok) verified.push(`byte ${at} bit ${bit}: verified as ${result.proof.sub === a.expect.sub ? 'THE SAME identity' : 'another identity'}`);
          else tally.set(result.code, (tally.get(result.code) ?? 0) + 1);
        }
      }
      // Stronger than "never the same identity": nothing verifies at all.
      expect(verified).toEqual([]);
      expect([...tally.values()].reduce((x, y) => x + y, 0)).toBe(original.length * 8);
      // The changes reached every check, the signature's included.
      for (const code of ['proof_version', 'proof_form', 'client_data_challenge', 'signature_invalid', 'reserved_not_zero', 'aud_invalid']) expect(tally.has(code), code).toBe(true);
      expect(tally.get('reserved_not_zero')).toBe(32 * 8);
      if (a.form === 'ordinary') expect(tally.get('no_record')).toBe(64 * 8);
    },
  );

  it.each(BASES.map((a) => [kind(a), a] as const))(
    '%s: every character of the text changed, dropped or doubled',
    async (_kind, a) => {
      const rng = generator(SEED + 3);
      const body = a.proof.slice('passkey:'.length);
      const verified: string[] = [];
      const tryText = async (what: string, text: string) => {
        if (text === a.proof) return;
        const result = await verifyPasskeyProof(text, CTX);
        if (result.ok) verified.push(what);
      };
      for (let at = 0; at < body.length; at++) {
        let other = rng.pick([...ALPHABET]);
        while (other === body[at]) other = rng.pick([...ALPHABET]);
        await tryText(`character ${at} → ${other}`, `passkey:${body.slice(0, at)}${other}${body.slice(at + 1)}`);
        // The whole text is 4 characters per 3 bytes, so a dropped or doubled character moves every later bit.
        if (at % 7 === 0) {
          await tryText(`character ${at} dropped`, `passkey:${body.slice(0, at)}${body.slice(at + 1)}`);
          await tryText(`character ${at} doubled`, `passkey:${body.slice(0, at)}${body[at]}${body.slice(at)}`);
        }
      }
      for (const [what, text] of [
        ['padding', `${a.proof}=`],
        ['a trailing space', `${a.proof} `],
        ['a trailing newline', `${a.proof}\n`],
        ['a leading space', ` ${a.proof}`],
        ['upper-case prefix', `PASSKEY:${body}`],
        ['the prefix twice', `passkey:${a.proof}`],
        ['standard base64 alphabet', `passkey:${body.replace(/-/gu, '+').replace(/_/gu, '/')}`],
        ['no prefix', body],
      ] as const) {
        await tryText(what, text);
      }
      expect(verified).toEqual([]);
    },
  );

  it('several changes at once: bytes set, dropped, added, copied, and length fields rewritten', async () => {
    const rng = generator(SEED + 4);
    const verified: string[] = [];
    for (let round = 0; round < 1500 * ROUNDS; round++) {
      const a = rng.pick(BASES);
      const original = fromHex(a.borsh_hex);
      let bytes = Array.from(original);
      for (let i = rng.int(1, 4); i > 0; i--) {
        const at = rng.int(0, Math.max(0, bytes.length - 1));
        switch (rng.int(0, 5)) {
          case 0:
            bytes[at] = rng.int(0, 255);
            break;
          case 1:
            bytes.splice(at, rng.int(1, 8));
            break;
          case 2:
            bytes.splice(at, 0, ...rng.bytes(rng.int(1, 8)));
            break;
          case 3: {
            const from = rng.int(0, Math.max(0, bytes.length - 1));
            bytes.splice(at, 0, ...bytes.slice(from, from + rng.int(1, 64)));
            break;
          }
          case 4:
            // A little-endian u32 written over four bytes: lengths that are zero, too large, or just off by one.
            bytes.splice(at, 4, ...[rng.pick([0, 1, 36, 37, 64, 65, 128, 129, 256, 512, 513, 1024, 1025, 0xffffffff]), 0, 0, 0].map((v, i) => (i === 0 ? v & 0xff : (v as number) >>> 8) & 0xff));
            break;
          default:
            bytes = bytes.slice(0, rng.int(0, bytes.length));
        }
      }
      const changed = Uint8Array.from(bytes);
      if (bytesEqual(changed, original)) continue;
      const result = await verifyPasskeyProof(textOf(changed), CTX);
      if (result.ok) verified.push(`seed ${SEED + 4} round ${round}`);
    }
    expect(verified).toEqual([]);
  });
});

describe('property 4: no input makes a parser throw', () => {
  it('the proof parser and the verifier, on random bytes and random text', async () => {
    const rng = generator(SEED + 5);
    const heads = ['', '01', '0100', '010001', '010002', '0101', '02', '0102', '010003'];
    for (let round = 0; round < 3000 * ROUNDS; round++) {
      const bytes = Uint8Array.of(...fromHex(rng.pick(heads)), ...rng.bytes(rng.pick([0, 1, 40, 150, 400, rng.int(0, 3200)])));
      const decoded = decodePasskeyProofBytes(bytes);
      expect(typeof decoded.ok).toBe('boolean');
      if (round % 10 === 0) {
        const result = await verifyPasskeyProof(textOf(bytes), CTX);
        expect(result.ok).toBe(false);
      }
    }
    for (let round = 0; round < 500 * ROUNDS; round++) {
      const text = String.fromCharCode(...Array.from({ length: rng.int(0, 200) }, () => rng.pick([rng.int(0, 127), rng.int(0, 0xffff), ALPHABET.charCodeAt(rng.int(0, 63))])));
      for (const t of [text, `passkey:${text}`]) {
        expect(decodePasskeyProof(t).ok).toBe(false);
        expect((await verifyPasskeyProof(t, CTX)).ok).toBe(false);
      }
    }
    for (const odd of [undefined, null, 42, {}, [], new Uint8Array(4)]) {
      expect(decodePasskeyProof(odd as unknown as string).ok).toBe(false);
      expect((await verifyPasskeyProof(odd as unknown as string, CTX)).ok).toBe(false);
    }
    // Longer than the limit is refused before it is read.
    expect(decodePasskeyProof(`passkey:${'A'.repeat(4089)}`)).toEqual({ ok: false, code: 'text_too_long' });
    expect(decodePasskeyProof(`passkey:${'A'.repeat(4088)}`).ok).toBe(false);
  });

  it('the authenticator data and the key forms, on random bytes', () => {
    const rng = generator(SEED + 6);
    for (let round = 0; round < 2000 * ROUNDS; round++) {
      const data = rng.bytes(rng.pick([0, 36, 37, 38, 512, 513, rng.int(0, 600)]));
      if (rng.next() < 0.5 && data.length >= 32) data.set(sha256(utf8(rng.pick(ORIGINS).rpId)));
      const checked = checkAuthData(data, rng.pick([...ORIGINS.map((o) => o.origin), 'https://other.example', '']), ORIGINS);
      expect(typeof checked.ok).toBe('boolean');
      const key = rng.bytes(rng.pick([0, 32, 33, 34, 65, 266, 267, 268, rng.int(0, 300)]));
      if (key.length > 0 && rng.next() < 0.7) key[0] = rng.pick([2, 3, 4, 0]);
      for (const alg of [PASSKEY_ALG_ES256, PASSKEY_ALG_RS256, rng.int(-3, 300)]) {
        const problem = passkeyKeyProblem(alg, key);
        // The sub exists exactly when the form is accepted.
        expect(codeOf(() => passkeySub(alg, key))).toBe(problem ?? 'ok');
      }
    }
  });

  it('the DER conversion and the SubjectPublicKeyInfo reader, on random and nearly-valid bytes', () => {
    const rng = generator(SEED + 7);
    const ders = V.der_to_raw.filter((c) => c.raw !== undefined).map((c) => fromHex(c.der));
    const spkis = V.spki_to_key.filter((c) => c.public_key !== undefined).map((c) => fromHex(c.spki));
    const scramble = (base: Uint8Array): Bytes => {
      const out = Array.from(base);
      for (let i = rng.int(1, 3); i > 0; i--) {
        const at = rng.int(0, Math.max(0, out.length - 1));
        const how = rng.int(0, 2);
        if (how === 0) out[at] = rng.int(0, 255);
        else if (how === 1) out.splice(at, 1);
        else out.splice(at, 0, rng.int(0, 255));
      }
      return Uint8Array.from(out);
    };
    let converted = 0;
    for (let round = 0; round < 4000 * ROUNDS; round++) {
      const der = rng.next() < 0.2 ? rng.bytes(rng.int(0, 80)) : scramble(rng.pick(ders));
      let raw: Bytes | null = null;
      const code = codeOf(() => (raw = es256DerToRaw(der)));
      expect(['ok', 'sig_der', 'sig_range']).toContain(code);
      if (raw !== null) {
        converted++;
        // What comes out is always in the proof's form, and is this DER's r and s (noble reads strict DER too).
        expect(es256SigProblem(raw)).toBeNull();
        const viaNoble = p256.Signature.fromDER(der);
        const low = viaNoble.s > P256_HALF_N ? P256_N - viaNoble.s : viaNoble.s;
        expect(toHex(raw)).toBe(toHex(Uint8Array.of(...bigIntToBytes(viaNoble.r, 32), ...bigIntToBytes(low, 32))));
      }
      const spki = rng.next() < 0.2 ? rng.bytes(rng.pick([0, 91, 294, rng.int(0, 400)])) : scramble(rng.pick(spkis));
      let read: { alg: PasskeyAlg; key: Bytes } | null = null;
      const spkiCode = codeOf(() => (read = passkeyKeyFromSpki(spki)));
      if (read !== null) expect(passkeyKeyProblem((read as { alg: PasskeyAlg; key: Bytes }).alg, (read as { alg: PasskeyAlg; key: Bytes }).key)).toBeNull();
      else expect(spkiCode).not.toBe('ok');
    }
    expect(converted).toBeGreaterThan(100);
  });

  it('finding keys from random signatures: 0 to 4 candidates, each of which verifies', async () => {
    const rng = generator(SEED + 8);
    const counts = new Map<number, number>();
    for (let round = 0; round < 60 * ROUNDS; round++) {
      const sig = randomEs256Sig(rng);
      const message = rng.bytes(rng.int(0, 100));
      const keys = recoverEs256Keys(sig, message);
      counts.set(keys.length, (counts.get(keys.length) ?? 0) + 1);
      expect(new Set(keys.map(toHex)).size).toBe(keys.length);
      for (const key of keys) {
        expect(passkeyKeyProblem(PASSKEY_ALG_ES256, key)).toBeNull();
        expect(verifyEs256(key, message, sig), `seed ${SEED + 8} round ${round}`).toBe(true);
      }
    }
    // About half of all r are the X of a curve point (2 candidates); the rest have none.
    expect(counts.get(2)).toBeGreaterThan(10);
    expect(counts.get(0)).toBeGreaterThan(10);
    expect([...counts.keys()].every((n) => n === 0 || n === 2 || n === 4)).toBe(true);
  });
});

describe('property 5: the JSON scanner against JSON.parse', () => {
  const KNOWN = ['type', 'challenge', 'origin', 'crossOrigin', 'topOrigin'];
  const lax = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  /** A random JSON value as text, `depth` levels of nesting used so far. */
  function value(rng: Rng, depth: number, maxDepth: number): string {
    const leaf = depth >= maxDepth;
    switch (rng.int(0, leaf ? 5 : 8)) {
      case 0:
        return 'null';
      case 1:
        return rng.pick(['true', 'false']);
      case 2:
        return rng.pick(['0', '-0', '1', '-12', '3.25', '1e5', '1E-5', '-0.0e+0', '123456789012345678901234567890', '0.1']);
      case 3:
      case 4:
      case 5:
        return string(rng);
      case 6:
        return `[${Array.from({ length: rng.int(0, 3) }, () => ws(rng) + value(rng, depth + 1, maxDepth) + ws(rng)).join(',')}]`;
      default:
        return `{${Array.from({ length: rng.int(0, 3) }, () => `${ws(rng)}${rng.next() < 0.3 ? JSON.stringify(rng.pick(KNOWN)) : string(rng)}${ws(rng)}:${ws(rng)}${value(rng, depth + 1, maxDepth)}${ws(rng)}`).join(',')}}`;
    }
  }
  const ws = (rng: Rng): string => rng.pick(['', '', '', ' ', '\n', '\t', '\r', ' \n ']);
  function string(rng: Rng): string {
    let out = '"';
    for (let i = rng.int(0, 8); i > 0; i--) {
      out += rng.pick(['a', 'Z', '9', ' ', '.', '/', '\\/', '\\"', '\\\\', '\\n', '\\t', '\\b', '\\f', '\\r', 'é', '€', '😀', '\\u0041', '\\u00e9', '\\ud83d\\ude00', '\\u0000', 'webauthn.get']);
    }
    return `${out}"`;
  }
  /** The outer object: the known fields, each at most once, among other fields. */
  function document(rng: Rng, maxDepth: number): string {
    const members: string[] = [];
    const known = KNOWN.filter(() => rng.next() < 0.6);
    for (const name of known) {
      const spelled = rng.next() < 0.2 ? `"${[...name].map((ch) => (rng.next() < 0.3 ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}` : ch)).join('')}"` : JSON.stringify(name);
      members.push(`${spelled}${ws(rng)}:${ws(rng)}${value(rng, 1, maxDepth)}`);
    }
    for (let i = rng.int(0, 3); i > 0; i--) members.push(`${string(rng)}:${value(rng, 1, maxDepth)}`);
    // Shuffle.
    for (let i = members.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [members[i], members[j]] = [members[j]!, members[i]!];
    }
    return `${ws(rng)}{${members.map((m) => ws(rng) + m + ws(rng)).join(',')}}${ws(rng)}`;
  }
  /** A document of at most CLIENT_DATA_MAX_BYTES: the first one the generator writes that fits. */
  function documentThatFits(rng: Rng, maxDepth: number): string {
    for (;;) {
      const text = document(rng, maxDepth);
      if (utf8(text).length <= CLIENT_DATA_MAX_BYTES) return text;
    }
  }
  /** A value of at most `limit` bytes, so that a text built around a few of them stays under the size limit. */
  function smallValue(rng: Rng, maxDepth: number, limit = 200): string {
    for (;;) {
      const text = value(rng, 1, maxDepth);
      if (utf8(text).length <= limit) return text;
    }
  }
  const depthOf = (v: unknown): number => (v !== null && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v as object).map(depthOf)) : 0);

  /** What JSON.parse says the scanner should have read, or null when JSON.parse refuses the text. */
  function reference(bytes: Uint8Array): { parsed: Record<string, unknown> } | null {
    let text: string;
    try {
      text = lax.decode(bytes);
    } catch {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? { parsed: parsed as Record<string, unknown> } : null;
    } catch {
      return null;
    }
  }
  /** Whether the scanner accepted `bytes`; every way it can answer is checked against the reference. */
  function agree(bytes: Uint8Array, where: string): boolean {
    const ours = parseClientData(bytes);
    // Over the size limit nothing is read: refused for its size, whatever it holds (a valid document included).
    if (bytes.length > CLIENT_DATA_MAX_BYTES) {
      expect(ours, where).toEqual({ ok: false, code: 'client_data_size' });
      return false;
    }
    if (!ours.ok) {
      expect(['client_data_utf8', 'client_data_json'], where).toContain(ours.code);
      return false;
    }
    const ref = reference(bytes);
    expect(ref, `${where}: accepted what JSON.parse refuses`).not.toBeNull();
    if (!ref) return true;
    const own = (name: string) => Object.prototype.hasOwnProperty.call(ref.parsed, name);
    for (const name of ['type', 'challenge', 'origin'] as const) {
      const field = ours.data[name];
      const expected = !own(name) ? { state: 'absent' } : typeof ref.parsed[name] === 'string' ? { state: 'string', value: ref.parsed[name] } : { state: 'other' };
      expect(field, `${where}: ${name}`).toEqual(expected);
    }
    expect(ours.data.crossOrigin, where).toBe(!own('crossOrigin') ? 'absent' : ref.parsed.crossOrigin === false ? 'false' : 'other');
    expect(ours.data.topOriginPresent, where).toBe(own('topOrigin'));
    expect(depthOf(ref.parsed), where).toBeLessThanOrEqual(CLIENT_DATA_MAX_DEPTH);
    return true;
  }

  it('accepts every document inside the rules, and reads its known fields as JSON.parse does', () => {
    const rng = generator(SEED + 9);
    for (let round = 0; round < 3000 * ROUNDS; round++) {
      const text = documentThatFits(rng, rng.int(1, CLIENT_DATA_MAX_DEPTH));
      expect(agree(utf8(text), `seed ${SEED + 9} round ${round}: ${text}`), `seed ${SEED + 9} round ${round}: ${text}`).toBe(true);
    }
  });

  it('refuses a document over the size limit for its size alone, valid or not', () => {
    const rng = generator(SEED + 13);
    /** `text` with one more field, a string of padding, so that the whole is exactly `target` bytes (null if it can't be). */
    const padded = (text: string, target: number): string | null => {
      const close = text.lastIndexOf('}');
      const head = `${text.slice(0, close)}${/^\s*\{\s*$/u.test(text.slice(0, close)) ? '' : ','}"pad":"`;
      const tail = `"${text.slice(close)}`;
      const room = target - utf8(head).length - utf8(tail).length;
      return room >= 0 ? `${head}${'p'.repeat(room)}${tail}` : null;
    };
    let exact = 0;
    for (let round = 0; round < 300 * ROUNDS; round++) {
      const where = `seed ${SEED + 13} round ${round}`;
      const text = documentThatFits(rng, rng.int(1, CLIENT_DATA_MAX_DEPTH));
      // The same document padded to exactly the limit is read; one byte more, or many, and it is not.
      const full = padded(text, CLIENT_DATA_MAX_BYTES);
      if (full !== null) {
        exact++;
        expect(utf8(full)).toHaveLength(CLIENT_DATA_MAX_BYTES);
        expect(agree(utf8(full), where), where).toBe(true);
      }
      const over = padded(text, CLIENT_DATA_MAX_BYTES + 1 + rng.pick([0, 0, 1, rng.int(0, 300)]))!;
      expect(JSON.parse(over), where).toBeTypeOf('object');
      expect(agree(utf8(over), where), where).toBe(false);
      expect(parseClientData(utf8(over)), where).toEqual({ ok: false, code: 'client_data_size' });
    }
    expect(exact).toBeGreaterThan(250 * ROUNDS);
  });

  it('refuses a document nested deeper than the limit, and one that repeats a known field', () => {
    const rng = generator(SEED + 10);
    const nest = (levels: number): string => '['.repeat(levels) + ']'.repeat(levels);
    // The outer object is level 1, so 7 arrays inside it reach the limit of 8 and 8 pass it.
    expect(parseClientData(utf8(`{"a":${nest(CLIENT_DATA_MAX_DEPTH - 1)}}`)).ok).toBe(true);
    expect(parseClientData(utf8(`{"a":${nest(CLIENT_DATA_MAX_DEPTH)}}`))).toEqual({ ok: false, code: 'client_data_json' });
    expect(parseClientData(utf8(`{"a":${'{"b":'.repeat(CLIENT_DATA_MAX_DEPTH)}1${'}'.repeat(CLIENT_DATA_MAX_DEPTH)}}`))).toEqual({ ok: false, code: 'client_data_json' });
    for (let round = 0; round < 300 * ROUNDS; round++) {
      const name = rng.pick(KNOWN);
      const text = `{${JSON.stringify(name)}:${smallValue(rng, 3)},"x":${smallValue(rng, 3)},${JSON.stringify(name)}:${smallValue(rng, 3)}}`;
      expect(parseClientData(utf8(text)), text).toEqual({ ok: false, code: 'client_data_json' });
      // An unknown field may repeat.
      expect(parseClientData(utf8(`{"x":1,${JSON.stringify(name)}:${smallValue(rng, 3)},"x":2}`)).ok).toBe(true);
    }
  });

  it('accepts nothing JSON.parse refuses: changed, dropped and added bytes, and random bytes', () => {
    const rng = generator(SEED + 11);
    let accepted = 0;
    let tooLong = 0;
    for (let round = 0; round < 6000 * ROUNDS; round++) {
      // Documents come as the generator writes them, the few over the size limit included (refused for their size).
      const bytes = Array.from(rng.next() < 0.1 ? rng.bytes(rng.int(0, 60)) : utf8(document(rng, rng.int(1, 10))));
      for (let i = rng.int(0, 2); i > 0; i--) {
        const at = rng.int(0, Math.max(0, bytes.length - 1));
        const how = rng.int(0, 3);
        if (how === 0) bytes[at] = rng.pick([rng.int(0, 255), 0x22, 0x5c, 0x7b, 0x7d, 0x5b, 0x5d, 0x2c, 0x3a, 0x20, 0x00, 0x30, 0x2d, 0x2e, 0x65, 0xef, 0xbb, 0xbf, 0xed, 0xa0, 0x80]);
        else if (how === 1) bytes.splice(at, 1);
        else if (how === 2) bytes.splice(at, 0, rng.pick([rng.int(0, 255), 0x22, 0x5c, 0x7b, 0x7d, 0x5b, 0x5d, 0x2c, 0x3a, 0x30, 0x0c, 0x0b, 0xa0]));
        else bytes.splice(at, 0, ...utf8(rng.pick(['\\ud800', '\\udc00', '\\u12', '\\x41', '01', '+1', '1.', '.5', 'NaN', 'Infinity', "'a'", '/**/', '//', ',', 'tru', 'nul', '\ufeff', '\u2028', '\u00a0'])));
      }
      if (bytes.length > CLIENT_DATA_MAX_BYTES) tooLong++;
      if (agree(Uint8Array.from(bytes), `seed ${SEED + 11} round ${round}`)) accepted++;
    }
    // Both outcomes were exercised, and nearly every input was short enough to be read at all.
    expect(accepted).toBeGreaterThan(600 * ROUNDS);
    expect(accepted).toBeLessThan(5400 * ROUNDS);
    expect(tooLong).toBeLessThan(60 * ROUNDS);
  });

  it('checkClientData never throws, and accepts only the expected type, challenge and an allowed address', () => {
    const rng = generator(SEED + 12);
    const origins = ORIGINS.map((o) => o.origin);
    const challenge = base64UrlEncode(sha256(utf8('a challenge')));
    for (let round = 0; round < 3000 * ROUNDS; round++) {
      const type = rng.pick(['webauthn.get', 'webauthn.get', 'webauthn.get', 'webauthn.create', 'payment.get', '']);
      const ch = rng.pick([challenge, challenge, challenge, base64UrlEncode(sha256(utf8('another'))), `${challenge}=`, challenge.toLowerCase()]);
      const origin = rng.pick([...origins, ...origins, `${origins[0]}/`, 'https://evil.example', origins[0]!.toUpperCase(), 'null']);
      const cross = rng.pick(['', '', ',"crossOrigin":false', ',"crossOrigin":true', ',"crossOrigin":null', ',"crossOrigin":"false"', ',"crossOrigin":0']);
      const top = rng.pick(['', '', '', `,"topOrigin":"${origins[0]}"`, ',"topOrigin":null']);
      const extra = rng.next() < 0.3 ? `,"x":${smallValue(rng, 4, 600)}` : '';
      const text = `{"type":${JSON.stringify(type)},"challenge":${JSON.stringify(ch)},"origin":${JSON.stringify(origin)}${cross}${top}${extra}}`;
      const result = checkClientData(utf8(text), challenge, origins);
      const good = type === 'webauthn.get' && ch === challenge && origins.includes(origin) && (cross === '' || cross === ',"crossOrigin":false') && top === '';
      expect(result.ok, `seed ${SEED + 12} round ${round}: ${text}`).toBe(good);
      if (result.ok) expect(result.origin).toBe(origin);
    }
  });
});

describe('property 6: a fresh passkey, end to end on a relative clock', () => {
  const origin = ORIGINS[0]!;
  const authData = (flags: number): Bytes => Uint8Array.of(...sha256(utf8(origin.rpId)), flags, 0, 0, 0, 0);
  const clientData = (challenge: Uint8Array): Bytes => utf8(JSON.stringify({ type: 'webauthn.get', challenge: passkeyChallengeText(challenge), origin: origin.origin, crossOrigin: false }));
  /** r ‖ s as WebCrypto signs → DER as an authenticator returns it (noble writes the DER). */
  const toDer = (raw: Uint8Array): Bytes => Uint8Array.from(p256.Signature.fromCompact(raw).toDERRawBytes());

  async function passkey(alg: PasskeyAlg) {
    const pair =
      alg === PASSKEY_ALG_ES256
        ? await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
        : await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' }, false, ['sign', 'verify']);
    const { key } = passkeyKeyFromSpki(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
    const sign = async (message: Uint8Array): Promise<Bytes> => {
      const raw = new Uint8Array(await crypto.subtle.sign(alg === PASSKEY_ALG_ES256 ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', pair.privateKey, Uint8Array.from(message)));
      return alg === PASSKEY_ALG_ES256 ? toDer(raw) : raw;
    };
    return { key, sign };
  }

  it.each([
    ['ES256', PASSKEY_ALG_ES256],
    ['RS256', PASSKEY_ALG_RS256],
  ] as const)('%s: sign up with a registering proof, sign in with an ordinary one, and nobody else can', async (_name, alg) => {
    for (let round = 0; round < (alg === PASSKEY_ALG_ES256 ? 8 : 2); round++) {
      const { key, sign } = await passkey(alg);
      const credentialId = crypto.getRandomValues(new Uint8Array(20 + round));
      const cred = passkeyCred(credentialId);
      const now = Date.now();
      const claims = { aud: 'passkey:s1', expiresAtMs: now + PASSKEY_PROOF_TTL_MS, nonce: crypto.getRandomValues(new Uint8Array(32)) };
      const sub = passkeySub(alg, key);
      // The sub is the identity rule's, computed here with node:crypto.
      expect(sub).toBe(createHash('sha256').update(PASSKEY_SUB_DOMAIN).update(Uint8Array.of(alg)).update(key).digest('hex'));

      // Sign-up: the challenge names the credential id and the key.
      const regClient = clientData(registeringChallenge(claims, { cred, alg, key }));
      const regAuth = authData(0x1d);
      const registering = buildRegisteringProof({ alg, key, claims, assertion: { credentialId, authenticatorData: regAuth, clientDataJSON: regClient, signature: await sign(passkeySignedMessage(regAuth, regClient)) } });
      const ctx = (nowMs: number, stored: boolean): PasskeyVerifyContext => ({ nowMs, origins: ORIGINS, record: (c, k) => (stored && bytesEqual(c, cred) && bytesEqual(k, passkeyKeyId(alg, key)) ? { alg, key } : null) });
      expect(await verifyPasskeyProof(registering, ctx(now, false))).toMatchObject({ ok: true, proof: { sub, form: 'registering', aud: 'passkey:s1', backupEligible: true, backedUp: true } });

      // A later sign-in: the ordinary challenge, verified under the record.
      const later = { ...claims, nonce: crypto.getRandomValues(new Uint8Array(32)) };
      const ordClient = clientData(ordinaryChallenge(later));
      const ordAuth = authData(0x05);
      const ordinary = buildOrdinaryProof({ alg, key, claims: later, assertion: { credentialId, authenticatorData: ordAuth, clientDataJSON: ordClient, signature: await sign(passkeySignedMessage(ordAuth, ordClient)) } });
      expect(await verifyPasskeyProof(ordinary, ctx(now, true))).toMatchObject({ ok: true, proof: { sub, form: 'ordinary', nonce: base64UrlEncode(later.nonce), backupEligible: false } });
      // Without the record there is no sign-in; after its end time, and more than an hour before it, there is none.
      expect(await verifyPasskeyProof(ordinary, ctx(now, false))).toMatchObject({ ok: false, code: 'no_record' });
      expect(await verifyPasskeyProof(ordinary, ctx(claims.expiresAtMs, true))).toMatchObject({ ok: false, code: 'expired' });
      expect(await verifyPasskeyProof(ordinary, ctx(claims.expiresAtMs - 3_600_001, true))).toMatchObject({ ok: false, code: 'expires_too_far' });

      // An ordinary signature can't be sent as a registering proof, nor the other way round.
      const asRegistering = buildRegisteringProof({ alg, key, claims: later, assertion: { credentialId, authenticatorData: ordAuth, clientDataJSON: ordClient, signature: await sign(passkeySignedMessage(ordAuth, ordClient)) } });
      expect(await verifyPasskeyProof(asRegistering, ctx(now, true))).toMatchObject({ ok: false, code: 'client_data_challenge' });
      const asOrdinary = buildOrdinaryProof({ alg, key, claims, assertion: { credentialId, authenticatorData: regAuth, clientDataJSON: regClient, signature: await sign(passkeySignedMessage(regAuth, regClient)) } });
      expect(await verifyPasskeyProof(asOrdinary, ctx(now, true))).toMatchObject({ ok: false, code: 'client_data_challenge' });

      // Another passkey's signature over the same statements is not this passkey's.
      const other = await passkey(alg);
      const forged = buildOrdinaryProof({ alg, key, claims: later, assertion: { credentialId, authenticatorData: ordAuth, clientDataJSON: ordClient, signature: await other.sign(passkeySignedMessage(ordAuth, ordClient)) } });
      expect(await verifyPasskeyProof(forged, ctx(now, true))).toMatchObject({ ok: false, code: 'signature_invalid' });
    }
  });
});
