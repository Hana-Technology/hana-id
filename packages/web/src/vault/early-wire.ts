// Instant sign-in's early check, vault side (D982 piece 4a): EVERY wire shape the vault depends on, in this one file, so
// a change to the API's or the contract's answer is one edit here (docs/instant-signin-spec.md "The read", "The
// withdrawal", "Only records a key has confirmed", "The event"; docs/api.md "Instant sign-in"; the contract's
// `get_wallet_fingerprints`, contracts/hana-signer/src/fingerprints.rs on `feat/instant-signin-contract`).
//
// Built against the API of `feat/instant-signin-api` (PR 246) and the contract of `feat/instant-signin-contract`:
//   GET  /v1/app                                    `earlyAddresses: true` only when the env's and the app's switches are on
//   POST /v1/wallets/lookup                         {jwt, sessionPublicKey, expiresAtMs, salt, keyIndex: 0, maxUses, issuedAtMs, signature}
//                                                   → {known: true, path, generation, entries: [{chain, address, salt, state}], memberPinRule} | {known: false}
//   POST /v1/wallets/fingerprints/confirm           {sessionPublicKey, issuedAtMs, addresses: {stellar?, evm?, near?}, signature} → {confirmed: [chains]}
//   POST /v1/wallets/fingerprints/withdraw          {sessionPublicKey, issuedAtMs, chain, address, sentToPage, shownInWindow, signature} → {reported: true}
//   POST /v1/wallets/early-addresses/discarded      {sessionPublicKey, issuedAtMs, chains, reason, signature} → {reported: true}
//   POST /v1/wallets/fingerprints/unverified        {sessionPublicKey, issuedAtMs, chains, signature} → {reported: true}
//                                                   (the alerts piece: served records both providers contradict)
// and, for the record write (D982 piece 4c; early-write.ts), the API of `feat/instant-signin-relay` (PR 248):
//   POST /v1/wallets/record (its answer only)       … `fingerprints: [{chain, address, state, salt?}]` (every row of the
//                                                   wallet in the fixed order; `salt`, 64 hex, only on `pending` rows;
//                                                   the field is absent when the env's switch is off, the session's key
//                                                   index isn't 0, the salt key is unset or the contract is v4)
//   POST /v1/wallets/fingerprints                   {sessionPublicKey, entries: [{chain, entry: [32 numbers]}], signature}
//                                                   → {fingerprints: [{chain, state}]}
//   view get_wallet_fingerprints(path, derivation_version) → {generation, entries: [{chain, entry: [32 numbers]}]}
// Bytes are JSON number arrays (the API's `bytesOf`, the contract's `[u8; 32]`); a lookup's `salt` is 64 lowercase hex.
// The signed messages are core's (`@hana-id/core/wallet-fingerprint` messages.ts), not repeated here.
//
// Every parser is strict about what it reads and refuses the whole answer for one bad part (no partial trust); extra
// fields the server may add (`requestId`, `timings`) are ignored. Nothing here logs anything.
import type { ServerTimings } from '@hana-id/core';
import { FINGERPRINT_CHAINS, FINGERPRINT_ENTRY_BYTES, FINGERPRINT_SALT_BYTES, type FingerprintChain, isCanonicalFingerprintAddress, isFingerprintChain } from '@hana-id/core/wallet-fingerprint';

export const EARLY_LOOKUP_ENDPOINT = '/v1/wallets/lookup';
export const EARLY_CONFIRM_ENDPOINT = '/v1/wallets/fingerprints/confirm';
export const EARLY_WITHDRAW_ENDPOINT = '/v1/wallets/fingerprints/withdraw';
export const EARLY_DISCARDED_ENDPOINT = '/v1/wallets/early-addresses/discarded';
export const EARLY_UNVERIFIED_ENDPOINT = '/v1/wallets/fingerprints/unverified';

/** The contract view the vault reads on each of its two providers. */
export const FINGERPRINTS_VIEW = 'get_wallet_fingerprints';
/** The only derivation version the vault derives (DERIVATION_V1.version), so the only one it reads entries for. */
export const EARLY_DERIVATION_VERSION = 1;

/** A lookup record's state: `confirmed` (a later, different sign-in's key derived it) or only `on_chain`. */
export type EarlyRecordState = 'on_chain' | 'confirmed';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isU32 = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff;
const HEX64 = /^[0-9a-f]{64}$/u;
/** A path's cap here (the API's and the contract's are about this); anything longer is not an answer. */
const MAX_PATH_CHARS = 1024;

/**
 * GET /v1/app's field for the ENV's switch (D988 point 1): with it `true` the vault runs the early check for every app,
 * for the sign-in window's shortened lines. The API's name (apps/api/src/handlers.ts, `instantSigninOn` in
 * fingerprints/settings.ts): sent only on the vault's own read, only `true`, absent otherwise.
 */
export const EARLY_CHECK_FIELD = 'instantSignin';

/** What this sign-in may do early: run the check (and show the window's lines), and send addresses to the page. */
export interface EarlySwitches {
  /** The env's switch: the check runs (its only extra requests). */
  check: boolean;
  /** Also the app's own setting (`earlyAddresses`): confirmed addresses may go to the partner's page. */
  page: boolean;
}

/**
 * GET /v1/app's switches, `true` only (anything else is off; no answer is off), as the API sends them on the vault's
 * own read (apps/api/src/handlers.ts):
 * - `{instantSignin: true}`: the env's switch alone: the check runs, for the sign-in window's lines.
 * - `{instantSignin: true, earlyAddresses: true}`: the app's setting too: the page may get confirmed addresses.
 * - `earlyAddresses: true` without `instantSignin: true`: off (the API never sends it so; an answer that contradicts
 *   itself is not trusted to switch anything on).
 */
export function earlySwitches(app: unknown): EarlySwitches {
  if (!isObj(app) || app[EARLY_CHECK_FIELD] !== true) return { check: false, page: false };
  return { check: true, page: app.earlyAddresses === true };
}

/**
 * GET /v1/app's field for the env's early-close switch (D990, the Tech Lead's option A): the API sends `earlyClose:
 * false` on the vault's own read only when staff turned the early close off (apps/api/src/fingerprints/settings.ts
 * `earlyCloseOff`).
 */
export const EARLY_CLOSE_FIELD = 'earlyClose';

/**
 * Whether this sign-in's window may close at the chain step (D990): ON unless the answer says exactly
 * `earlyClose: false`. A missing field (an API before the switch, or the switch never set) is on: the default the
 * Tech Lead asked for. Any other value is on too (only staff's explicit off turns it off).
 */
export function earlyCloseOn(app: unknown): boolean {
  return !(isObj(app) && app[EARLY_CLOSE_FIELD] === false);
}

/**
 * GET /v1/app's field for the env's switch of sign-in step 4 (D995, the Tech Lead's "Staff switch for 3"): the API
 * sends `lateMatch: false` on the vault's own read only when staff turned it off
 * (apps/api/src/fingerprints/settings.ts `lateMatchOff`).
 */
export const LATE_MATCH_FIELD = 'lateMatch';

/**
 * Whether a sign-in may go ahead without waiting for the email match (D995; login.ts `standingOf`): ON unless the
 * answer says exactly `lateMatch: false`. A missing field (an API before the switch, or the switch never set) is on:
 * the default the Tech Lead decided. Any other value is on too (only staff's explicit off turns it off).
 */
export function lateMatchOn(app: unknown): boolean {
  return !(isObj(app) && app[LATE_MATCH_FIELD] === false);
}

/** GET /v1/app's field while a new wallet is checked against the person's other sign-in first ("one wallet per person"). */
export const ONE_WALLET_FIELD = 'oneWallet';

/** Whether that check is on: only an exact `oneWallet: true` (the API sends the field only then). */
export function oneWalletOn(app: unknown): boolean {
  return isObj(app) && app[ONE_WALLET_FIELD] === true;
}

// ---- POST /v1/wallets/lookup ----

/** The lookup's body: the sign-in's own session parameters, as /v1/login takes them, and the session key's signature. */
export interface EarlyLookupBody {
  jwt: string;
  sessionPublicKey: number[];
  expiresAtMs: number;
  salt: number[];
  keyIndex: 0;
  maxUses: number;
  issuedAtMs: number;
  signature: number[];
}

export interface EarlyLookupEntry {
  chain: FingerprintChain;
  /** Canonical form (checked here). */
  address: string;
  /** 32 bytes; the caller zeroes it once used. */
  salt: Uint8Array;
  state: EarlyRecordState;
}

/**
 * A lookup's pk_test_ timings (core timings.ts LOGIN_TIMING_LOOKUP): its round trip on the vault's clock, and the API's
 * own total and phases when the answer carried them (a pk_test_ app's wallet answer only; null otherwise). Numbers only.
 */
export interface EarlyLookupTiming {
  readonly rttMs: number;
  readonly server: ServerTimings | null;
}

/** The lookup's answer; `timing` is the vault's own measure of the request (`signedLookup`, a wallet answer only), never from the wire. */
export type EarlyLookupAnswer = ({ known: false } | { known: true; path: string; generation: number; entries: EarlyLookupEntry[]; memberPinRule: boolean }) & { timing?: EarlyLookupTiming };

const saltOf = (hex: string): Uint8Array => {
  const out = new Uint8Array(FINGERPRINT_SALT_BYTES);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** The lookup's answer, or null for anything that isn't exactly one of its two forms. */
export function parseLookupAnswer(v: unknown): EarlyLookupAnswer | null {
  if (!isObj(v)) return null;
  if (v.known === false) return { known: false };
  if (v.known !== true) return null;
  const { path, generation, entries, memberPinRule } = v;
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH_CHARS) return null;
  if (!isU32(generation) || generation < 1) return null;
  if (typeof memberPinRule !== 'boolean') return null;
  if (!Array.isArray(entries) || entries.length > FINGERPRINT_CHAINS.length) return null;
  const out: EarlyLookupEntry[] = [];
  let previous = -1;
  for (const e of entries) {
    if (!isObj(e) || !isFingerprintChain(e.chain)) return null;
    // The API answers in the fixed chain order, each chain once.
    const at = FINGERPRINT_CHAINS.indexOf(e.chain);
    if (at <= previous) return null;
    previous = at;
    if (!isCanonicalFingerprintAddress(e.chain, e.address)) return null;
    if (typeof e.salt !== 'string' || !HEX64.test(e.salt)) return null;
    if (e.state !== 'on_chain' && e.state !== 'confirmed') return null;
    out.push({ chain: e.chain, address: e.address, salt: saltOf(e.salt), state: e.state });
  }
  return { known: true, path, generation, entries: out, memberPinRule };
}

// ---- POST /v1/wallets/fingerprints/confirm ----

export interface EarlyConfirmBody {
  sessionPublicKey: number[];
  issuedAtMs: number;
  addresses: Partial<Record<FingerprintChain, string>>;
  signature: number[];
}

/** The chains the API moved to `confirmed`, or null for another shape. */
export function parseConfirmAnswer(v: unknown): FingerprintChain[] | null {
  if (!isObj(v) || !Array.isArray(v.confirmed) || !v.confirmed.every(isFingerprintChain)) return null;
  return [...v.confirmed];
}

// ---- POST /v1/wallets/fingerprints/withdraw and /v1/wallets/early-addresses/discarded ----

export interface EarlyWithdrawBody {
  sessionPublicKey: number[];
  issuedAtMs: number;
  chain: FingerprintChain;
  /** The address this vault's key derived for the chain (never the record's). */
  address: string;
  sentToPage: boolean;
  shownInWindow: boolean;
  signature: number[];
}

export interface EarlyDiscardedBody {
  sessionPublicKey: number[];
  issuedAtMs: number;
  chains: FingerprintChain[];
  reason: string;
  signature: number[];
}

/** The "unverified record" report: chains only, never an address or a salt. */
export interface EarlyUnverifiedBody {
  sessionPublicKey: number[];
  issuedAtMs: number;
  chains: FingerprintChain[];
  signature: number[];
}

// ---- the record write: POST /v1/wallets/record's `fingerprints`, POST /v1/wallets/fingerprints ----

export const FINGERPRINT_WRITE_ENDPOINT = '/v1/wallets/fingerprints';

/** A row of the wallet record's answer. `salt` (32 bytes) only on a `pending` row. */
export interface RecordFingerprintRow {
  chain: FingerprintChain;
  address: string;
  state: string;
  salt: Uint8Array | null;
}

const ROW_STATES = new Set(['pending', 'on_chain', 'confirmed', 'refused', 'withdrawn', 'disputed']);

/**
 * The wallet record answer's `fingerprints`, or null: absent (the API says instant sign-in doesn't apply: the switch,
 * the key index, the salt key or a v4 contract), or any part malformed (a chain twice or out of the fixed order, an
 * unknown state, a `pending` row without a 64-hex salt, a salt on another row, an address that isn't a string).
 */
export function parseRecordFingerprints(answer: unknown): RecordFingerprintRow[] | null {
  if (!isObj(answer) || !Array.isArray(answer.fingerprints)) return null;
  const rows: RecordFingerprintRow[] = [];
  let last = -1;
  for (const r of answer.fingerprints) {
    if (!isObj(r) || !isFingerprintChain(r.chain) || typeof r.address !== 'string' || r.address.length > 128 || typeof r.state !== 'string' || !ROW_STATES.has(r.state)) return null;
    const at = FINGERPRINT_CHAINS.indexOf(r.chain);
    if (at <= last) return null;
    last = at;
    let salt: Uint8Array | null = null;
    if (r.state === 'pending') {
      if (typeof r.salt !== 'string' || !HEX64.test(r.salt)) return null;
      salt = Uint8Array.from(r.salt.match(/../gu)!.map((h) => parseInt(h, 16)));
    } else if (r.salt !== undefined) return null;
    rows.push({ chain: r.chain, address: r.address, state: r.state, salt });
  }
  return rows;
}

export interface FingerprintWriteBody {
  sessionPublicKey: number[];
  /** 1 to 3, in the fixed chain order, 32 numbers each, never all zeros. */
  entries: { chain: FingerprintChain; entry: number[] }[];
  signature: number[];
}

/** `{reported: true}`: the two reports' only answer. */
export const isReportedAnswer = (v: unknown): boolean => isObj(v) && v.reported === true;

// ---- the contract's view ----

export interface FingerprintsViewAnswer {
  generation: number;
  /** Known chains only, each once (an entry of a chain this vault doesn't know is skipped: it is never compared). */
  entries: Map<FingerprintChain, Uint8Array>;
}

/** The view's arguments: the path as the session stores it, derivation version 1. */
export const fingerprintsViewArgs = (path: string): { path: string; derivation_version: number } => ({ path, derivation_version: EARLY_DERIVATION_VERSION });

/** `get_wallet_fingerprints`' answer, or null for another shape (an entry that isn't 32 numbers, a chain twice). */
export function parseFingerprintsView(v: unknown): FingerprintsViewAnswer | null {
  if (!isObj(v) || !isU32(v.generation) || v.generation < 1 || !Array.isArray(v.entries)) return null;
  const entries = new Map<FingerprintChain, Uint8Array>();
  const seen = new Set<string>();
  for (const e of v.entries) {
    if (!isObj(e) || typeof e.chain !== 'string' || seen.has(e.chain)) return null;
    seen.add(e.chain);
    const raw = e.entry;
    if (!Array.isArray(raw) || raw.length !== FINGERPRINT_ENTRY_BYTES || !raw.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) return null;
    if (isFingerprintChain(e.chain)) entries.set(e.chain, Uint8Array.from(raw as number[]));
  }
  return { generation: v.generation, entries };
}
