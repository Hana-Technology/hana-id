// The Sui signers, each returning Sui's serialized signature (flag 0x00 ‖ signature ‖ public key, base64):
// - signSuiTransfer: Ed25519 over BLAKE2b-256(intent [0, 0, 0] ‖ bcs(TransactionData)), a plain SUI send (phase 1),
//   a token send, or an explicitly enabled, reviewed Sodax route, checked from the key's own address;
// - signSuiPersonalMessage (phase 2a): Ed25519 over BLAKE2b-256(intent [3, 0, 0] ‖ bcs(vector<u8>)), a message the
//   message rule accepts only (message.ts).
// suiTransactionSignedBy checks a signed transaction from elsewhere (the vault's answer, in the SDK): the same bytes,
// the digest of them, and an Ed25519 signature under the key of the address asked for.
// These are the only two intents the Sui key signs under; nothing else here signs. Each takes the 32-byte seed from
// withChainKey (the caller zeroes it), is synchronous, and returns only public values. The bytes are checked against
// their rule again here, so nothing a rule refuses is ever signed, whatever the caller checked.
// signSuiTransfer's network (M3c) is required, and the caller passes the approved subject's, never a constant and
// never the page's request alone. It ties a coin reservation and an expiry that names a chain to that network, and
// picks the token list for the offline other-network refusal (token.ts). A send paying from coin objects names no
// network in its bytes: the vault's provider check (the coins on the named network's providers) binds it.
import { ed25519 } from '@noble/curves/ed25519';
import { SUI_ED25519_FLAG, suiAddress } from '../addresses.ts';
import { base64Decode, base64Encode, bytesEqual, concatBytes } from '../bytes.ts';
import { type SuiCheckNetwork, checkSuiNetwork, decodeSuiTransactionData, suiTransactionDigest, suiTransactionSigningDigest } from './codec.ts';
import { classifySuiMessage, suiPersonalMessageSigningDigest } from './message.ts';
import { sodaxRouteTo } from '../sodax-route.ts';
import { liveSuiRoute } from './sodax.ts';
import { type SuiTransactionOptions, SUI_TRANSACTION_REFUSALS, suiTransaction } from './token.ts';

export interface SuiSignedTransactionResult {
  /** base64 of the transaction bytes signed (exactly the request's), as Sui wallets return them. */
  bytes: string;
  /** base64 of Sui's serialized signature: 0x00 (Ed25519) ‖ signature (64) ‖ public key (32), 97 bytes. */
  signature: string;
  /** The transaction's digest (base58): its id on Sui. */
  digest: string;
}

/**
 * Re-checks the approved network and the key's own address. A mainnet Sodax route also needs the session's
 * wallets (never the window's display-only mode) and both of its ends reviewed. The vault separately enforces the cap.
 */
export function signSuiTransfer(seed: Uint8Array, txBytes: Uint8Array, network: SuiCheckNetwork, options: SuiTransactionOptions = {}): SuiSignedTransactionResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  checkSuiNetwork(network);
  const pk = ed25519.getPublicKey(seed);
  const checked = suiTransaction(decodeSuiTransactionData(txBytes), suiAddress(pk), network, options);
  if (!checked.ok) throw new Error(checked.message);
  if (checked.send === 'sodax') {
    const receivers = options.sodax?.receivers;
    // Both ends of the route reviewed: the source entry and the payout network's own (sodax-route.ts liveSodaxRoute).
    if (!receivers || receivers === 'shown' || !liveSuiRoute(checked.deposit.kind, sodaxRouteTo(checked.deposit))) throw new Error(SUI_TRANSACTION_REFUSALS.sui_move_call);
  }
  const sig = ed25519.sign(suiTransactionSigningDigest(txBytes), seed);
  return { bytes: base64Encode(txBytes), signature: base64Encode(concatBytes(Uint8Array.of(SUI_ED25519_FLAG), sig, pk)), digest: suiTransactionDigest(txBytes) };
}

/**
 * Whether `signed` is exactly `txBytes` signed by `address`'s key: its bytes are `txBytes`, its digest theirs, and its
 * serialized signature is Ed25519 (flag 0x00) under a public key whose Sui address is `address` and verifies (strict,
 * not ZIP-215) over the transaction's signing digest. False for anything malformed.
 */
export function suiTransactionSignedBy(signed: { readonly bytes: string; readonly signature: string; readonly digest: string }, txBytes: Uint8Array, address: string): boolean {
  try {
    if (!bytesEqual(base64Decode(signed.bytes), txBytes) || signed.digest !== suiTransactionDigest(txBytes)) return false;
    const serialized = base64Decode(signed.signature);
    if (serialized.length !== 97 || serialized[0] !== SUI_ED25519_FLAG) return false;
    const pk = serialized.subarray(65);
    if (suiAddress(pk) !== address) return false;
    return ed25519.verify(serialized.subarray(1, 65), suiTransactionSigningDigest(txBytes), pk, { zip215: false });
  } catch {
    return false;
  }
}

export interface SuiSignedPersonalMessageResult {
  /** The signer's Sui address. */
  address: string;
  /** base64 of Sui's serialized signature: 0x00 (Ed25519) ‖ signature (64) ‖ public key (32), 97 bytes. */
  signature: string;
}

/**
 * Signs a personal message the message rule accepts for this seed's address (message.ts classifySuiMessage). Throws
 * for anything else.
 */
export function signSuiPersonalMessage(seed: Uint8Array, message: Uint8Array): SuiSignedPersonalMessageResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const pk = ed25519.getPublicKey(seed);
  const me = suiAddress(pk);
  const checked = classifySuiMessage(message, me);
  if (!checked.ok) throw new Error(checked.message);
  const sig = ed25519.sign(suiPersonalMessageSigningDigest(checked.message.bytes), seed);
  return { address: me, signature: base64Encode(concatBytes(Uint8Array.of(SUI_ED25519_FLAG), sig, pk)) };
}
