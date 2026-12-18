// The Solana message compiler (solana/compile.ts) against @solana/web3.js's TransactionMessage, legacy and v0, byte for
// byte: one instruction, several, keys shared between instructions with different flags, extra signers, read-only
// signers and programs that are also accounts. And solanaSignedBy (solana/sign.ts), which checks a signer's answer.
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { base64Decode } from '../src/bytes.ts';
import { SOLANA_MAX_MESSAGE_KEYS, compileSolanaMessage, encodeSolanaTransaction, signSolanaTransfer, solanaShortvec, solanaSignedBy, solanaTransactionId } from '../src/solana/index.ts';
import { BLOCKHASH, MEMO_PROGRAM, OTHER, RECIPIENT, USER, USER_ADDRESS, USER_SEED, transfer } from './solana-fixtures.ts';

const ours = (ixs: TransactionInstruction[], version: 'legacy' | 0, payer: PublicKey = USER.publicKey): Uint8Array =>
  compileSolanaMessage(
    payer.toBytes(),
    ixs.map((ix) => ({ program: ix.programId.toBytes(), accounts: ix.keys.map((k) => ({ key: k.pubkey.toBytes(), signer: k.isSigner, writable: k.isWritable })), data: Uint8Array.from(ix.data) })),
    new PublicKey(BLOCKHASH).toBytes(),
    version,
  );

const theirs = (ixs: TransactionInstruction[], version: 'legacy' | 0, payer: PublicKey = USER.publicKey): Uint8Array => {
  const m = new TransactionMessage({ payerKey: payer, recentBlockhash: BLOCKHASH, instructions: ixs });
  return Uint8Array.from(version === 0 ? m.compileToV0Message().serialize() : m.compileToLegacyMessage().serialize());
};

const memo = (text: string, ...signers: PublicKey[]) =>
  new TransactionInstruction({ programId: MEMO_PROGRAM, keys: signers.map((pubkey) => ({ pubkey, isSigner: true, isWritable: false })), data: Buffer.from(text) });

const third = Keypair.fromSeed(new Uint8Array(32).fill(11)).publicKey;
const program = Keypair.fromSeed(new Uint8Array(32).fill(12)).publicKey;

const CASES: [string, () => TransactionInstruction[], PublicKey?][] = [
  ['a plain send', () => [transfer(5)]],
  ['no instruction', () => []],
  ['compute-budget steps then a send', () => [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), transfer(5)]],
  ['a key read-only first, writable later', () => [memo('a'), new TransactionInstruction({ programId: program, keys: [{ pubkey: RECIPIENT, isSigner: false, isWritable: false }], data: Buffer.from([1]) }), transfer(5)]],
  ['another signer, read-only', () => [memo('two signers', OTHER.publicKey), transfer(5)]],
  ['a writable extra signer and a read-only one', () => [transfer(5, RECIPIENT, OTHER.publicKey), memo('x', third)]],
  ['a program that is also an account', () => [new TransactionInstruction({ programId: program, keys: [{ pubkey: MEMO_PROGRAM, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data: Buffer.alloc(0) }), memo('m')]],
  ['the payer named again inside, read-only', () => [new TransactionInstruction({ programId: program, keys: [{ pubkey: USER.publicKey, isSigner: false, isWritable: false }], data: Buffer.alloc(200, 7) })]],
  ['another fee payer', () => [transfer(5)], OTHER.publicKey],
];

describe('compileSolanaMessage', () => {
  it.each(CASES)('%s: the same bytes as @solana/web3.js, legacy and v0', (_name, ixs, payer) => {
    expect(ours(ixs(), 'legacy', payer)).toEqual(theirs(ixs(), 'legacy', payer));
    expect(ours(ixs(), 0, payer)).toEqual(theirs(ixs(), 0, payer));
  });

  it('defaults to legacy', () => {
    const m = compileSolanaMessage(USER.publicKey.toBytes(), [], new PublicKey(BLOCKHASH).toBytes());
    expect(m).toEqual(theirs([], 'legacy'));
  });

  it('refuses a key that isn’t 32 bytes, and more keys than one byte can index', () => {
    const bh = new PublicKey(BLOCKHASH).toBytes();
    expect(() => compileSolanaMessage(new Uint8Array(31), [], bh)).toThrow(RangeError);
    expect(() => compileSolanaMessage(USER.publicKey.toBytes(), [], new Uint8Array(33))).toThrow(RangeError);
    expect(() => compileSolanaMessage(USER.publicKey.toBytes(), [{ program: new Uint8Array(32).fill(1), accounts: [{ key: 'x' as never, signer: false, writable: false }], data: new Uint8Array() }], bh)).toThrow(RangeError);
    const many = Array.from({ length: SOLANA_MAX_MESSAGE_KEYS }, (_, i) => ({ key: Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? i : 200)), signer: false, writable: false }));
    expect(() => compileSolanaMessage(USER.publicKey.toBytes(), [{ program: new Uint8Array(32).fill(1), accounts: many, data: new Uint8Array() }], bh)).toThrow('at most 256');
    expect(() => compileSolanaMessage(USER.publicKey.toBytes(), [{ program: new Uint8Array(32).fill(1), accounts: many.slice(2), data: new Uint8Array() }], bh)).not.toThrow();
  });

  it('writes the shortest compact-u16 and refuses what isn’t one', () => {
    expect([...solanaShortvec(0)]).toEqual([0]);
    expect([...solanaShortvec(0x7f)]).toEqual([0x7f]);
    expect([...solanaShortvec(0x80)]).toEqual([0x80, 0x01]);
    expect([...solanaShortvec(0xffff)]).toEqual([0xff, 0xff, 0x03]);
    for (const bad of [-1, 0x10000, 1.5]) expect(() => solanaShortvec(bad)).toThrow(RangeError);
  });
});

describe('solanaSignedBy', () => {
  const message = () => ours([transfer(5)], 0);

  it('is the signature, base58, for exactly that message signed by that address', () => {
    const signed = signSolanaTransfer(USER_SEED, message(), 'devnet');
    expect(solanaSignedBy(base64Decode(signed.signedTransaction), message(), USER_ADDRESS)).toBe(signed.signature);
  });

  it('is null for another message, another signer, a bad signature, no signature or bytes that don’t decode', () => {
    const signed = base64Decode(signSolanaTransfer(USER_SEED, message(), 'devnet').signedTransaction);
    expect(solanaSignedBy(signed, ours([transfer(6)], 0), USER_ADDRESS)).toBeNull();
    expect(solanaSignedBy(signed, message(), OTHER.publicKey.toBase58())).toBeNull();
    const flipped = Uint8Array.from(signed);
    flipped[1] = (flipped[1] as number) ^ 1;
    expect(solanaSignedBy(flipped, message(), USER_ADDRESS)).toBeNull();
    expect(solanaSignedBy(encodeSolanaTransaction([new Uint8Array(64)], message()), message(), USER_ADDRESS)).toBeNull();
    expect(solanaSignedBy(Uint8Array.of(1, 2, 3), message(), USER_ADDRESS)).toBeNull();
    expect(solanaSignedBy(signed, message(), 'not an address')).toBeNull();
  });

  it('is null for a transaction with two signatures, even when the first is good', () => {
    const two = ours([memo('two', OTHER.publicKey), transfer(5)], 0);
    const one = base64Decode(signSolanaTransfer(USER_SEED, message(), 'devnet').signedTransaction);
    expect(solanaSignedBy(encodeSolanaTransaction([one.subarray(1, 65), new Uint8Array(64)], two), two, USER_ADDRESS)).toBeNull();
  });
});

describe('solanaTransactionId', () => {
  const message = () => ours([transfer(5)], 0);

  it('is the first signature, base58, without checking it', () => {
    const signed = signSolanaTransfer(USER_SEED, message(), 'devnet');
    expect(solanaTransactionId(base64Decode(signed.signedTransaction))).toBe(signed.signature);
    const two = ours([memo('two', OTHER.publicKey), transfer(5)], 0);
    const first = base64Decode(signed.signedTransaction).subarray(1, 65);
    expect(solanaTransactionId(encodeSolanaTransaction([first, new Uint8Array(64)], two))).toBe(signed.signature);
  });

  it('is null for a transaction not signed yet (a zero first signature) or bytes that don’t decode', () => {
    expect(solanaTransactionId(encodeSolanaTransaction([new Uint8Array(64)], message()))).toBeNull();
    expect(solanaTransactionId(Uint8Array.of(1, 2, 3))).toBeNull();
    expect(solanaTransactionId(new Uint8Array())).toBeNull();
  });
});
