// Solana token sends (phase 3), built with @solana/spl-token and @solana/web3.js (dev dependencies only), so the rule
// is checked against what real apps send; and a small message encoder of our own, to write the same message with its
// keys in any order a library might choose and to write shapes no library builds.
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createAssociatedTokenAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import { PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import { base58 } from '@scure/base';
import { concatBytes } from '../src/bytes.ts';
import { decodeSolanaMessage } from '../src/solana/codec.ts';
import { BLOCKHASH, OTHER, RECIPIENT, USER, legacyWire, messageOf } from './solana-fixtures.ts';

/** Circle's devnet USDC and EURC (the list's two entries). */
export const USDC = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
export const EURC = new PublicKey('HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr');
/** A mint on no list (a fixed test key). */
export const UNLISTED = new PublicKey(new Uint8Array(32).fill(11));

export { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync };

export const ata = (mint: PublicKey, owner: PublicKey, program: PublicKey = TOKEN_PROGRAM_ID): PublicKey => getAssociatedTokenAddressSync(mint, owner, true, program);

export interface SendOptions {
  mint?: PublicKey;
  to?: PublicKey;
  amount?: bigint | number;
  decimals?: number;
  from?: PublicKey;
  /** `idempotent` (01, the default), `create` (empty data, as spl-token builds it), or `create00` (data 00). */
  open?: 'idempotent' | 'create' | 'create00';
  program?: PublicKey;
}

/** The two instructions of the one shape, as spl-token builds them: open the recipient's account, then TransferChecked. */
export function tokenSendIxs(o: SendOptions = {}): TransactionInstruction[] {
  const mint = o.mint ?? USDC;
  const to = o.to ?? RECIPIENT;
  const from = o.from ?? USER.publicKey;
  const program = o.program ?? TOKEN_PROGRAM_ID;
  const dst = ata(mint, to, program);
  const open =
    o.open === 'create' || o.open === 'create00'
      ? createAssociatedTokenAccountInstruction(from, dst, to, mint, program)
      : createAssociatedTokenAccountIdempotentInstruction(from, dst, to, mint, program);
  if (o.open === 'create00') open.data = Buffer.from([0]);
  return [open, createTransferCheckedInstruction(ata(mint, from, program), mint, dst, from, BigInt(o.amount ?? 25_000_000n), o.decimals ?? 6, [], program)];
}

/** A legacy token send: 25 USDC from the user to RECIPIENT, opening RECIPIENT's account if needed. */
export const TOKEN_SEND_LEGACY = (o: SendOptions = {}): Uint8Array => legacyWire(tokenSendIxs(o));

// ---- our own encoder ----

export interface Key {
  readonly key: Uint8Array;
  readonly signer: boolean;
  readonly writable: boolean;
}
export interface Ix {
  readonly program: Uint8Array;
  readonly accounts: readonly Uint8Array[];
  readonly data: Uint8Array;
}

const sv = (n: number): Uint8Array => {
  const out: number[] = [];
  let v = n;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    if (v === 0) {
      out.push(b);
      return Uint8Array.from(out);
    }
    out.push(b | 0x80);
  }
};
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A message with exactly these keys in exactly this order (the header computed from their flags; the caller orders
 * them signers first, writable before read-only in each part) and these instructions, legacy or v0 with no tables.
 */
export function encodeMessage(keys: readonly Key[], ixs: readonly Ix[], version: 'legacy' | 0 = 'legacy', blockhash: Uint8Array = base58.decode(BLOCKHASH)): Uint8Array {
  const numRequired = keys.filter((k) => k.signer).length;
  const numReadonlySigned = keys.filter((k) => k.signer && !k.writable).length;
  const numReadonlyUnsigned = keys.filter((k) => !k.signer && !k.writable).length;
  const indexOf = (k: Uint8Array) => {
    const i = keys.findIndex((x) => same(x.key, k));
    if (i < 0) throw new Error('A key the message doesn’t list');
    return i;
  };
  const parts: Uint8Array[] = [];
  if (version === 0) parts.push(Uint8Array.of(0x80));
  parts.push(Uint8Array.of(numRequired, numReadonlySigned, numReadonlyUnsigned), sv(keys.length), ...keys.map((k) => k.key), blockhash, sv(ixs.length));
  for (const ix of ixs) parts.push(Uint8Array.of(indexOf(ix.program)), sv(ix.accounts.length), Uint8Array.from(ix.accounts.map(indexOf)), sv(ix.data.length), ix.data);
  if (version === 0) parts.push(sv(0));
  return concatBytes(...parts);
}

/** The keys (with their flags) and instructions of a message web3.js built, to write it again our way. */
export function partsOf(wire: Uint8Array): { keys: Key[]; ixs: Ix[] } {
  const m = decodeSolanaMessage(messageOf(wire));
  const { numRequiredSignatures: s, numReadonlySigned: rs, numReadonlyUnsigned: ru } = m.header;
  const n = m.accountKeys.length;
  const keys = m.accountKeys.map((key, i) => ({ key, signer: i < s, writable: i < s ? i < s - rs : i < n - ru }));
  const ixs = m.instructions.map((ix) => ({ program: m.accountKeys[ix.programIndex] as Uint8Array, accounts: ix.accounts.map((a) => m.accountKeys[a] as Uint8Array), data: ix.data }));
  return { keys, ixs };
}

/** Every order of a list (for the 2 writable and 5 read-only keys: 240 orders in all). */
export function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [xs.slice()];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

export const pk = (p: PublicKey): Uint8Array => p.toBytes();
export { OTHER, RECIPIENT, SystemProgram, USER };
