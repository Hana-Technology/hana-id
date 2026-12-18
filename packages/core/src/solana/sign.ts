// The Solana signers: Ed25519 over the bytes as they are, for a plain SOL send (phase 1), a token send (phase 3), or an
// explicitly enabled Sodax deposit with a live review (the staff demo's option only), and for a message the message rule accepts (phase 2a, message.ts). Each takes the 32-byte seed from withChainKey (the
// caller zeroes it), is synchronous, and returns only public values. The bytes are decoded and checked against their
// rule again here, from the key's own address, so nothing a rule refuses is ever signed, whatever the caller checked.
//
// The network a transaction is signed "for" (M3c) is required, and the caller passes the approved subject's, never a
// constant and never the page's request alone. It picks the token list and the offline other-network refusal
// (token.ts) and nothing else: a Solana message names no network, so the same bytes are valid on whichever cluster
// holds their recent blockhash. This signer is not a network gate; the vault's provider check (the blockhash on the
// named network's providers) is.
import { ed25519 } from '@noble/curves/ed25519';
import { base58 } from '@scure/base';
import { parseSolanaAddress, solanaAddress } from '../addresses.ts';
import { base64Encode, bytesEqual, toBytes } from '../bytes.ts';
import { SOLANA_REFUSALS, type SolanaCheckNetwork, decodeSolanaMessage, decodeSolanaTransaction, encodeSolanaTransaction, isSolanaCheckNetwork } from './codec.ts';
import { liveSolanaRoute, solanaRouteTo } from './sodax-entry.ts';
import { type SolanaTransactionOptions, solanaSodaxTransaction } from './sodax-transaction.ts';
import { classifySolanaMessage } from './message.ts';

export interface SolanaSignedTransactionResult {
  /** base58 of the 64-byte Ed25519 signature: the transaction's id on Solana. */
  signature: string;
  /** base64 of the signed wire transaction, ready for `sendTransaction`. */
  signedTransaction: string;
}

/**
 * Signs a message that is a plain SOL send or a token send from this seed's address (token.ts solanaTransaction, on
 * `network`'s token list: the approved subject's network, required), or, only with `options.sodax`, a Sodax swap or
 * bridge on mainnet read whole from the session's own receivers and the details, whose entry is live. A build that
 * doesn't pass the option can't sign that shape, whatever the vault decided. Throws for anything else, and for a
 * missing or unknown network. The vault separately enforces the cap.
 */
export function signSolanaTransfer(seed: Uint8Array, messageBytes: Uint8Array, network: SolanaCheckNetwork, options: SolanaTransactionOptions = {}): SolanaSignedTransactionResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  if (!isSolanaCheckNetwork(network)) throw new TypeError('solana: network must be devnet or mainnet');
  const me = solanaAddress(ed25519.getPublicKey(seed));
  // The deposit is read again here from the key's own address, the details hashed again: never the vault's reading.
  const checked = solanaSodaxTransaction(decodeSolanaMessage(messageBytes), me, network, options);
  if (!checked.ok) throw new Error(checked.message);
  if (checked.send === 'sodax') {
    const receivers = options.sodax?.receivers;
    // Only the session's own receivers (never the window's display-only mode), and both ends of the route reviewed:
    // the source entry and the payout network's own (sodax-entry.ts liveSolanaRoute).
    if (!receivers || receivers === 'shown' || !liveSolanaRoute(checked.deposit.kind, solanaRouteTo(checked.deposit))) throw new Error(SOLANA_REFUSALS.solana_other_program);
  }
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

/**
 * The transaction's id (base58 of its one signature) when `signed` is a wire transaction of exactly `messageBytes`
 * with one signature, by `address`'s key over those bytes (strict RFC 8032); null for anything else. What a caller that
 * didn't sign checks a signer's answer with: the message it asked for, signed by the account it asked.
 */
export function solanaSignedBy(signed: Uint8Array, messageBytes: Uint8Array, address: string): string | null {
  try {
    const tx = decodeSolanaTransaction(signed);
    const [sig] = tx.signatures;
    if (tx.signatures.length !== 1 || sig === undefined || !bytesEqual(tx.messageBytes, messageBytes)) return null;
    return ed25519.verify(sig, messageBytes, parseSolanaAddress(address), { zip215: false }) ? base58.encode(sig) : null;
  } catch {
    return null;
  }
}

/**
 * The id a signed wire transaction lands under (base58 of its first signature, as the network names it), or null
 * when the bytes don't decode or the first signature is still empty (all zeroes). Nothing is verified: it names a
 * transaction, it doesn't vouch for it.
 */
export function solanaTransactionId(signed: Uint8Array): string | null {
  try {
    const [sig] = decodeSolanaTransaction(signed).signatures;
    return sig === undefined || sig.every((b) => b === 0) ? null : base58.encode(sig);
  } catch {
    return null;
  }
}
