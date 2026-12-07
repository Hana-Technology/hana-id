// MEASUREMENT, not a test: what one passkey signature check costs inside workerd (the Workers runtime), cold (the
// first check an isolate makes) and warm. It runs only when asked for, and prints one line:
//
//   VITE_PASSKEY_CPU=1 corepack pnpm --filter @hana-id/api exec vitest run test/passkey-cpu.test.ts
//
// Each run of the file is a fresh isolate, so "cold" is one sample a run; run it several times. The figures are wall
// time on the machine that runs it (local workerd advances its clock during CPU work, unlike production), so they are
// an upper bound on CPU time there and only a guide to Cloudflare's machines. docs/passkey-spec.md "To confirm" 25
// records the result.
import { PASSKEY_ALG_ES256, es256Uncompressed, rs256Key, verifyEs256, verifyPasskeyProof, verifyRs256 } from '@hana-id/core/passkey';
import { describe, expect, it } from 'vitest';
import P1363 from '../../../packages/core/test/vectors/wycheproof/ecdsa-p256-sha256-p1363.json';
import RSA from '../../../packages/core/test/vectors/wycheproof/rsa-2048-sha256-pkcs1v15.json';
import PROOFS from '../../../packages/core/test/vectors/passkey-proof-v1.json';

const hex = (s: string): Uint8Array => Uint8Array.from(s.match(/../gu) ?? [], (b) => parseInt(b, 16));
const MODE = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_PASSKEY_CPU;
const ON = MODE === '1' || MODE === 'startup';
// `VITE_PASSKEY_CPU=startup`: one check is made here, in the module's top-level code (a Worker's startup, which has its
// own limit and is not part of a request), so the "cold" figures below are a request's first check after it.
const firstValid = P1363.groups.flatMap((g) => g.tests.filter((t) => t.expect === 'accept').map((t) => ({ key: hex(g.public_key), msg: hex(t.msg), sig: hex(t.sig) })))[7]!;
let startupMs: number | null = null;
if (MODE === 'startup') {
  const from = performance.now();
  if (!verifyEs256(firstValid.key, firstValid.msg, firstValid.sig)) throw new Error('the startup check failed');
  startupMs = performance.now() - from;
}

const round = (x: number): number => Math.round(x * 100) / 100;

describe.skipIf(!ON)('passkey verification cost in workerd (measurement)', () => {
  it('prints cold and warm times for ES256 and RS256', async () => {
    const es = P1363.groups.flatMap((g) => g.tests.filter((t) => t.expect === 'accept').map((t) => ({ key: hex(g.public_key), msg: hex(t.msg), sig: hex(t.sig) })));
    const rs = RSA.groups.filter((g) => !('key_refusal' in g)).flatMap((g) => g.tests.filter((t) => t.expect === 'accept').map((t) => ({ key: rs256Key(hex(g.n), hex(g.e)), msg: hex(t.msg), sig: hex(t.sig) })));
    expect(es.length).toBeGreaterThan(50);
    expect(rs.length).toBeGreaterThan(3);

    // Cold: the first check this isolate makes, of each kind. RS256 first, so ES256's cold figure is its own.
    let t = performance.now();
    expect(verifyRs256(rs[0]!.key, rs[0]!.msg, rs[0]!.sig)).toBe(true);
    const rsCold = performance.now() - t;
    t = performance.now();
    expect(verifyEs256(es[0]!.key, es[0]!.msg, es[0]!.sig)).toBe(true);
    const esCold = performance.now() - t;
    // The second and third, to see how fast it settles.
    const esNext: number[] = [];
    for (let i = 1; i <= 2; i++) {
      t = performance.now();
      verifyEs256(es[i]!.key, es[i]!.msg, es[i]!.sig);
      esNext.push(performance.now() - t);
    }

    // Warm. The runtime's clock has 1 ms steps, so many checks are timed together and divided.
    const per = (n: number, run: (i: number) => void): number => {
      const from = performance.now();
      for (let i = 0; i < n; i++) run(i);
      return (performance.now() - from) / n;
    };
    const esWarm = per(500, (i) => void verifyEs256(es[i % es.length]!.key, es[i % es.length]!.msg, es[i % es.length]!.sig));
    const rsWarm = per(500, (i) => void verifyRs256(rs[i % rs.length]!.key, rs[i % rs.length]!.msg, rs[i % rs.length]!.sig));
    const decompress = per(500, (i) => void es256Uncompressed(es[i % es.length]!.key));

    // A whole proof (its text read, the challenge, both statements, the record, the signature), by algorithm.
    const V = PROOFS as unknown as { context: { now_ms: number; origins: { rp_id: string; origin: string }[] }; accepted: { alg: number; proof: string; now_ms?: number }[]; records: { cred: string; key_id: string; alg: number; public_key: string }[] };
    const records = V.records.map((x) => ({ cred: x.cred, keyId: x.key_id, alg: x.alg as 1 | 2, key: hex(x.public_key) }));
    const toHex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    const whole = async (alg: number): Promise<number> => {
      const proofs = V.accepted.filter((x) => x.alg === alg);
      const rounds = 20;
      const from = performance.now();
      let ok = 0;
      for (let r = 0; r < rounds; r++) {
        for (const a of proofs) {
          const res = await verifyPasskeyProof(a.proof, {
            nowMs: a.now_ms ?? V.context.now_ms,
            origins: V.context.origins.map((o) => ({ rpId: o.rp_id, origin: o.origin })),
            record: (cred, keyId) => records.find((x) => x.cred === toHex(cred) && x.keyId === toHex(keyId)) ?? null,
          });
          if (res.ok) ok++;
        }
      }
      expect(ok).toBe(rounds * proofs.length);
      return (performance.now() - from) / ok;
    };
    const wholeEs = await whole(PASSKEY_ALG_ES256);
    const wholeRs = await whole(2);

    // The runtime's own WebCrypto on the same ES256 signatures (not used by the verifier; here only to compare).
    const web = async (c: { key: Uint8Array; msg: Uint8Array; sig: Uint8Array }): Promise<boolean> => {
      const k = await crypto.subtle.importKey('raw', es256Uncompressed(c.key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, c.sig, c.msg);
    };
    t = performance.now();
    expect(await web(es[3]!)).toBe(true);
    const webCold = performance.now() - t;
    t = performance.now();
    for (let i = 0; i < 200; i++) await web(es[i % es.length]!);
    const webWarm = (performance.now() - t) / 200;

    console.log(
      `PASSKEY_CPU ${JSON.stringify({
        mode: MODE,
        startupCheckMs: startupMs,
        es256: { coldMs: round(esCold), secondMs: round(esNext[0]!), thirdMs: round(esNext[1]!), warmMs: round(esWarm), decompressMs: round(decompress), wholeProofWarmMs: round(wholeEs) },
        rs256: { coldMs: round(rsCold), warmMs: round(rsWarm), wholeProofWarmMs: round(wholeRs) },
        webCryptoEs256: { coldMs: round(webCold), warmMs: round(webWarm) },
      })}`,
    );
  });
});
