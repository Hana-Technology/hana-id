// Key export encodings (docs/batch-b-spec.md "Key export", step 5): Stellar SEP-23 `S…` (version 18<<3), EVM `0x`
// plus 64 lowercase hex characters, and NEAR `ed25519:` + base58(seed ‖ public key), the 64-byte secret key form
// near-cli, near-api-js and NEAR wallets import (D724), and Solana base58(seed ‖ public key), the 64-byte secret key
// Solana wallets import as a "private key" (@solana/web3.js Keypair.fromSecretKey), and Sui's Bech32
// `suiprivkey1…` of 0x00 ‖ seed (the Ed25519 flag, then the 32-byte seed), what Sui wallets and the Sui CLI import. Only the export window calls exportKeyString, from a fresh login's own PRK (never
// the vault's cached one), and shows the result on Show key or copies it on Copy key (D268). No message type carries
// what it returns.
//
// SECURITY: the returned string is the private key. JS strings can't be zeroed; the export window drops every
// reference when it closes. The intermediate key bytes are zeroed here.
import { ed25519 } from '@noble/curves/ed25519';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base58, bech32 } from '@scure/base';
import { STRKEY_VERSION, SUI_ED25519_FLAG, decodeStrKey, encodeStrKey, evmAddress, nearImplicitAccountId, solanaAddress, stellarAddress, suiAddress } from './addresses.ts';
import { type Bytes, bytesEqual, concatBytes, toBytes, toHex } from './bytes.ts';
import { type DerivationChain, withChainKey } from './derivation.ts';

/** SEP-23 secret seed (S…) of a 32-byte Ed25519 seed. */
export const stellarSecretSeed = (seed: Uint8Array): string => encodeStrKey(STRKEY_VERSION.ed25519SecretSeed, seed);

/** `0x` + 64 lowercase hex characters of a 32-byte secp256k1 private key. */
export function evmPrivateKeyHex(d: Uint8Array): `0x${string}` {
  if (d.length !== 32) throw new Error('secp256k1 private key must be 32 bytes');
  return `0x${toHex(d)}`;
}

/**
 * `ed25519:` + base58(seed ‖ public key) of a 32-byte Ed25519 seed: NEAR's secret key string. The 64-byte buffer is
 * zeroed (base58 works on its own copy, which the garbage collector drops).
 */
export function nearSecretKey(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const full = concatBytes(seed, ed25519.getPublicKey(seed));
  try {
    return `ed25519:${base58.encode(full)}`;
  } finally {
    full.fill(0);
  }
}

/**
 * base58(seed ‖ public key) of a 32-byte Ed25519 seed: the Solana secret key (64 bytes) wallets import. The 64-byte
 * buffer is zeroed.
 */
export function solanaSecretKey(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const full = concatBytes(seed, ed25519.getPublicKey(seed));
  try {
    return base58.encode(full);
  } finally {
    full.fill(0);
  }
}

/** The Bech32 human-readable part of a Sui private key. */
export const SUI_PRIVATE_KEY_PREFIX = 'suiprivkey';

/**
 * Bech32 `suiprivkey1…` of 0x00 ‖ seed: the Sui private key (the Ed25519 flag, then the 32-byte seed) Sui wallets
 * and the Sui CLI import. The 33-byte buffer and its 5-bit words are zeroed.
 */
export function suiPrivateKey(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const full = new Uint8Array(33);
  full[0] = SUI_ED25519_FLAG;
  full.set(seed, 1);
  const words = bech32.toWords(full);
  try {
    return bech32.encode(SUI_PRIVATE_KEY_PREFIX, words);
  } finally {
    full.fill(0);
    words.fill(0);
  }
}

/** The export string of one chain's key, from its private key bytes (the Stellar, NEAR, Solana or Sui seed, the EVM `d`). */
export function exportStringOf(chain: DerivationChain, key: Uint8Array): string {
  if (chain === 'stellar') return stellarSecretSeed(key);
  if (chain === 'near') return nearSecretKey(key);
  if (chain === 'solana') return solanaSecretKey(key);
  if (chain === 'sui') return suiPrivateKey(key);
  return evmPrivateKeyHex(key);
}

/** The export string of one chain account, derived from PRK. */
export function exportKeyString(prk: Uint8Array, chain: DerivationChain, account = 0): string {
  return withChainKey(prk, chain, account, (key) => exportStringOf(chain, key));
}

/**
 * The address an export string imports as, after checking its encoding (StrKey version and CRC; 64 lowercase hex and
 * a valid scalar). The export window compares it with the vault's address before showing anything.
 */
export function addressOfExport(chain: DerivationChain, exported: string): string {
  let key: Bytes | null = null;
  try {
    if (chain === 'stellar') {
      key = decodeStrKey(STRKEY_VERSION.ed25519SecretSeed, exported);
      return stellarAddress(ed25519.getPublicKey(key));
    }
    if (chain === 'near') {
      const m = /^ed25519:([1-9A-HJ-NP-Za-km-z]{80,90})$/u.exec(exported);
      if (!m) throw new Error('Malformed NEAR secret key');
      // The decoded buffer itself, not a copy: `finally` zeroes the only one there is.
      key = base58.decode(m[1]!) as Bytes;
      if (key.length !== 64 || base58.encode(key) !== m[1]) throw new Error('Malformed NEAR secret key');
      // The second half must be the first half's public key, as importers assume (they read the key from it).
      if (!bytesEqual(ed25519.getPublicKey(key.subarray(0, 32)), key.subarray(32))) throw new Error('NEAR secret key halves disagree');
      return nearImplicitAccountId(key.subarray(32));
    }
    if (chain === 'solana') {
      if (!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/u.test(exported)) throw new Error('Malformed Solana secret key');
      key = base58.decode(exported) as Bytes;
      if (key.length !== 64 || base58.encode(key) !== exported) throw new Error('Malformed Solana secret key');
      // Wallets read the address from the second half: it must be the first half's public key.
      if (!bytesEqual(ed25519.getPublicKey(key.subarray(0, 32)), key.subarray(32))) throw new Error('Solana secret key halves disagree');
      return solanaAddress(key.subarray(32));
    }
    if (chain === 'sui') {
      // Bech32 (not Bech32m), lowercase only, exactly the prefix and 33 bytes whose first is the Ed25519 flag.
      if (!/^suiprivkey1[02-9ac-hj-np-z]{59}$/u.test(exported)) throw new Error('Malformed Sui private key');
      const decoded = bech32.decode(exported as `${string}1${string}`);
      if (decoded.prefix !== SUI_PRIVATE_KEY_PREFIX) throw new Error('Malformed Sui private key');
      key = toBytes(bech32.fromWords(decoded.words));
      if (key.length !== 33 || key[0] !== SUI_ED25519_FLAG) throw new Error('Malformed Sui private key');
      return suiAddress(ed25519.getPublicKey(key.subarray(1)));
    }
    if (!/^0x[0-9a-f]{64}$/u.test(exported)) throw new Error('Malformed EVM private key');
    key = Uint8Array.from({ length: 32 }, (_, i) => Number.parseInt(exported.slice(2 + 2 * i, 4 + 2 * i), 16));
    if (!secp256k1.utils.isValidPrivateKey(key)) throw new Error('EVM private key is out of range');
    return evmAddress(secp256k1.getPublicKey(key, false));
  } finally {
    key?.fill(0);
  }
}
