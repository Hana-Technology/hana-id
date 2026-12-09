// CKD client: ported from apps/smoke/test/ckd.test.ts (itself from legacy/client/ckd.test.ts), plus the batch B checks:
// a substituted path, CKD or signer fails the pairing check against ckdAppId(SIGNER, path); the identity point is
// refused; parseNetworkKey refuses an invalid G2; ckdKeyProblem and isValidNetworkKey as moved from smoke.
import { readFileSync } from 'node:fs';
import { bls12_381 as bls } from '@noble/curves/bls12-381';
import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { concatBytes, sha256, toHex, utf8 } from '../src/bytes.ts';
import { CKD_DST, type CkdCheckAhead, ckdAppId, ckdCheckAhead, ckdKeyHash, ckdKeyProblem, decryptCkd, isValidNetworkKey, newAppKey, parseNetworkKey } from '../src/ckd.ts';
import { g1, mpcNetwork, readJson, simulateMpc } from './helpers.ts';

const G1 = bls.G1.ProjectivePoint;
const G2 = bls.G2.ProjectivePoint;

const SIGNER = 'hana-signer.testnet';
const PATH = 'global#google#123';

describe('CKD client', () => {
  const appId = ckdAppId(SIGNER, PATH);

  it('builds the app id exactly as near-mpc kdf.rs (sha3-256 of prefix ‖ account ‖ "," ‖ path)', () => {
    expect(appId).toHaveLength(32);
    expect(ckdAppId(SIGNER, PATH)).toEqual(appId);
    expect(ckdAppId(SIGNER, 'global#google#124')).not.toEqual(appId);
    expect(ckdAppId('hana-signer-other.testnet', PATH)).not.toEqual(appId);
  });

  it('matches the frozen app ids of the derivation vectors (independent node:crypto sha3-256)', () => {
    const v = readJson<{ mpc: { signer: string }; vectors: { path?: string; appIdHex?: string }[] }>('vectors/derivation-v1.json');
    for (const x of v.vectors.filter((x) => x.path)) expect(toHex(ckdAppId(v.mpc.signer, x.path!))).toBe(x.appIdHex);
  });

  it('decrypts and verifies a well-formed response', () => {
    const key = newAppKey();
    const { response, networkKey, expected } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId);
    expect(decryptCkd(response, key.a, appId, networkKey)).toEqual(expected);
  });

  it('newAppKey zeroes the random bytes the scalar came from (CORE-8)', () => {
    const real = bls.utils.randomPrivateKey;
    let drawn: Uint8Array | null = null;
    bls.utils.randomPrivateKey = () => {
      drawn = real();
      return drawn;
    };
    try {
      const key = newAppKey();
      expect(key.a > 0n).toBe(true);
      expect(drawn).not.toBeNull();
      expect((drawn as unknown as Uint8Array).every((b) => b === 0)).toBe(true);
    } finally {
      bls.utils.randomPrivateKey = real;
    }
  });

  it('rejects a response for a different app id, key or network', () => {
    const key = newAppKey();
    const { response, networkKey } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId);
    expect(() => decryptCkd(response, key.a, ckdAppId(SIGNER, 'other'), networkKey)).toThrow(/pairing/);
    expect(() => decryptCkd(response, newAppKey().a, appId, networkKey)).toThrow(/pairing/);
    const other = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId);
    expect(() => decryptCkd(response, key.a, appId, other.networkKey)).toThrow(/pairing/);
  });

  it('rejects a CKD made for an attacker path, or for another signer’s app_id, against ckdAppId(SIGNER, path)', () => {
    const net = mpcNetwork();
    const key = newAppKey();
    const attacker = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, ckdAppId(SIGNER, 's1#google#attacker#0'), net);
    expect(() => decryptCkd(attacker.response, key.a, ckdAppId(SIGNER, 's1#google#victim#0'), net.networkKey)).toThrow(/pairing/);
    const otherSigner = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, ckdAppId('evil-signer.testnet', PATH), net);
    expect(() => decryptCkd(otherSigner.response, key.a, appId, net.networkKey)).toThrow(/pairing/);
  });

  it('rejects a substituted (attacker-chosen) CKD response', () => {
    const net = mpcNetwork();
    const key = newAppKey();
    const forged = { big_y: g1(G1.BASE.multiply(5n)), big_c: g1(G1.BASE.multiply(7n)) };
    expect(() => decryptCkd(forged, key.a, appId, net.networkKey)).toThrow(/pairing/);
  });

  it('rejects a response that decrypts to the identity point, and identity inputs', () => {
    const net = mpcNetwork();
    const a = 3n;
    const y = G1.BASE.multiply(11n);
    // C = a·Y gives sig = C − a·Y = identity.
    expect(() => decryptCkd({ big_y: g1(y), big_c: g1(y.multiply(a)) }, a, appId, net.networkKey)).toThrow(/identity/);
    const zero = `bls12381g1:${base58.encode(G1.ZERO.toRawBytes(true))}`;
    expect(() => decryptCkd({ big_y: zero, big_c: g1(y) }, a, appId, net.networkKey)).toThrow();
  });

  it('rejects malformed points and app ids', () => {
    const key = newAppKey();
    const { response, networkKey } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId);
    expect(() => decryptCkd({ ...response, big_y: response.big_y.replace('bls12381g1:', 'bls12381g2:') }, key.a, appId, networkKey)).toThrow(/bls12381g1/);
    expect(() => decryptCkd(response, key.a, appId, networkKey.replace('bls12381g2:', 'bls12381g1:'))).toThrow(/bls12381g2/);
    expect(() => decryptCkd(response, key.a, appId.slice(1), networkKey)).toThrow(/32 bytes/);
  });

  it('publishes a matching (a·G1, a·G2) pair, as the contract pairing check requires', () => {
    const { a, publicKey } = newAppKey();
    expect(publicKey.AppPublicKeyPV.pk1).toBe(g1(G1.BASE.multiply(a)));
    expect(publicKey.AppPublicKeyPV.pk2).toBe(`bls12381g2:${base58.encode(G2.BASE.multiply(a).toRawBytes(true))}`);
  });

  it('never makes the identity app key, which the API and the contract refuse (D969): its scalar is in [1, n − 1]', () => {
    // The texts hana-signer refuses (`sessions.rs` G1_IDENTITY_KEY / G2_IDENTITY_KEY): 0xc0, then zeros.
    const g1Identity = `bls12381g1:${base58.encode(G1.ZERO.toRawBytes(true))}`;
    const g2Identity = `bls12381g2:${base58.encode(G2.ZERO.toRawBytes(true))}`;
    expect(g1Identity).toBe('bls12381g1:83VnBdpeT9ioHuUTBD2zcitXg7JqNiebUs5yxDaYaLgZYDLLk2gayHrJKNyRt4vBQB');
    expect(g2Identity).toBe(
      'bls12381g2:2995BcogDeU9PQxbssLWhG9J76ubezYVpjbceWnwcmRs9ypA2vYDikf8mpuzankQX6WMsDockieKarmDerS2xTPzR1dktiHiGkjvPpRYpDip6unu4WgtPqeCPtxqppMzuGwy',
    );
    // A random draw that would reduce to 0 (all zeros, or n itself) is refused, never turned into a = 0.
    const n = bls.fields.Fr.ORDER;
    const real = bls.utils.randomPrivateKey;
    for (const draw of [new Uint8Array(32), Uint8Array.from(Buffer.from(n.toString(16).padStart(64, '0'), 'hex'))]) {
      bls.utils.randomPrivateKey = () => Uint8Array.from(draw);
      try {
        expect(() => newAppKey()).toThrow(/out of range/);
      } finally {
        bls.utils.randomPrivateKey = real;
      }
    }
    for (let i = 0; i < 8; i++) {
      const { a, publicKey } = newAppKey();
      expect(a > 0n && a < n).toBe(true);
      expect(publicKey.AppPublicKeyPV.pk1).not.toBe(g1Identity);
      expect(publicKey.AppPublicKeyPV.pk2).not.toBe(g2Identity);
    }
  });
});

// The check's left-hand side made ahead (ckdCheckAhead): the vault computes it while NEAR works. It may only ever save
// work: the same bytes out, the same refusals, and a handle for anything but exactly this app id and key is ignored.
describe('decryptCkd with the check’s left-hand side made ahead (ckdCheckAhead)', () => {
  const V = readJson<{ mpc: { signer: string; mskPreimage: string; networkKey: string }; vectors: { label: string; path?: string; appIdHex?: string; sHex?: string }[] }>('vectors/derivation-v1.json');
  const net = mpcNetwork(BigInt(`0x${toHex(sha256(utf8(V.mpc.mskPreimage)))}`) % bls.fields.Fr.ORDER);
  const appId = ckdAppId(SIGNER, PATH);
  /** Runs `fn` counting the pairings it computes. */
  const pairings = <T>(fn: () => T): { out: T; count: number } => {
    const real = bls.pairing;
    let count = 0;
    bls.pairing = ((...args: Parameters<typeof real>) => {
      count += 1;
      return real(...args);
    }) as typeof real;
    try {
      return { out: fn(), count };
    } finally {
      bls.pairing = real;
    }
  };

  it.each(V.vectors.filter((v) => v.path))('$label: byte-identical with and without it, and both are the vector’s S', (v) => {
    expect(net.networkKey).toBe(V.mpc.networkKey);
    const key = newAppKey();
    const id = ckdAppId(V.mpc.signer, v.path!);
    const { response } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, id, net);
    const ahead = ckdCheckAhead(id, net.networkKey);
    const plain = decryptCkd(response, key.a, id, net.networkKey);
    const withAhead = pairings(() => decryptCkd(response, key.a, id, net.networkKey, ahead));
    expect(toHex(plain)).toBe(v.sHex);
    expect(toHex(withAhead.out)).toBe(v.sHex);
    expect(Array.from(withAhead.out)).toEqual(Array.from(plain));
    // It was really used: one pairing left to do (the response's side), not two.
    expect(withAhead.count).toBe(1);
    // A handle serves any number of checks of its pair and keeps nothing of a response.
    expect(toHex(decryptCkd(response, key.a, id, net.networkKey, ahead))).toBe(v.sHex);
  });

  it('without it (absent, undefined or null) both pairings are computed here, as before', () => {
    const key = newAppKey();
    const { response, expected } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId, net);
    for (const none of [[], [undefined], [null]] as const) {
      const r = pairings(() => decryptCkd(response, key.a, appId, net.networkKey, ...none));
      expect(r.out).toEqual(expected);
      expect(r.count).toBe(2);
    }
  });

  it('a handle made for another app id (a path that moved) is ignored: the side is computed again, and the right response still decrypts', () => {
    const key = newAppKey();
    const moved = ckdAppId(SIGNER, 'global#google#moved');
    const { response, expected } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, moved, net);
    const r = pairings(() => decryptCkd(response, key.a, moved, net.networkKey, ckdCheckAhead(appId, net.networkKey)));
    expect(r.out).toEqual(expected);
  });

  it('a handle made for another app id is never used for this one: a response for the handle’s path is refused under the path asked for', () => {
    // If the handle's app id were not compared, its left-hand side (the attacker path's) would equal this response's
    // right-hand side and the victim's check would pass.
    const key = newAppKey();
    const attacker = ckdAppId(SIGNER, 's1#google#attacker#0');
    const victim = ckdAppId(SIGNER, 's1#google#victim#0');
    const { response } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, attacker, net);
    const ahead = ckdCheckAhead(attacker, net.networkKey);
    expect(() => decryptCkd(response, key.a, victim, net.networkKey, ahead)).toThrow(/pairing/);
    expect(() => decryptCkd(response, key.a, victim, net.networkKey)).toThrow(/pairing/);
    // An app id differing in its last byte only, and in its first byte only.
    for (const i of [0, 31]) {
      const near = Uint8Array.from(attacker);
      near[i] = near[i]! ^ 1;
      expect(() => decryptCkd(response, key.a, near, net.networkKey, ahead)).toThrow(/pairing/);
    }
  });

  it('a handle made for another network key (a changed pinned key) is never used: computed again for the key asked for', () => {
    const key = newAppKey();
    const other = mpcNetwork();
    // A response of the other network, and a handle made for it: refused under the pinned key.
    const forged = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId, other);
    const otherAhead = ckdCheckAhead(appId, other.networkKey);
    expect(() => decryptCkd(forged.response, key.a, appId, net.networkKey, otherAhead)).toThrow(/pairing/);
    // The pinned network's response with the other key's handle: computed again, and it decrypts.
    const real = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId, net);
    const r = pairings(() => decryptCkd(real.response, key.a, appId, net.networkKey, otherAhead));
    expect(r.out).toEqual(real.expected);
    expect(r.count).toBe(2);
  });

  it('with the right handle every refusal is the same: another app key, a forged response, the identity point, malformed input', () => {
    const key = newAppKey();
    const { response } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId, net);
    const ahead = ckdCheckAhead(appId, net.networkKey);
    expect(() => decryptCkd(response, newAppKey().a, appId, net.networkKey, ahead)).toThrow(/pairing/);
    expect(() => decryptCkd({ big_y: g1(G1.BASE.multiply(5n)), big_c: g1(G1.BASE.multiply(7n)) }, key.a, appId, net.networkKey, ahead)).toThrow(/pairing/);
    const y = G1.BASE.multiply(11n);
    expect(() => decryptCkd({ big_y: g1(y), big_c: g1(y.multiply(3n)) }, 3n, appId, net.networkKey, ahead)).toThrow(/identity/);
    expect(() => decryptCkd({ ...response, big_y: response.big_y.replace('bls12381g1:', 'bls12381g2:') }, key.a, appId, net.networkKey, ahead)).toThrow(/bls12381g1/);
    expect(() => decryptCkd(response, key.a, appId.slice(1), net.networkKey, ahead)).toThrow(/32 bytes/);
    expect(() => decryptCkd(response, key.a, appId, 'bls12381g2:abc', ahead)).toThrow();
  });

  it('only a handle this module made counts: a look-alike object, or a copy of a real handle, is ignored', () => {
    const key = newAppKey();
    const attacker = ckdAppId(SIGNER, 's1#google#attacker#0');
    const { response } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, attacker, net);
    const real = ckdCheckAhead(attacker, net.networkKey);
    const copy = { ...real } as CkdCheckAhead;
    const forged = { ckdCheckAhead: true, appId, networkPublicKey: net.networkKey, lhs: bls.pairing(G1.BASE, G2.BASE) } as unknown as CkdCheckAhead;
    for (const fake of [copy, forged]) {
      expect(() => decryptCkd(response, key.a, appId, net.networkKey, fake)).toThrow(/pairing/);
      const r = pairings(() => decryptCkd(response, key.a, attacker, net.networkKey, fake));
      expect(r.count).toBe(2);
    }
    // The strongest look-alike: the attacker path's true left-hand side, labelled as the victim's app id. Were its
    // fields read, the attacker's response would pass the victim's check.
    const { point, bytes } = parseNetworkKey(net.networkKey);
    const attackerSide = bls.pairing(G1.fromAffine(bls.G1.hashToCurve(concatBytes(bytes, attacker), { DST: CKD_DST }).toAffine()), point);
    const labelled = { ckdCheckAhead: true, appId: Uint8Array.from(appId), networkPublicKey: net.networkKey, lhs: attackerSide } as unknown as CkdCheckAhead;
    expect(() => decryptCkd(response, key.a, appId, net.networkKey, labelled)).toThrow(/pairing/);
    expect(Object.isFrozen(real)).toBe(true);
    expect(Object.keys(real)).toEqual(['ckdCheckAhead']);
  });

  it('holds its own copy of the app id: changing the caller’s bytes afterwards changes nothing', () => {
    const key = newAppKey();
    const id = Uint8Array.from(appId);
    const ahead = ckdCheckAhead(id, net.networkKey);
    id.fill(0);
    const { response, expected } = simulateMpc(key.publicKey.AppPublicKeyPV.pk1, appId, net);
    const r = pairings(() => decryptCkd(response, key.a, appId, net.networkKey, ahead));
    expect(r.out).toEqual(expected);
    expect(r.count).toBe(1);
    // And for the zeroed bytes it is not this handle's pair: computed again, refused.
    expect(() => decryptCkd(response, key.a, id, net.networkKey, ahead)).toThrow(/pairing/);
  });

  it('refuses what decryptCkd refuses: an app id that isn’t 32 bytes, an invalid or identity network key', () => {
    expect(() => ckdCheckAhead(appId.slice(1), net.networkKey)).toThrow(/32 bytes/);
    expect(() => ckdCheckAhead(appId, 'bls12381g2:abc')).toThrow();
    expect(() => ckdCheckAhead(appId, `bls12381g2:${base58.encode(G2.ZERO.toRawBytes(true))}`)).toThrow();
    expect(() => ckdCheckAhead(appId, net.networkKey.replace('bls12381g2:', 'bls12381g1:'))).toThrow(/bls12381g2/);
  });
});

describe('pinned network key', () => {
  it('parseNetworkKey accepts a valid G2 and refuses an invalid one', () => {
    const net = mpcNetwork();
    expect(toHex(parseNetworkKey(net.networkKey).bytes)).toBe(toHex(net.pkBytes));
    const bad = Uint8Array.from(net.pkBytes);
    bad[50] = bad[50]! ^ 0xff;
    expect(() => parseNetworkKey(`bls12381g2:${base58.encode(bad)}`)).toThrow();
    expect(() => parseNetworkKey(`bls12381g2:${base58.encode(net.pkBytes.slice(0, 95))}`)).toThrow(/96-byte/);
    expect(() => parseNetworkKey(`bls12381g2:${base58.encode(G2.ZERO.toRawBytes(true))}`)).toThrow();
    expect(() => parseNetworkKey('bls12381g1:abc')).toThrow(/bls12381g2/);
  });

  it('isValidNetworkKey validates the pinned key format', () => {
    expect(isValidNetworkKey(mpcNetwork().networkKey)).toBe(true);
    expect(isValidNetworkKey('UNSET-run-scripts/fetch-ckd-key.ts')).toBe(false);
    expect(isValidNetworkKey('bls12381g2:abc')).toBe(false);
  });

  it('ckdKeyProblem fails clearly while ckdNetworkKey is the UNSET placeholder or invalid (moved from smoke)', () => {
    expect(ckdKeyProblem({ name: 'sandbox-dev', ckdNetworkKey: 'UNSET-run-scripts/fetch-ckd-key.ts' })).toMatch(/UNSET placeholder.*fetch-ckd-key sandbox-dev/);
    expect(ckdKeyProblem({ name: 'x', ckdNetworkKey: 'bls12381g2:zzz' })).toMatch(/not a valid/);
    expect(ckdKeyProblem({ name: 'x', ckdNetworkKey: mpcNetwork().networkKey })).toBeNull();
    // Usable as an Array.prototype.map callback (the extra index argument is ignored).
    expect([{ name: 'x', ckdNetworkKey: mpcNetwork().networkKey }].map(ckdKeyProblem)).toEqual([null]);
  });

  it('ckdKeyHash is sha256 of the 96-byte compressed G2', () => {
    const net = mpcNetwork();
    expect(toHex(ckdKeyHash(net.networkKey))).toBe(toHex(sha256(net.pkBytes)));
    expect(() => ckdKeyHash('bls12381g2:abc')).toThrow();
  });
});

describe('near/mpc attribution', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const NEAR_MPC_COMMIT = 'a7ae426ec6708969797c5ea9e5d4e5e84c3068f4';

  it('keeps near/mpc\'s MIT notice beside the port, names the upstream and commit, and repeats the notice in the README', () => {
    const notice = read('../LICENSE-near-mpc.txt');
    expect(notice.startsWith('MIT License\n\nCopyright (c) 2025 NEAR One Limited.\n')).toBe(true);
    expect(notice).toContain('The above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.');
    const header = read('../src/ckd.ts').split('\nimport ')[0]!;
    expect(header).toContain('https://github.com/near/mpc');
    expect(header).toContain(NEAR_MPC_COMMIT);
    expect(header).toContain('MIT licensed');
    expect(header).toContain('packages/core/LICENSE-near-mpc.txt');
    const readme = read('../README.md');
    expect(readme).toContain('## Third-party code');
    expect(readme).toContain(NEAR_MPC_COMMIT);
    expect(readme).toContain(notice);
  });
});
