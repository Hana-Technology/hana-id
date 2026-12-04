// The passkey signature checks against Project Wycheproof (https://github.com/C2SP/wycheproof, Apache-2.0): the
// trimmed files under test/vectors/wycheproof/ (scripts/gen-passkey-wycheproof.mjs says what was changed and how each
// `expect` was computed, with no part of src/). The contract's P-256 and RSA checks read the same files.
import { p256 } from '@noble/curves/nist';
import { describe, expect, it } from 'vitest';
import { fromHex, sha256, toHex } from '../src/bytes.ts';
import { PasskeyError } from '../src/passkey/errors.ts';
import { PASSKEY_ALG_ES256, PASSKEY_ALG_RS256, passkeyKeyProblem, passkeySub, rs256Key } from '../src/passkey/key.ts';
import { es256DerToRaw, es256LowS, es256SigProblem, verifyEs256, verifyRs256 } from '../src/passkey/signature.ts';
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
      const got = await verifyEs256(fromHex(g.public_key), fromHex(t.msg), fromHex(t.sig));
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
      expect(await verifyEs256(fromHex(g.public_key), fromHex(t.msg), es256LowS(sig)), `#${t.tc_id}`).toBe(true);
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
        const verified = await verifyEs256(fromHex(g.public_key), fromHex(t.msg), raw);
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
        const got = await verifyRs256(key, fromHex(t.msg), fromHex(t.sig));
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
