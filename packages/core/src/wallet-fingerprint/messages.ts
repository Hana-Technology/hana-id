// The off-chain messages of instant sign-in (D982 piece 3; docs/instant-signin-spec.md "The read", "The withdrawal",
// "Only records a key has confirmed" and "The event"): what the vault's session key signs for the API's lookup, a
// withdrawal, a confirm, an "early addresses discarded" report and an "unverified record" report. Pure functions, no I/O. The vault (piece 4) signs
// them with its non-extractable session key; the API verifies them. None reaches the chain, and none is an address
// input.
//
// Every message has the wallet record's form (core wallet-record.ts): a text of its own, 0x00, then the env, the
// signer, the app and the scope (each borsh: u32 LE byte length ‖ UTF-8), the raw 32-byte session public key and
// u64le(issued_at_ms), then the message's own part:
//
//   lookup    = "hana-id/wallet-lookup/v1" ‖ 0x00 ‖ common ‖ SHA-256(token)                       (the spec's layout)
//   withdraw  = "hana-id/wallet-fingerprint-withdraw/v1" ‖ 0x00 ‖ common ‖ borsh(chain) ‖ borsh(address)
//               ‖ u8(sent_to_page) ‖ u8(shown_in_window)
//   confirm   = "hana-id/wallet-fingerprint-confirm/v1" ‖ 0x00 ‖ common ‖ count u32le ‖ count × (borsh(chain) ‖ borsh(address))
//   discarded = "hana-id/early-addresses-discarded/v1" ‖ 0x00 ‖ common ‖ count u32le ‖ count × borsh(chain) ‖ borsh(reason)
//   unverified = "hana-id/wallet-fingerprint-unverified/v1" ‖ 0x00 ‖ common ‖ count u32le ‖ count × borsh(chain)
//
//   common    = borsh(env) ‖ borsh(signer) ‖ borsh(app_id) ‖ borsh(scope_id) ‖ session_pk(32) ‖ u64le(issued_at_ms)
//
// Why one can't stand for another, or for anything else a session key signs (each point has a test in
// test/wallet-fingerprint-messages.test.ts):
// - Each text is followed by 0x00 and is prefix-free against every other versioned "hana-id…" text in the repository
//   (the test scans the sources), so no two message kinds share a byte string.
// - Every on-chain payload a session key signs starts "hana-id-session-v1:" (the contract's session message), which
//   differs from all five at byte 7 ('-' against '/'), so none of these is a contract message and no contract message
//   is one of these.
// - The variable parts carry their lengths and the rest is fixed in size, so a message has one reading. Chains are in
//   the fixed order (stellar, evm, near), each at most once, so a set of chains has one message: a signature over one
//   chain's confirm or withdrawal is never one for another chain.
// - Addresses are in their chain's canonical form only (as the fingerprint takes them), never normalised.
import { ed25519 } from '@noble/curves/ed25519';
import { type Bytes, borshString, concatBytes, sha256, toBytes, u32le, u64le, utf8 } from '../bytes.ts';
import { isNearAccountId } from '../addresses.ts';
import { FINGERPRINT_CHAINS, type FingerprintChain, isCanonicalFingerprintAddress, isFingerprintChain } from './fingerprint.ts';

/** The lookup's text (the spec's). */
export const WALLET_LOOKUP_DOMAIN = 'hana-id/wallet-lookup/v1';
/** A withdrawal's text. */
export const WALLET_FINGERPRINT_WITHDRAW_DOMAIN = 'hana-id/wallet-fingerprint-withdraw/v1';
/** A confirm's text. */
export const WALLET_FINGERPRINT_CONFIRM_DOMAIN = 'hana-id/wallet-fingerprint-confirm/v1';
/** An "early addresses discarded" report's text. */
export const EARLY_ADDRESSES_DISCARDED_DOMAIN = 'hana-id/early-addresses-discarded/v1';

/** The API accepts a message whose `issuedAtMs` is within this of its clock (as the wallet record). */
export const WALLET_FINGERPRINT_MESSAGE_WINDOW_MS = 5 * 60_000;
/** A request body's cap at the API (a lookup carries a token of up to ~2 KB). */
export const WALLET_FINGERPRINT_MAX_BODY = 8192;
/** A discard reason: a short code (`mismatch`, `path_moved`, `pairing_failed`, `identity_unchecked`, `timeout`, `page_closed`: the vault's page really went away, `other`; D997: each also with `copy_` before it). */
export const EARLY_DISCARD_REASON_RE = /^[a-z][a-z0-9_]{0,63}$/u;
/**
 * The only reasons taken (the spec's, and `other` for any other error): a closed list, so a report can't put free text
 * in a staff alert (review of PR 246, item 6). The vault sends `other` for anything else. `page_closed` (the vault
 * review): the tab closed mid sign-in; the API counts it but never alerts staff for one alone.
 */
const PAGE_DISCARD_REASONS = ['mismatch', 'path_moved', 'pairing_failed', 'identity_unchecked', 'timeout', 'page_closed', 'other'] as const;
/**
 * D997: the same reasons for a sign-in whose page was sent nothing, but whose card (Journear's own, in the vault's
 * frame) had offered a whole address for copying before the key: `copy_mismatch`, `copy_path_moved`, … The chains of
 * such a report are the ones offered for copying. In the reason, not a new field: the message's shape is unchanged, so
 * an API and a vault of different builds never disagree about a signature (an API that doesn't know the reason
 * answers 400, which the vault drops).
 */
export const EARLY_COPY_DISCARD_PREFIX = 'copy_';
export const EARLY_DISCARD_REASONS: readonly string[] = Object.freeze([...PAGE_DISCARD_REASONS, ...PAGE_DISCARD_REASONS.map((r) => `${EARLY_COPY_DISCARD_PREFIX}${r}`)]);
export const isEarlyDiscardReason = (v: unknown): v is string => typeof v === 'string' && EARLY_DISCARD_REASONS.includes(v);
/** A discard reason's two parts: whether it is of an address offered for copying (D997), and the plain reason. */
export function earlyDiscardReasonParts(reason: string): { copy: boolean; reason: string } {
  const copy = reason.startsWith(EARLY_COPY_DISCARD_PREFIX) && isEarlyDiscardReason(reason);
  return { copy, reason: copy ? reason.slice(EARLY_COPY_DISCARD_PREFIX.length) : reason };
}

const MAX_FIELD_BYTES = 1024;
/** A token's cap here (an ID token is well under it). */
const MAX_TOKEN_BYTES = 8192;
const LONE_SURROGATE = /\p{Cs}/u;

/** The parts every message starts with. */
export interface FingerprintMessageContext {
  /** The env name (the API's ENV_NAME). */
  env: string;
  /** The pinned hana-signer account. */
  signer: string;
  /** The D1 `apps.id` the vault runs for. */
  appId: string;
  scopeId: string;
  /** Raw 32-byte Ed25519 session public key. */
  sessionPublicKey: Uint8Array;
  /** The vault's server-corrected clock, ms. */
  issuedAtMs: number;
}

export interface ChainAddress {
  chain: FingerprintChain;
  /** Canonical form only. */
  address: string;
}

export interface WithdrawInput {
  chain: FingerprintChain;
  /** The address the vault (or Home) derived for the chain, canonical. */
  address: string;
  /** Whether a partner page had early addresses in this sign-in (decision 15). */
  sentToPage: boolean;
  /** Whether Journear's own sign-in window showed shortened lines (decision 2). */
  shownInWindow: boolean;
}

/** An "unverified record" report's text (D982, the alerts piece: a served record both providers contradict). */
export const WALLET_FINGERPRINT_UNVERIFIED_DOMAIN = 'hana-id/wallet-fingerprint-unverified/v1';

export interface DiscardedInput {
  /** The chains whose early addresses the page had, 1 to 3, in the fixed order. */
  chains: readonly FingerprintChain[];
  /** EARLY_DISCARD_REASON_RE. */
  reason: string;
}

function field(s: unknown, what: string): Bytes {
  if (typeof s !== 'string' || s.length === 0) throw new Error(`${what} must be a non-empty string`);
  if (LONE_SURROGATE.test(s)) throw new Error(`${what} is not well-formed text`);
  if (utf8(s).length > MAX_FIELD_BYTES) throw new Error(`${what} is too long`);
  return borshString(s);
}

function common(domain: string, c: FingerprintMessageContext): Bytes {
  if (!(c.sessionPublicKey instanceof Uint8Array) || c.sessionPublicKey.length !== 32) throw new Error('Session public key must be 32 bytes');
  if (!Number.isSafeInteger(c.issuedAtMs) || c.issuedAtMs < 0) throw new Error('issuedAtMs must be a non-negative integer');
  if (typeof c.signer !== 'string' || !isNearAccountId(c.signer)) throw new Error('signer must be a NEAR account id');
  return concatBytes(utf8(domain), Uint8Array.of(0), field(c.env, 'env'), field(c.signer, 'signer'), field(c.appId, 'appId'), field(c.scopeId, 'scopeId'), toBytes(c.sessionPublicKey), u64le(c.issuedAtMs));
}

/** Chains 1 to 3, known, each once, in the fixed order; throws otherwise. */
function checkChainOrder(chains: readonly unknown[]): asserts chains is readonly FingerprintChain[] {
  if (!Array.isArray(chains) || chains.length < 1 || chains.length > FINGERPRINT_CHAINS.length) throw new Error(`1 to ${FINGERPRINT_CHAINS.length} chains`);
  let previous = -1;
  for (const c of chains) {
    if (!isFingerprintChain(c)) throw new Error('Unknown fingerprint chain');
    const at = FINGERPRINT_CHAINS.indexOf(c);
    if (at === previous) throw new Error('A chain appears twice');
    if (at < previous) throw new Error('Chains must be in the order stellar, evm, near');
    previous = at;
  }
}

/** The lookup message (layout in the header). `token` is the ID token exactly as sent (its SHA-256 is signed). */
export function walletLookupMessage(c: FingerprintMessageContext, token: string): Bytes {
  if (typeof token !== 'string' || token.length === 0 || LONE_SURROGATE.test(token) || utf8(token).length > MAX_TOKEN_BYTES) throw new Error('token must be a non-empty string');
  return concatBytes(common(WALLET_LOOKUP_DOMAIN, c), sha256(utf8(token)));
}

/** A withdrawal's message: one chain and the address the reporter derived for it. */
export function walletWithdrawMessage(c: FingerprintMessageContext, w: WithdrawInput): Bytes {
  if (!isFingerprintChain(w.chain)) throw new Error('Unknown fingerprint chain');
  if (!isCanonicalFingerprintAddress(w.chain, w.address)) throw new Error("The address must be in its chain's canonical form");
  if (typeof w.sentToPage !== 'boolean' || typeof w.shownInWindow !== 'boolean') throw new Error('sentToPage and shownInWindow must be booleans');
  return concatBytes(common(WALLET_FINGERPRINT_WITHDRAW_DOMAIN, c), borshString(w.chain), borshString(w.address), Uint8Array.of(w.sentToPage ? 1 : 0, w.shownInWindow ? 1 : 0));
}

/** A confirm's message: 1 to 3 chains with the addresses the vault derived, in the fixed order. */
export function walletConfirmMessage(c: FingerprintMessageContext, addresses: readonly ChainAddress[]): Bytes {
  checkChainOrder(Array.isArray(addresses) ? addresses.map((a) => a?.chain) : (addresses as never));
  const parts: Uint8Array[] = [];
  for (const a of addresses) {
    if (!isCanonicalFingerprintAddress(a.chain, a.address)) throw new Error("The address must be in its chain's canonical form");
    parts.push(borshString(a.chain), borshString(a.address));
  }
  return concatBytes(common(WALLET_FINGERPRINT_CONFIRM_DOMAIN, c), u32le(addresses.length), ...parts);
}

/** An "early addresses discarded" report's message: the chains the page had and the reason. */
export function earlyAddressesDiscardedMessage(c: FingerprintMessageContext, d: DiscardedInput): Bytes {
  checkChainOrder(d.chains);
  if (!isEarlyDiscardReason(d.reason)) throw new Error(`reason must be one of ${EARLY_DISCARD_REASONS.join(', ')}`);
  return concatBytes(common(EARLY_ADDRESSES_DISCARDED_DOMAIN, c), u32le(d.chains.length), ...d.chains.map((ch) => borshString(ch)), borshString(d.reason));
}

/**
 * An "unverified record" report's message: the chains whose record, as the API served it in this session's lookup,
 * didn't recompute to the entry both NEAR providers agree on. Chains only: never an address or a salt.
 */
export function walletUnverifiedMessage(c: FingerprintMessageContext, chains: readonly FingerprintChain[]): Bytes {
  checkChainOrder(chains);
  return concatBytes(common(WALLET_FINGERPRINT_UNVERIFIED_DOMAIN, c), u32le(chains.length), ...chains.map((ch) => borshString(ch)));
}

/** True when `signature` is the session key's (strict RFC 8032, zip215 off) over `message()`; false for any malformed input. */
function verify(sessionPublicKey: Uint8Array, signature: Uint8Array, message: () => Uint8Array): boolean {
  if (!(sessionPublicKey instanceof Uint8Array) || sessionPublicKey.length !== 32) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
  try {
    return ed25519.verify(signature, message(), sessionPublicKey, { zip215: false });
  } catch {
    return false;
  }
}

export const verifyWalletLookup = (c: FingerprintMessageContext, token: string, signature: Uint8Array): boolean => verify(c.sessionPublicKey, signature, () => walletLookupMessage(c, token));
export const verifyWalletWithdraw = (c: FingerprintMessageContext, w: WithdrawInput, signature: Uint8Array): boolean => verify(c.sessionPublicKey, signature, () => walletWithdrawMessage(c, w));
export const verifyWalletConfirm = (c: FingerprintMessageContext, addresses: readonly ChainAddress[], signature: Uint8Array): boolean => verify(c.sessionPublicKey, signature, () => walletConfirmMessage(c, addresses));
export const verifyWalletUnverified = (c: FingerprintMessageContext, chains: readonly FingerprintChain[], signature: Uint8Array): boolean => verify(c.sessionPublicKey, signature, () => walletUnverifiedMessage(c, chains));
export const verifyEarlyAddressesDiscarded = (c: FingerprintMessageContext, d: DiscardedInput, signature: Uint8Array): boolean => verify(c.sessionPublicKey, signature, () => earlyAddressesDiscardedMessage(c, d));
