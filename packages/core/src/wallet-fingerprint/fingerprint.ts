// Wallet fingerprints (instant sign-in, option B; D967, D982 piece 1): the bytes the hana-signer contract, the API and
// the vault must agree on. Pure functions, no I/O. NOTHING USES THEM YET: the contract, the API and the vault take them
// up in their own pieces (docs/instant-signin-spec.md "Build plan"). Not an address input: an entry is computed from an
// address after the key exists, so nothing here can move an address.
//
// The entry, one per chain (spec "The fingerprint"):
//
//   entry = SHA-256( "hana-id/wallet-fingerprint/v1"     29 ASCII bytes, no length prefix, no terminator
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
// size, so no two different inputs give the same bytes. The entries go into the payload in the order given: the spec
// fixes no order (reported with piece 1; the contract decides).
//
// Domain separation (each point has a test in test/wallet-fingerprint.test.ts):
// - The entry's text is prefix-free against every other "hana-id…/vN" text in the repository (a test scans the
//   sources), so no other hash in the system has an entry's preimage. It has no terminator, so that scan is what keeps
//   it separate: a later text that starts with it (say "…/v1x") would break it, and the test fails on one.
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
import { STRKEY_VERSION, checksumEvmAddress, decodeStrKey, isNearAccountId, isNearImplicitAccountId, parseEvmAddress } from '../addresses.ts';
import { type Bytes, borshString, concatBytes, sha256, toBytes, u32le, utf8, utf8Length } from '../bytes.ts';
import { KEY_INDEX_LIMIT, sessionMessage } from '../layouts.ts';

/** The entry's leading text (29 ASCII bytes, hashed with no length prefix and no terminator). A changed layout is "…/v2". */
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
  /** 1 to 3 entries, no chain twice, in the order they are sent. */
  entries: readonly WalletFingerprintEntry[];
}

export const isFingerprintChain = (v: unknown): v is FingerprintChain => typeof v === 'string' && (FINGERPRINT_CHAINS as readonly string[]).includes(v);

/** True only for `address` in `chain`'s canonical form (the text itself, never a normalised copy). */
export function isCanonicalFingerprintAddress(chain: FingerprintChain, address: unknown): address is string {
  if (typeof address !== 'string') return false;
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
  if (!isNearAccountId(signer)) throw new Error('signer must be a NEAR account id');
}

/** `scope#provider#sub#key_index` with four non-empty parts and a decimal key_index (0..2^31 − 1, no leading zero). */
function checkPath(path: unknown): asserts path is string {
  if (typeof path !== 'string' || path.length === 0 || utf8Length(path) > MAX_PATH_BYTES) throw new Error('path must be a session path');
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
    toBytes(i.salt),
    borshString(i.signer),
    borshString(i.path),
    u32le(i.generation),
    u32le(i.derivationVersion),
    borshString(i.chain),
    borshString(i.address),
  );
}

/** The 32-byte entry: SHA-256 of walletFingerprintPreimage. */
export const walletFingerprint = (i: WalletFingerprintInput): Bytes => sha256(walletFingerprintPreimage(i));

/** The write payload (layout in the header). Throws on a malformed input, 0 or more than 3 entries, or a repeated chain. */
export function walletFingerprintWritePayload(i: WalletFingerprintWriteInput): Bytes {
  checkHeader(i);
  if (!Array.isArray(i.entries) || i.entries.length < 1 || i.entries.length > FINGERPRINT_MAX_ENTRIES) {
    throw new Error(`A write carries 1 to ${FINGERPRINT_MAX_ENTRIES} entries`);
  }
  const seen = new Set<string>();
  const parts: Uint8Array[] = [];
  for (const e of i.entries) {
    checkChain(e?.chain);
    if (seen.has(e.chain)) throw new Error('A chain appears twice');
    seen.add(e.chain);
    if (!(e.entry instanceof Uint8Array) || e.entry.length !== FINGERPRINT_ENTRY_BYTES) throw new Error(`An entry must be ${FINGERPRINT_ENTRY_BYTES} bytes`);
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
 * True when `signature` is the session key's (raw 32-byte Ed25519 public key, strict RFC 8032 as the contract) over
 * walletFingerprintWriteMessage(i). False for any malformed input.
 */
export function verifyWalletFingerprintWrite(sessionPublicKey: Uint8Array, i: WalletFingerprintWriteInput, signature: Uint8Array): boolean {
  if (!(sessionPublicKey instanceof Uint8Array) || sessionPublicKey.length !== 32) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  try {
    return ed25519.verify(signature, walletFingerprintWriteMessage(i), sessionPublicKey, { zip215: false });
  } catch {
    return false;
  }
}
