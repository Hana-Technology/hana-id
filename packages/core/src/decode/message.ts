// Message display for `personal_sign` (EIP-191) and `stellar_signMessage` (SEP-53). The approval page shows the text
// when the bytes are clean UTF-8, and the hex otherwise, so invisible or direction-changing characters can't make a
// message read differently from what is signed. A message that is a blind hash (`isHashMessage`: 32 bytes, or text
// that is only a 32-byte hash in hex) follows the raw-signing rule and is shown as raw signing is.
import { isDisplaySafeText } from '../display-safe.ts';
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
