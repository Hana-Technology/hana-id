// src/wallet-fingerprint against the independent Node implementation (test/vectors/wallet-fingerprint-v1.json,
// scripts/gen-wallet-fingerprint-vectors.mjs), plus the canonical-address rules, the refusals and the domain
// separation from every other signed or hashed text in the repository (docs/instant-signin-spec.md "The fingerprint",
// "What authorises a write"; D982 piece 1).
import { ed25519 } from '@noble/curves/ed25519';
import { secp256k1 } from '@noble/curves/secp256k1';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evmAddress, nearImplicitAccountId, stellarAddress } from '../src/addresses.ts';
import { fromHex, sha256, toHex, utf8 } from '../src/bytes.ts';
import { DERIVATION_V1 } from '../src/derivation.ts';
import { IDENTITY_MESSAGE_DOMAIN, canonicalWalletAddress } from '../src/identity.ts';
import {
  CKD_PAYLOAD_PREFIX,
  CREATE_PROOF_PREFIX,
  REVOKE_PAYLOAD,
  SESSION_MESSAGE_DOMAIN,
  VAULT_MESSAGE_DOMAIN,
  ckdPayload,
  createProofPayload,
  revokePayload,
  sessionMessage,
} from '../src/layouts.ts';
import { CKD_LINK_PREFIX, linkedCkdPayload } from '../src/links.ts';
import { CKD_PASSKEY_PREFIX, CREATE_PASSKEY_PREFIX } from '../src/passkey/challenge.ts';
import { WALLET_RECORD_CHAINS_V2, WALLET_RECORD_DOMAIN, WALLET_RECORD_SESSION_DOMAIN } from '../src/wallet-record.ts';
import {
  FINGERPRINT_CHAINS,
  FINGERPRINT_DERIVATION_VERSIONS,
  FINGERPRINT_ENTRY_BYTES,
  FINGERPRINT_GENERATION,
  FINGERPRINT_MAX_ENTRIES,
  FINGERPRINT_SALT_BYTES,
  type FingerprintChain,
  EARLY_ADDRESSES_DISCARDED_DOMAIN,
  WALLET_FINGERPRINT_UNVERIFIED_DOMAIN,
  WALLET_FINGERPRINT_CONFIRM_DOMAIN,
  WALLET_FINGERPRINT_DOMAIN,
  WALLET_FINGERPRINT_WITHDRAW_DOMAIN,
  WALLET_FINGERPRINT_WRITE_COUNTER,
  WALLET_LOOKUP_DOMAIN,
  WALLET_FINGERPRINT_WRITE_PREFIX,
  type WalletFingerprintEntry,
  type WalletFingerprintInput,
  type WalletFingerprintWriteInput,
  SMALL_ORDER_ED25519_KEYS_HEX,
  isCanonicalFingerprintAddress,
  isFingerprintChain,
  isWeakEd25519PublicKey,
  verifyWalletFingerprintWrite,
  walletFingerprint,
  walletFingerprintPreimage,
  walletFingerprintWriteMessage,
  walletFingerprintWritePayload,
} from '../src/wallet-fingerprint/index.ts';

const VECTORS_FILE = new URL('vectors/wallet-fingerprint-v1.json', import.meta.url);
/**
 * The vector file's SHA-256. A change here is a change of the layout the contract, the API and the vault share: it
 * needs a new text version ("…/v2"), not an edit of v1, once anything has been written on chain.
 */
const VECTORS_SHA256 = '81757d64689e5299bc374d0c4620675092f330a150d702925223fcc4f74c6ff8';

interface EntryVectorInput {
  signer: string;
  path: string;
  generation: number;
  derivation_version: number;
  chain: string;
  address: string;
  salt_hex: string;
}
interface EntryVector {
  title: string;
  input: EntryVectorInput;
  parts: [string, string][];
  preimage_hex: string;
  entry_hex: string;
}
interface WriteVectorInput {
  signer: string;
  path: string;
  generation: number;
  derivation_version: number;
  entries: { chain: string; entry_hex: string }[];
}
interface WriteVector {
  title: string;
  input: WriteVectorInput;
  payload_parts: [string, string][];
  payload_hex: string;
  message_parts: [string, string][];
  message_hex: string;
  signature_hex: string;
}
interface Vectors {
  domain: string;
  write_prefix: string;
  session_domain: string;
  write_counter: number;
  chains: string[];
  generation: number;
  derivation_versions: number[];
  session_seed_hex: string;
  session_pk_hex: string;
  addresses: Record<FingerprintChain, string>;
  entries: Record<FingerprintChain, EntryVector>;
  must_differ: EntryVector[];
  refused_entries: { title: string; input: EntryVectorInput }[];
  writes: Record<'three' | 'one' | 'stellar_near' | 'evm_near', WriteVector>;
  refused_writes: { title: string; input: WriteVectorInput }[];
  refused_signatures: {
    title: string;
    write: 'three';
    public_key_hex: string;
    message_hex: string;
    signature_hex: string;
    typescript: 'refused' | 'accepted';
    contract: 'refused';
  }[];
}

const RAW = readFileSync(VECTORS_FILE);
const V = JSON.parse(RAW.toString('utf8')) as Vectors;

const entryInput = (i: EntryVectorInput): WalletFingerprintInput => ({
  signer: i.signer,
  path: i.path,
  generation: i.generation,
  derivationVersion: i.derivation_version,
  chain: i.chain as FingerprintChain,
  address: i.address,
  salt: fromHex(i.salt_hex),
});
const writeInput = (i: WriteVectorInput): WalletFingerprintWriteInput => ({
  signer: i.signer,
  path: i.path,
  generation: i.generation,
  derivationVersion: i.derivation_version,
  entries: i.entries.map((e) => ({ chain: e.chain as FingerprintChain, entry: fromHex(e.entry_hex) })),
});
const joined = (parts: [string, string][]): string => parts.map(([, h]) => h).join('');
const SESSION_PK = fromHex(V.session_pk_hex);

describe('wallet-fingerprint-v1.json', () => {
  it('is the pinned file (a changed layout is a new version, not an edit)', () => {
    expect(createHash('sha256').update(RAW).digest('hex')).toBe(VECTORS_SHA256);
  });

  it('agrees with the module\'s constants', () => {
    expect(V.domain).toBe(WALLET_FINGERPRINT_DOMAIN);
    expect(utf8(WALLET_FINGERPRINT_DOMAIN)).toHaveLength(29);
    // The text is ended by 0x00 in every preimage.
    for (const chain of FINGERPRINT_CHAINS) expect(V.entries[chain].preimage_hex.slice(0, 60)).toBe(`${toHex(utf8(WALLET_FINGERPRINT_DOMAIN))}00`);
    expect(V.write_prefix).toBe(WALLET_FINGERPRINT_WRITE_PREFIX);
    expect(V.session_domain).toBe(SESSION_MESSAGE_DOMAIN);
    expect(V.write_counter).toBe(WALLET_FINGERPRINT_WRITE_COUNTER);
    expect(V.write_counter).toBe(0);
    expect(V.chains).toEqual([...FINGERPRINT_CHAINS]);
    expect(V.generation).toBe(FINGERPRINT_GENERATION);
    expect(V.derivation_versions).toEqual([...FINGERPRINT_DERIVATION_VERSIONS]);
    expect(toHex(ed25519.getPublicKey(fromHex(V.session_seed_hex)))).toBe(V.session_pk_hex);
  });
});

describe('the entry', () => {
  it('reproduces each chain\'s preimage and entry, part by part', () => {
    for (const chain of FINGERPRINT_CHAINS) {
      const v = V.entries[chain];
      expect(joined(v.parts), v.title).toBe(v.preimage_hex);
      expect(toHex(walletFingerprintPreimage(entryInput(v.input))), v.title).toBe(v.preimage_hex);
      expect(toHex(walletFingerprint(entryInput(v.input))), v.title).toBe(v.entry_hex);
      expect(walletFingerprint(entryInput(v.input))).toHaveLength(FINGERPRINT_ENTRY_BYTES);
    }
  });

  it('the vector addresses are what the repository\'s own encoders make (G… StrKey, EIP-55, implicit id)', () => {
    expect(stellarAddress(ed25519.getPublicKey(new Uint8Array(32).fill(1)))).toBe(V.addresses.stellar);
    expect(nearImplicitAccountId(ed25519.getPublicKey(new Uint8Array(32).fill(3)))).toBe(V.addresses.near);
    for (const chain of FINGERPRINT_CHAINS) expect(canonicalWalletAddress(chain, V.addresses[chain])).toBe(V.addresses[chain]);
  });

  it('gives another entry for each input changed, the field boundary included', () => {
    const seen = new Set(FINGERPRINT_CHAINS.map((c) => V.entries[c].entry_hex));
    expect(V.must_differ.length).toBeGreaterThanOrEqual(11);
    for (const v of V.must_differ) {
      expect(toHex(walletFingerprintPreimage(entryInput(v.input))), v.title).toBe(v.preimage_hex);
      const e = toHex(walletFingerprint(entryInput(v.input)));
      expect(e, v.title).toBe(v.entry_hex);
      expect(seen.has(e), v.title).toBe(false);
      seen.add(e);
    }
  });

  it('refuses every vector input marked refused: non-canonical addresses, unknown chains, wrong lengths, malformed fields', () => {
    expect(V.refused_entries.length).toBeGreaterThanOrEqual(30);
    for (const v of V.refused_entries) {
      expect(() => walletFingerprintPreimage(entryInput(v.input)), v.title).toThrow();
      expect(() => walletFingerprint(entryInput(v.input)), v.title).toThrow();
    }
  });

  it('refuses a lowercase EVM address rather than hashing it (it would read as a mismatch later)', () => {
    const lower = V.addresses.evm.toLowerCase();
    expect(lower).not.toBe(V.addresses.evm);
    // The wallet record's reader accepts and normalises it; the fingerprint never does.
    expect(canonicalWalletAddress('evm', lower)).toBe(V.addresses.evm);
    expect(isCanonicalFingerprintAddress('evm', lower)).toBe(false);
    expect(() => walletFingerprint({ ...entryInput(V.entries.evm.input), address: lower })).toThrow(/canonical/u);
  });

  it('refuses text that is not well-formed UTF-16: a lone surrogate would encode as U+FFFD and collide', () => {
    const base = entryInput(V.entries.evm.input);
    const lone = 's#google#ab\uD800#0';
    const replaced = 's#google#ab\uFFFD#0';
    // The hazard: both strings give the same UTF-8 bytes.
    expect(toHex(utf8(lone))).toBe(toHex(utf8(replaced)));
    expect(walletFingerprint({ ...base, path: replaced })).toHaveLength(32);
    expect(() => walletFingerprint({ ...base, path: lone })).toThrow(/well-formed/u);
    for (const path of ['s#google#\uDC00#0', '\uD800s#google#ab#0', 's#google#ab\uD83D\uD83D#0']) expect(() => walletFingerprint({ ...base, path })).toThrow(/well-formed/u);
    // A paired surrogate (one character outside the BMP) is fine.
    expect(walletFingerprint({ ...base, path: 's#google#\uD83D\uDE00#0' })).toHaveLength(32);
    expect(() => walletFingerprint({ ...base, signer: 'hana-signer.testnet\uD800' })).toThrow();
    expect(isCanonicalFingerprintAddress('evm', `${V.addresses.evm}\uD800`)).toBe(false);
    expect(() => walletFingerprintWritePayload({ ...writeInput(V.writes.one.input), path: lone })).toThrow(/well-formed/u);
  });

  it('refuses inputs a JSON body could carry in the wrong type', () => {
    const base = entryInput(V.entries.evm.input);
    const bad: unknown[] = [
      { ...base, salt: Array.from(base.salt) },
      { ...base, generation: '1' },
      { ...base, derivationVersion: 1n },
      { ...base, generation: Number.NaN },
      { ...base, address: null },
      { ...base, chain: undefined },
      { ...base, path: 7 },
      { ...base, signer: null },
    ];
    for (const b of bad) expect(() => walletFingerprintPreimage(b as WalletFingerprintInput)).toThrow();
  });

  it('builds for any u32 generation and derivation version (the contract uses its own generation, 1, accepts derivation versions [1] and never 0)', () => {
    const base = entryInput(V.entries.evm.input);
    expect(walletFingerprint({ ...base, generation: 0xffffffff })).toHaveLength(32);
    expect(walletFingerprint({ ...base, derivationVersion: 0 })).toHaveLength(32);
  });
});

describe('canonical addresses', () => {
  const seeds = Array.from({ length: 24 }, (_, i) => new Uint8Array(32).fill(i + 1));

  it('accepts what the derivation\'s encoders produce, on every chain', () => {
    for (const seed of seeds) {
      expect(isCanonicalFingerprintAddress('stellar', stellarAddress(ed25519.getPublicKey(seed)))).toBe(true);
      expect(isCanonicalFingerprintAddress('near', nearImplicitAccountId(ed25519.getPublicKey(seed)))).toBe(true);
      expect(isCanonicalFingerprintAddress('evm', evmAddress(secp256k1.getPublicKey(seed, false)))).toBe(true);
    }
  });

  it('is exactly "the wallet record\'s canonical form, unchanged" on every chain', () => {
    const samples: [FingerprintChain, string][] = [];
    for (const chain of FINGERPRINT_CHAINS) {
      const a = V.addresses[chain];
      samples.push([chain, a], [chain, a.toLowerCase()], [chain, a.toUpperCase()], [chain, ` ${a}`], [chain, `${a} `], [chain, '']);
      for (const other of FINGERPRINT_CHAINS) samples.push([chain, V.addresses[other]]);
    }
    for (const v of V.refused_entries) if (isFingerprintChain(v.input.chain)) samples.push([v.input.chain, v.input.address]);
    for (const [chain, a] of samples) expect(isCanonicalFingerprintAddress(chain, a), `${chain} ${a}`).toBe(canonicalWalletAddress(chain, a) === a);
  });

  it('refuses non-strings and unknown chains', () => {
    for (const x of [null, undefined, 1, {}, [V.addresses.evm], utf8(V.addresses.evm)]) expect(isCanonicalFingerprintAddress('evm', x)).toBe(false);
    expect(isCanonicalFingerprintAddress('solana' as FingerprintChain, V.addresses.near)).toBe(false);
  });

  it('the chain names are the wallet record\'s, in its order, and nothing else', () => {
    expect([...FINGERPRINT_CHAINS]).toEqual([...WALLET_RECORD_CHAINS_V2]);
    expect(FINGERPRINT_MAX_ENTRIES).toBe(3);
    for (const c of ['Stellar', 'EVM', 'eth', 'eip155', 'solana', '', 'near ', 'evm\u0000', 'constructor', '__proto__']) expect(isFingerprintChain(c), c).toBe(false);
    for (const c of FINGERPRINT_CHAINS) expect(isFingerprintChain(c)).toBe(true);
    expect(FINGERPRINT_DERIVATION_VERSIONS).toContain(DERIVATION_V1.version);
    expect(FINGERPRINT_SALT_BYTES).toBe(32);
  });
});

describe('the write', () => {
  it('reproduces each payload and counter-0 message, and the vector signature verifies', () => {
    for (const v of Object.values(V.writes)) {
      const input = writeInput(v.input);
      expect(joined(v.payload_parts), v.title).toBe(v.payload_hex);
      expect(toHex(walletFingerprintWritePayload(input)), v.title).toBe(v.payload_hex);
      expect(joined(v.message_parts), v.title).toBe(v.message_hex);
      expect(toHex(walletFingerprintWriteMessage(input)), v.title).toBe(v.message_hex);
      expect(toHex(sessionMessage(0, fromHex(v.payload_hex)))).toBe(v.message_hex);
      expect(fromHex(v.message_hex)).toHaveLength(59);
      // Ed25519 is deterministic: the same seed signs the same bytes.
      expect(toHex(ed25519.sign(fromHex(v.message_hex), fromHex(V.session_seed_hex))), v.title).toBe(v.signature_hex);
      expect(verifyWalletFingerprintWrite(SESSION_PK, input, fromHex(v.signature_hex)), v.title).toBe(true);
    }
  });

  it('the entries in a write are the vector entries', () => {
    for (const e of V.writes.three.input.entries) expect(e.entry_hex).toBe(V.entries[e.chain as FingerprintChain].entry_hex);
  });

  it('takes entries only in the fixed order stellar, evm, near; a subset keeps it', () => {
    expect(V.writes.stellar_near.input.entries.map((e) => e.chain)).toEqual(['stellar', 'near']);
    expect(V.writes.evm_near.input.entries.map((e) => e.chain)).toEqual(['evm', 'near']);
    const three = writeInput(V.writes.three.input);
    const [st, ev, ne] = three.entries as [WalletFingerprintEntry, WalletFingerprintEntry, WalletFingerprintEntry];
    const orders = [
      [st, ev, ne],
      [st, ne, ev],
      [ev, st, ne],
      [ev, ne, st],
      [ne, st, ev],
      [ne, ev, st],
      [st, ev],
      [ev, st],
      [st, ne],
      [ne, st],
      [ev, ne],
      [ne, ev],
    ];
    for (const entries of orders) {
      const inOrder = entries.every((e, k) => k === 0 || FINGERPRINT_CHAINS.indexOf(entries[k - 1]!.chain) < FINGERPRINT_CHAINS.indexOf(e.chain));
      const build = () => walletFingerprintWritePayload({ ...three, entries });
      if (inOrder) expect(build).not.toThrow();
      else expect(build, entries.map((e) => e.chain).join(',')).toThrow(/order/u);
    }
    expect(V.refused_writes.map((w) => w.title)).toEqual(expect.arrayContaining(['near before evm', 'evm before stellar']));
  });

  it('refused_signatures: each verifies as the vectors say for TypeScript, and the contract refuses every one (D987)', () => {
    expect(V.refused_signatures).toHaveLength(17);
    // B3: the R-with-a-small-order-part vector passes noble's cofactored check alone; the verifier refuses it.
    const torsion = V.refused_signatures.find((r) => r.title.startsWith('the valid key with R moved by a point of order 2'))!;
    expect(ed25519.verify(fromHex(torsion.signature_hex), fromHex(torsion.message_hex), fromHex(torsion.public_key_hex), { zip215: false })).toBe(true);
    expect(verifyWalletFingerprintWrite(fromHex(torsion.public_key_hex), writeInput(V.writes.three.input), fromHex(torsion.signature_hex))).toBe(false);
    for (const r of V.refused_signatures) {
      const w = V.writes[r.write];
      expect(r.message_hex, r.title).toBe(w.message_hex);
      expect(toHex(walletFingerprintWriteMessage(writeInput(w.input))), r.title).toBe(r.message_hex);
      expect(verifyWalletFingerprintWrite(fromHex(r.public_key_hex), writeInput(w.input), fromHex(r.signature_hex)), r.title).toBe(r.typescript === 'accepted');
      expect(r.contract, r.title).toBe('refused');
    }
    // The small-order case: noble accepts it only with zip215 on, which the verifier never uses.
    const small = V.refused_signatures.find((r) => r.title.startsWith('a small-order public key (the identity point)'))!;
    expect(ed25519.verify(fromHex(small.signature_hex), fromHex(small.message_hex), fromHex(small.public_key_hex), { zip215: true })).toBe(true);
    expect(ed25519.verify(fromHex(small.signature_hex), fromHex(small.message_hex), fromHex(small.public_key_hex), { zip215: false })).toBe(false);
  });

  it('refuses a signature whose R carries a small-order part: noble (cofactored) accepts it, the contract’s env::ed25519_verify (cofactorless) refuses it (re-review B3)', () => {
    const P = ed25519.ExtendedPoint;
    const L = ed25519.CURVE.n;
    const le = (b: Uint8Array) => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
    const bytes = (n: bigint) => Uint8Array.from({ length: 32 }, (_, j) => Number((n >> BigInt(8 * j)) & 255n));
    const seed = new Uint8Array(32).fill(7);
    const { scalar: a, pointBytes: pk } = ed25519.utils.getExtendedPublicKey(seed);
    const input = writeInput(V.writes.three.input);
    const message = walletFingerprintWriteMessage(input);
    // The point of order 2, (0, −1): R' = rB + T.
    const T = P.fromHex('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f');
    expect(T.isSmallOrder()).toBe(true);
    const r = 123456789n;
    const rTorsion = P.BASE.multiply(r).add(T).toRawBytes();
    const k = le(createHash('sha512').update(rTorsion).update(pk).update(message).digest()) % L;
    const sig = new Uint8Array([...rTorsion, ...bytes((r + k * a) % L)]);
    expect(ed25519.verify(sig, message, pk, { zip215: false })).toBe(true);
    expect(verifyWalletFingerprintWrite(pk, input, sig)).toBe(false);
    // The same key's ordinary signature still passes both checks.
    expect(verifyWalletFingerprintWrite(pk, input, ed25519.sign(message, seed))).toBe(true);
  });

  it('refuses the keys the contract refuses (D987): the small-order list, y >= p, every weak-key vector; not ordinary keys', () => {
    expect(SMALL_ORDER_ED25519_KEYS_HEX).toHaveLength(10);
    for (const h of SMALL_ORDER_ED25519_KEYS_HEX) expect(isWeakEd25519PublicKey(fromHex(h)), h).toBe(true);
    // The first eight are the canonical small-order points: noble decodes each and finds it small-order.
    for (const h of SMALL_ORDER_ED25519_KEYS_HEX.slice(0, 8)) {
      const point = ed25519.Point.fromHex(h);
      expect(point.isSmallOrder(), h).toBe(true);
      expect(point.toHex(), h).toBe(h);
    }
    const weakVectors = V.refused_signatures.filter((r) => r.title.includes('small-order') || r.title.includes('non-canonical key'));
    expect(weakVectors).toHaveLength(12);
    for (const r of weakVectors) expect(isWeakEd25519PublicKey(fromHex(r.public_key_hex)), r.title).toBe(true);
    // y >= p with or without the sign bit; y = p - 2 and ordinary keys pass.
    const p = fromHex('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f');
    for (const [first, last] of [[0xed, 0x7f], [0xf0, 0xff], [0xff, 0x7f], [0xff, 0xff]] as const) {
      const k = Uint8Array.from(p);
      k[0] = first;
      k[31] = last;
      expect(isWeakEd25519PublicKey(k), toHex(k)).toBe(true);
    }
    const below = Uint8Array.from(p);
    below[0] = 0xeb;
    expect(isWeakEd25519PublicKey(below)).toBe(false);
    expect(isWeakEd25519PublicKey(SESSION_PK)).toBe(false);
    for (let seed = 0; seed < 64; seed++) expect(isWeakEd25519PublicKey(ed25519.getPublicKey(new Uint8Array(32).fill(seed))), String(seed)).toBe(false);
    // Anything that isn't a 32-byte key is refused too, so a caller relying on this check alone refuses it.
    for (const n of [0, 31, 33, 64]) expect(isWeakEd25519PublicKey(new Uint8Array(n)), String(n)).toBe(true);
    expect(isWeakEd25519PublicKey(Array.from(SESSION_PK) as unknown as Uint8Array)).toBe(true);
  });

  it('refuses every vector write marked refused (0 or 4 entries, a chain twice, an unknown chain, wrong entry lengths)', () => {
    for (const v of V.refused_writes) {
      expect(() => walletFingerprintWritePayload(writeInput(v.input)), v.title).toThrow();
      expect(() => walletFingerprintWriteMessage(writeInput(v.input)), v.title).toThrow();
      expect(verifyWalletFingerprintWrite(SESSION_PK, writeInput(v.input), fromHex(V.writes.three.signature_hex)), v.title).toBe(false);
    }
  });

  it('a signature is good for one signer, one path, one generation, one derivation version and the exact entries only', () => {
    const v = V.writes.three;
    const input = writeInput(v.input);
    const sig = fromHex(v.signature_hex);
    const flipped = Uint8Array.from(input.entries[1]!.entry);
    flipped[0]! ^= 1;
    const changed: WalletFingerprintWriteInput[] = [
      { ...input, signer: 'hana-signer-other.testnet' },
      // Review S2: a session key registered again on another path can't carry an old write signature to it.
      { ...input, path: 'scope_demo#google#109876543210987654322#0' },
      { ...input, path: 'scope_demo#google#109876543210987654321#1' },
      { ...input, generation: 2 },
      { ...input, derivationVersion: 2 },
      { ...input, entries: input.entries.slice(0, 2) },
      { ...input, entries: [input.entries[0]!, { chain: 'evm', entry: flipped }, input.entries[2]!] },
    ];
    for (const c of changed) expect(verifyWalletFingerprintWrite(SESSION_PK, c, sig)).toBe(false);
    expect(verifyWalletFingerprintWrite(SESSION_PK, input, sig)).toBe(true);
  });

  it('refuses an all-zero entry, alone or beside valid ones, as the contract does', () => {
    const three = writeInput(V.writes.three.input);
    const zeroEntry = new Uint8Array(32);
    const cases: WalletFingerprintWriteInput[] = [
      { ...three, entries: [{ chain: 'evm', entry: zeroEntry }] },
      { ...three, entries: [three.entries[0]!, { chain: 'evm', entry: zeroEntry }] },
      { ...three, entries: [three.entries[0]!, three.entries[1]!, { chain: 'near', entry: zeroEntry }] },
    ];
    for (const c of cases) {
      expect(() => walletFingerprintWritePayload(c)).toThrow("An entry can't be all zeros");
      expect(verifyWalletFingerprintWrite(SESSION_PK, c, fromHex(V.writes.three.signature_hex))).toBe(false);
    }
    expect(V.refused_writes.filter((w) => w.input.entries.some((e) => /^(?:00){32}$/u.test(e.entry_hex))).map((w) => w.input.entries.map((e) => e.chain))).toEqual([['evm'], ['stellar', 'evm']]);
    // One non-zero byte is enough.
    const one = Uint8Array.from(zeroEntry);
    one[31] = 1;
    expect(() => walletFingerprintWritePayload({ ...three, entries: [{ chain: 'evm', entry: one }] })).not.toThrow();
  });

  it('refuses another key, a counter other than 0, and malformed keys or signatures', () => {
    const v = V.writes.three;
    const input = writeInput(v.input);
    const sig = fromHex(v.signature_hex);
    const otherSeed = new Uint8Array(32).fill(10);
    expect(verifyWalletFingerprintWrite(ed25519.getPublicKey(otherSeed), input, sig)).toBe(false);
    // The same payload signed at counter 1 (what derive_key would take) is not a write signature.
    const atOne = ed25519.sign(sessionMessage(1, walletFingerprintWritePayload(input)), fromHex(V.session_seed_hex));
    expect(verifyWalletFingerprintWrite(SESSION_PK, input, atOne)).toBe(false);
    expect(verifyWalletFingerprintWrite(SESSION_PK.subarray(0, 31), input, sig)).toBe(false);
    expect(verifyWalletFingerprintWrite(SESSION_PK, input, sig.subarray(0, 63))).toBe(false);
    expect(verifyWalletFingerprintWrite(SESSION_PK, input, new Uint8Array(64))).toBe(false);
    const tampered = Uint8Array.from(sig);
    tampered[63]! ^= 0x80;
    expect(verifyWalletFingerprintWrite(SESSION_PK, input, tampered)).toBe(false);
  });
});

// ---- domain separation ----

const root = fileURLToPath(new URL('../../..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'target', 'test', 'tests', 'test-anvil', 'legacy', 'coverage']);

/** Every quoted text in the repository's sources that starts "hana-id-" or "hana-id/" and carries a version ("v1"). */
function versionedTextsInRepo(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      if (f.startsWith('.') || SKIP_DIRS.has(f)) continue;
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(?:[cm]?[jt]sx?|rs)$/u.test(f) && !/\.test\.[cm]?[jt]sx?$/u.test(f)) {
        for (const m of readFileSync(p, 'utf8').matchAll(/["'`](hana-id[-/][^"'`\s$]*)/gu)) {
          const text = m[1]!;
          if (/v\d+/u.test(text)) found.set(text, [...(found.get(text) ?? []), relative(root, p)]);
        }
      }
    }
  };
  for (const d of ['packages', 'apps', 'contracts', 'scripts']) walk(join(root, d));
  return found;
}

/** The index of the first byte where a and b differ, or -1 when one is a prefix of the other. */
function firstDifference(a: string, b: string): number {
  const x = utf8(a);
  const y = utf8(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return i;
  return -1;
}

describe('domain separation', () => {
  const texts = versionedTextsInRepo();

  it('the scan sees the repository\'s signing and hashing texts (it is not vacuous)', () => {
    for (const t of [
      SESSION_MESSAGE_DOMAIN,
      'hana-id/session/v1',
      CKD_PAYLOAD_PREFIX,
      CKD_LINK_PREFIX,
      CKD_PASSKEY_PREFIX,
      CREATE_PROOF_PREFIX,
      CREATE_PASSKEY_PREFIX,
      VAULT_MESSAGE_DOMAIN,
      IDENTITY_MESSAGE_DOMAIN,
      WALLET_RECORD_DOMAIN,
      WALLET_RECORD_SESSION_DOMAIN,
      'hana-id/identity/v1',
      'hana-id/link-new/v1',
      'hana-id/home/v1',
      'hana-id-home-v1:',
      'hana-id/approve/v1',
      'hana-id/chain-keys/v1/extract',
      'hana-id/passkey/v1',
      WALLET_FINGERPRINT_DOMAIN,
      WALLET_FINGERPRINT_WRITE_PREFIX,
    ]) {
      expect(texts.has(t), t).toBe(true);
    }
    expect(texts.size).toBeGreaterThan(80);
  });

  it('the entry\'s text and the write\'s prefix are prefix-free against every other versioned text (and the spec\'s lookup text)', () => {
    // The spec's lookup message (not built yet) is checked too.
    const others = new Map(texts);
    others.set('hana-id/wallet-lookup/v1', ['docs/instant-signin-spec.md']);
    // Piece 3's message texts too (src/wallet-fingerprint/messages.ts).
    for (const ours of [WALLET_FINGERPRINT_DOMAIN, WALLET_FINGERPRINT_WRITE_PREFIX, WALLET_LOOKUP_DOMAIN, WALLET_FINGERPRINT_WITHDRAW_DOMAIN, WALLET_FINGERPRINT_CONFIRM_DOMAIN, EARLY_ADDRESSES_DISCARDED_DOMAIN, WALLET_FINGERPRINT_UNVERIFIED_DOMAIN]) {
      expect(texts.get(ours)?.some((f) => f.startsWith('packages/core/src/wallet-fingerprint/')), ours).toBe(true);
      for (const [other, where] of others) {
        if (other === ours) continue;
        expect(firstDifference(ours, other), `${ours} against ${other} (${where.join(', ')})`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('the write payload differs within its first 9 bytes from every other payload a session key signs on chain', () => {
    const prefixes = [CKD_PAYLOAD_PREFIX, CKD_LINK_PREFIX, CKD_PASSKEY_PREFIX, CREATE_PROOF_PREFIX, CREATE_PASSKEY_PREFIX, REVOKE_PAYLOAD];
    for (const p of prefixes) {
      const i = firstDifference(WALLET_FINGERPRINT_WRITE_PREFIX, p);
      expect(i, p).toBeGreaterThanOrEqual(0);
      expect(i, p).toBeLessThan(9);
    }
    // And on real payloads: the bytes themselves differ there.
    const payload = walletFingerprintWritePayload(writeInput(V.writes.three.input));
    const session = {
      signer: 'hana-signer.testnet',
      scopeId: 'scope_demo',
      sessionPublicKey: SESSION_PK,
      expiresAtMs: 1_800_000_000_000,
      keyIndex: 0,
      maxUses: 1,
      salt: new Uint8Array(32).fill(5),
    };
    for (const other of [createProofPayload(session), ckdPayload('a', 'b'), linkedCkdPayload('a', 'b', 'x.y.z', true), revokePayload()]) {
      let i = 0;
      while (i < Math.min(payload.length, other.length) && payload[i] === other[i]) i++;
      expect(i).toBeLessThan(9);
      expect(toHex(sha256(payload))).not.toBe(toHex(sha256(other)));
    }
  });

  it('the write message is a session message at counter 0 whose only difference from a create proof is the hash', () => {
    const message = walletFingerprintWriteMessage(writeInput(V.writes.three.input));
    const session = {
      signer: 'hana-signer.testnet',
      scopeId: 'scope_demo',
      sessionPublicKey: SESSION_PK,
      expiresAtMs: 1_800_000_000_000,
      keyIndex: 0,
      maxUses: 1,
      salt: new Uint8Array(32).fill(5),
    };
    const create = sessionMessage(0, createProofPayload(session));
    expect(message).toHaveLength(create.length);
    expect(toHex(message.subarray(0, 27))).toBe(toHex(create.subarray(0, 27)));
    expect(toHex(message.subarray(0, 19))).toBe(toHex(utf8(SESSION_MESSAGE_DOMAIN)));
    expect(toHex(message.subarray(19, 27))).toBe('0000000000000000');
    expect(toHex(message.subarray(27))).not.toBe(toHex(create.subarray(27)));
    const sig = ed25519.sign(create, fromHex(V.session_seed_hex));
    expect(verifyWalletFingerprintWrite(SESSION_PK, writeInput(V.writes.three.input), sig)).toBe(false);
  });
});

// ---- the module stays unused and unpublished (D982 piece 1) ----

/** An import or re-export of the module (by relative path or by the subpath), static or dynamic. */
const IMPORTS_IT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^'"]*wallet-fingerprint(?:\/[^'"]*)?['"]/u;

describe('the module\'s place', () => {
  const core = fileURLToPath(new URL('..', import.meta.url));
  const pkg = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8')) as { exports: Record<string, string>; publishConfig: { exports: Record<string, unknown> } };
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

  it('is a workspace subpath, not published, not in the root entry, and left out of the published build', () => {
    expect(pkg.exports['./wallet-fingerprint']).toBe('./src/wallet-fingerprint/index.ts');
    expect(pkg.publishConfig.exports).not.toHaveProperty('./wallet-fingerprint');
    expect(readFileSync(join(core, 'src', 'index.ts'), 'utf8')).not.toMatch(/wallet-fingerprint/u);
    expect(readFileSync(join(core, 'tsconfig.build.json'), 'utf8')).toMatch(/"exclude": \[[^\]]*"src\/wallet-fingerprint"/u);
  });

  it('nothing imports it but its tests, the API (piece 3), the vault (piece 4a: vault code only, never the partner client), the e2e stack’s server (its seeding route), the staff CLI’s read-only check (`instant-signin:check-record`) and the deployed-env check (`check-instant-signin`)', () => {
    const users: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        if (f === 'node_modules' || f === 'dist' || f === 'target' || f.startsWith('.')) continue;
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(?:[cm]?[jt]sx?|svelte|vue|html)$/u.test(f) && IMPORTS_IT.test(readFileSync(p, 'utf8'))) users.push(relative(root, p));
      }
    };
    for (const d of ['apps', 'packages', 'scripts']) walk(join(root, d));
    const outside = users.filter((u) => !u.startsWith('packages/core/src/wallet-fingerprint/'));
    expect(outside.filter((u) => u.startsWith('packages/core/')).sort()).toEqual(['packages/core/test/wallet-fingerprint-messages.test.ts', 'packages/core/test/wallet-fingerprint.test.ts']);
    // The vault's early check (piece 4a) is in the pages build only: the published SDK (packages/web/tsconfig.build.json,
    // the partner client) must not reach it, since this subpath is left out of the published core.
    // The e2e stack's server (Node, never a page) seeds records and the mocked contract's entries (`/__e2e/fingerprints`).
    // The staff CLI (Node, never a page): `instant-signin:check-record` recomputes entries to compare them with the chain.
    const allowed = ['apps/api/src/', 'apps/api/test/', 'packages/web/src/vault/early-', 'packages/web/test/vault/early-', 'apps/e2e/src/server/api.ts', 'scripts/lib/admin-instant-signin.ts', 'scripts/test/admin-instant-signin.test.ts', 'scripts/lib/instant-signin-check.ts'];
    expect(outside.filter((u) => !u.startsWith('packages/core/') && !allowed.some((a) => u.startsWith(a)))).toEqual([]);
    expect(outside.some((u) => u.startsWith('apps/api/src/'))).toBe(true);
    expect(outside.some((u) => u.startsWith('packages/web/src/vault/'))).toBe(true);
    expect(files(join(core, 'src', 'wallet-fingerprint')).map((f) => relative(core, f)).sort()).toEqual(['src/wallet-fingerprint/fingerprint.ts', 'src/wallet-fingerprint/index.ts', 'src/wallet-fingerprint/messages.ts']);
  });
});
