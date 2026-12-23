// A message shown in the approval window before the wallet is there (hana:approve-early). The vault asks this before it
// takes one from the page, and the window again, of the bytes it was sent, before it shows them. Only text Journear can
// show as it is, that is not a blind hash, and that names no account: a sign-in message ("… wants you to sign in with
// your Ethereum account") or any text with an address or a key in it waits for the wallet, so no address the wallet
// hasn't confirmed is ever read in this window. Anything refused here is asked for as usual once the wallet is ready.
import { EARLY_MESSAGE_MAX_BYTES, type EarlyMessageKind } from '../protocol.ts';
import { decodeNep413Message } from '../near/codec.ts';
import { decodeMessage, isStellarHashDecodedMessage, isHashDecodedMessage } from './message.ts';
import { nearMessageView } from './near.ts';
import type { DecodedApproval } from './request.ts';

export type DecodedEarlyMessage = Extract<DecodedApproval, { kind: EarlyMessageKind }>;

/** The line every sign-in message has (EIP-4361, and CAIP-122's for other chains). */
const SIGN_IN = /\bwants\s+you\s+to\s+sign\s+in\s+with\s+your\b/iu;
/** An Ethereum-style address; a 32-byte key or NEAR account in hex; a Stellar account or contract. */
const NAMES_AN_ACCOUNT = /0x[0-9a-f]{40}|(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])|(?<![A-Z2-7])[GMC][A-Z2-7]{55}/iu;
/** A 32-byte key in base58, as Solana accounts and NEAR keys are written. */
const NAMES_A_KEY = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{43,44}(?![1-9A-HJ-NP-Za-km-z])/u;

/** The message as the window shows it, or null when it isn't shown early. */
export function decodeEarlyMessage(kind: EarlyMessageKind, bytes: Uint8Array): DecodedEarlyMessage | null {
  if (bytes.length === 0 || bytes.length > EARLY_MESSAGE_MAX_BYTES) return null;
  let decoded: DecodedEarlyMessage;
  let named: string;
  try {
    if (kind === 'near_message') {
      decoded = { kind, ...nearMessageView(decodeNep413Message(bytes)) };
      named = `${decoded.payload.recipient}\n${decoded.payload.callbackUrl ?? ''}`;
    } else {
      decoded = { kind, message: decodeMessage(bytes) };
      named = '';
    }
  } catch {
    return null;
  }
  const { message } = decoded;
  if (message.text === null || message.text.trim() === '') return null;
  if (kind === 'stellar_message' ? isStellarHashDecodedMessage(message) : isHashDecodedMessage(message)) return null;
  const read = `${message.text}\n${named}`;
  return SIGN_IN.test(read) || NAMES_AN_ACCOUNT.test(read) || NAMES_A_KEY.test(read) ? null : decoded;
}
