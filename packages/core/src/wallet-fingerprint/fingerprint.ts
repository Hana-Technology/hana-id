// Wallet fingerprints (instant sign-in, option B; D967, D982 piece 1): the bytes the hana-signer contract, the API and
// the vault must agree on. Pure functions, no I/O. The contract (piece 2) and the API (piece 3) use them; the vault
// takes them up in piece 4 (docs/instant-signin-spec.md "Build plan"). Not an address input: an entry is computed from an
// address after the key exists, so nothing here can move an address.
//
// The entry, one per chain (spec "The fingerprint"):
//
//   entry = SHA-256( "hana-id/wallet-fingerprint/v1"     29 ASCII bytes, no length prefix
//                  ‖ 0x00                                 ends the text (as "hana-id/wallet-record/v1" ‖ 0x00)
//                                                         (added after PR 242's review, 2026-12-08)
//                  ‖ salt                                 32 bytes, made by the API
//                  ‖ borsh(signer)                        the hana-signer account id
//                  ‖ borsh(path)                          scope#provider#sub#key_index, as the session stores it
//                  ‖ generation u32le                     1 today
//                  ‖ derivation_version u32le             1 today (DERIVATION_V1.version)
//                  ‖ borsh(chain)                         "stellar" | "evm" | "near"
//                  ‖ borsh(address) )                     the chain's canonical form
//
// What authorises a write (spec "What authorises a write"):
//
//   payload   = "hana-id-wallet-fp-v1:" ‖ borsh(signer) ‖ borsh(path) ‖ generation u32le ‖ derivation_version u32le
//             ‖ count u32le ‖ count × ( borsh(chain) ‖ entry(32) )
//   message   = "hana-id-session-v1:" ‖ 0 as u64le ‖ SHA-256(payload)      the contract's session message, counter 0
//   signature = Ed25519 by the session key over message
//
// borsh(s) is u32 LE byte length ‖ UTF-8 (bytes.ts borshString). `count ‖ count × (borsh(chain) ‖ entry)` is exactly
// Borsh's `Vec<(String, [u8; 32])>`. Every variable-length part carries its length and every other part has a fixed
// size, so no two different inputs give the same bytes. Every text must be well-formed UTF-16 (no lone surrogate):
// UTF-8 encoding would turn one into U+FFFD, so two different strings would give the same bytes.
//
// The entries of a write are in the fixed list's order, stellar, evm, near; a subset keeps that order ([evm, near]
// is a write, [near, evm] is refused), so a set of entries has exactly one payload (spec "What authorises a write"
// item 4). The builders take any u32 for the generation and the derivation version, so the vectors can show that
// each value gives another entry; the contract puts its own generation (1) into the payload, accepts only the
// derivation versions in its list ([1]) and never 0 for either.
//
// Domain separation (each point has a test in test/wallet-fingerprint.test.ts):
// - The entry's text is followed by 0x00, which no domain text contains, so a later text that starts with it (say
//   "…/v10") still can't give an entry's preimage. It is also prefix-free against every other "hana-id…/vN" text in the
//   repository (a test scans the sources).
// - The payload's prefix "hana-id-wallet-fp-v1:" differs, within the first 9 bytes, from every other payload a session
//   key signs under "hana-id-session-v1:" ("hana-id-ckd-v1:", "hana-id-ckd-link-v1:", "hana-id-ckd-passkey-v1:",
//   "hana-id-create-v1:", "hana-id-create-passkey-v1:", "revoke"), so no two of them have the same SHA-256 and no
//   signature made for one is a signature for another. Counter 0 is otherwise used only by the create proofs;
//   derive_key and revoke_session never accept it (contract sessions.rs).
//
// Canonical addresses: Stellar the G… StrKey (an Ed25519 account id, checksum checked), EVM EIP-55, NEAR the implicit
// account id (64 lowercase hex). Anything else is refused, never normalised: a non-canonical form would hash to another
// entry, and a later reader would see that as a mismatch, not as a typo.
import { ed25519 } from '@noble/curves/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { STRKEY_VERSION, checksumEvmAddress, decodeStrKey, isNearAccountId, isNearImplicitAccountId, parseEvmAddress } from '../addresses.ts';
import { type Bytes, borshString, concatBytes, sha256, toBytes, u32le, utf8, utf8Length, zero } from '../bytes.ts';
import { KEY_INDEX_LIMIT, sessionMessage } from '../layouts.ts';

/** The entry's leading text (29 ASCII bytes, hashed with no length prefix, then a 0x00 byte). A changed layout is "…/v2". */
export const WALLET_FINGERPRINT_DOMAIN = 'hana-id/wallet-fingerprint/v1';
/** The write payload's leading text. */
export const WALLET_FINGERPRINT_WRITE_PREFIX = 'hana-id-wallet-fp-v1:';
/** The session-message counter a write is signed with: it counts no use. */
export const WALLET_FINGERPRINT_WRITE_COUNTER = 0;

/** The contract's current generation (a reset lever: raised only by an upgrade). */
export const FINGERPRINT_GENERATION = 1;
/** The derivation versions the contract accepts writes for (DERIVATION_V1.version). */
export const FINGERPRINT_DERIVATION_VERSIONS: readonly number[] = Object.freeze([1]);
/** The contract's fixed list of chain names (the wallet record's names). A new chain is a new name, by upgrade. */
export const FINGERPRINT_CHAINS = Object.freeze(['stellar', 'evm', 'near'] as const);
export type FingerprintChain = (typeof FINGERPRINT_CHAINS)[number];

export const FINGERPRINT_SALT_BYTES = 32;
export const FINGERPRINT_ENTRY_BYTES = 32;
/** A write carries 1 to this many entries, no chain twice. */
export const FINGERPRINT_MAX_ENTRIES = FINGERPRINT_CHAINS.length;
/** A path's cap here, in UTF-8 bytes (the contract builds the path itself; this only refuses absurd input). */
const MAX_PATH_BYTES = 1024;

/** One entry's inputs. `signer` is the hana-signer account, `path` the session's stored path (a linked member's is its root's). */
export interface WalletFingerprintInput {
  signer: string;
  path: string;
  generation: number;
  derivationVersion: number;
  chain: FingerprintChain;
  /** Canonical form only (isCanonicalFingerprintAddress). */
  address: string;
  /** Exactly 32 bytes. */
  salt: Uint8Array;
}

/** A chain and its 32-byte entry, as a write carries it and the contract stores it. */
export interface WalletFingerprintEntry {
  chain: FingerprintChain;
  entry: Uint8Array;
}

/** A write's inputs. The contract supplies `signer` (its own account) and `path` (the session's) itself. */
export interface WalletFingerprintWriteInput {
  signer: string;
  path: string;
  generation: number;
  derivationVersion: number;
  /** 1 to 3 entries in the fixed list's order (stellar, evm, near; a subset keeps it), no chain twice. */
  entries: readonly WalletFingerprintEntry[];
}

export const isFingerprintChain = (v: unknown): v is FingerprintChain => typeof v === 'string' && (FINGERPRINT_CHAINS as readonly string[]).includes(v);

/** A lone UTF-16 surrogate: UTF-8 encoding turns it into U+FFFD, so two strings would give the same bytes. */
const LONE_SURROGATE = /\p{Cs}/u;

function checkText(s: unknown, what: string): asserts s is string {
  if (typeof s !== 'string') throw new Error(`${what} must be a string`);
  if (LONE_SURROGATE.test(s)) throw new Error(`${what} is not well-formed text`);
}

/** True only for `address` in `chain`'s canonical form (the text itself, never a normalised copy). */
export function isCanonicalFingerprintAddress(chain: FingerprintChain, address: unknown): address is string {
  if (typeof address !== 'string' || LONE_SURROGATE.test(address)) return false;
  try {
    if (chain === 'stellar') {
      // 56 characters of [A-Z2-7] are exactly 35 bytes with no spare bits, so a checked StrKey has one spelling.
      decodeStrKey(STRKEY_VERSION.ed25519PublicKey, address);
      return true;
    }
    if (chain === 'evm') return checksumEvmAddress(parseEvmAddress(address)) === address;
    if (chain === 'near') return isNearImplicitAccountId(address);
    return false;
  } catch {
    return false;
  }
}

function checkChain(chain: unknown): asserts chain is FingerprintChain {
  if (!isFingerprintChain(chain)) throw new Error('Unknown fingerprint chain');
}

function checkU32(n: unknown, what: string): asserts n is number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`${what} must be a u32`);
}

function checkSigner(signer: unknown): asserts signer is string {
  checkText(signer, 'signer');
  if (!isNearAccountId(signer)) throw new Error('signer must be a NEAR account id');
}

/** `scope#provider#sub#key_index` with four non-empty parts and a decimal key_index (0..2^31 − 1, no leading zero). */
function checkPath(path: unknown): asserts path is string {
  checkText(path, 'path');
  if (path.length === 0 || utf8Length(path) > MAX_PATH_BYTES) throw new Error('path must be a session path');
  const parts = path.split('#');
  if (parts.length !== 4 || parts.some((p) => p.length === 0)) throw new Error('path must be scope#provider#sub#key_index');
  const keyIndex = parts[3]!;
  if (!/^(?:0|[1-9]\d{0,9})$/u.test(keyIndex) || Number(keyIndex) > KEY_INDEX_LIMIT) throw new Error('path has a malformed key_index');
}

function checkHeader(i: { signer: unknown; path: unknown; generation: unknown; derivationVersion: unknown }): void {
  checkSigner(i.signer);
  checkPath(i.path);
  checkU32(i.generation, 'generation');
  checkU32(i.derivationVersion, 'derivation_version');
}

/** The bytes an entry hashes (layout in the header). Throws on any malformed or non-canonical input. */
export function walletFingerprintPreimage(i: WalletFingerprintInput): Bytes {
  checkHeader(i);
  checkChain(i.chain);
  if (!isCanonicalFingerprintAddress(i.chain, i.address)) throw new Error('The address must be in its chain\'s canonical form');
  if (!(i.salt instanceof Uint8Array) || i.salt.length !== FINGERPRINT_SALT_BYTES) throw new Error(`salt must be ${FINGERPRINT_SALT_BYTES} bytes`);
  return concatBytes(
    utf8(WALLET_FINGERPRINT_DOMAIN),
    Uint8Array.of(0),
    toBytes(i.salt),
    borshString(i.signer),
    borshString(i.path),
    u32le(i.generation),
    u32le(i.derivationVersion),
    borshString(i.chain),
    borshString(i.address),
  );
}

/** The 32-byte entry: SHA-256 of walletFingerprintPreimage. The preimage (it holds the salt) is zeroed once hashed. */
export function walletFingerprint(i: WalletFingerprintInput): Bytes {
  const preimage = walletFingerprintPreimage(i);
  try {
    return sha256(preimage);
  } finally {
    zero(preimage);
  }
}

/**
 * The write payload (layout in the header). Throws on a malformed input, 0 or more than 3 entries, a repeated chain,
 * entries out of the fixed list's order, or an all-zero entry (as the contract refuses it).
 */
export function walletFingerprintWritePayload(i: WalletFingerprintWriteInput): Bytes {
  checkHeader(i);
  if (!Array.isArray(i.entries) || i.entries.length < 1 || i.entries.length > FINGERPRINT_MAX_ENTRIES) {
    throw new Error(`A write carries 1 to ${FINGERPRINT_MAX_ENTRIES} entries`);
  }
  const parts: Uint8Array[] = [];
  let previous = -1;
  for (const e of i.entries) {
    checkChain(e?.chain);
    const at = FINGERPRINT_CHAINS.indexOf(e.chain);
    if (at === previous) throw new Error('A chain appears twice');
    if (at < previous) throw new Error('Entries must be in the order stellar, evm, near');
    previous = at;
    if (!(e.entry instanceof Uint8Array) || e.entry.length !== FINGERPRINT_ENTRY_BYTES) throw new Error(`An entry must be ${FINGERPRINT_ENTRY_BYTES} bytes`);
    // As the contract (PR 244): an all-zero entry is a default value, never a SHA-256 anyone computed.
    if (e.entry.every((b: number) => b === 0)) throw new Error("An entry can't be all zeros");
    parts.push(borshString(e.chain), toBytes(e.entry));
  }
  return concatBytes(
    utf8(WALLET_FINGERPRINT_WRITE_PREFIX),
    borshString(i.signer),
    borshString(i.path),
    u32le(i.generation),
    u32le(i.derivationVersion),
    u32le(i.entries.length),
    ...parts,
  );
}

/** What the session key signs to authorise a write: the contract's session message at counter 0 (59 bytes). */
export const walletFingerprintWriteMessage = (i: WalletFingerprintWriteInput): Bytes => sessionMessage(WALLET_FINGERPRINT_WRITE_COUNTER, walletFingerprintWritePayload(i));

/**
 * The cofactorless Ed25519 equation, as the contract's `env::ed25519_verify` checks it (ed25519-dalek's `verify`,
 * which compares encodings): the encoding of [S]B − [k]A must be R's bytes exactly, k = SHA-512(R ‖ A ‖ M) mod L.
 * @noble/curves checks the cofactored equation, which also accepts a signature whose R (or A) carries a small-order
 * part; the contract refuses those (re-review of PR 248, B3: verified on near-sdk's unit-test host). Public data only,
 * so variable time is fine. Call after noble's check (which has already refused non-canonical encodings and S ≥ L).
 */
function cofactorlessHolds(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  const P = ed25519.ExtendedPoint;
  const L = ed25519.CURVE.n;
  const le = (b: Uint8Array): bigint => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
  const r = signature.subarray(0, 32);
  const s = le(signature.subarray(32, 64));
  const k = le(sha512(concatBytes(r, publicKey, message))) % L;
  const expected = P.BASE.multiplyUnsafe(s).subtract(P.fromHex(publicKey).multiplyUnsafe(k)).toRawBytes();
  return expected.length === 32 && expected.every((b, j) => b === r[j]);
}

/**
 * The Ed25519 public keys the contract refuses as session keys (D987; `contracts/hana-signer/src/sessions.rs`
 * `SMALL_ORDER_ED25519_KEYS`): the eight small-order points in their canonical encodings, then the identity and the
 * order-2 point (x = 0) with the sign bit set. Hex, little-endian as sent.
 */
export const SMALL_ORDER_ED25519_KEYS_HEX: readonly string[] = Object.freeze([
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000000000000000000000000000000000000080',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
  '0100000000000000000000000000000000000000000000000000000000000080',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
]);

const ED25519_P = 2n ** 255n - 19n;

/**
 * True for a 32-byte Ed25519 public key the contract refuses (D987): one of SMALL_ORDER_ED25519_KEYS_HEX, or an
 * encoding whose y (the low 255 bits, little-endian) is not below p = 2^255 − 19. The same rule as the contract's
 * `ed25519_key_is_weak`, so the API and the contract refuse the same keys whatever the signature library does. Input
 * that isn't 32 bytes (or isn't a Uint8Array) is not a usable key either: true, so a caller that checks only this
 * refuses it.
 */
export function isWeakEd25519PublicKey(key: Uint8Array): boolean {
  if (!(key instanceof Uint8Array) || key.length !== 32) return true;
  let hex = '';
  let y = 0n;
  for (let i = 0; i < 32; i++) hex += key[i]!.toString(16).padStart(2, '0');
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? key[i]! & 0x7f : key[i]!);
  return SMALL_ORDER_ED25519_KEYS_HEX.includes(hex) || y >= ED25519_P;
}

/**
 * True when `signature` is the session key's (raw 32-byte Ed25519 public key) over walletFingerprintWriteMessage(i).
 * False for any malformed input, and for a key the contract refuses (`isWeakEd25519PublicKey`, D987). Two checks,
 * both needed: @noble/curves' with zip215 off (A and R canonical encodings, 0 ≤ S < L, a small-order public key
 * refused, the cofactored equation), then the cofactorless equation (cofactorlessHolds), so a signature the API relays
 * is one the contract's `env::ed25519_verify` accepts too: a signature whose R has a small-order part passes noble but
 * fails on chain, which would spend a relay on a refusal (re-review of PR 248, B3). The vectors' `refused_signatures`
 * are refused by both, pinned by the contract's tests.
 */
export function verifyWalletFingerprintWrite(sessionPublicKey: Uint8Array, i: WalletFingerprintWriteInput, signature: Uint8Array): boolean {
  if (!(sessionPublicKey instanceof Uint8Array) || sessionPublicKey.length !== 32) return false;
  if (isWeakEd25519PublicKey(sessionPublicKey)) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  try {
    const message = walletFingerprintWriteMessage(i);
    return ed25519.verify(signature, message, sessionPublicKey, { zip215: false }) && cofactorlessHolds(signature, message, sessionPublicKey);
  } catch {
    return false;
  }
}
