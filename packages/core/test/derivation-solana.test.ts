// Solana's derivation v1 tuple ("solana", "ed25519", 0), added 2026-12-16 (D1095), FINAL once shipped like the rest of
// derivation v1. It is additive: DERIVATION_V1, DERIVATION_V1_NEAR and their vectors (test/derivation.test.ts,
// test/derivation-near.test.ts) are untouched, and this file is Solana's own guard: the golden vectors in
// test/vectors/derivation-v1-solana.json (scripts/gen-derivation-solana-vectors.mjs, an independent implementation)
// must match the code, @solana/web3.js (the official library, a dev dependency only) must reproduce every address,
// export string and signature, and the vectors file and DERIVATION_V1_SOLANA must hash to the constants below. A
// failure here means an ADDRESS-CHANGING EDIT: every user's Solana address would change. Before the rule ships such an
// edit must be called out to the user; after it, never.
import { Keypair, PublicKey } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';
import { describe, expect, it } from 'vitest';
import { isSolanaAddress, parseSolanaAddress, solanaAddress } from '../src/addresses.ts';
import { fromHex, sha256, toHex, utf8 } from '../src/bytes.ts';
import {
  DERIVATION_V1,
  DERIVATION_V1_NEAR,
  DERIVATION_V1_SOLANA,
  SOLANA_ACCOUNT,
  chainAddress,
  chainPrivateKey,
  derivationInfo,
  deriveAddresses,
  deriveWalletAddresses,
  extractPrk,
  nearSeed,
  solanaPublicKey,
  solanaSeed,
  stellarSeed,
  withChainKey,
} from '../src/derivation.ts';
import { addressOfExport, exportKeyString, solanaSecretKey } from '../src/export.ts';
import { readText } from './helpers.ts';

/** sha256 of test/vectors/derivation-v1-solana.json, byte for byte. */
const SOLANA_VECTORS_SHA256 = '390679ff3afb4dce9105b9215f7cc0ae58ca2f6af6661106b71c613fa9cb2d52';
/** sha256 of JSON.stringify(DERIVATION_V1_SOLANA). */
const SOLANA_CONSTANTS_SHA256 = '46e67d2c627ce9f40e9381f598e4db3dd5c3cc1b8bc49267ff2eedde13e3311e';

interface SolanaVector {
  label: string;
  sHex: string;
  prkHex: string;
  solana: { account: number; infoHex: string; seedHex: string; publicKeyHex: string; address: string; exportBase58: string; signatureHex: string };
}
interface SolanaVectorFile {
  version: number;
  extractSalt: string;
  expandLabel: string;
  tuple: [string, string, number];
  message: string;
  vectors: SolanaVector[];
}

const TEXT = readText('vectors/derivation-v1-solana.json');
const V = JSON.parse(TEXT) as SolanaVectorFile;
const BASE = JSON.parse(readText('vectors/derivation-v1.json')) as { vectors: { sHex: string; accounts: { account: number; stellar: { address: string }; evm: { address: string } }[] }[] };
const NEAR = JSON.parse(readText('vectors/derivation-v1-near.json')) as { vectors: { sHex: string; accounts: { account: number; near: { accountId: string } }[] }[] };

describe('derivation v1 Solana guard', () => {
  it('the final Solana vectors file is unchanged (address-changing edit otherwise)', () => {
    expect(toHex(sha256(utf8(TEXT))), 'address-changing edit: test/vectors/derivation-v1-solana.json changed').toBe(SOLANA_VECTORS_SHA256);
  });

  it('DERIVATION_V1_SOLANA is unchanged and frozen (address-changing edit otherwise)', () => {
    expect(toHex(sha256(utf8(JSON.stringify(DERIVATION_V1_SOLANA)))), 'address-changing edit: DERIVATION_V1_SOLANA changed').toBe(SOLANA_CONSTANTS_SHA256);
    expect(DERIVATION_V1_SOLANA).toEqual({ namespace: 'solana', curve: 'ed25519', length: 32 });
    expect(Object.isFrozen(DERIVATION_V1_SOLANA)).toBe(true);
    expect(SOLANA_ACCOUNT).toBe(0);
  });

  it('is additive: neither DERIVATION_V1 nor DERIVATION_V1_NEAR gains or changes a member', () => {
    expect(Object.keys(DERIVATION_V1)).toEqual(['version', 'extractSalt', 'expandLabel', 'stellar', 'evm']);
    expect(DERIVATION_V1_NEAR).toEqual({ namespace: 'near', curve: 'ed25519', length: 32 });
    expect([V.version, V.extractSalt, V.expandLabel]).toEqual([DERIVATION_V1.version, DERIVATION_V1.extractSalt, DERIVATION_V1.expandLabel]);
    expect(V.tuple).toEqual([DERIVATION_V1_SOLANA.namespace, DERIVATION_V1_SOLANA.curve, DERIVATION_V1_SOLANA.length]);
  });

  it('golden info bytes', () => {
    expect(toHex(derivationInfo('solana', 'ed25519', 0))).toBe(
      '1c00000068616e612d69642f636861696e2d6b6579732f76312f657870616e6406000000736f6c616e61070000006564323535313900000000',
    );
  });

  it('the vectors use the same S as the Stellar, EVM and NEAR vectors', () => {
    expect(V.vectors.map((v) => v.sHex)).toEqual(BASE.vectors.map((v) => v.sHex));
    expect(V.vectors.map((v) => v.sHex)).toEqual(NEAR.vectors.map((v) => v.sHex));
  });

  it('only account 0 is derived', () => {
    const prk = extractPrk(fromHex(V.vectors[0]!.sHex));
    expect(() => solanaSeed(prk, 1)).toThrow(/account must be 0/u);
    expect(() => chainPrivateKey(prk, 'solana', 1)).toThrow(/account must be 0/u);
    expect(() => chainAddress(prk, 'solana', 2)).toThrow(/account must be 0/u);
  });
});

describe.each(V.vectors)('Solana vector: $label', (v) => {
  const a = v.solana;

  it('info, seed, public key, address and export string', () => {
    const prk = extractPrk(fromHex(v.sHex));
    expect(toHex(prk)).toBe(v.prkHex);
    expect(toHex(derivationInfo('solana', 'ed25519', a.account))).toBe(a.infoHex);
    expect(toHex(solanaSeed(prk))).toBe(a.seedHex);
    expect(toHex(chainPrivateKey(prk, 'solana'))).toBe(a.seedHex);
    expect(toHex(solanaPublicKey(prk))).toBe(a.publicKeyHex);
    expect(chainAddress(prk, 'solana')).toBe(a.address);
    expect(solanaAddress(fromHex(a.publicKeyHex))).toBe(a.address);
    expect(exportKeyString(prk, 'solana')).toBe(a.exportBase58);
    expect(addressOfExport('solana', a.exportBase58)).toBe(a.address);
  });

  it('@solana/web3.js reproduces the address from the seed, the export imports at the same key, and the signature verifies', () => {
    const fromSeed = Keypair.fromSeed(fromHex(a.seedHex));
    expect(fromSeed.publicKey.toBase58()).toBe(a.address);
    expect(new PublicKey(a.address).toBuffer().toString('hex')).toBe(a.publicKeyHex);
    const imported = Keypair.fromSecretKey(decode58(a.exportBase58));
    expect(imported.publicKey.toBase58()).toBe(a.address);
    expect(Buffer.from(imported.secretKey).toString('hex')).toBe(a.seedHex + a.publicKeyHex);
    // The pinned signature is the vault's signer's (noble) and node's alike, and verifies under the Solana key.
    const prk = extractPrk(fromHex(v.sHex));
    const sig = withChainKey(prk, 'solana', 0, (seed) => ed25519.sign(utf8(V.message), seed));
    expect(toHex(sig)).toBe(a.signatureHex);
    expect(ed25519.verify(sig, utf8(V.message), fromSeed.publicKey.toBytes())).toBe(true);
  });

  it('no existing address moves: the Stellar, EVM and NEAR addresses of this S are the pinned ones', () => {
    const prk = extractPrk(fromHex(v.sHex));
    const base = BASE.vectors.find((b) => b.sHex === v.sHex)!.accounts.find((x) => x.account === 0)!;
    const near = NEAR.vectors.find((b) => b.sHex === v.sHex)!.accounts.find((x) => x.account === 0)!;
    expect(deriveAddresses(prk)).toEqual({ stellar: base.stellar.address, evm: base.evm.address });
    expect(deriveWalletAddresses(prk)).toEqual({ stellar: base.stellar.address, evm: base.evm.address, near: near.near.accountId });
    expect(a.address).not.toBe(near.near.accountId);
  });
});

/**
 * base58 → bytes with the reference alphabet, written here (independent of @scure/base, which the code under test
 * uses): the 64-byte secret key as a wallet user pastes it, for Keypair.fromSecretKey, which takes bytes.
 */
function decode58(text: string): Uint8Array {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('bad base58');
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const ch of text) {
    if (ch !== '1') break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

describe('Solana separation and zeroisation', () => {
  it('the Solana seed is neither the Stellar nor the NEAR seed (same curve, other namespace)', () => {
    for (const v of V.vectors) {
      const prk = extractPrk(fromHex(v.sHex));
      const solana = toHex(solanaSeed(prk));
      expect(solana).not.toBe(toHex(stellarSeed(prk, 0)));
      expect(solana).not.toBe(toHex(nearSeed(prk, 0)));
    }
    const all = V.vectors.map((v) => v.solana.address);
    expect(new Set(all).size).toBe(all.length);
  });

  it('withChainKey zeroes the Solana seed after use', () => {
    const prk = extractPrk(fromHex(V.vectors[0]!.sHex));
    let seen: Uint8Array | null = null;
    withChainKey(prk, 'solana', 0, (k) => {
      seen = k;
    });
    expect([...seen!].every((b) => b === 0)).toBe(true);
  });

  it('solanaSecretKey takes a 32-byte seed', () => {
    expect(() => solanaSecretKey(new Uint8Array(31))).toThrow(/32 bytes/u);
  });
});

describe('Solana address helpers', () => {
  const addr = V.vectors[0]!.solana.address;

  it.each([
    [addr, true],
    ['11111111111111111111111111111111', true], // the System Program (32 zero bytes)
    [new PublicKey(new Uint8Array(32).fill(255)).toBase58(), true],
    [`${new PublicKey(new Uint8Array(32).fill(255)).toBase58()}1`, false], // 45 characters
    [`${addr}zz`, false], // more than 32 bytes
    [addr.slice(1), false],
    ['1' + addr, false], // a leading zero byte more: 33 bytes
    ['0OIl' + addr.slice(4), false],
    ['', false],
    [12, false],
  ])('isSolanaAddress(%j) = %j', (v, ok) => {
    expect(isSolanaAddress(v)).toBe(ok);
  });

  it('parses strictly: 32 bytes that encode back to the same text', () => {
    expect(toHex(parseSolanaAddress(addr))).toBe(V.vectors[0]!.solana.publicKeyHex);
    expect(() => parseSolanaAddress('1111111111111111111111111111111')).toThrow(); // 31 zero bytes
    expect(() => solanaAddress(new Uint8Array(31))).toThrow(/32 bytes/u);
  });

  it('addressOfExport refuses malformed Solana secret keys', () => {
    const exp = V.vectors[0]!.solana.exportBase58;
    expect(() => addressOfExport('solana', `${exp}1`)).toThrow();
    expect(() => addressOfExport('solana', exp.slice(1))).toThrow();
    expect(() => addressOfExport('solana', `ed25519:${exp}`)).toThrow();
    // Another vector's public half after this seed: the halves disagree.
    const mine = decode58(exp);
    const other = decode58(V.vectors[1]!.solana.exportBase58);
    const mixed = Uint8Array.from([...mine.slice(0, 32), ...other.slice(32)]);
    expect(encode58(mine)).toBe(exp);
    expect(() => addressOfExport('solana', encode58(mixed))).toThrow(/disagree/u);
  });
});

function encode58(bytes: Uint8Array): string {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}
