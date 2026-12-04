// The passkey signature checks against Project Wycheproof (https://github.com/C2SP/wycheproof, Apache-2.0): the
// trimmed files under test/vectors/wycheproof/ (scripts/gen-passkey-wycheproof.mjs says what was changed and how each
// `expect` was computed, with no part of src/). The contract's P-256 and RSA checks read the same files.
import { p256 } from '@noble/curves/nist';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base64UrlEncode, fromHex, sha256, toHex } from '../src/bytes.ts';
import { PasskeyError } from '../src/passkey/errors.ts';
import { PASSKEY_ALG_ES256, PASSKEY_ALG_RS256, es256Uncompressed, passkeyKeyProblem, passkeySub, rs256Key, rs256KeyParts } from '../src/passkey/key.ts';
import { decodePasskeyProof } from '../src/passkey/proof.ts';
import { es256DerToRaw, es256LowS, es256SigProblem, passkeySignedMessage, verifyEs256, verifyRs256 } from '../src/passkey/signature.ts';
import { readJson, readText } from './helpers.ts';

interface Case {
  tc_id: number;
  comment: string;
  flags: string[];
  msg: string;
  sig: string;
  result: 'valid' | 'invalid' | 'acceptable';
  expect: 'accept' | 'refuse';
  narrowed?: string;
  refusal?: string;
  raw?: string;
}
interface File<G> {
  source: string;
  commit: string;
  licence: string;
  changes: string;
  upstream_sha256: string;
  counts: Record<string, number>;
  groups: (G & { tests: Case[] })[];
}

const P1363 = readJson<File<{ public_key: string }>>('vectors/wycheproof/ecdsa-p256-sha256-p1363.json');
const DER = readJson<File<{ public_key: string }>>('vectors/wycheproof/ecdsa-p256-sha256-der.json');
const RSA = readJson<File<{ n: string; e: string; key_refusal?: string }>>('vectors/wycheproof/rsa-2048-sha256-pkcs1v15.json');
const casesOf = <G>(f: File<G>) => f.groups.flatMap((g) => g.tests.map((t) => ({ g, t })));
const ALL: File<object>[] = [P1363, DER, RSA];

describe('Wycheproof files', () => {
  it('say where they come from, under which licence, and that they are modified', () => {
    for (const f of ALL) {
      expect(f.source).toBe('https://github.com/C2SP/wycheproof');
      expect(f.commit).toMatch(/^[0-9a-f]{40}$/u);
      expect(f.licence).toContain('Apache License 2.0');
      expect(f.changes).toMatch(/^MODIFIED from the upstream file/u);
      expect(f.upstream_sha256).toMatch(/^[0-9a-f]{64}$/u);
    }
    expect(readText('vectors/wycheproof/LICENSE')).toContain('Apache License');
  });

  it('hold every upstream case (none lost in the conversion)', () => {
    expect(casesOf(P1363)).toHaveLength(262);
    expect(casesOf(DER)).toHaveLength(484);
    expect(casesOf(RSA)).toHaveLength(259);
    expect(P1363.counts).toEqual({ tests: 262, accept: 103, refuse: 159, narrowed_high_s: 70 });
    expect(DER.counts).toEqual({ tests: 484, raw_verifies: 174, raw_does_not_verify: 23, sig_der: 229, sig_range: 58, lower_half_twin_taken: 84 });
    expect(RSA.counts).toEqual({ tests: 259, accept: 7, refuse: 252, narrowed_missing_null: 1, narrowed_exponent: 2 });
    for (const f of ALL) expect(new Set(casesOf(f).map((c) => c.t.tc_id)).size).toBe(casesOf(f).length);
    // `expect` is never laxer than upstream: nothing upstream calls invalid is accepted.
    for (const f of ALL) for (const { t } of casesOf(f)) if (t.expect === 'accept') expect(t.result).toBe('valid');
  });
});

describe('ES256 against Wycheproof (r ‖ s)', () => {
  it('every key is a key of the identity rule, edge cases included', () => {
    for (const g of [...P1363.groups, ...DER.groups]) {
      const key = fromHex(g.public_key);
      expect(passkeyKeyProblem(PASSKEY_ALG_ES256, key)).toBeNull();
      expect(passkeySub(PASSKEY_ALG_ES256, key)).toMatch(/^[0-9a-f]{64}$/u);
      expect(toHex(p256.ProjectivePoint.fromHex(key).toRawBytes(true))).toBe(g.public_key);
    }
  });

  it('accepts and refuses each of the 262 signatures as expected', async () => {
    const wrong: string[] = [];
    let accepted = 0;
    for (const { g, t } of casesOf(P1363)) {
      const got = verifyEs256(fromHex(g.public_key), fromHex(t.msg), fromHex(t.sig));
      if (got) accepted++;
      if (got !== (t.expect === 'accept')) wrong.push(`#${t.tc_id} ${t.comment}: ${got ? 'accepted' : 'refused'}`);
    }
    expect(wrong).toEqual([]);
    expect(accepted).toBe(P1363.counts.accept);
  });

  it('an upper-half signature is refused for its form only: its lower-half twin verifies', async () => {
    let seen = 0;
    for (const { g, t } of casesOf(P1363).filter((c) => c.t.narrowed === 'high_s')) {
      const sig = fromHex(t.sig);
      expect(es256SigProblem(sig)).toBe('sig_high_s');
      expect(verifyEs256(fromHex(g.public_key), fromHex(t.msg), es256LowS(sig)), `#${t.tc_id}`).toBe(true);
      // noble, asked without the low-s rule, calls the signature itself valid.
      expect(p256.verify(sig, sha256(fromHex(t.msg)), fromHex(g.public_key), { prehash: false, lowS: false }), `#${t.tc_id}`).toBe(true);
      seen++;
    }
    expect(seen).toBe(70);
  });
});

describe('ES256 against Wycheproof (DER → r ‖ s)', () => {
  it('converts or refuses each of the 484 DER signatures as expected, and the result verifies when it should', async () => {
    const wrong: string[] = [];
    for (const { g, t } of casesOf(DER)) {
      let got: string;
      let raw: Uint8Array | null = null;
      try {
        raw = es256DerToRaw(fromHex(t.sig));
        got = toHex(raw);
      } catch (e) {
        if (!(e instanceof PasskeyError)) throw e;
        got = e.code;
      }
      if (got !== (t.raw ?? t.refusal)) wrong.push(`#${t.tc_id} ${t.comment}: ${got}, expected ${t.raw ?? t.refusal}`);
      if (raw) {
        const verified = verifyEs256(fromHex(g.public_key), fromHex(t.msg), raw);
        if (verified !== (t.expect === 'accept')) wrong.push(`#${t.tc_id} ${t.comment}: ${verified ? 'verified' : 'did not verify'}`);
      } else if (t.expect !== 'refuse') wrong.push(`#${t.tc_id}: refused, expected a signature`);
    }
    expect(wrong).toEqual([]);
  });

  it('nothing upstream calls invalid comes out as a signature that verifies (BER, padding, wrong types, changed bytes)', () => {
    const flags = new Set(casesOf(DER).filter((c) => c.t.refusal === 'sig_der').flatMap((c) => c.t.flags));
    for (const flag of ['BerEncodedSignature', 'InvalidEncoding', 'InvalidTypesInSignature', 'ModifiedSignature', 'MissingZero']) expect(flags.has(flag), flag).toBe(true);
    for (const { t } of casesOf(DER)) if (t.result === 'invalid') expect(t.expect).toBe('refuse');
  });
});

describe('RS256 against Wycheproof', () => {
  it('a key whose exponent is not 65537 has no form in the identity rule', () => {
    const refused = RSA.groups.filter((g) => g.key_refusal);
    expect(refused.map((g) => g.e)).toEqual(['03', '03']);
    for (const g of refused) {
      let code = 'ok';
      try {
        rs256Key(fromHex(g.n), fromHex(g.e));
      } catch (e) {
        if (!(e instanceof PasskeyError)) throw e;
        code = e.code;
      }
      expect(code).toBe(g.key_refusal);
      // Written out by hand in the rule's form, it is refused there too, and nothing verifies under it.
      const forged = Uint8Array.of(0, 1, 0, 0, ...fromHex(g.n), 1, 0, 0, 0, 3);
      expect(passkeyKeyProblem(PASSKEY_ALG_RS256, forged)).toBe('rsa_exponent');
      const padded = Uint8Array.of(0, 1, 0, 0, ...fromHex(g.n), 3, 0, 0, 0, 0, 0, 3);
      expect(passkeyKeyProblem(PASSKEY_ALG_RS256, padded)).toBe('rsa_exponent');
    }
  });

  it('accepts and refuses each of the 259 signatures as expected', async () => {
    const wrong: string[] = [];
    let accepted = 0;
    for (const g of RSA.groups) {
      if (g.key_refusal) {
        for (const t of g.tests) if (t.expect !== 'refuse') wrong.push(`#${t.tc_id}: expected to be refused with its key`);
        continue;
      }
      const key = rs256Key(fromHex(g.n), fromHex(g.e));
      expect(passkeyKeyProblem(PASSKEY_ALG_RS256, key)).toBeNull();
      for (const t of g.tests) {
        const got = verifyRs256(key, fromHex(t.msg), fromHex(t.sig));
        if (got) accepted++;
        if (got !== (t.expect === 'accept')) wrong.push(`#${t.tc_id} ${t.comment}: ${got ? 'accepted' : 'refused'}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(accepted).toBe(RSA.counts.accept);
  });

  it("refuses upstream's one \"acceptable\" signature (a DigestInfo without its NULL), as the contract's rebuild-and-compare does", () => {
    const narrowed = casesOf(RSA).filter((c) => c.t.narrowed === 'missing_null');
    expect(narrowed).toHaveLength(1);
    expect(narrowed[0]!.t.result).toBe('acceptable');
    expect(narrowed[0]!.t.flags).toEqual(['MissingNull']);
    expect(narrowed[0]!.t.expect).toBe('refuse');
  });
});

// The verifier uses no WebCrypto (signature.ts): noble for ES256, its own arithmetic for RS256. Here the runtime's
// WebCrypto is asked the same questions, as a second opinion on both.
describe('WebCrypto as a second opinion (tests only)', () => {
  const webEs256 = async (key33: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> => {
    const k = await crypto.subtle.importKey('raw', es256Uncompressed(key33), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, Uint8Array.from(sig), Uint8Array.from(msg));
  };
  const webRs256 = async (n: Uint8Array, e: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> => {
    const jwk = { kty: 'RSA', n: base64UrlEncode(n), e: base64UrlEncode(e), alg: 'RS256', ext: true };
    const k = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, Uint8Array.from(sig), Uint8Array.from(msg));
  };

  it('the passkey code itself calls no WebCrypto', () => {
    const files = readdirSync(new URL('../src/passkey', import.meta.url)).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const file of files) expect(readText(`../src/passkey/${file}`), file).not.toMatch(/crypto\s*\.\s*(subtle|getRandomValues|randomUUID)|\bsubtle\b|from 'node:crypto'/u);
  });

  it('ES256: the same verdict on every Wycheproof signature in the proof form; an upper-half s is the one difference', async () => {
    let compared = 0;
    for (const { g, t } of casesOf(P1363)) {
      const key = fromHex(g.public_key);
      const sig = fromHex(t.sig);
      const problem = es256SigProblem(sig);
      if (problem === 'sig_size') continue;
      const web = await webEs256(key, fromHex(t.msg), sig);
      const ours = verifyEs256(key, fromHex(t.msg), sig);
      // WebCrypto has no low-s rule: it accepts the upper half, which the proof form refuses.
      expect(web, `#${t.tc_id}`).toBe(problem === 'sig_high_s' ? verifyEs256(key, fromHex(t.msg), es256LowS(sig)) : ours);
      expect(web, `#${t.tc_id}`).toBe(t.result === 'valid');
      compared++;
    }
    expect(compared).toBeGreaterThan(240);
  });

  it('RS256: the same verdict on every Wycheproof signature, the exponent-3 keys aside', async () => {
    let compared = 0;
    for (const g of RSA.groups.filter((x) => !x.key_refusal)) {
      const key = rs256Key(fromHex(g.n), fromHex(g.e));
      for (const t of g.tests) {
        let web = false;
        try {
          web = await webRs256(fromHex(g.n), fromHex(g.e), fromHex(t.msg), fromHex(t.sig));
        } catch {
          web = false;
        }
        expect(web, `#${t.tc_id} ${t.comment}`).toBe(verifyRs256(key, fromHex(t.msg), fromHex(t.sig)));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(200);
  });

  it('the proof vectors: every accepted proof\'s signature verifies under WebCrypto too, and no refused signature does', async () => {
    const V = readJson<{
      records: { cred: string; key_id: string; alg: number; public_key: string }[];
      accepted: { alg: number; fields: { a_data: string; client_data: string; sig: string }; expect: { public_key: string } }[];
      refused: { label: string; refusal: string; proof: string }[];
    }>('vectors/passkey-proof-v1.json');
    const web = (alg: number, key: Uint8Array, msg: Uint8Array, sig: Uint8Array) => (alg === PASSKEY_ALG_ES256 ? webEs256(key, msg, sig) : webRs256(rs256KeyParts(key).n, rs256KeyParts(key).e, msg, sig).catch(() => false));
    for (const a of V.accepted) {
      const key = fromHex(a.expect.public_key);
      const msg = passkeySignedMessage(fromHex(a.fields.a_data), fromHex(a.fields.client_data));
      expect(await web(a.alg, key, msg, fromHex(a.fields.sig))).toBe(true);
      expect(a.alg === PASSKEY_ALG_ES256 ? verifyEs256(key, msg, fromHex(a.fields.sig)) : verifyRs256(key, msg, fromHex(a.fields.sig))).toBe(true);
    }
    let refused = 0;
    for (const r of V.refused.filter((x) => x.refusal === 'signature_invalid')) {
      const decoded = decodePasskeyProof(r.proof);
      expect(decoded.ok, r.label).toBe(true);
      if (!decoded.ok) continue;
      const p = decoded.proof;
      const known = p.form === 'registering' ? { alg: p.alg as number, public_key: toHex(p.key) } : V.records.find((x) => x.cred === toHex(p.cred) && x.key_id === toHex(p.keyId))!;
      const msg = passkeySignedMessage(p.authData, p.clientData);
      expect(await web(known.alg, fromHex(known.public_key), msg, p.sig), r.label).toBe(false);
      refused++;
    }
    expect(refused).toBeGreaterThan(15);
  });
});
