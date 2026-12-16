// Solana message compiler: instructions to the message bytes a wallet signs, legacy or version 0, with no address
// lookup table. Keys are ordered as @solana/web3.js's TransactionMessage compiles them (compileToLegacyMessage and
// compileToV0Message alike): the fee payer, then every key in order of first use (a program before its accounts), a
// key used twice keeping the widest flags; then grouped as signers (writable first), writable non-signers, read-only
// non-signers. So the bytes equal that library's for the same instructions (test/solana-compile.test.ts checks it).
//
// Pure: it reads no network, signs nothing and checks no rule. It is what token-build.ts writes a token send with and
// what the Sodax add-on's Solana provider turns Sodax's instructions into; what is signed is still decided by the
// rule (token.ts solanaTransaction) on the compiled bytes.
import { type Bytes, bytesEqual, concatBytes } from '../bytes.ts';

/** One account of an instruction: its 32-byte key and what the instruction needs of it. */
export interface SolanaCompileAccount {
  readonly key: Uint8Array;
  readonly signer: boolean;
  readonly writable: boolean;
}

/** One instruction to compile: its program's 32-byte key, its accounts in order, its data. */
export interface SolanaCompileInstruction {
  readonly program: Uint8Array;
  readonly accounts: readonly SolanaCompileAccount[];
  readonly data: Uint8Array;
}

/** The most account keys a message can name: every index in it is one byte. */
export const SOLANA_MAX_MESSAGE_KEYS = 256;

interface Meta {
  readonly key: Bytes;
  signer: boolean;
  writable: boolean;
}

/** Solana's compact-u16 (shortvec), the minimal form. */
export function solanaShortvec(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError('A Solana length is 0 to 65535');
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v === 0) return Uint8Array.from([...out, b]);
    out.push(b | 0x80);
  }
}

const key32 = (k: Uint8Array): Bytes => {
  if (!(k instanceof Uint8Array) || k.length !== 32) throw new RangeError('A Solana key is 32 bytes');
  return Uint8Array.from(k) as Bytes;
};

/**
 * The message bytes for `instructions`, paid by `payer`, under `recentBlockhash` (all keys 32 bytes): a legacy message
 * or, for `version` 0, a version 0 message with no lookup table. Throws a RangeError for a key that isn't 32 bytes or
 * more than SOLANA_MAX_MESSAGE_KEYS keys. The size limit is the wire encoder's (codec.ts encodeSolanaTransaction).
 */
export function compileSolanaMessage(payer: Uint8Array, instructions: readonly SolanaCompileInstruction[], recentBlockhash: Uint8Array, version: 'legacy' | 0 = 'legacy'): Bytes {
  const metas: Meta[] = [];
  const meta = (key: Uint8Array): Meta => {
    const k = key32(key);
    let m = metas.find((x) => bytesEqual(x.key, k));
    if (m === undefined) {
      m = { key: k, signer: false, writable: false };
      metas.push(m);
    }
    return m;
  };
  Object.assign(meta(payer), { signer: true, writable: true });
  for (const ix of instructions) {
    meta(ix.program);
    for (const a of ix.accounts) {
      const m = meta(a.key);
      m.signer ||= a.signer;
      m.writable ||= a.writable;
    }
  }
  if (metas.length > SOLANA_MAX_MESSAGE_KEYS) throw new RangeError('A Solana message names at most 256 accounts');
  const ordered = [
    ...metas.filter((m) => m.signer && m.writable),
    ...metas.filter((m) => m.signer && !m.writable),
    ...metas.filter((m) => !m.signer && m.writable),
    ...metas.filter((m) => !m.signer && !m.writable),
  ];
  const indexOf = (key: Uint8Array) => ordered.findIndex((m) => bytesEqual(m.key, key));
  const signers = ordered.filter((m) => m.signer).length;
  const header = Uint8Array.of(signers, ordered.filter((m) => m.signer && !m.writable).length, ordered.filter((m) => !m.signer && !m.writable).length);
  const body = instructions.flatMap((ix) => [
    Uint8Array.of(indexOf(ix.program)),
    solanaShortvec(ix.accounts.length),
    Uint8Array.from(ix.accounts.map((a) => indexOf(a.key))),
    solanaShortvec(ix.data.length),
    ix.data,
  ]);
  const message = concatBytes(header, solanaShortvec(ordered.length), ...ordered.map((m) => m.key), key32(recentBlockhash), solanaShortvec(instructions.length), ...body);
  // Version 0: the version byte first, then no address lookup table.
  return version === 0 ? concatBytes(Uint8Array.of(0x80), message, solanaShortvec(0)) : message;
}
