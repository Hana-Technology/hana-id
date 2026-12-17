// Solana message signing (phase 2a): which bytes the Solana key may sign as a "message", and nothing else.
//
// A Solana message signature is Ed25519 over the bytes exactly as they are: no hash, no prefix (unlike EVM's
// personal_sign, Stellar's SEP-53 and NEAR's NEP-413). The same key signs transactions the same way, so a message
// that is a transaction's bytes would be a valid transaction signature, for any cluster (a message names no network,
// so nothing checks its blockhash). The rule below sorts the bytes into exactly one of two forms and refuses
// everything else, before any window; the approval window and the signer run it again.
//
// Form A, readable text. All of:
//   1. 1 to SOLANA_MESSAGE_MAX_BYTES bytes;
//   2. it doesn't start with "hana-id" (Journear Passport's own signing domains: the Solana key signs the wallet
//      record statement, "hana-id/wallet-record/v1" ‖ 0x00 ‖ …);
//   3. it doesn't hold the user's raw 32-byte public key at any offset. The main rule: the network accepts a
//      signature for a transaction only against a key listed in the signed bytes (signers are always in the
//      message's own key list, never in a lookup table), so bytes without the key can't be a transaction this
//      signature authorises, in the legacy form, in version 0 or in any later version that lists its signers. It
//      needs no decoder, so a transaction version the decoder doesn't know can't get past it;
//   4. the strict transaction decoder (codec.ts decodeSolanaMessage) doesn't accept it (a belt: "we can't decode it"
//      never proves "the network can't");
//   5. its first byte is 0x20 or more (no tab or line break first: as a transaction's first byte, a count of
//      signatures);
//   6. it is valid UTF-8 and display-safe (display-safe.ts isDisplaySafeText: no control but tab and line breaks, no
//      direction-changing or invisible character), and holds no default-ignorable code point, no blank-looking
//      character, no \r but before \n, no enclosing or overlay mark and no more than three combining marks in a row
//      (stricter than the other chains), so what the window shows is exactly what is signed;
//   7. if the text reads as a Sign In With Solana header once loosened (signInHeaderIn), the first line ends exactly
//      " wants you to sign in with your Solana account:" and the second is exactly the user's address
//      (`solana_sign_in_other_address`), and its domain isn't empty, only a scheme or only spaces
//      (`solana_message_not_text`). The same for an off-chain body.
//
// Form B, an off-chain message (the specification's `\xffsolana offchain` form, which can never be a transaction:
// as one, 0xff reads "version 127"). Parsed strictly, byte for byte as @solana/offchain-messages 8.6.0 lays it out:
//   v0 = "\xffsolana offchain"(16) ‖ 0x00 ‖ application_domain(32) ‖ format(1) ‖ signer_count(1) ‖ signers(32 each)
//        ‖ length(u16 LE) ‖ body
//        format 0: bytes 0x20 to 0x7e, the whole message at most 1232 bytes
//        format 1: UTF-8, the whole message at most 1232 bytes
//        format 2: UTF-8 (at most 65535 bytes by its length)
//   v1 = "\xffsolana offchain"(16) ‖ 0x01 ‖ signer_count(1) ‖ signers(32 each, strictly ascending) ‖ body (to the end)
// with: the stated length equal to the bytes left (v0), the format's character and size rules, at least one signer,
// a body that isn't empty, and nothing after it. Stricter than the specification in two places: the signer list must
// be exactly the user's own key, once (a message others must also sign is refused for now), and the body must be
// display-safe text by form A's rule 6. The older command-line "version 0" (no application domain, no signers) is not
// read: its bytes don't parse as the specification's layout and are refused.
//
// Everything the Solana key signs, kept apart by its first bytes: a plain SOL send (0x01 legacy, 0x80 v0; decoded and
// checked by codec.ts solanaPlainTransfer), the wallet record statement ('h' of "hana-id/…", then a 0x00 byte: rule
// 2, and the 0x00 isn't display-safe), text (0x20 to 0x7e or a UTF-8 lead byte: rules 2 to 6), an off-chain message (0xff:
// never valid UTF-8, so never form A).
//
// Pure, synchronous and Solana-SDK free (the official libraries are a dev dependency of the tests only).
import { base58 } from '@scure/base';
import { solanaAddress } from '../addresses.ts';
import { type Bytes, bytesEqual, concatBytes, toBytes, utf8 } from '../bytes.ts';
import { isDisplaySafeText } from '../display-safe.ts';
import { decodeSolanaMessage } from './codec.ts';

/** The longest message signed, in bytes (either form, the whole of what is signed). */
export const SOLANA_MESSAGE_MAX_BYTES = 65535;

/** The off-chain message's signing domain, `\xffsolana offchain` (16 bytes). */
export const SOLANA_OFFCHAIN_DOMAIN: Bytes = toBytes([0xff, ...utf8('solana offchain')]);

/** The whole of a v0 off-chain message of format 0 or 1 (the limit a hardware wallet can show). */
export const SOLANA_OFFCHAIN_V0_SHORT_MAX_BYTES = 1232;

/**
 * Journear Passport's own signing domains start with this; a message that does is never signed (as raw Stellar bytes).
 * Any new domain the Solana key signs must start with it too, or be refused here by a prefix of its own.
 */
export const SOLANA_MESSAGE_RESERVED_PREFIX = 'hana-id';
const RESERVED = utf8(SOLANA_MESSAGE_RESERVED_PREFIX);

/** Why a Solana message is refused (stable: the vault's error `reason`). */
export type SolanaMessageRefusalReason =
  | 'solana_message_empty'
  | 'solana_message_too_long'
  | 'solana_message_not_text'
  | 'solana_message_could_be_transaction'
  | 'solana_message_reserved'
  | 'solana_offchain_unsupported'
  | 'solana_offchain_other_signers'
  | 'solana_sign_in_other_address';

/** The words of each refusal, sent to the app: one line, the request's fault, never a value from it. */
export const SOLANA_MESSAGE_REFUSALS: Readonly<Record<SolanaMessageRefusalReason, string>> = Object.freeze({
  solana_message_empty: 'This Solana message is empty',
  solana_message_too_long: 'This Solana message is too long',
  solana_message_not_text: 'Journear signs only readable text on Solana',
  solana_message_could_be_transaction: 'Journear doesn’t sign this: it could be a Solana transaction',
  solana_message_reserved: 'This message is in one of Journear Passport’s own signing domains and is never signed',
  solana_offchain_unsupported: 'Journear can’t read this kind of Solana off-chain message',
  solana_offchain_other_signers: 'Journear signs only Solana messages that your address alone signs',
  solana_sign_in_other_address: 'This sign-in message is for another Solana address',
});

/** A message the rule accepts: what the window shows (`text`, exactly the signed text) and what is signed (`bytes`). */
export type SolanaSignableMessage =
  | { readonly form: 'text'; readonly text: string; readonly bytes: Bytes }
  | {
      readonly form: 'offchain';
      readonly version: 0 | 1;
      /** v0 only: the 32-byte application domain, base58 (any value: the app's claim, not proof). Null for v1. */
      readonly applicationDomain: string | null;
      /** v0 only: 0 restricted ASCII, 1 UTF-8 (both at most 1232 bytes in all), 2 UTF-8. Null for v1. */
      readonly format: 0 | 1 | 2 | null;
      /** The body: exactly the text signed inside the envelope. */
      readonly text: string;
      readonly bytes: Bytes;
    };

export type SolanaMessageResult =
  | { readonly ok: true; readonly message: SolanaSignableMessage }
  | { readonly ok: false; readonly reason: SolanaMessageRefusalReason; readonly message: string };

const refuse = (reason: SolanaMessageRefusalReason): Extract<SolanaMessageResult, { ok: false }> => ({ ok: false, reason, message: SOLANA_MESSAGE_REFUSALS[reason] });

// Without the `u` flag a regex sees UTF-16 code units: a surrogate that is not half of a pair (TextEncoder would turn
// it into U+FFFD, so the bytes wouldn't be the text).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// ignoreBOM: true keeps a leading byte-order mark in the text (U+FEFF, refused below) instead of dropping it unseen.
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Solana's stricter reading (signed bytes are a transaction's twin, so what is shown must be all there is): besides
// display-safe.ts's rule, every default-ignorable code point; the blank-looking characters (braille blank U+2800,
// ideographic space U+3000, no-break space U+00A0, musical U+1D159); a \r not followed by \n (a line break some
// readers see and others don't); the enclosing marks (Me) and every overlay mark (canonical combining class 1,
// SOLANA_OVERLAY_MARKS: they strike through or deface a letter), at any count, which no ordinary text needs; and
// more than SOLANA_MAX_MARKS (3) combining marks in a row (a stack that can hide what is under it; Hindi needs three
// on one letter, a nukta, a vowel sign and an anusvara, and Tamil, Thai and Arabic at most two), counting the other
// characters that join the one before them as marks do (Grapheme_Extend, such as the half-width sound marks
// U+FF9E–U+FF9F, and the skin-tone modifiers). Sui's messages use the same rule (readableText, D1112 point 3); the
// other chains keep display-safe.ts's rule as it is.
// D1119: 3 (it was 2 in D1110), so Hindi's nukta, vowel sign and anusvara on one letter can be signed.
/** The most combining marks one base character may carry in a Solana (and Sui) message. */
export const SOLANA_MAX_MARKS = 3;

// The overlay marks are derived from Unicode's own data, not picked by hand: every code point of canonical combining
// class 1 ("Overlay"). JavaScript regexes have no property for the combining class, so the ranges are generated from
// the Unicode version below. The list is static, so the rule refuses the same marks whatever a browser's Unicode
// version is. test/solana-message.test.ts derives class 1 from the runtime's normalization data and fails when the
// runtime knows a class-1 mark the list lacks (it prints the ranges to add) or a listed one that isn't class 1.
/** The Unicode version SOLANA_OVERLAY_MARKS was generated from. */
export const SOLANA_OVERLAY_MARKS_UNICODE = '17.0';

/** Every code point of canonical combining class 1 (Overlay), as inclusive ranges: refused at any count. */
export const SOLANA_OVERLAY_MARKS: readonly (readonly [number, number])[] = Object.freeze(
  (
    [
      [0x0334, 0x0338],
      [0x1cd4, 0x1cd4],
      [0x1ce2, 0x1ce8],
      [0x20d2, 0x20d3],
      [0x20d8, 0x20da],
      [0x20e5, 0x20e6],
      [0x20ea, 0x20eb],
      [0x10a39, 0x10a39],
      [0x16af0, 0x16af4],
      [0x1bc9e, 0x1bc9e],
      [0x1d167, 0x1d169],
    ] as const
  ).map((r) => Object.freeze(r)),
);

const hex = (cp: number): string => `\\u{${cp.toString(16)}}`;
const OVERLAY_CLASS = SOLANA_OVERLAY_MARKS.map(([lo, hi]) => (lo === hi ? hex(lo) : `${hex(lo)}-${hex(hi)}`)).join('');

const SOLANA_UNSAFE = new RegExp(
  `[\\p{Default_Ignorable_Code_Point}\\u{2800}\\u{3000}\\u{a0}\\u{1d159}\\p{Me}${OVERLAY_CLASS}]|\\r(?!\\n)|[\\p{M}\\p{Grapheme_Extend}\\p{Emoji_Modifier}]{${SOLANA_MAX_MARKS + 1}}`,
  'u',
);

/**
 * The bytes as text Journear shows on Solana, or null (not UTF-8, display-safe.ts refuses it, or SOLANA_UNSAFE). Sui's
 * message rule uses this same function (sui/message.ts): one strict text rule for both chains.
 */
export function readableText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = strictUtf8.decode(bytes);
  } catch {
    return null;
  }
  return isDisplaySafeText(text) && !SOLANA_UNSAFE.test(text) ? text : null;
}

/** Sign In With Solana's first line ends with this. */
export const SOLANA_SIGN_IN_FIRST_LINE_END = ' wants you to sign in with your Solana account:';

/**
 * A Sign In With Solana message's first two lines (each without a trailing \r): the domain it signs in to (a leading
 * http(s):// taken off; it may be empty) and the address line (null when there is none), or null when the first line
 * doesn't end with SOLANA_SIGN_IN_FIRST_LINE_END. Any first line that does is a sign-in, whatever comes before it.
 */
export function solanaSignInLines(text: string): { readonly domain: string; readonly address: string | null } | null {
  const lines = text.split('\n', 2).map((l) => l.replace(/\r$/u, ''));
  const first = lines[0] ?? '';
  if (!first.endsWith(SOLANA_SIGN_IN_FIRST_LINE_END)) return null;
  return { domain: first.slice(0, -SOLANA_SIGN_IN_FIRST_LINE_END.length).replace(/^https?:\/\//u, ''), address: lines[1] ?? null };
}

// The header's words as signInHeaderIn compares them: a to z only.
const LOOSE_HEADER = 'wantsyoutosigninwithyoursolanaaccount';

/**
 * True when the text, read as Latin letters only, holds the Sign In With Solana header's words (or `header`, another
 * chain's header words in the same form: Sui's, sui/message.ts): NFKD, lower case, then every character but a to z
 * taken out (spaces, line breaks, punctuation, digits, marks, and letters of other scripts, including those that look
 * like punctuation, such as U+02BC, U+0640 or U+FF70), over the whole text at once. So a space or tab or mark after
 * the colon, another case, full-width forms, double or thin spaces, punctuation inside it ("sign-in",
 * "Solana_account") or the header split across lines can't hide it. Look-alike letters of other scripts (a Cyrillic о
 * in "Solana") still read as other words: there is no confusables table here.
 */
export function signInHeaderIn(text: string, header: string = LOOSE_HEADER): boolean {
  return text.normalize('NFKD').toLowerCase().replace(/[^a-z]/g, '').includes(header);
}

/**
 * Detect loosely, accept strictly: a message that reads as a sign-in anywhere is signed only when its first line is
 * the exact header and its second line exactly the user's address (a missing one included: it names no one's).
 */
function signInForOther(text: string, me: string): boolean {
  if (!signInHeaderIn(text)) return false;
  const signIn = solanaSignInLines(text);
  return signIn === null || signIn.address !== me;
}

/**
 * A sign-in that names no site: its domain empty, only a scheme (`https://`) or only spaces. It would show as a plain
 * message, or a sign-in to nothing, with no site to compare, so it is refused as unreadable text.
 */
function signInWithoutDomain(text: string): boolean {
  const signIn = solanaSignInLines(text);
  return signIn !== null && signIn.domain.trim() === '';
}

/** True when `needle` (non-empty) occurs in `bytes` at any offset. */
function containsBytes(bytes: Uint8Array, needle: Uint8Array): boolean {
  const n = needle.length;
  if (n === 0 || n > bytes.length) return false;
  const first = needle[0] as number;
  outer: for (let i = 0; i + n <= bytes.length; i++) {
    if (bytes[i] !== first) continue;
    for (let j = 1; j < n; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && bytesEqual(bytes.subarray(0, prefix.length), prefix);
}

/** True when the strict transaction decoder accepts the bytes as a legacy or v0 message. */
function decodesAsTransaction(bytes: Uint8Array): boolean {
  try {
    decodeSolanaMessage(bytes);
    return true;
  } catch {
    return false;
  }
}

/** `a` < `b`, bytewise (the off-chain specification's order of signers). */
function lessThan(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return (a[i] as number) < (b[i] as number);
  return false;
}

/** An off-chain message's layout, read strictly, before the checks that need the user's key. */
type OffchainLayout =
  | { readonly ok: true; readonly version: 0 | 1; readonly applicationDomain: Uint8Array | null; readonly format: 0 | 1 | 2 | null; readonly signers: readonly Uint8Array[]; readonly text: string }
  | Extract<SolanaMessageResult, { ok: false }>;

/**
 * Form B's layout (the bytes start with SOLANA_OFFCHAIN_DOMAIN and are at most SOLANA_MESSAGE_MAX_BYTES), every check
 * but the two that need the user's key, in the rule's order (those two come last). Strict: anything off the layout is
 * `solana_offchain_unsupported`.
 */
function offchainLayout(bytes: Bytes): OffchainLayout {
  let at = SOLANA_OFFCHAIN_DOMAIN.length;
  const left = (): number => bytes.length - at;
  if (left() < 1) return refuse('solana_offchain_unsupported');
  const version = bytes[at++] as number;
  if (version !== 0 && version !== 1) return refuse('solana_offchain_unsupported');
  let applicationDomain: Uint8Array | null = null;
  let format: 0 | 1 | 2 | null = null;
  if (version === 0) {
    if (left() < 33) return refuse('solana_offchain_unsupported');
    applicationDomain = bytes.subarray(at, at + 32);
    at += 32;
    const f = bytes[at++] as number;
    if (f !== 0 && f !== 1 && f !== 2) return refuse('solana_offchain_unsupported');
    format = f;
  }
  if (left() < 1) return refuse('solana_offchain_unsupported');
  const count = bytes[at++] as number;
  if (count === 0 || left() < 32 * count) return refuse('solana_offchain_unsupported');
  const signers: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    signers.push(bytes.subarray(at, at + 32));
    at += 32;
  }
  // v1's signers are strictly ascending (sorted, no repeats); v0 names no order.
  if (version === 1) for (let i = 1; i < count; i++) if (!lessThan(signers[i - 1] as Uint8Array, signers[i] as Uint8Array)) return refuse('solana_offchain_unsupported');
  if (version === 0) {
    if (left() < 2) return refuse('solana_offchain_unsupported');
    const length = (bytes[at] as number) | ((bytes[at + 1] as number) << 8);
    at += 2;
    if (length !== left()) return refuse('solana_offchain_unsupported');
  }
  const body = bytes.subarray(at);
  if (body.length === 0) return refuse('solana_message_empty');
  if (format !== null && format !== 2 && bytes.length > SOLANA_OFFCHAIN_V0_SHORT_MAX_BYTES) return refuse('solana_message_too_long');
  const text = readableText(body);
  if (text === null) return refuse('solana_message_not_text');
  if (format === 0 && !/^[\x20-\x7e]+$/u.test(text)) return refuse('solana_offchain_unsupported');
  return { ok: true, version, applicationDomain, format, signers, text };
}

/** Form B: an off-chain message for `me` (its raw public key): its layout, then the user's own key as its only signer. */
function offchain(bytes: Bytes, me: Uint8Array): SolanaMessageResult {
  const layout = offchainLayout(bytes);
  if (!layout.ok) return layout;
  const { version, applicationDomain, format, signers, text } = layout;
  if (signers.length !== 1 || !bytesEqual(signers[0] as Uint8Array, me)) return refuse('solana_offchain_other_signers');
  if (signInForOther(text, solanaAddress(me))) return refuse('solana_sign_in_other_address');
  if (signInWithoutDomain(text)) return refuse('solana_message_not_text');
  return {
    ok: true,
    message: { form: 'offchain', version, applicationDomain: applicationDomain === null ? null : base58.encode(applicationDomain), format, text, bytes },
  };
}

/**
 * The text a Solana message shows, for any signer: an off-chain message's body, or the bytes as readable text (form
 * A's rule 6); null when there is none. What the blind-hash rule reads (`isBlindHashRequest`); the rule
 * itself is still `classifySolanaMessage`.
 */
export function solanaMessageText(bytes: Uint8Array): string | null {
  const b = toBytes(bytes);
  if (b.length === 0 || b.length > SOLANA_MESSAGE_MAX_BYTES) return null;
  if (startsWith(b, SOLANA_OFFCHAIN_DOMAIN)) {
    const layout = offchainLayout(b);
    return layout.ok ? layout.text : null;
  }
  return readableText(b);
}

/**
 * The rule: `bytes` are a message the Solana key of `me` (a canonical Solana address) may sign, and which form, or
 * the reason they aren't. Pure: the same answer in the vault (before any window), the approval window and the
 * signer. Throws only for an address that isn't canonical.
 */
export function classifySolanaMessage(bytes: Uint8Array, me: string): SolanaMessageResult {
  const key = base58.decode(me);
  if (key.length !== 32 || solanaAddress(key) !== me) throw new Error('The Solana address is not canonical');
  const b = toBytes(bytes);
  if (b.length === 0) return refuse('solana_message_empty');
  if (b.length > SOLANA_MESSAGE_MAX_BYTES) return refuse('solana_message_too_long');
  if (startsWith(b, SOLANA_OFFCHAIN_DOMAIN)) return offchain(b, key);
  if (startsWith(b, RESERVED)) return refuse('solana_message_reserved');
  if (containsBytes(b, key) || decodesAsTransaction(b)) return refuse('solana_message_could_be_transaction');
  if ((b[0] as number) < 0x20) return refuse('solana_message_not_text');
  const text = readableText(b);
  if (text === null) return refuse('solana_message_not_text');
  if (signInForOther(text, me)) return refuse('solana_sign_in_other_address');
  if (signInWithoutDomain(text)) return refuse('solana_message_not_text');
  return { ok: true, message: { form: 'text', text, bytes: b } };
}

/**
 * A version 1 off-chain message signed by `signers` (raw 32-byte public keys, sorted here; at least one, no repeats)
 * over `text` (not empty). What Wallet Standard's `solana:signOffchainMessage` builds; the bytes go to signMessage.
 */
export function encodeSolanaOffchainMessageV1(signers: readonly Uint8Array[], text: string): Bytes {
  if (signers.length < 1 || signers.length > 255) throw new Error('An off-chain message has 1 to 255 signers');
  if (signers.some((s) => s.length !== 32)) throw new Error('A Solana public key is 32 bytes');
  const sorted = [...signers].map((s) => toBytes(s)).sort((a, b) => (lessThan(a, b) ? -1 : lessThan(b, a) ? 1 : 0));
  for (let i = 1; i < sorted.length; i++) if (bytesEqual(sorted[i - 1] as Uint8Array, sorted[i] as Uint8Array)) throw new Error('An off-chain message names a signer twice');
  if (typeof text !== 'string' || LONE_SURROGATE.test(text)) throw new Error('An off-chain message’s text is a well-formed string');
  const body = utf8(text);
  if (body.length === 0) throw new Error('An off-chain message has a body');
  return concatBytes(SOLANA_OFFCHAIN_DOMAIN, Uint8Array.of(1, sorted.length), ...sorted, body);
}
