// The Sui signer (phase 1): Ed25519 over BLAKE2b-256(intent [0, 0, 0] ‖ bcs(TransactionData)), for a plain SUI send
// only, returned as Sui's serialized signature (flag 0x00 ‖ signature ‖ public key, base64). It takes the 32-byte seed
// from withChainKey (the caller zeroes it), is synchronous, and returns only public values. The bytes are decoded and
// checked against the rule again here, so nothing the rule refuses is ever signed, whatever the caller checked.
import { ed25519 } from '@noble/curves/ed25519';
import { SUI_ED25519_FLAG, suiAddress } from '../addresses.ts';
import { base64Encode, concatBytes } from '../bytes.ts';
import { decodeSuiTransactionData, suiPlainSend, suiTransactionDigest, suiTransactionSigningDigest } from './codec.ts';

export interface SuiSignedTransactionResult {
  /** base64 of the transaction bytes signed (exactly the request's), as Sui wallets return them. */
  bytes: string;
  /** base64 of Sui's serialized signature: 0x00 (Ed25519) ‖ signature (64) ‖ public key (32), 97 bytes. */
  signature: string;
  /** The transaction's digest (base58): its id on Sui. */
  digest: string;
}

/** Signs transaction bytes that are a plain SUI send from this seed's address. Throws for anything else. */
export function signSuiTransfer(seed: Uint8Array, txBytes: Uint8Array): SuiSignedTransactionResult {
  if (seed.length !== 32) throw new Error('Ed25519 seed must be 32 bytes');
  const pk = ed25519.getPublicKey(seed);
  const checked = suiPlainSend(decodeSuiTransactionData(txBytes), suiAddress(pk));
  if (!checked.ok) throw new Error(checked.message);
  const sig = ed25519.sign(suiTransactionSigningDigest(txBytes), seed);
  return { bytes: base64Encode(txBytes), signature: base64Encode(concatBytes(Uint8Array.of(SUI_ED25519_FLAG), sig, pk)), digest: suiTransactionDigest(txBytes) };
}
