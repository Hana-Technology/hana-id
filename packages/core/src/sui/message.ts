// Sui personal-message signing (phase 2a, D1112, D1111): which bytes the Sui key may sign as a personal message,
// and how.
//
// What is signed (as @mysten/sui 3.1.2 `signPersonalMessage`): Ed25519 over
//   BLAKE2b-256( intent [3, 0, 0] ‖ ULEB128(length) ‖ message )
// the intent PersonalMessage (scope 3), version 0, app Sui, then the message as a BCS byte vector. A transaction is
// signed under [0, 0, 0] (codec.ts suiTransactionSigningDigest), so a message signature is never a transaction
// signature, for any bytes, on any network, nor the reverse: the two hashed inputs differ in their first byte, and one
// signature over both would need a BLAKE2b-256 collision. No rule here carries that; the intent does.
//
// What is still refused is about one thing: what the window shows is all of what is signed, and the user can read it
// (a signed text can still be an order to an app's server or a Move contract; the window shows it in full and it is
// never auto-approved). In this order:
//   1. not empty (`sui_message_empty`);
//   2. at most SUI_MESSAGE_MAX_BYTES (`sui_message_too_long`; Solana's limit, Sui sets none);
//   3. not starting with "hana-id", Journear Passport's own signing domains (`sui_message_reserved`, Solana's words;
//      a belt on Sui: the wallet record statement is signed as it is and a message as a hash, so one can't stand for
//      the other, but it keeps one rule on every chain and guards a later check of a statement with Sui's ordinary
//      "verify personal message" call);
//   4. valid UTF-8 and readable by the strict text rule Solana's messages use (solana/message.ts readableText: the
//      everyday display-safe rule, and no default-ignorable code point, no blank-looking character, no lone \r, no
//      enclosing or overlay mark and no more than SOLANA_MAX_MARKS combining marks in a row), so unreadable bytes are
//      refused, never shown raw (`sui_message_not_text`);
//   5. a message whose letters hold the Sui sign-in header's words anywhere (Solana's detector, signInHeaderIn) has
//      the exact header on its first line (`sui_message_not_text` too: no new words, D1112 point 10), then, as
//      Solana's, a second line (a trailing \r dropped) that is exactly the user's address, no other case, no short
//      form, no space (`sui_sign_in_other_address`, D1120; a missing or empty line too: it names no one's), and a
//      domain that isn't empty or blank (`sui_message_not_text`).
// No first-byte rule: Solana's is about transactions, which the intent rules out here.
//
// Pure, synchronous and Sui-SDK free (the official library is a dev dependency of the tests only). The same function
// runs in the vault before any window, in the window on its own decode, and in the signer (sign.ts).
import { blake2b } from '@noble/hashes/blake2';
import { isSuiAddress } from '../addresses.ts';
import { type Bytes, concatBytes, toBytes, utf8 } from '../bytes.ts';
import { SOLANA_MESSAGE_MAX_BYTES, SOLANA_MESSAGE_REFUSALS, SOLANA_MESSAGE_RESERVED_PREFIX, readableText, signInHeaderIn } from '../solana/message.ts';

/** The longest personal message signed, in bytes (Solana's limit: one number for developers; Sui itself sets none). */
export const SUI_MESSAGE_MAX_BYTES = SOLANA_MESSAGE_MAX_BYTES;

/** The intent a personal message is signed under: PersonalMessage (scope 3), version 0, app Sui. */
export const SUI_PERSONAL_MESSAGE_INTENT: readonly number[] = Object.freeze([3, 0, 0]);

/**
 * Journear Passport's own signing domains start with this (the same prefix as Stellar's and Solana's); a message that
 * does is never signed. Any new signing domain for the Sui key must start with it too.
 */
export const SUI_MESSAGE_RESERVED_PREFIX = SOLANA_MESSAGE_RESERVED_PREFIX;
const RESERVED = utf8(SUI_MESSAGE_RESERVED_PREFIX);

/** Why a Sui personal message is refused (stable: the vault's error `reason`). */
export type SuiMessageRefusalReason = 'sui_message_empty' | 'sui_message_too_long' | 'sui_message_reserved' | 'sui_message_not_text' | 'sui_sign_in_other_address';

// The words are the Tech Lead's (D1112 point 10; sui_sign_in_other_address D1120).
/** The words of each refusal, sent to the app: one line, never a value from the request. */
export const SUI_MESSAGE_REFUSALS: Readonly<Record<SuiMessageRefusalReason, string>> = Object.freeze({
  sui_message_empty: 'This Sui message is empty',
  sui_message_too_long: 'This Sui message is too long',
  sui_message_reserved: SOLANA_MESSAGE_REFUSALS.solana_message_reserved,
  sui_message_not_text: 'Journear signs only readable text on Sui',
  sui_sign_in_other_address: 'This sign-in message is for another Sui address',
});

/** A message the rule accepts: `text` is exactly what the window shows, and `bytes` exactly what is signed. */
export interface SuiSignableMessage {
  readonly text: string;
  readonly bytes: Bytes;
}

export type SuiMessageResult =
  | { readonly ok: true; readonly message: SuiSignableMessage }
  | { readonly ok: false; readonly reason: SuiMessageRefusalReason; readonly message: string };

const refuse = (reason: SuiMessageRefusalReason): SuiMessageResult => ({ ok: false, reason, message: SUI_MESSAGE_REFUSALS[reason] });

/**
 * The rule: the bytes are a personal message the Sui key of `me` (a canonical Sui address) may sign, or the reason
 * they aren't. Pure: the same answer in the vault (before any window), the approval window and the signer. Throws
 * only for an address that isn't canonical.
 */
export function classifySuiMessage(bytes: Uint8Array, me: string): SuiMessageResult {
  if (!isSuiAddress(me)) throw new Error('The Sui address is not canonical');
  const b = toBytes(bytes);
  if (b.length === 0) return refuse('sui_message_empty');
  if (b.length > SUI_MESSAGE_MAX_BYTES) return refuse('sui_message_too_long');
  if (b.length >= RESERVED.length && RESERVED.every((c, i) => b[i] === c)) return refuse('sui_message_reserved');
  const text = readableText(b);
  if (text === null) return refuse('sui_message_not_text');
  if (signInHeaderIn(text, LOOSE_SUI_HEADER)) {
    const signIn = suiSignInLines(text);
    if (signIn === null) return refuse('sui_message_not_text');
    if (signIn.address !== me) return refuse('sui_sign_in_other_address');
    if (signIn.domain.trim() === '') return refuse('sui_message_not_text');
  }
  return { ok: true, message: { text, bytes: b } };
}

/** BCS's ULEB128 of a length (the minimal form). */
export function suiUleb128(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0 || n > 0x7fffffff) throw new Error('A BCS length is 0 to 2^31 − 1');
  const out: number[] = [];
  let v = n;
  do {
    const byte = v & 0x7f;
    v = Math.floor(v / 128);
    out.push(v === 0 ? byte : byte | 0x80);
  } while (v !== 0);
  return Uint8Array.from(out);
}

/**
 * What a Sui Ed25519 key signs for a personal message: BLAKE2b-256 of the intent [3, 0, 0] ‖ bcs(vector<u8>), any
 * bytes (the rule is the caller's: sign.ts signSuiPersonalMessage checks it first).
 */
export function suiPersonalMessageSigningDigest(message: Uint8Array): Bytes {
  return toBytes(blake2b(concatBytes(Uint8Array.from(SUI_PERSONAL_MESSAGE_INTENT), suiUleb128(message.length), message), { dkLen: 32 }));
}

// D1112 point 5.
/** The cross-chain sign-in template's first line for Sui ends with this (Sui has no sign-in standard of its own). */
export const SUI_SIGN_IN_FIRST_LINE_END = ' wants you to sign in with your Sui account:';

// The header's words as Solana's loose detector compares them (solana/message.ts signInHeaderIn): a to z only.
const LOOSE_SUI_HEADER = 'wantsyoutosigninwithyoursuiaccount';

/**
 * A Sui sign-in message's first two lines (each without a trailing \r): the domain it signs in to (a leading
 * http(s):// taken off; it may be empty) and the address line (null when there is none), or null when the first line
 * doesn't end exactly with SUI_SIGN_IN_FIRST_LINE_END. Any first line that does is a sign-in, whatever comes before
 * it, so no spelling of the domain can skip the window's warning.
 */
export function suiSignInLines(text: string): { readonly domain: string; readonly address: string | null } | null {
  const lines = text.split('\n', 2).map((l) => l.replace(/\r$/u, ''));
  const first = lines[0] ?? '';
  if (!first.endsWith(SUI_SIGN_IN_FIRST_LINE_END)) return null;
  return { domain: first.slice(0, -SUI_SIGN_IN_FIRST_LINE_END.length).replace(/^https?:\/\//u, ''), address: lines[1] ?? null };
}

/** The domain a Sui sign-in message signs in to (suiSignInLines), or null when it is no exact sign-in. */
export function suiSignInDomain(text: string): string | null {
  return suiSignInLines(text)?.domain ?? null;
}
