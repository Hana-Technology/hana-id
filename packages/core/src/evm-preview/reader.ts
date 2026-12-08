// The balance reader: a few dozen bytes of EVM code the engine places, by a state override, at a fresh random address
// inside the simulation only (it is never deployed anywhere). One call to it, just before the user's call and one
// just after, in the same simulated block, returns:
//
//   word 0   CHAINID            the chain the provider simulates
//   word 1   BLOCKHASH(n - 1)   the base block's hash: the run starts from the block the engine asked for
//   word 2   NUMBER             \
//   word 3   TIMESTAMP           |
//   word 4   BASEFEE             |  the simulated block as the user's call sees it: the engine checks each against
//   word 5   COINBASE            |  the overrides it sent, so a provider that ignores one (a zero base fee, fee
//   word 6   PREVRANDAO          |  recipient or randomness a "red pill" contract could test for) is caught
//   word 7   GASLIMIT           /
//   word 8   BLOBBASEFEE        not overridden (no override for it in anvil's eth_simulateV1): the node's own value
//                               for the simulated block; the engine checks it is not zero and the same in both reads
//   word 9   BALANCE(user)      the user's coin
//   then per token: a flag (1: `balanceOf(user)` succeeded with exactly 32 bytes, else 0) and the 32 bytes
//
// Calldata: the user's address as one word, then each token's address as one word. Every `balanceOf` is a STATICCALL
// with at most READ_GAS gas: a token can't write state, log or move anything while it is read, so a token can't tell
// from its own storage that it was read before the user's call (the reads write nothing the user's call could see).
//
// Written by hand (no compiler), assembled below with labels checked; the anvil lane runs it on a real EVM.
import { toHex0x } from '../decode/hex.ts';
import { READ_GAS } from './limits.ts';

type Item = string | { readonly push: bigint; readonly bytes: number } | { readonly label: string } | { readonly to: string };

const OPCODES: Readonly<Record<string, number>> = {
  ADD: 0x01, SUB: 0x03, GT: 0x11, EQ: 0x14, ISZERO: 0x15, AND: 0x16, SHL: 0x1b,
  BALANCE: 0x31, CALLDATALOAD: 0x35, CALLDATASIZE: 0x36, RETURNDATASIZE: 0x3d,
  BLOCKHASH: 0x40, COINBASE: 0x41, TIMESTAMP: 0x42, NUMBER: 0x43, PREVRANDAO: 0x44, GASLIMIT: 0x45, CHAINID: 0x46, BASEFEE: 0x48, BLOBBASEFEE: 0x4a,
  MSTORE: 0x52, JUMP: 0x56, JUMPI: 0x57, JUMPDEST: 0x5b,
  DUP1: 0x80, DUP2: 0x81, DUP5: 0x84,
  RETURN: 0xf3, STATICCALL: 0xfa,
};

const p = (value: number | bigint, bytes = 1): Item => ({ push: BigInt(value), bytes });

/** The program (stack effects in the comments, top of stack last). */
const PROGRAM: readonly Item[] = [
  // The block as the call sees it, words 0 to 8, at memory 0x40 to 0x15f.
  'CHAINID', p(0x40), 'MSTORE',
  p(1), 'NUMBER', 'SUB', 'BLOCKHASH', p(0x60), 'MSTORE', // BLOCKHASH(NUMBER - 1)
  'NUMBER', p(0x80), 'MSTORE',
  'TIMESTAMP', p(0xa0), 'MSTORE',
  'BASEFEE', p(0xc0), 'MSTORE',
  'COINBASE', p(0xe0), 'MSTORE',
  'PREVRANDAO', p(0x100, 2), 'MSTORE',
  'GASLIMIT', p(0x120, 2), 'MSTORE',
  'BLOBBASEFEE', p(0x140, 2), 'MSTORE',
  // Word 9: the user's coin.
  p(0), 'CALLDATALOAD', 'BALANCE', p(0x160, 2), 'MSTORE',
  // balanceOf(user) as call input at memory 0x00 to 0x23: the selector, then the user's word.
  p(0x70a08231, 4), p(0xe0), 'SHL', p(0), 'MSTORE',
  p(0), 'CALLDATALOAD', p(4), 'MSTORE',
  // off = 0x20, the first token's calldata offset. Token k (off = 0x20 + 0x20k) writes its flag at 2off + 0x140 and
  // its balance at 2off + 0x160: 0x180 + 0x40k and 0x1a0 + 0x40k, right after word 9.
  p(0x20),
  { label: 'loop' },
  'JUMPDEST', //                                               [off]
  'DUP1', 'CALLDATASIZE', 'GT', 'ISZERO', { to: 'end' }, 'JUMPI', // done when !(CALLDATASIZE > off)
  p(0x20), //                                                   [off, retSize]
  'DUP2', p(1), 'SHL', p(0x160, 2), 'ADD', //                   [off, retSize, retOffset = 2off + 0x160]
  p(0x24), p(0), //                                             [.., argsSize, argsOffset]
  'DUP5', 'CALLDATALOAD', //                                    [.., token]
  p(READ_GAS, 3), //                                            [.., gas]
  'STATICCALL', //                                              [off, success]
  'RETURNDATASIZE', p(0x20), 'EQ', 'AND', //                    [off, ok = success && 32 bytes back]
  'DUP2', p(1), 'SHL', p(0x140, 2), 'ADD', 'MSTORE', //         memory[2off + 0x140] = ok; [off]
  p(0x20), 'ADD', { to: 'loop' }, 'JUMP',
  { label: 'end' },
  'JUMPDEST',
  // Return memory 0x40 .. 0x40 + 0x140 + 2(CALLDATASIZE - 0x20): size 2 CALLDATASIZE + 0x100.
  'CALLDATASIZE', p(1), 'SHL', p(0x100, 2), 'ADD', p(0x40), 'RETURN',
];

/** Assembles `items`: labels resolve to one-byte jump targets, each of which must be a JUMPDEST. Exported for tests. */
export function assemble(items: readonly Item[]): Uint8Array {
  const labels = new Map<string, number>();
  let at = 0;
  for (const it of items) {
    if (typeof it === 'string') at += 1;
    else if ('label' in it) labels.set(it.label, at);
    else if ('to' in it) at += 2;
    else at += 1 + it.bytes;
  }
  const out: number[] = [];
  for (const it of items) {
    if (typeof it === 'string') {
      const op = OPCODES[it];
      if (op === undefined) throw new Error(`unknown opcode ${it}`);
      out.push(op);
    } else if ('label' in it) {
      if (items[items.indexOf(it) + 1] !== 'JUMPDEST') throw new Error(`label ${it.label} is not at a JUMPDEST`);
    } else if ('to' in it) {
      const target = labels.get(it.to);
      if (target === undefined || target > 0xff) throw new Error(`bad label ${it.to}`);
      out.push(0x60, target);
    } else {
      if (it.bytes < 1 || it.bytes > 32 || it.push < 0n || it.push >= 1n << BigInt(8 * it.bytes)) throw new Error('bad push');
      out.push(0x5f + it.bytes);
      for (let i = it.bytes - 1; i >= 0; i--) out.push(Number((it.push >> BigInt(8 * i)) & 0xffn));
    }
  }
  return Uint8Array.from(out);
}

/** The reader's runtime code, `0x` hex. */
export const READER_CODE: string = toHex0x(assemble(PROGRAM));

/** Words before the token pairs. */
export const READER_HEADER_WORDS = 10;

/** The reader's calldata: the user, then each token. Addresses are `0x` + 40 hex. */
export function readerInput(user: string, tokens: readonly string[]): string {
  const word = (a: string) => a.slice(2).toLowerCase().padStart(64, '0');
  return `0x${[user, ...tokens].map(word).join('')}`;
}

/** What one reader call saw. */
export interface Reading {
  readonly chainId: bigint;
  readonly parentHash: string;
  readonly number: bigint;
  readonly timestamp: bigint;
  readonly baseFee: bigint;
  /** Lowercase `0x` + 40 hex. */
  readonly coinbase: string;
  /** `0x` + 64 hex. */
  readonly prevRandao: string;
  readonly gasLimit: bigint;
  /** BLOBBASEFEE inside the EVM (not overridden: checked non-zero and the same before and after). */
  readonly blobBaseFee: bigint;
  readonly native: bigint;
  /** One per token asked, in order: null when its `balanceOf` failed or didn't answer with exactly 32 bytes. */
  readonly tokens: readonly (bigint | null)[];
}

/** Reads the reader's return data for `tokens` tokens; null unless it is exactly the expected shape. */
export function parseReading(returnData: string, tokens: number): Reading | null {
  const words = READER_HEADER_WORDS + 2 * tokens;
  if (!/^0x[0-9a-fA-F]*$/u.test(returnData) || returnData.length !== 2 + 64 * words) return null;
  const hex = (i: number) => returnData.slice(2 + 64 * i, 2 + 64 * (i + 1)).toLowerCase();
  const num = (i: number) => BigInt(`0x${hex(i)}`);
  const coinbase = hex(5);
  if (!coinbase.startsWith('0'.repeat(24))) return null;
  const out: (bigint | null)[] = [];
  for (let k = 0; k < tokens; k++) {
    const flag = num(READER_HEADER_WORDS + 2 * k);
    if (flag !== 0n && flag !== 1n) return null;
    out.push(flag === 1n ? num(READER_HEADER_WORDS + 2 * k + 1) : null);
  }
  return {
    chainId: num(0),
    parentHash: `0x${hex(1)}`,
    number: num(2),
    timestamp: num(3),
    baseFee: num(4),
    coinbase: `0x${coinbase.slice(24)}`,
    prevRandao: `0x${hex(6)}`,
    gasLimit: num(7),
    blobBaseFee: num(8),
    native: num(9),
    tokens: out,
  };
}
