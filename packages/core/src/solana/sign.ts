// The Solana signers: Ed25519 over the bytes as they are, for a plain SOL send (phase 1) and for a message the
// message rule accepts (phase 2a, message.ts). Each takes the 32-byte seed from withChainKey (the caller zeroes it),
// is synchronous, and returns only public values. The bytes are checked against their rule again here, from the
// seed's own address, so nothing a rule refuses is ever signed, whatever the caller checked.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { solanaAddress } from '../addresses.ts';
import { base64Encode, toBytes } from '../bytes.ts';
import { decodeSolanaMessage, encodeSolanaTransaction, solanaPlainTransfer } from './codec.ts';
import { classifySolanaMessage } from './message.ts';

export interface SolanaSignedTransactionResult {
  /** base58 of the 64-byte Ed25519 signature: the transaction's id on Solana. */
  signature: string;
  /** base64 of the signed wire transaction, ready for `sendTransaction`. */
  signedTransaction: string;
}

/** Signs a message that is a plain SOL send from this seed's address. Throws for anything else. */
export function signSolanaTransfer(seed: Uint8Array, messageBytes: Uint8Array): SolanaSignedTransactionResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const me = solanaAddress(ed25519.getPublicKey(seed));
  const checked = solanaPlainTransfer(decodeSolanaMessage(messageBytes), me);
  if (!checked.ok) throw new Error(checked.message);
  const sig = toBytes(ed25519.sign(messageBytes, seed));
  return { signature: base58.encode(sig), signedTransaction: base64Encode(encodeSolanaTransaction([sig], messageBytes)) };
}

export interface SolanaSignedMessageResult {
  /** The signer's address (base58 of its public key). */
  address: string;
  /** base58 of the 64-byte Ed25519 signature over the message bytes exactly as they were sent. */
  signature: string;
}

/** Signs a message the message rule accepts for this seed's address (message.ts). Throws for anything else. */
export function signSolanaMessage(seed: Uint8Array, message: Uint8Array): SolanaSignedMessageResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const me = solanaAddress(ed25519.getPublicKey(seed));
  const checked = classifySolanaMessage(message, me);
  if (!checked.ok) throw new Error(checked.message);
  return { address: me, signature: base58.encode(ed25519.sign(checked.message.bytes, seed)) };
}
