// The Solana phase 1 codec and signer (D1095 points 1 and 12), against @solana/web3.js: every transaction here is
// built by the official library, decoded by ours, and what we sign is verified by the official library again.
import { ed25519 } from '@noble/curves/ed25519';
import { describe, expect, it } from 'vitest';
import { base64Decode, concatBytes, toHex } from '../src/bytes.ts';
import {
  SOLANA_LAMPORTS_PER_SIGNATURE,
  SOLANA_MAX_TRANSACTION_BYTES,
  SOLANA_REFUSALS,
  SOLANA_SYSTEM_PROGRAM,
  decodeSolanaMessage,
  decodeSolanaTransaction,
  encodeSolanaTransaction,
  signSolanaTransfer,
  solanaPlainTransfer,
} from '../src/solana/index.ts';
import { DecodeError } from '../src/decode/errors.ts';
import {
  BLOCKHASH,
  Keypair,
  OTHER,
  PLAIN_LEGACY,
  PLAIN_V0,
  PublicKey,
  RECIPIENT,
  SystemProgram,
  Transaction,
  USER,
  USER_ADDRESS,
  USER_SEED,
  VersionedTransaction,
  advanceNonce,
  legacyWire,
  lookupTable,
  memo,
  messageOf,
  transfer,
  v0Wire,
} from './solana-fixtures.ts';

const plainOf = (wire: Uint8Array, me = USER_ADDRESS) => solanaPlainTransfer(decodeSolanaTransaction(wire).message, me);
const reasonOf = (wire: Uint8Array, me = USER_ADDRESS) => {
  const r = plainOf(wire, me);
  return r.ok ? 'ok' : r.reason;
};
const codeOf = (f: () => unknown): string => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return e instanceof DecodeError ? e.code : `other: ${(e as Error).message}`;
  }
};

describe('decodeSolanaTransaction: what @solana/web3.js builds', () => {
  it('a legacy plain send', () => {
    const wire = PLAIN_LEGACY();
    const tx = decodeSolanaTransaction(wire);
    expect(tx.signatures).toHaveLength(1);
    expect(tx.message.version).toBe('legacy');
    expect(tx.message.header).toEqual({ numRequiredSignatures: 1, numReadonlySigned: 0, numReadonlyUnsigned: 1 });
    expect(tx.message.accountKeys.map((k) => new PublicKey(k).toBase58())).toEqual([USER_ADDRESS, RECIPIENT.toBase58(), SOLANA_SYSTEM_PROGRAM]);
    expect(new PublicKey(tx.message.recentBlockhash).toBase58()).toBe(BLOCKHASH);
    expect(toHex(tx.messageBytes)).toBe(Buffer.from(Transaction.from(Buffer.from(wire)).serializeMessage()).toString('hex'));
  });

  it('a v0 plain send with no lookup table', () => {
    const wire = PLAIN_V0();
    const tx = decodeSolanaTransaction(wire);
    expect(tx.message.version).toBe(0);
    expect(tx.message.lookupTables).toBe(0);
    expect(toHex(tx.messageBytes)).toBe(Buffer.from(VersionedTransaction.deserialize(wire).message.serialize()).toString('hex'));
  });

  it('a v0 message with a lookup table decodes (and the rule refuses it)', () => {
    const wire = v0Wire([transfer(1, RECIPIENT)], [lookupTable([RECIPIENT])]);
    expect(decodeSolanaTransaction(wire).message.lookupTables).toBe(1);
    expect(reasonOf(wire)).toBe('solana_lookup_tables');
  });
});

describe('solanaPlainTransfer: the one thing phase 1 signs', () => {
  it.each([
    ['legacy', PLAIN_LEGACY],
    ['v0', PLAIN_V0],
  ])('%s: from the user, to the recipient, the amount, the fee and the blockhash', (_, build) => {
    const r = plainOf(build());
    expect(r).toEqual({
      ok: true,
      transfer: { from: USER_ADDRESS, to: RECIPIENT.toBase58(), lamports: 500_000_000n, feeLamports: SOLANA_LAMPORTS_PER_SIGNATURE, recentBlockhash: BLOCKHASH, version: _ === 'v0' ? 0 : 'legacy' },
    });
  });

  it('the largest amount (u64 max) reads exactly', () => {
    const r = plainOf(legacyWire([transfer(18446744073709551615n)]));
    expect(r.ok && r.transfer.lamports).toBe(18446744073709551615n);
  });

  it('to an off-curve address (a program-derived one) is a plain send', () => {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from('hana')], SystemProgram.programId);
    expect(PublicKey.isOnCurve(pda.toBytes())).toBe(false);
    expect(reasonOf(legacyWire([transfer(1, pda)]))).toBe('ok');
  });

  it.each([
    ['another program (a memo)', () => legacyWire([memo('hi')]), 'solana_other_program'],
    ['a memo beside the transfer', () => legacyWire([transfer(1), memo('hi')]), 'solana_not_one_instruction'],
    ['two transfers', () => legacyWire([transfer(1), transfer(2, OTHER.publicKey)]), 'solana_not_one_instruction'],
    ['a durable nonce (AdvanceNonceAccount first)', () => legacyWire([advanceNonce(OTHER.publicKey), transfer(1)]), 'solana_not_one_instruction'],
    ['no instruction at all', () => v0Wire([]), 'solana_not_one_instruction'],
    ['another fee payer', () => legacyWire([transfer(1)], OTHER.publicKey), 'solana_other_fee_payer'],
    ['a transfer from someone else, the user paying the fee', () => legacyWire([transfer(1, RECIPIENT, OTHER.publicKey)]), 'solana_other_signers'],
    ['a memo another key signs', () => legacyWire([memo('x', OTHER.publicKey)]), 'solana_other_signers'],
    ['a System Program instruction other than Transfer (CreateAccount)', () => legacyWire([SystemProgram.createAccount({ fromPubkey: USER.publicKey, newAccountPubkey: USER.publicKey, lamports: 1, space: 0, programId: SystemProgram.programId })]), 'solana_not_a_transfer'],
    ['Assign (hands the account to a program)', () => legacyWire([SystemProgram.assign({ accountPubkey: USER.publicKey, programId: OTHER.publicKey })]), 'solana_not_a_transfer'],
    ['a transfer to the user’s own address', () => legacyWire([transfer(1, USER.publicKey)]), 'solana_send_to_self'],
    ['0 lamports', () => legacyWire([transfer(0)]), 'solana_zero_amount'],
    ['v0 with a lookup table', () => v0Wire([transfer(1, RECIPIENT)], [lookupTable([RECIPIENT])]), 'solana_lookup_tables'],
    ['v0 from another fee payer', () => v0Wire([transfer(1)], [], OTHER.publicKey), 'solana_other_fee_payer'],
  ])('refuses %s', (_, build, reason) => {
    const r = plainOf(build());
    expect(r.ok ? 'ok' : r.reason).toBe(reason);
    if (!r.ok) expect(r.message).toBe(SOLANA_REFUSALS[r.reason]);
  });

  it('refuses a transfer whose data is longer, or names another discriminant', () => {
    const wire = PLAIN_LEGACY();
    const msg = messageOf(wire);
    // The data is the message's last 12 bytes (shortvec 12 before them): u32 2 ‖ u64.
    const other = Uint8Array.from(msg);
    other[other.length - 12] = 3; // discriminant 3 (CreateAccountWithSeed)
    expect(solanaPlainTransfer(decodeSolanaMessage(other), USER_ADDRESS)).toMatchObject({ ok: false, reason: 'solana_not_a_transfer' });
    const high = Uint8Array.from(msg);
    high[high.length - 11] = 1; // discriminant 2 + 256
    expect(solanaPlainTransfer(decodeSolanaMessage(high), USER_ADDRESS)).toMatchObject({ ok: false, reason: 'solana_not_a_transfer' });
    const longer = concatBytes(msg.subarray(0, msg.length - 13), Uint8Array.of(13), msg.subarray(msg.length - 12), Uint8Array.of(0));
    expect(solanaPlainTransfer(decodeSolanaMessage(longer), USER_ADDRESS)).toMatchObject({ ok: false, reason: 'solana_not_a_transfer' });
  });

  it('refuses the plain send’s accounts in another order (the recipient as the source)', () => {
    const msg = Uint8Array.from(messageOf(PLAIN_LEGACY()));
    // The instruction's account indexes [0, 1] are just before its data's shortvec: swap them.
    const at = msg.length - 12 - 1 - 2;
    expect([msg[at], msg[at + 1]]).toEqual([0, 1]);
    msg[at] = 1;
    msg[at + 1] = 0;
    expect(solanaPlainTransfer(decodeSolanaMessage(msg), USER_ADDRESS)).toMatchObject({ ok: false, reason: 'solana_not_a_transfer' });
  });

  it('a plain send from the user is refused for anyone else', () => {
    expect(reasonOf(PLAIN_LEGACY(), OTHER.publicKey.toBase58())).toBe('solana_other_fee_payer');
  });
});

describe('the decoder is strict', () => {
  const msg = () => Uint8Array.from(messageOf(PLAIN_LEGACY()));

  it('trailing bytes', () => {
    expect(codeOf(() => decodeSolanaMessage(concatBytes(msg(), Uint8Array.of(0))))).toBe('malformed');
    expect(codeOf(() => decodeSolanaTransaction(concatBytes(PLAIN_LEGACY(), Uint8Array.of(0))))).toBe('malformed');
  });

  it('bytes that end early', () => {
    const m = msg();
    for (const n of [0, 1, 3, 4, 40, m.length - 1]) expect(codeOf(() => decodeSolanaMessage(m.subarray(0, n)))).toBe('malformed');
  });

  it('a non-minimal shortvec (3 keys written as 0x83 0x00)', () => {
    const m = msg();
    expect(m[3]).toBe(3);
    const aliased = concatBytes(m.subarray(0, 3), Uint8Array.of(0x83, 0x00), m.subarray(4));
    expect(codeOf(() => decodeSolanaMessage(aliased))).toBe('malformed');
  });

  it('a shortvec over three bytes or over 65535', () => {
    const m = msg();
    expect(codeOf(() => decodeSolanaMessage(concatBytes(m.subarray(0, 3), Uint8Array.of(0x80, 0x80, 0x80, 0x01), m.subarray(4))))).toBe('malformed');
    expect(codeOf(() => decodeSolanaMessage(concatBytes(m.subarray(0, 3), Uint8Array.of(0xff, 0xff, 0x04), m.subarray(4))))).toBe('malformed');
  });

  it('a duplicate account key', () => {
    const m = msg();
    const dup = Uint8Array.from(m);
    dup.set(m.subarray(4, 36), 36); // the recipient's key replaced by the user's
    expect(codeOf(() => decodeSolanaMessage(dup))).toBe('malformed');
  });

  it('an instruction index past the keys', () => {
    const m = msg();
    m[m.length - 12 - 1 - 2 - 1 - 1] = 7; // the program index
    expect(codeOf(() => decodeSolanaMessage(m))).toBe('malformed');
  });

  it('a header the network refuses', () => {
    const noPayer = msg();
    noPayer[0] = 0;
    expect(codeOf(() => decodeSolanaMessage(noPayer))).toBe('malformed');
    const readonlyPayer = msg();
    readonlyPayer[1] = 1;
    expect(codeOf(() => decodeSolanaMessage(readonlyPayer))).toBe('malformed');
    const tooMany = msg();
    tooMany[2] = 3;
    expect(codeOf(() => decodeSolanaMessage(tooMany))).toBe('malformed');
  });

  it('a message version other than legacy and 0', () => {
    const v0 = messageOf(PLAIN_V0());
    expect(v0[0]).toBe(0x80);
    expect(codeOf(() => decodeSolanaMessage(concatBytes(Uint8Array.of(0x81), v0.subarray(1))))).toBe('unsupported');
  });

  it('a signature count that isn’t the header’s', () => {
    const wire = PLAIN_LEGACY();
    expect(codeOf(() => decodeSolanaTransaction(concatBytes(Uint8Array.of(2), wire.subarray(1, 65), new Uint8Array(64), wire.subarray(65))))).toBe('malformed');
    expect(codeOf(() => decodeSolanaTransaction(concatBytes(Uint8Array.of(0), wire.subarray(65))))).toBe('malformed');
  });

  it('over the network’s size limit', () => {
    const big = legacyWire([transfer(1), memo('x'.repeat(900))]);
    expect(big.length).toBeLessThanOrEqual(SOLANA_MAX_TRANSACTION_BYTES);
    expect(codeOf(() => decodeSolanaTransaction(concatBytes(big, new Uint8Array(SOLANA_MAX_TRANSACTION_BYTES))))).toBe('too_large');
    expect(codeOf(() => decodeSolanaMessage(new Uint8Array(SOLANA_MAX_TRANSACTION_BYTES + 1)))).toBe('too_large');
  });

  it('the fee payer as a program', () => {
    const m = msg();
    m[m.length - 12 - 1 - 2 - 1 - 1] = 0;
    expect(codeOf(() => decodeSolanaMessage(m))).toBe('malformed');
  });
});

describe('signSolanaTransfer', () => {
  it.each([
    ['legacy', PLAIN_LEGACY],
    ['v0', PLAIN_V0],
  ])('%s: @solana/web3.js verifies the signed transaction', (kind, build) => {
    const wire = build();
    const message = decodeSolanaTransaction(wire).messageBytes;
    const signed = signSolanaTransfer(USER_SEED, message, 'devnet');
    const bytes = base64Decode(signed.signedTransaction);
    if (kind === 'legacy') {
      const tx = Transaction.from(Buffer.from(bytes));
      expect(tx.verifySignatures()).toBe(true);
      expect(bs58(tx.signature!)).toBe(signed.signature);
    } else {
      const tx = VersionedTransaction.deserialize(bytes);
      expect(ed25519.verify(tx.signatures[0]!, tx.message.serialize(), USER.publicKey.toBytes())).toBe(true);
    }
    // web3.js signing the same message gives the same signature (Ed25519 is deterministic).
    const theirs = kind === 'legacy' ? (() => {
      const t = Transaction.from(Buffer.from(wire));
      t.sign(USER);
      return Uint8Array.from(t.serialize());
    })() : (() => {
      const t = VersionedTransaction.deserialize(wire);
      t.sign([USER]);
      return t.serialize();
    })();
    expect(toHex(bytes)).toBe(toHex(theirs));
    expect(signed.signature).toBe(bs58(bytes.subarray(1, 65)));
  });

  it('refuses anything the rule refuses, and another key', () => {
    expect(() => signSolanaTransfer(USER_SEED, messageOf(legacyWire([memo('hi')])), 'devnet')).toThrow(SOLANA_REFUSALS.solana_other_program);
    expect(() => signSolanaTransfer(OTHER.secretKey.slice(0, 32), messageOf(PLAIN_LEGACY()), 'devnet')).toThrow(SOLANA_REFUSALS.solana_other_fee_payer);
    expect(() => signSolanaTransfer(USER_SEED, concatBytes(messageOf(PLAIN_LEGACY()), Uint8Array.of(0)), 'devnet')).toThrow(DecodeError);
    expect(() => signSolanaTransfer(new Uint8Array(31), messageOf(PLAIN_LEGACY()), 'devnet')).toThrow(/32 bytes/u);
  });

  it('encodeSolanaTransaction refuses bad signatures', () => {
    expect(() => encodeSolanaTransaction([new Uint8Array(63)], new Uint8Array(10))).toThrow();
    expect(() => encodeSolanaTransaction([new Uint8Array(64)], new Uint8Array(SOLANA_MAX_TRANSACTION_BYTES))).toThrow();
  });

  it('a fresh random key signs only its own sends', () => {
    const k = Keypair.generate();
    const wire = legacyWire([transfer(5, RECIPIENT, k.publicKey)], k.publicKey);
    const signed = signSolanaTransfer(k.secretKey.slice(0, 32), messageOf(wire), 'devnet');
    expect(Transaction.from(Buffer.from(base64Decode(signed.signedTransaction))).verifySignatures()).toBe(true);
  });
});

/** base58 with the reference alphabet, written here (independent of @scure/base, which the code under test uses). */
function bs58(bytes: Uint8Array): string {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}
