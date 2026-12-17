// Message display for `personal_sign` (EIP-191) and `stellar_signMessage` (SEP-53). The approval page shows the text
// when the bytes are clean UTF-8, and the hex otherwise, so invisible or direction-changing characters can't make a
// message read differently from what is signed. A message that is a blind hash (`isHashMessage`: 32 bytes, or text
// that is only a 32-byte hash in hex) follows the raw-signing rule and is shown as raw signing is.
import { isDisplaySafeText } from '../display-safe.ts';
import { base58 } from '@scure/base';
import { utf8 } from '../bytes.ts';
import { toHex0x } from './hex.ts';

/**
 * True when `text` can be shown as is (display-safe.ts: no control other than \t \n \r, no format, bidi, invisible or
 * other default-ignorable character). The approval page shows the hex of any text that fails this (messages, Stellar
 * strings, memos, home domains and data names, ABI and EIP-712 strings).
 */
export { isDisplaySafeText };

export interface DecodedMessage {
  /** The message as text, or null when it isn't valid UTF-8 or holds control, bidi or other invisible characters. */
  readonly text: string | null;
  /** The exact bytes, `0x` hex (always shown when `text` is null). */
  readonly hex: string;
  readonly length: number;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function decodeMessage(bytes: Uint8Array): DecodedMessage {
  let text: string | null;
  try {
    text = utf8Decoder.decode(bytes);
    if (!isDisplaySafeText(text)) text = null;
  } catch {
    text = null;
  }
  return Object.freeze({ text, hex: toHex0x(bytes), length: bytes.length });
}

/** The length of a hash every on-chain EIP-191 check takes as its message (`toEthSignedMessageHash(bytes32)`). */
export const HASH_MESSAGE_BYTES = 32;

/** Readable text that, trimmed, is only a 32-byte hash in hex: 64 hex digits, with or without a `0x` (or `0X`) prefix. */
const HEX_HASH_TEXT = /^(?:0[xX])?[0-9a-fA-F]{64}$/u;

/**
 * True when a decoded message is a blind hash: exactly 32 bytes, whatever they read as (H1), or readable text that,
 * trimmed of whitespace, is only a 32-byte hash in hex (H2). Every other message, readable or not, is not. A blind
 * hash can authorise anything a verifier ties to it (a smart account's operation, a relay's withdraw), and the
 * approval window can't say what, so such a message follows the raw-signing rule. The vault and the window each work
 * it out from the bytes they hold.
 */
export function isHashDecodedMessage(m: DecodedMessage): boolean {
  if (m.length === HASH_MESSAGE_BYTES) return true;
  return m.text !== null && HEX_HASH_TEXT.test(m.text.trim());
}

/** `isHashDecodedMessage` of the message's bytes. */
export function isHashMessage(bytes: Uint8Array): boolean {
  return isHashDecodedMessage(decodeMessage(bytes));
}

/**
 * `isHashMessage` of a text's UTF-8 bytes: for Solana's and Sui's messages, which are signed only as readable text, of
 * the text the window shows (a Solana off-chain message's body, else the whole message).
 */
export function isHashMessageText(text: string): boolean {
  return isHashMessage(utf8(text));
}

/**
 * Canonical standard base64 of exactly 32 bytes: 43 characters of the standard alphabet (A–Z, a–z, 0–9, "+", "/"),
 * the last with its two unused low bits zero, then one "=". Nothing else: no URL-safe alphabet, no other padding, no
 * whitespace anywhere (not trimmed).
 */
const BASE64_HASH_TEXT = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/u;

/** Text that is exactly a 32-byte hash in canonical standard base64 (44 characters ending in "="), untrimmed. */
export function isBase64HashText(text: string): boolean {
  return BASE64_HASH_TEXT.test(text);
}

/**
 * A Stellar message (SEP-53) that is a blind hash: `isHashDecodedMessage`, or text that is exactly a 32-byte hash in
 * canonical standard base64 (`isBase64HashText`: Stellar tools print hashes in base64).
 */
export function isStellarHashDecodedMessage(m: DecodedMessage): boolean {
  return isHashDecodedMessage(m) || (m.text !== null && isBase64HashText(m.text));
}

/** `isStellarHashDecodedMessage` of the message's bytes. */
export function isStellarHashMessage(bytes: Uint8Array): boolean {
  return isStellarHashDecodedMessage(decodeMessage(bytes));
}

/** The shortest and longest base58 spellings of 32 bytes: 32 zero bytes ("1" × 32), and 2^256 − 1. */
const BASE58_HASH_MIN_CHARS = 32;
const BASE58_HASH_MAX_CHARS = 44;

/**
 * Text that is exactly 32 bytes in canonical base58 (the Bitcoin alphabet, as Solana and Sui print keys and hashes):
 * only alphabet characters (no 0, O, I or l), nothing trimmed (whitespace anywhere is not), decoding to exactly 32
 * bytes (each leading "1" a leading zero byte) that spell back to the same text. A bare Solana address is such text.
 * The decoder is strict: any other character, whitespace included, throws.
 */
export function isBase58HashText(text: string): boolean {
  // 32 bytes are 32 to 44 base58 characters. Checked first: decoding is quadratic in the length, and a message can be
  // 65,535 characters.
  if (text.length < BASE58_HASH_MIN_CHARS || text.length > BASE58_HASH_MAX_CHARS) return false;
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(text);
  } catch {
    return false;
  }
  return bytes.length === HASH_MESSAGE_BYTES && base58.encode(bytes) === text;
}

/**
 * The text of a Solana or Sui message (all they sign) is a blind hash: `isHashMessageText`, or exactly 32 bytes in
 * canonical base58 (`isBase58HashText`). The vault, the window and the partner client all ask this.
 */
export function isSolanaSuiHashText(text: string): boolean {
  return isHashMessageText(text) || isBase58HashText(text);
}
