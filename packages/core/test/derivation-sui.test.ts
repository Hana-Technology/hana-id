// Sui's derivation v1 tuple ("sui", "ed25519", 0), added 2026-12-16 (D1095), FINAL once shipped like the rest of
// derivation v1. It is additive: DERIVATION_V1, DERIVATION_V1_NEAR, DERIVATION_V1_SOLANA and their vectors are
// untouched, and this file is Sui's own guard: the golden vectors in test/vectors/derivation-v1-sui.json
// (scripts/gen-derivation-sui-vectors.mjs, an independent implementation) must match the code, @mysten/sui (the official
// library, a dev dependency only, never in the vault: D1095 point 8) must reproduce every address, export string and
// signature, and the vectors file and DERIVATION_V1_SUI must hash to the constants below. A failure here means an
// ADDRESS-CHANGING EDIT: every user's Sui address would change. Before the rule ships such an edit must be called out
// to the user; after it, never.
import { decodeSuiPrivateKey } from '@mysten/sui/cryptography';
import { Ed25519Keypair, Ed25519PublicKey } from '@mysten/sui/keypairs/ed25519';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { ed25519 } from '@noble/curves/ed25519';
import { bech32, bech32m } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { isSuiAddress, parseSuiAddress, suiAddress } from '../src/addresses.ts';
import { fromHex, sha256, toHex, utf8 } from '../src/bytes.ts';
import {
  DERIVATION_V1,
  DERIVATION_V1_NEAR,
  DERIVATION_V1_SOLANA,
  DERIVATION_V1_SUI,
  SUI_ACCOUNT,
  chainAddress,
  chainPrivateKey,
  derivationInfo,
  deriveAddresses,
  deriveWalletAddresses,
  extractPrk,
  nearSeed,
  solanaSeed,
  stellarSeed,
  suiPublicKey,
  suiSeed,
  withChainKey,
} from '../src/derivation.ts';
import { addressOfExport, exportKeyString, suiPrivateKey } from '../src/export.ts';
import { readText } from './helpers.ts';

/** sha256 of test/vectors/derivation-v1-sui.json, byte for byte. */
const SUI_VECTORS_SHA256 = '120febca239678fa4a6195b0bbbca0262d3a41771721afa4072f69e77d01f0af';
/** sha256 of JSON.stringify(DERIVATION_V1_SUI). */
const SUI_CONSTANTS_SHA256 = '66a2cde015808f84f41ed46c23fcd4efd3c7e95fbbad10241785ac9eaf630f0b';

interface SuiVector {
  label: string;
  sHex: string;
  prkHex: string;
  sui: { account: number; infoHex: string; seedHex: string; publicKeyHex: string; address: string; exportBech32: string; signatureHex: string };
}
interface SuiVectorFile {
  version: number;
  extractSalt: string;
  expandLabel: string;
  tuple: [string, string, number];
  message: string;
  vectors: SuiVector[];
}

const TEXT = readText('vectors/derivation-v1-sui.json');
const V = JSON.parse(TEXT) as SuiVectorFile;
const BASE = JSON.parse(readText('vectors/derivation-v1.json')) as { vectors: { sHex: string; accounts: { account: number; stellar: { address: string }; evm: { address: string } }[] }[] };
const NEAR = JSON.parse(readText('vectors/derivation-v1-near.json')) as { vectors: { sHex: string; accounts: { account: number; near: { accountId: string } }[] }[] };
const SOLANA = JSON.parse(readText('vectors/derivation-v1-solana.json')) as { vectors: { sHex: string; solana: { address: string; seedHex: string } }[] };

describe('derivation v1 Sui guard', () => {
  it('the final Sui vectors file is unchanged (address-changing edit otherwise)', () => {
    expect(toHex(sha256(utf8(TEXT))), 'address-changing edit: test/vectors/derivation-v1-sui.json changed').toBe(SUI_VECTORS_SHA256);
  });

  it('DERIVATION_V1_SUI is unchanged and frozen (address-changing edit otherwise)', () => {
    expect(toHex(sha256(utf8(JSON.stringify(DERIVATION_V1_SUI)))), 'address-changing edit: DERIVATION_V1_SUI changed').toBe(SUI_CONSTANTS_SHA256);
    expect(DERIVATION_V1_SUI).toEqual({ namespace: 'sui', curve: 'ed25519', length: 32 });
    expect(Object.isFrozen(DERIVATION_V1_SUI)).toBe(true);
    expect(SUI_ACCOUNT).toBe(0);
  });

  it('is additive: DERIVATION_V1, DERIVATION_V1_NEAR and DERIVATION_V1_SOLANA gain or change nothing', () => {
    expect(Object.keys(DERIVATION_V1)).toEqual(['version', 'extractSalt', 'expandLabel', 'stellar', 'evm']);
    expect(DERIVATION_V1_NEAR).toEqual({ namespace: 'near', curve: 'ed25519', length: 32 });
    expect(DERIVATION_V1_SOLANA).toEqual({ namespace: 'solana', curve: 'ed25519', length: 32 });
    expect([V.version, V.extractSalt, V.expandLabel]).toEqual([DERIVATION_V1.version, DERIVATION_V1.extractSalt, DERIVATION_V1.expandLabel]);
    expect(V.tuple).toEqual([DERIVATION_V1_SUI.namespace, DERIVATION_V1_SUI.curve, DERIVATION_V1_SUI.length]);
  });

  it('golden info bytes (the design study’s)', () => {
    expect(toHex(derivationInfo('sui', 'ed25519', 0))).toBe('1c00000068616e612d69642f636861696e2d6b6579732f76312f657870616e64030000007375690700000065643235353139' + '00000000');
  });

  it('the vectors use the same S as the Stellar, EVM, NEAR and Solana vectors', () => {
    expect(V.vectors.map((v) => v.sHex)).toEqual(BASE.vectors.map((v) => v.sHex));
    expect(V.vectors.map((v) => v.sHex)).toEqual(NEAR.vectors.map((v) => v.sHex));
    expect(V.vectors.map((v) => v.sHex)).toEqual(SOLANA.vectors.map((v) => v.sHex));
  });

  it('the first vector is the design study’s candidate for s1', () => {
    expect(V.vectors[0]!.sui.seedHex).toBe('bd38d683a46c82d4430574c3cd6aee297f1854a2d7835b95f698bb9c183fae81');
    expect(V.vectors[0]!.sui.publicKeyHex).toBe('f5947f8585c503dc5b661ecc1f3556cdd006a84f96622696a442d288ae80b1af');
    expect(V.vectors[0]!.sui.address).toBe('0x666b91167081790d097fc55937f687142d013088112dd15a3bfdd240f5962ef1');
    expect(V.vectors[0]!.sui.exportBech32).toBe('suiprivkey1qz7n345r53kg94zrq46v8nt2ac5h7xz55ttcxku476vth8qc87hgzfk8j6w');
  });

  it('only account 0 is derived', () => {
    const prk = extractPrk(fromHex(V.vectors[0]!.sHex));
    expect(() => suiSeed(prk, 1)).toThrow(/account must be 0/u);
    expect(() => chainPrivateKey(prk, 'sui', 1)).toThrow(/account must be 0/u);
    expect(() => chainAddress(prk, 'sui', 2)).toThrow(/account must be 0/u);
  });
});

describe.each(V.vectors)('Sui vector: $label', (v) => {
  const a = v.sui;

  it('info, seed, public key, address and export string', () => {
    const prk = extractPrk(fromHex(v.sHex));
    expect(toHex(prk)).toBe(v.prkHex);
    expect(toHex(derivationInfo('sui', 'ed25519', a.account))).toBe(a.infoHex);
    expect(toHex(suiSeed(prk))).toBe(a.seedHex);
    expect(toHex(chainPrivateKey(prk, 'sui'))).toBe(a.seedHex);
    expect(toHex(suiPublicKey(prk))).toBe(a.publicKeyHex);
    expect(chainAddress(prk, 'sui')).toBe(a.address);
    expect(suiAddress(fromHex(a.publicKeyHex))).toBe(a.address);
    expect(exportKeyString(prk, 'sui')).toBe(a.exportBech32);
    expect(addressOfExport('sui', a.exportBech32)).toBe(a.address);
  });

  it('@mysten/sui reproduces the address from the seed, the export imports at the same key, and the signature verifies', async () => {
    const fromSeed = Ed25519Keypair.fromSecretKey(fromHex(a.seedHex));
    expect(fromSeed.getPublicKey().toSuiAddress()).toBe(a.address);
    expect(toHex(fromSeed.getPublicKey().toRawBytes())).toBe(a.publicKeyHex);
    expect(fromSeed.getSecretKey()).toBe(a.exportBech32);
    const decoded = decodeSuiPrivateKey(a.exportBech32);
    expect(decoded.scheme).toBe('ED25519');
    expect(toHex(decoded.secretKey)).toBe(a.seedHex);
    const imported = Ed25519Keypair.fromSecretKey(a.exportBech32);
    expect(imported.getPublicKey().toSuiAddress()).toBe(a.address);
    expect(normalizeSuiAddress(a.address)).toBe(a.address);
    // The pinned signature is the vault's signer's (noble), node's and Mysten's alike, and verifies under the Sui key.
    const prk = extractPrk(fromHex(v.sHex));
    const sig = withChainKey(prk, 'sui', 0, (seed) => ed25519.sign(utf8(V.message), seed));
    expect(toHex(sig)).toBe(a.signatureHex);
    expect(toHex(await fromSeed.sign(utf8(V.message)))).toBe(a.signatureHex);
    expect(await new Ed25519PublicKey(fromHex(a.publicKeyHex)).verify(utf8(V.message), sig)).toBe(true);
  });

  it('no existing address moves: the Stellar, EVM, NEAR and Solana addresses of this S are the pinned ones', () => {
    const prk = extractPrk(fromHex(v.sHex));
    const base = BASE.vectors.find((b) => b.sHex === v.sHex)!.accounts.find((x) => x.account === 0)!;
    const near = NEAR.vectors.find((b) => b.sHex === v.sHex)!.accounts.find((x) => x.account === 0)!;
    const solana = SOLANA.vectors.find((b) => b.sHex === v.sHex)!.solana;
    expect(deriveAddresses(prk)).toEqual({ stellar: base.stellar.address, evm: base.evm.address });
    expect(deriveWalletAddresses(prk)).toEqual({ stellar: base.stellar.address, evm: base.evm.address, near: near.near.accountId });
    expect(chainAddress(prk, 'solana')).toBe(solana.address);
    expect(a.address.slice(2)).not.toBe(near.near.accountId);
  });
});

describe('Sui separation and zeroisation', () => {
  it('the Sui seed is neither the Stellar, NEAR nor Solana seed (same curve, other namespace)', () => {
    for (const v of V.vectors) {
      const prk = extractPrk(fromHex(v.sHex));
      const sui = toHex(suiSeed(prk));
      expect(sui).not.toBe(toHex(stellarSeed(prk, 0)));
      expect(sui).not.toBe(toHex(nearSeed(prk, 0)));
      expect(sui).not.toBe(toHex(solanaSeed(prk)));
    }
    const all = V.vectors.map((v) => v.sui.address);
    expect(new Set(all).size).toBe(all.length);
  });

  it('withChainKey zeroes the Sui seed after use', () => {
    const prk = extractPrk(fromHex(V.vectors[0]!.sHex));
    let seen: Uint8Array | null = null;
    withChainKey(prk, 'sui', 0, (k) => {
      seen = k;
    });
    expect([...seen!].every((b) => b === 0)).toBe(true);
  });

  it('suiPrivateKey takes a 32-byte seed', () => {
    expect(() => suiPrivateKey(new Uint8Array(31))).toThrow(/32 bytes/u);
  });
});

describe('Sui address helpers', () => {
  const addr = V.vectors[0]!.sui.address;

  it.each([
    [addr, true],
    [`0x${'0'.repeat(64)}`, true],
    ['0x2', false], // a short form: Sui tools print it, Journear never does
    [normalizeSuiAddress('0x2'), true],
    [addr.toUpperCase().replace('0X', '0x'), false],
    [addr.slice(2), false],
    [`${addr}0`, false],
    [addr.slice(0, -1), false],
    ['', false],
    [12, false],
  ])('isSuiAddress(%j) = %j', (v, ok) => {
    expect(isSuiAddress(v)).toBe(ok);
  });

  it('parses strictly', () => {
    expect(toHex(parseSuiAddress(addr))).toBe(addr.slice(2));
    expect(() => parseSuiAddress('0x2')).toThrow();
    expect(() => suiAddress(new Uint8Array(31))).toThrow(/32 bytes/u);
  });

  it('addressOfExport refuses malformed Sui private keys', () => {
    const exp = V.vectors[0]!.sui.exportBech32;
    expect(() => addressOfExport('sui', `${exp}q`)).toThrow();
    expect(() => addressOfExport('sui', exp.slice(0, -1))).toThrow();
    expect(() => addressOfExport('sui', exp.toUpperCase())).toThrow(); // Bech32 allows it; Journear's form is lowercase
    expect(() => addressOfExport('sui', exp.replace('suiprivkey1', 'suiprivkez1'))).toThrow();
    // A one-character change breaks the checksum.
    const flipped = exp.slice(0, -1) + (exp.endsWith('q') ? 'p' : 'q');
    expect(() => addressOfExport('sui', flipped)).toThrow();
    // Another scheme's flag (secp256k1, 0x01) with the same seed, or a 32-byte payload: not an Ed25519 Sui key.
    const seed = fromHex(V.vectors[0]!.sui.seedHex);
    expect(() => addressOfExport('sui', bech32.encode('suiprivkey', bech32.toWords(Uint8Array.from([1, ...seed]))))).toThrow();
    expect(() => addressOfExport('sui', bech32.encode('suiprivkey', bech32.toWords(seed)))).toThrow();
    expect(() => addressOfExport('sui', bech32m.encode('suiprivkey', bech32m.toWords(Uint8Array.from([0, ...seed]))))).toThrow();
    expect(addressOfExport('sui', bech32.encode('suiprivkey', bech32.toWords(Uint8Array.from([0, ...seed]))))).toBe(addr);
  });
});
