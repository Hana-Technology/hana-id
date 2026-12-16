// Solana test transactions, built with @solana/web3.js (the official library, a dev dependency only), so the decoder
// and signer are checked against what real apps send. Test-only keys from the public derivation vectors.
import {
  AddressLookupTableAccount,
  Keypair,
  MessageV0,
  NONCE_ACCOUNT_LENGTH,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js';
import { fromHex } from '../src/bytes.ts';
import { readText } from './helpers.ts';

const V = JSON.parse(readText('vectors/derivation-v1-solana.json')) as { vectors: { solana: { seedHex: string; address: string } }[] };

/** The user: the first Solana vector's key. */
export const USER_SEED = fromHex(V.vectors[0]!.solana.seedHex);
export const USER = Keypair.fromSeed(USER_SEED);
export const USER_ADDRESS = V.vectors[0]!.solana.address;
/** Someone else (a fixed test key). */
export const OTHER = Keypair.fromSeed(new Uint8Array(32).fill(7));
export const RECIPIENT = new PublicKey(Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBytes());
/** A fixed blockhash (any 32 bytes; the vault checks it on devnet, the decoder never does). */
export const BLOCKHASH = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
export const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

/** A legacy transaction's unsigned wire bytes (zeroed signature slots), as `serialize({ requireAllSignatures: false })`. */
export function legacyWire(instructions: TransactionInstruction[], feePayer: PublicKey = USER.publicKey): Uint8Array {
  const tx = new Transaction({ feePayer, recentBlockhash: BLOCKHASH });
  tx.add(...instructions);
  return Uint8Array.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
}

/** A v0 transaction's unsigned wire bytes. */
export function v0Wire(instructions: TransactionInstruction[], tables: AddressLookupTableAccount[] = [], payerKey: PublicKey = USER.publicKey): Uint8Array {
  const message = MessageV0.compile({ payerKey, recentBlockhash: BLOCKHASH, instructions, addressLookupTableAccounts: tables });
  return Uint8Array.from(new VersionedTransaction(message).serialize());
}

export const transfer = (lamports: number | bigint, to: PublicKey = RECIPIENT, from: PublicKey = USER.publicKey): TransactionInstruction => SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports });

/** The plain send: 0.5 SOL from the user to RECIPIENT, legacy. */
export const PLAIN_LEGACY = (): Uint8Array => legacyWire([transfer(500_000_000)]);
/** The same send as a v0 message with no lookup table. */
export const PLAIN_V0 = (): Uint8Array => v0Wire([transfer(500_000_000)]);

export const memo = (text: string, signer?: PublicKey): TransactionInstruction =>
  new TransactionInstruction({ programId: MEMO_PROGRAM, keys: signer ? [{ pubkey: signer, isSigner: true, isWritable: false }] : [], data: Buffer.from(text, 'utf8') });

export const advanceNonce = (nonce: PublicKey): TransactionInstruction => SystemProgram.nonceAdvance({ noncePubkey: nonce, authorizedPubkey: USER.publicKey });

export const lookupTable = (addresses: PublicKey[]): AddressLookupTableAccount =>
  new AddressLookupTableAccount({ key: new PublicKey(new Uint8Array(32).fill(5)), state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses } });

export { NONCE_ACCOUNT_LENGTH, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction };

/** Splits wire bytes into the signatures' shortvec (1 byte here) and slots, and the message. */
export function messageOf(wire: Uint8Array): Uint8Array {
  return wire.subarray(1 + 64 * (wire[0] as number));
}
