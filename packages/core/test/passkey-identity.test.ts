// The passkey identity rule is an ADDRESS INPUT (docs/passkey-spec.md "The identity rule", decision 3 of D966): a
// passkey user's `sub`, hence their wallet path and every address, is the hex SHA-256 of "hana-id/passkey-sub/v1" ‖
// alg ‖ key. These tests are the guard: the vectors in test/vectors/passkey-v1.json (scripts/gen-passkey-vectors.mjs,
// an independent implementation on node:crypto) must match the code, and the file must hash to the constant below. A
// failure here means an ADDRESS-CHANGING EDIT: every passkey user's addresses would change. Before the address freeze
// (and before the first real passkey wallet) such an edit must be called out to the Tech Lead; after it, never.
import { p256 } from '@noble/curves/nist';
import { ECDH, createECDH, createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base64UrlEncode, fromHex, sha256, toHex, utf8 } from '../src/bytes.ts';
import * as core from '../src/index.ts';
import { sessionNonce, sessionNoncePreimage } from '../src/layouts.ts';
import { sessionHashOf } from '../src/links.ts';
import {
  PASSKEY_CHALLENGE_DOMAIN,
  PASSKEY_REGISTER_DOMAIN,
  ordinaryChallenge,
  ordinaryChallengePreimage,
  passkeyAud,
  passkeyChallengeText,
  passkeyCred,
  passkeySessionNonce,
  registeringChallenge,
  registeringChallengePreimage,
} from '../src/passkey/challenge.ts';
import { PasskeyError } from '../src/passkey/errors.ts';
import {
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  PASSKEY_PROVIDER,
  PASSKEY_SUB_DOMAIN,
  P256_N,
  P256_P,
  type PasskeyAlg,
  es256KeyFromUncompressed,
  es256Uncompressed,
  isPasskeySub,
  passkeyKeyId,
  passkeyKeyProblem,
  passkeySub,
  rs256Key,
  rs256KeyParts,
} from '../src/passkey/key.ts';
import { contractFixture, readJson, readText } from './helpers.ts';

/** sha256 of test/vectors/passkey-v1.json, byte for byte. */
const VECTORS_SHA256 = '247a681fcc48a8c9c5b2f8985958b8c5caa0fc66bc4d17edfa3a2a02b550566a';

interface Parts {
  parts: [string, string][];
  preimage_hex: string;
}
interface KeyVector extends Parts {
  label: string;
  alg: number;
  public_key: string;
  key_id: string;
  sub: string;
  path_s1_k0: string;
  n?: string;
  e?: string;
}
interface RuleFile {
  version: number;
  provider: string;
  sub_domain: string;
  algs: { es256: number; rs256: number };
  keys: KeyVector[];
  refused_keys: { label: string; alg: number; public_key: string; refusal: string }[];
  challenge_domains: { ordinary: string; registering: string };
  session: Parts & { signer: string; scope_id: string; session_public_key_hex: string; expires_at_ms: number; key_index: number; max_uses: number; salt_hex: string; nonce_hex: string; nonce_b64url: string };
  credential_ids: Record<string, string>;
  challenges: (Parts & { label: string; form: 'ordinary' | 'registering'; challenge_hex: string; challenge_b64url: string })[];
}

const TEXT = readText('vectors/passkey-v1.json');
const V = JSON.parse(TEXT) as RuleFile;
const joined = (p: Parts): string => p.parts.map(([, hex]) => hex).join('');
const part = (p: Parts, start: string): string => p.parts.find(([label]) => label.startsWith(start))![1];
const codeOf = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    if (e instanceof PasskeyError) return e.code;
    throw e;
  }
  return 'ok';
};

describe('passkey identity rule guard', () => {
  it('the pinned vectors file is unchanged (address-changing edit otherwise)', () => {
    expect(toHex(sha256(utf8(TEXT))), 'address-changing edit: test/vectors/passkey-v1.json changed').toBe(VECTORS_SHA256);
  });

  it('the constants of the rule are unchanged (address-changing edit otherwise)', () => {
    const constants = { provider: PASSKEY_PROVIDER, domain: PASSKEY_SUB_DOMAIN, es256: PASSKEY_ALG_ES256, rs256: PASSKEY_ALG_RS256 };
    expect(constants, 'address-changing edit: the identity rule constants changed').toEqual({ provider: 'passkey', domain: 'hana-id/passkey-sub/v1', es256: 1, rs256: 2 });
    expect(utf8(PASSKEY_SUB_DOMAIN)).toHaveLength(22);
    expect(V.provider).toBe(PASSKEY_PROVIDER);
    expect(V.sub_domain).toBe(PASSKEY_SUB_DOMAIN);
    expect(V.algs).toEqual({ es256: PASSKEY_ALG_ES256, rs256: PASSKEY_ALG_RS256 });
    expect(V.version).toBe(1);
  });

  it.each(V.keys.map((k) => [k.label, k] as const))('sub of %s (address-changing edit otherwise)', (_label, k) => {
    const key = fromHex(k.public_key);
    expect(passkeyKeyProblem(k.alg, key)).toBeNull();
    expect(passkeySub(k.alg, key), `address-changing edit: the sub of "${k.label}" changed`).toBe(k.sub);
    expect(toHex(passkeyKeyId(k.alg, key))).toBe(k.key_id);
    // The vector spells the preimage out part by part: the domain, one algorithm byte, the key, nothing else.
    expect(k.preimage_hex).toBe(joined(k));
    expect(k.parts.map(([, hex]) => hex)).toEqual([toHex(utf8(PASSKEY_SUB_DOMAIN)), toHex(Uint8Array.of(k.alg)), k.public_key]);
    expect(k.sub).toBe(createHash('sha256').update(fromHex(k.preimage_hex)).digest('hex'));
    // 64 lowercase hex characters, valid as a `sub` (no '#', at most 255 bytes), and the path is the usual four parts.
    expect(isPasskeySub(k.sub)).toBe(true);
    expect(k.sub).toMatch(/^[0-9a-f]{64}$/u);
    expect(k.path_s1_k0).toBe(`s1#${PASSKEY_PROVIDER}#${k.sub}#0`);
    expect(k.path_s1_k0.split('#')).toHaveLength(4);
  });

  it('covers both algorithms, both parities of Y, and gives every key its own sub', () => {
    const es = V.keys.filter((k) => k.alg === PASSKEY_ALG_ES256);
    const rs = V.keys.filter((k) => k.alg === PASSKEY_ALG_RS256);
    expect(es.length).toBeGreaterThanOrEqual(5);
    expect(rs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(es.map((k) => k.public_key.slice(0, 2)))).toEqual(new Set(['02', '03']));
    expect(new Set(V.keys.map((k) => k.sub)).size).toBe(V.keys.length);
    // The two keys that share an X (the two parities of Y) are two identities.
    const sameX = es.filter((k) => es.some((o) => o !== k && o.public_key.slice(2) === k.public_key.slice(2)));
    expect(sameX).toHaveLength(2);
    expect(sameX[0]!.sub).not.toBe(sameX[1]!.sub);
    for (const k of rs) {
      expect(fromHex(k.public_key)).toHaveLength(267);
      expect(k.public_key).toBe(`00010000${k.n}03000000${k.e}`);
      expect(k.e).toBe('010001');
    }
  });

  it.each(V.refused_keys.map((k) => [k.label, k] as const))('refuses %s', (_label, k) => {
    const key = fromHex(k.public_key);
    expect(passkeyKeyProblem(k.alg, key)).toBe(k.refusal);
    expect(codeOf(() => passkeySub(k.alg, key))).toBe(k.refusal);
    expect(codeOf(() => passkeyKeyId(k.alg, key))).toBe(k.refusal);
  });

  it('refuses every form the spec lists', () => {
    const labels = V.refused_keys.map((k) => k.label).join('\n');
    for (const needle of [
      'X is the field prime',
      'no curve point has X',
      'point at infinity',
      'uncompressed key',
      'hybrid key',
      'leading zero byte',
      'even modulus',
      '2047-bit',
      '2049-bit',
      '00 01 00 01',
    ]) {
      expect(labels, needle).toContain(needle);
    }
  });

  it('a refused form that would reduce to a key on the curve is that key written a second way', () => {
    // X + p, reduced, is a key in the accepted list: accepting both spellings would give one passkey two subs.
    const second = V.refused_keys.filter((k) => k.label.includes('second form'));
    expect(second.length).toBeGreaterThan(0);
    for (const k of second) {
      const x = BigInt(`0x${k.public_key.slice(2)}`);
      expect(x >= P256_P).toBe(true);
      const reduced = `${k.public_key.slice(0, 2)}${(x - P256_P).toString(16).padStart(64, '0')}`;
      expect(V.keys.some((good) => good.public_key === reduced)).toBe(true);
    }
  });
});

describe('passkey key forms against other implementations', () => {
  // A deterministic stream of 32-byte values (no clock, no randomness: a failure is reproducible).
  const stream = (label: string, count: number) => Array.from({ length: count }, (_, i) => sha256(utf8(`${label} ${i}`)));

  it('agrees with noble and OpenSSL on which compressed points are keys', () => {
    let on = 0;
    let off = 0;
    for (const x of stream('passkey key form', 400)) {
      for (const prefix of [0x02, 0x03]) {
        const key = Uint8Array.of(prefix, ...x);
        const ours = passkeyKeyProblem(PASSKEY_ALG_ES256, key);
        let noble = true;
        try {
          p256.ProjectivePoint.fromHex(key).assertValidity();
        } catch {
          noble = false;
        }
        let openssl = true;
        try {
          ECDH.convertKey(key, 'prime256v1', undefined, undefined, 'uncompressed');
        } catch {
          openssl = false;
        }
        expect(noble).toBe(openssl);
        expect(ours === null).toBe(openssl);
        if (ours === null) on++;
        else {
          off++;
          expect(BigInt(`0x${toHex(x)}`) >= P256_P ? 'key_range' : 'key_not_on_curve').toBe(ours);
        }
      }
    }
    // About half of all X are on the curve.
    expect(on).toBeGreaterThan(200);
    expect(off).toBeGreaterThan(200);
  });

  it('decompresses to the point OpenSSL and noble give, and compresses back', () => {
    for (const d of stream('passkey private key', 40)) {
      const ecdh = createECDH('prime256v1');
      ecdh.setPrivateKey(d);
      const uncompressed = new Uint8Array(ecdh.getPublicKey());
      const compressed = new Uint8Array(ecdh.getPublicKey(null, 'compressed'));
      expect(toHex(es256Uncompressed(compressed))).toBe(toHex(uncompressed));
      expect(toHex(es256KeyFromUncompressed(uncompressed))).toBe(toHex(compressed));
      expect(toHex(p256.getPublicKey(d, true))).toBe(toHex(compressed));
    }
  });

  it('knows the curve it checks: the field prime, the order and the base point', () => {
    expect(P256_P).toBe(p256.CURVE.Fp.ORDER);
    expect(P256_N).toBe(p256.CURVE.n);
    const base = p256.ProjectivePoint.BASE.toRawBytes(true);
    expect(passkeyKeyProblem(PASSKEY_ALG_ES256, base)).toBeNull();
    expect(V.keys.some((k) => k.public_key === toHex(base))).toBe(true);
  });

  it('refuses every length but 33 for ES256 and 267 for RS256, and every first byte but 0x02 and 0x03', () => {
    const es = fromHex(V.keys[0]!.public_key);
    const rs = fromHex(V.keys.find((k) => k.alg === PASSKEY_ALG_RS256)!.public_key);
    for (let length = 0; length <= 70; length++) {
      if (length !== 33) expect(passkeyKeyProblem(PASSKEY_ALG_ES256, new Uint8Array(length).fill(2))).toBe('key_length');
    }
    for (let first = 0; first < 256; first++) {
      const key = Uint8Array.from(es);
      key[0] = first;
      const problem = passkeyKeyProblem(PASSKEY_ALG_ES256, key);
      if (first === 0x02 || first === 0x03) expect(problem).toBeNull();
      else expect(problem).toBe('key_prefix');
    }
    for (const length of [0, 1, 3, 4, 33, 259, 260, 263, 264, 266, 268, 300, 523]) {
      const key = new Uint8Array(length);
      key.set(rs.subarray(0, Math.min(length, rs.length)));
      expect(passkeyKeyProblem(PASSKEY_ALG_RS256, key), String(length)).not.toBeNull();
    }
    for (const alg of [0, 3, 4, 255, -7, -257, 1.5, Number.NaN]) expect(passkeyKeyProblem(alg, es)).toBe('proof_alg');
  });

  it('every single-bit change of an RSA key is another identity or refused, never the same sub', () => {
    const k = V.keys.find((v) => v.alg === PASSKEY_ALG_RS256)!;
    const key = fromHex(k.public_key);
    let refused = 0;
    for (let bit = 0; bit < key.length * 8; bit++) {
      const changed = Uint8Array.from(key);
      changed[bit >> 3]! ^= 1 << (bit & 7);
      if (passkeyKeyProblem(PASSKEY_ALG_RS256, changed) === null) expect(passkeySub(PASSKEY_ALG_RS256, changed)).not.toBe(k.sub);
      else refused++;
    }
    // Both length prefixes (64 bits), the exponent (24), the modulus' top bit and its lowest bit.
    expect(refused).toBe(64 + 24 + 2);
  });

  it('builds and splits the RS256 form', () => {
    const k = V.keys.find((v) => v.alg === PASSKEY_ALG_RS256)!;
    const built = rs256Key(fromHex(k.n!), fromHex(k.e!));
    expect(toHex(built)).toBe(k.public_key);
    const { n, e } = rs256KeyParts(built);
    expect(toHex(n)).toBe(k.n);
    expect(toHex(e)).toBe(k.e);
    expect(codeOf(() => rs256Key(fromHex(`00${k.n}`), fromHex(k.e!)))).toBe('rsa_modulus_size');
    expect(codeOf(() => rs256Key(fromHex(k.n!), fromHex('00010001')))).toBe('rsa_exponent');
  });

  it('the same key under the other algorithm byte is refused, and the algorithm byte is in the hash', () => {
    const es = V.keys.find((v) => v.alg === PASSKEY_ALG_ES256)!;
    const key = fromHex(es.public_key);
    expect(passkeyKeyProblem(PASSKEY_ALG_RS256, key)).not.toBeNull();
    // What the sub would be without the algorithm byte, or with the other one, is not the sub.
    expect(toHex(sha256(Uint8Array.of(...utf8(PASSKEY_SUB_DOMAIN), ...key)))).not.toBe(es.sub);
    expect(toHex(sha256(Uint8Array.of(...utf8(PASSKEY_SUB_DOMAIN), PASSKEY_ALG_RS256, ...key)))).not.toBe(es.sub);
  });
});

describe('passkey challenges', () => {
  const S = V.session;
  const session = { signer: S.signer, scopeId: S.scope_id, sessionPublicKey: fromHex(S.session_public_key_hex), expiresAtMs: S.expires_at_ms, keyIndex: S.key_index, maxUses: S.max_uses, salt: fromHex(S.salt_hex) };

  it('the two domain strings are 18 and 27 bytes', () => {
    expect(PASSKEY_CHALLENGE_DOMAIN).toBe(V.challenge_domains.ordinary);
    expect(PASSKEY_REGISTER_DOMAIN).toBe(V.challenge_domains.registering);
    expect(utf8(PASSKEY_CHALLENGE_DOMAIN)).toHaveLength(18);
    expect(utf8(PASSKEY_REGISTER_DOMAIN)).toHaveLength(27);
  });

  it("a sign-in's nonce is the existing session nonce before base64url: no existing preimage changes", () => {
    expect(toHex(sessionNoncePreimage(session))).toBe(S.preimage_hex);
    expect(S.preimage_hex).toBe(joined(S));
    expect(toHex(passkeySessionNonce(session))).toBe(S.nonce_hex);
    expect(toHex(sessionHashOf(session))).toBe(S.nonce_hex);
    expect(base64UrlEncode(passkeySessionNonce(session))).toBe(sessionNonce(session));
    expect(S.nonce_b64url).toBe(sessionNonce(session));
    // The same session as the contract's own worked example (contracts/hana-signer/src/test_fixture.json).
    expect(S.nonce_b64url).toBe(contractFixture().layouts.session_nonce!.nonce);
  });

  it.each(V.challenges.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    const aud = new TextDecoder().decode(fromHex(part(c, 'borsh(aud')).subarray(4));
    const expires = Number(new DataView(fromHex(part(c, 'expires_at_ms')).buffer).getBigUint64(0, true));
    const claims = { aud, expiresAtMs: expires, nonce: fromHex(part(c, 'nonce')), reserved: fromHex(part(c, 'reserved')) };
    expect(c.preimage_hex).toBe(joined(c));
    if (c.form === 'ordinary') {
      expect(toHex(ordinaryChallengePreimage(claims))).toBe(c.preimage_hex);
      expect(toHex(ordinaryChallenge(claims))).toBe(c.challenge_hex);
      expect(passkeyChallengeText(ordinaryChallenge(claims))).toBe(c.challenge_b64url);
      // `reserved` left out is 32 zero bytes.
      expect(toHex(ordinaryChallenge({ aud, expiresAtMs: expires, nonce: claims.nonce }))).toBe(c.challenge_hex);
    } else {
      const alg = fromHex(part(c, 'alg'))[0] as PasskeyAlg;
      const reg = { cred: fromHex(part(c, 'cred')), alg, key: fromHex(part(c, 'key')) };
      expect(toHex(registeringChallengePreimage(claims, reg))).toBe(c.preimage_hex);
      expect(toHex(registeringChallenge(claims, reg))).toBe(c.challenge_hex);
      expect(passkeyChallengeText(registeringChallenge(claims, reg))).toBe(c.challenge_b64url);
      // The registering preimage is the ordinary one's fields under its own domain, then cred ‖ alg ‖ key.
      const ordinary = toHex(ordinaryChallengePreimage(claims)).slice(2 * PASSKEY_CHALLENGE_DOMAIN.length);
      expect(c.preimage_hex).toBe(`${toHex(utf8(PASSKEY_REGISTER_DOMAIN))}${ordinary}${toHex(reg.cred)}${toHex(Uint8Array.of(alg))}${toHex(reg.key)}`);
    }
    expect(c.challenge_hex).toBe(createHash('sha256').update(fromHex(c.preimage_hex)).digest('hex'));
    expect(c.challenge_b64url).toHaveLength(43);
    expect(toHex(fromHex(part(c, 'reserved')))).toBe('00'.repeat(32));
  });

  it('covers both forms for both algorithms, and no two challenges are equal', () => {
    expect(V.challenges.filter((c) => c.form === 'ordinary').length).toBeGreaterThanOrEqual(2);
    const registering = V.challenges.filter((c) => c.form === 'registering');
    expect(new Set(registering.map((c) => part(c, 'alg')))).toEqual(new Set(['01', '02']));
    expect(new Set(V.challenges.map((c) => c.challenge_hex)).size).toBe(V.challenges.length);
  });

  it('cred is the SHA-256 of the credential id; the audience of an app is passkey:<scope>', () => {
    const id = fromHex(V.credential_ids.es256_1!);
    const registering = V.challenges.find((c) => c.label === 'registering, ES256 test key 1')!;
    expect(toHex(passkeyCred(id))).toBe(part(registering, 'cred'));
    expect(toHex(passkeyCred(id))).toBe(createHash('sha256').update(id).digest('hex'));
    expect(passkeyAud('s1')).toBe('passkey:s1');
    expect(codeOf(() => passkeyCred(new Uint8Array(0)))).toBe('input_invalid');
    expect(codeOf(() => passkeyCred(new Uint8Array(1024)))).toBe('input_invalid');
    expect(passkeyCred(new Uint8Array(1023))).toHaveLength(32);
  });

  it('every claim, the form, the credential id, the algorithm and the key change the challenge', () => {
    const c = { aud: 'passkey:s1', expiresAtMs: 1_800_000_600_000, nonce: new Uint8Array(32).fill(1) };
    const key = fromHex(V.keys[0]!.public_key);
    const other = fromHex(V.keys[1]!.public_key);
    const reg = { cred: new Uint8Array(32).fill(2), alg: PASSKEY_ALG_ES256, key } as const;
    const all = [
      ordinaryChallenge(c),
      ordinaryChallenge({ ...c, aud: 'passkey:s2' }),
      ordinaryChallenge({ ...c, aud: 'hana-home' }),
      ordinaryChallenge({ ...c, expiresAtMs: c.expiresAtMs + 1 }),
      ordinaryChallenge({ ...c, nonce: new Uint8Array(32).fill(3) }),
      ordinaryChallenge({ ...c, reserved: new Uint8Array(32).fill(1) }),
      registeringChallenge(c, reg),
      registeringChallenge(c, { ...reg, cred: new Uint8Array(32).fill(4) }),
      registeringChallenge(c, { ...reg, key: other }),
      registeringChallenge({ ...c, aud: 'passkey:s2' }, reg),
      registeringChallenge({ ...c, reserved: new Uint8Array(32).fill(1) }, reg),
    ].map(toHex);
    expect(new Set(all).size).toBe(all.length);
  });

  it('refuses a malformed claim or key', () => {
    const c = { aud: 'passkey:s1', expiresAtMs: 1, nonce: new Uint8Array(32) };
    const key = fromHex(V.keys[0]!.public_key);
    expect(codeOf(() => ordinaryChallenge({ ...c, aud: '' }))).toBe('aud_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, aud: 'a'.repeat(129) }))).toBe('aud_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, aud: 'é'.repeat(65) }))).toBe('aud_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, aud: 'bad\ud800' }))).toBe('aud_invalid');
    expect(ordinaryChallenge({ ...c, aud: 'a'.repeat(128) })).toHaveLength(32);
    expect(codeOf(() => ordinaryChallenge({ ...c, nonce: new Uint8Array(31) }))).toBe('input_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, reserved: new Uint8Array(33) }))).toBe('input_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, expiresAtMs: -1 }))).toBe('input_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, expiresAtMs: 2 ** 53 }))).toBe('input_invalid');
    expect(codeOf(() => ordinaryChallenge({ ...c, expiresAtMs: 1.5 }))).toBe('input_invalid');
    expect(codeOf(() => registeringChallenge(c, { cred: new Uint8Array(31), alg: PASSKEY_ALG_ES256, key }))).toBe('input_invalid');
    expect(codeOf(() => registeringChallenge(c, { cred: new Uint8Array(32), alg: PASSKEY_ALG_RS256, key }))).toBe('rsa_modulus_size');
    expect(codeOf(() => registeringChallenge(c, { cred: new Uint8Array(32), alg: PASSKEY_ALG_ES256, key: key.subarray(1) }))).toBe('key_length');
    expect(codeOf(() => passkeyChallengeText(new Uint8Array(31)))).toBe('input_invalid');
  });
});

describe('passkey code is internal for now', () => {
  it('is not in the root entry or in the published exports; inside this repository it is `@hana-id/core/passkey`, from source (D972: the API verifies proofs with it)', () => {
    for (const name of ['passkeySub', 'passkeyKeyId', 'verifyPasskeyProof', 'ordinaryChallenge', 'registeringChallenge', 'PASSKEY_PROVIDER', 'encodePasskeyProof']) {
      expect(name in core, name).toBe(false);
    }
    const pkg = readJson<{ exports: Record<string, string>; publishConfig: { exports: Record<string, unknown> } }>('../package.json');
    // One workspace entry, the source itself (apps in this repository only): the published package has none.
    expect(Object.entries(pkg.exports).filter(([k]) => k.includes('passkey'))).toEqual([['./passkey', './src/passkey/index.ts']]);
    expect(JSON.stringify(pkg.publishConfig)).not.toMatch(/passkey/u);
    expect(Object.keys(pkg.publishConfig.exports).some((k) => k.includes('passkey'))).toBe(false);
    expect(readText('../src/index.ts')).not.toMatch(/passkey/u);
  });

  it('is not in the published build, and nothing else in src/ imports it', () => {
    expect(readText('../tsconfig.build.json')).toMatch(/"exclude": \["src\/passkey"(?:, "[^"]+")*\]/u);
    const outside = readdirSync(new URL('../src', import.meta.url), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.startsWith('passkey/'));
    expect(outside.length).toBeGreaterThan(50);
    for (const file of outside) expect(readText(`../src/${file}`), file).not.toMatch(/from '[^']*\/passkey\//u);
  });
});
