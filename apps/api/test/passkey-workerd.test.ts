// The passkey signature checks and the shared proof vectors, run INSIDE workerd (this package's tests run in the
// Workers runtime; packages/core's run in Node). The API is where a proof is verified before anything is relayed, so
// the runtime that matters is this one: the same Wycheproof files (packages/core/test/vectors/wycheproof, trimmed
// from https://github.com/C2SP/wycheproof, Apache-2.0) and the same proof vectors the contract reads must give the
// same answers here as in Node (packages/core/test/passkey-wycheproof.test.ts, passkey-proof.test.ts). workerd's own
// WebCrypto is asked the same questions as a second opinion; the verifier itself uses none.
import {
  type PasskeyKey,
  type PasskeyRefusal,
  PASSKEY_ALG_ES256,
  PASSKEY_ALG_RS256,
  PasskeyError,
  es256DerToRaw,
  es256LowS,
  es256SigProblem,
  es256Uncompressed,
  passkeyKeyProblem,
  passkeyRefusalMessage,
  passkeySub,
  rs256Key,
  verifyEs256,
  verifyPasskeyProof,
  verifyRs256,
} from '@hana-id/core/passkey';
import { describe, expect, it } from 'vitest';
import DER from '../../../packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-der.json';
import P1363 from '../../../packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-p1363.json';
import RSA from '../../../packages/core/test/vectors/wycheproof/rsa-2048-sha256-pkcs1v15.json';
import PROOFS from '../../../packages/core/test/vectors/passkey-proof-v1.json';
import { fromHex, hex } from '../src/bytes.ts';

interface Case {
  tc_id: number;
  comment: string;
  msg: string;
  sig: string;
  result: string;
  expect: string;
  narrowed?: string;
  refusal?: string;
  raw?: string;
}
const cases = <G extends { tests: unknown[] }>(groups: G[]): { g: G; t: Case }[] => groups.flatMap((g) => (g.tests as Case[]).map((t) => ({ g, t })));
const b64u = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');

describe('this is the Workers runtime', () => {
  it('runs in workerd, not Node', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
  });
});

describe('ES256 against Wycheproof, in workerd', () => {
  it('r ‖ s: accepts and refuses each of the 262 signatures as expected', () => {
    const all = cases(P1363.groups);
    expect(all).toHaveLength(262);
    const wrong: string[] = [];
    let accepted = 0;
    for (const { g, t } of all) {
      const got = verifyEs256(fromHex(g.public_key), fromHex(t.msg), fromHex(t.sig));
      if (got) accepted++;
      if (got !== (t.expect === 'accept')) wrong.push(`#${t.tc_id} ${t.comment}: ${got ? 'accepted' : 'refused'}`);
      // Never laxer than upstream.
      if (got && t.result !== 'valid') wrong.push(`#${t.tc_id}: accepted, upstream says ${t.result}`);
    }
    expect(wrong).toEqual([]);
    expect(accepted).toBe(P1363.counts.accept);
    expect(accepted).toBe(103);
  });

  it('an upper-half s is refused for its form only: its lower-half twin verifies (70 cases)', () => {
    const high = cases(P1363.groups).filter((c) => c.t.narrowed === 'high_s');
    expect(high).toHaveLength(70);
    for (const { g, t } of high) {
      const sig = fromHex(t.sig);
      expect(es256SigProblem(sig), `#${t.tc_id}`).toBe('sig_high_s');
      expect(verifyEs256(fromHex(g.public_key), fromHex(t.msg), sig), `#${t.tc_id}`).toBe(false);
      expect(verifyEs256(fromHex(g.public_key), fromHex(t.msg), es256LowS(sig)), `#${t.tc_id}`).toBe(true);
    }
  });

  it('DER: converts or refuses each of the 484 signatures as expected, and what converts verifies when it should', () => {
    const all = cases(DER.groups);
    expect(all).toHaveLength(484);
    const wrong: string[] = [];
    for (const { g, t } of all) {
      let got: string;
      let raw: Uint8Array | null = null;
      try {
        raw = es256DerToRaw(fromHex(t.sig));
        got = hex(raw);
      } catch (e) {
        if (!(e instanceof PasskeyError)) throw e;
        got = e.code;
      }
      if (got !== (t.raw ?? t.refusal)) wrong.push(`#${t.tc_id} ${t.comment}: ${got}`);
      if (raw) {
        const verified = verifyEs256(fromHex(g.public_key), fromHex(t.msg), raw);
        if (verified !== (t.expect === 'accept')) wrong.push(`#${t.tc_id} ${t.comment}: ${verified ? 'verified' : 'did not verify'}`);
      } else if (t.expect !== 'refuse') wrong.push(`#${t.tc_id}: refused, expected a signature`);
      if (t.result === 'invalid' && t.expect !== 'refuse') wrong.push(`#${t.tc_id}: an invalid case expected to pass`);
    }
    expect(wrong).toEqual([]);
  });

  it('every key is a key of the identity rule and has a `sub`', () => {
    for (const g of [...P1363.groups, ...DER.groups]) {
      expect(passkeyKeyProblem(PASSKEY_ALG_ES256, fromHex(g.public_key))).toBeNull();
      expect(passkeySub(PASSKEY_ALG_ES256, fromHex(g.public_key))).toMatch(/^[0-9a-f]{64}$/u);
    }
  });
});

describe('RS256 against Wycheproof, in workerd', () => {
  it('accepts and refuses each of the 259 signatures as expected; an exponent-3 key has no form', () => {
    expect(cases(RSA.groups)).toHaveLength(259);
    const wrong: string[] = [];
    let accepted = 0;
    let refusedKeys = 0;
    for (const g of RSA.groups as ((typeof RSA.groups)[number] & { key_refusal?: string })[]) {
      if (g.key_refusal) {
        refusedKeys++;
        let code = 'ok';
        try {
          rs256Key(fromHex(g.n), fromHex(g.e));
        } catch (e) {
          if (!(e instanceof PasskeyError)) throw e;
          code = e.code;
        }
        expect(code).toBe(g.key_refusal);
        for (const t of g.tests as Case[]) if (t.expect !== 'refuse') wrong.push(`#${t.tc_id}: expected to be refused with its key`);
        continue;
      }
      const key = rs256Key(fromHex(g.n), fromHex(g.e));
      expect(passkeyKeyProblem(PASSKEY_ALG_RS256, key)).toBeNull();
      for (const t of g.tests as Case[]) {
        const got = verifyRs256(key, fromHex(t.msg), fromHex(t.sig));
        if (got) accepted++;
        if (got !== (t.expect === 'accept')) wrong.push(`#${t.tc_id} ${t.comment}: ${got ? 'accepted' : 'refused'}`);
        if (got && t.result !== 'valid') wrong.push(`#${t.tc_id}: accepted, upstream says ${t.result}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(accepted).toBe(RSA.counts.accept);
    expect(accepted).toBe(7);
    expect(refusedKeys).toBe(2);
  });
});

describe('the shared proof vectors, in workerd', () => {
  const NOW_MS = PROOFS.context.now_ms;
  const ORIGINS = PROOFS.context.origins.map((o) => ({ rpId: o.rp_id, origin: o.origin }));
  const RECORDS = new Map(PROOFS.records.map((r) => [`${r.cred}/${r.key_id}`, { alg: r.alg, key: fromHex(r.public_key) } as PasskeyKey]));
  const ctx = (nowMs?: number) => ({ nowMs: nowMs ?? NOW_MS, origins: ORIGINS, record: (cred: Uint8Array, keyId: Uint8Array) => RECORDS.get(`${hex(cred)}/${hex(keyId)}`) ?? null });

  it('every accepted proof verifies to the vector’s identity', async () => {
    expect(PROOFS.accepted.length).toBeGreaterThan(20);
    for (const a of PROOFS.accepted as ((typeof PROOFS.accepted)[number] & { now_ms?: number })[]) {
      const result = await verifyPasskeyProof(a.proof, ctx(a.now_ms));
      expect(result.ok, a.label).toBe(true);
      if (!result.ok) continue;
      const p = result.proof;
      expect({ aud: p.aud, sub: p.sub, nonce: p.nonce, alg: p.alg, public_key: hex(p.key), key_id: hex(p.keyId), cred: hex(p.cred), rp_id: p.rpId, origin: p.origin }, a.label).toEqual({
        aud: a.expect.aud,
        sub: a.expect.sub,
        nonce: a.expect.nonce,
        alg: a.expect.alg,
        public_key: a.expect.public_key,
        key_id: a.expect.key_id,
        cred: a.expect.cred,
        rp_id: a.expect.rp_id,
        origin: a.expect.origin,
      });
      expect(p.form).toBe(a.form);
    }
  });

  it('every refused proof is refused with the vector’s reason', async () => {
    expect(PROOFS.refused.length).toBeGreaterThan(100);
    const wrong: string[] = [];
    for (const r of PROOFS.refused as ((typeof PROOFS.refused)[number] & { now_ms?: number })[]) {
      const result = await verifyPasskeyProof(r.proof, ctx(r.now_ms));
      const want = { ok: false, code: r.refusal, reason: passkeyRefusalMessage(r.refusal as PasskeyRefusal) };
      if (JSON.stringify(result) !== JSON.stringify(want)) wrong.push(`${r.label}: ${result.ok ? 'accepted' : result.code}, expected ${r.refusal}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('workerd’s WebCrypto as a second opinion (tests only)', () => {
  const webEs256 = async (key33: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> => {
    const k = await crypto.subtle.importKey('raw', es256Uncompressed(key33), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, sig, msg);
  };
  const webRs256 = async (n: Uint8Array, e: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> => {
    const k = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: b64u(n), e: b64u(e), alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, sig, msg);
  };

  it('ES256: the same verdict on every Wycheproof signature in the proof form; an upper-half s is the one difference', async () => {
    let compared = 0;
    for (const { g, t } of cases(P1363.groups)) {
      const key = fromHex(g.public_key);
      const sig = fromHex(t.sig);
      const problem = es256SigProblem(sig);
      if (problem === 'sig_size') continue;
      const web = await webEs256(key, fromHex(t.msg), sig);
      const ours = verifyEs256(key, fromHex(t.msg), sig);
      expect(web, `#${t.tc_id}`).toBe(problem === 'sig_high_s' ? verifyEs256(key, fromHex(t.msg), es256LowS(sig)) : ours);
      expect(web, `#${t.tc_id}`).toBe(t.result === 'valid');
      compared++;
    }
    expect(compared).toBeGreaterThan(240);
  });

  it('RS256: the same verdict on every Wycheproof signature, the exponent-3 keys aside', async () => {
    let compared = 0;
    for (const g of (RSA.groups as ((typeof RSA.groups)[number] & { key_refusal?: string })[]).filter((x) => !x.key_refusal)) {
      const key = rs256Key(fromHex(g.n), fromHex(g.e));
      for (const t of g.tests as Case[]) {
        const web = await webRs256(fromHex(g.n), fromHex(g.e), fromHex(t.msg), fromHex(t.sig)).catch(() => false);
        expect(web, `#${t.tc_id} ${t.comment}`).toBe(verifyRs256(key, fromHex(t.msg), fromHex(t.sig)));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(200);
  });
});
