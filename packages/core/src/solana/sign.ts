// The Solana signer: Ed25519 over the message bytes, for a plain SOL send (phase 1) or a token send (phase 3) only. It
// takes the 32-byte seed from withChainKey (the caller zeroes it), is synchronous, and returns only public values. The
// bytes are decoded and checked against the rules again here, from the key's own address, so nothing a rule refuses is
// ever signed, whatever the caller checked.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { solanaAddress } from '../addresses.ts';
import { base64Encode, toBytes } from '../bytes.ts';
import { decodeSolanaMessage, encodeSolanaTransaction } from './codec.ts';
import { solanaTransaction } from './token.ts';

export interface SolanaSignedTransactionResult {
  /** base58 of the 64-byte Ed25519 signature: the transaction's id on Solana. */
  signature: string;
  /** base64 of the signed wire transaction, ready for `sendTransaction`. */
  signedTransaction: string;
}

/**
 * Signs a message that is a plain SOL send or a token send from this seed's address (token.ts solanaTransaction, on
 * devnet's token list: the only cluster signed for). Throws for anything else.
 */
export function signSolanaTransfer(seed: Uint8Array, messageBytes: Uint8Array): SolanaSignedTransactionResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const me = solanaAddress(ed25519.getPublicKey(seed));
  const checked = solanaTransaction(decodeSolanaMessage(messageBytes), me, 'devnet');
  if (!checked.ok) throw new Error(checked.message);
  const sig = toBytes(ed25519.sign(messageBytes, seed));
  return { signature: base58.encode(sig), signedTransaction: base64Encode(encodeSolanaTransaction([sig], messageBytes)) };
}
