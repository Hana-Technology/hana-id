// The reader: a few dozen bytes of EVM code the engine places, by a state override, at a fresh random address inside
// the simulation only (it is never deployed anywhere). One call to it, just before the user's call and one just after,
// in the same simulated block, returns:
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
//   then per query, 4 words: a flag (1: the call succeeded and answered exactly the expected number of bytes, else 0)
//   and the first 3 words it answered (those it didn't answer stay zero)
//
// A query (D976 phase 3; phase 1 read balances only; phase 4 items) is one read-only call: a token's
// `balanceOf(user)`, a token's `allowance(user, spender)`, a collection's `isApprovedForAll(user, operator)`, Permit2's
// `allowance(user, token, spender)`, and since phase 4 an ERC-721 collection's `ownerOf(id)` and `getApproved(id)` and an
// ERC-1155 collection's `balanceOf(user, id)`. Calldata: the user's address as one word, then 7 words per query: the
// contract, the selector (in the word's first 4 bytes), the arguments' length in bytes, the answer's expected length in
// bytes, then up to 3 argument words (the code copies all 3; the call sends only the length given). The code is the same
// since phase 3: only the calldata TypeScript builds for it changed. Every query is a STATICCALL with at most READ_GAS gas: a contract can't write state, log or move anything
// while it is read, so it can't tell from its own storage that it was read before the user's call (the reads write
// nothing the user's call could see). The call's input is built at memory 0x00 to 0x63; the output starts at 0x80.
//
// Written by hand (no compiler), assembled below with labels checked; the anvil lane runs it on a real EVM.
import { toHex0x } from '../decode/hex.ts';
import { PERMIT2_ADDRESS, READ_GAS } from './limits.ts';

type Item = string | { readonly push: bigint; readonly bytes: number } | { readonly label: string } | { readonly to: string };

const OPCODES: Readonly<Record<string, number>> = {
  ADD: 0x01, SUB: 0x03, GT: 0x11, EQ: 0x14, ISZERO: 0x15, AND: 0x16,
  BALANCE: 0x31, CALLDATALOAD: 0x35, CALLDATASIZE: 0x36, RETURNDATASIZE: 0x3d,
  BLOCKHASH: 0x40, COINBASE: 0x41, TIMESTAMP: 0x42, NUMBER: 0x43, PREVRANDAO: 0x44, GASLIMIT: 0x45, CHAINID: 0x46, BASEFEE: 0x48, BLOBBASEFEE: 0x4a,
  POP: 0x50, MSTORE: 0x52, JUMP: 0x56, JUMPI: 0x57, JUMPDEST: 0x5b,
  DUP1: 0x80, DUP2: 0x81, DUP3: 0x82, DUP5: 0x84, SWAP1: 0x90,
  RETURN: 0xf3, STATICCALL: 0xfa,
};

const p = (value: number | bigint, bytes = 1): Item => ({ push: BigInt(value), bytes });

/** The program (stack effects in the comments, top of stack last). */
const PROGRAM: readonly Item[] = [
  // The block as the call sees it, words 0 to 8, at memory 0x80 to 0x19f.
  'CHAINID', p(0x80), 'MSTORE',
  p(1), 'NUMBER', 'SUB', 'BLOCKHASH', p(0xa0), 'MSTORE', // BLOCKHASH(NUMBER - 1)
  'NUMBER', p(0xc0), 'MSTORE',
  'TIMESTAMP', p(0xe0), 'MSTORE',
  'BASEFEE', p(0x100, 2), 'MSTORE',
  'COINBASE', p(0x120, 2), 'MSTORE',
  'PREVRANDAO', p(0x140, 2), 'MSTORE',
  'GASLIMIT', p(0x160, 2), 'MSTORE',
  'BLOBBASEFEE', p(0x180, 2), 'MSTORE',
  // Word 9: the user's coin.
  p(0), 'CALLDATALOAD', 'BALANCE', p(0x1a0, 2), 'MSTORE',
  // out = 0x1c0, where query k's 4 words go (0x1c0 + 0x80k); off = 0x20, query k's 7 calldata words (0x20 + 0xe0k).
  p(0x1c0, 2), p(0x20),
  { label: 'loop' },
  'JUMPDEST', //                                               [out, off]
  'DUP1', 'CALLDATASIZE', 'GT', 'ISZERO', { to: 'end' }, 'JUMPI', // done when !(CALLDATASIZE > off)
  // The call's input at memory 0x00: the selector word, then up to 3 argument words (4, 0x24, 0x44).
  'DUP1', p(0x20), 'ADD', 'CALLDATALOAD', p(0), 'MSTORE',
  'DUP1', p(0x80), 'ADD', 'CALLDATALOAD', p(0x04), 'MSTORE',
  'DUP1', p(0xa0), 'ADD', 'CALLDATALOAD', p(0x24), 'MSTORE',
  'DUP1', p(0xc0), 'ADD', 'CALLDATALOAD', p(0x44), 'MSTORE',
  p(0x60), //                                                   [out, off, retSize]
  'DUP3', p(0x20), 'ADD', //                                    [.., retOffset = out + 0x20]
  'DUP3', p(0x40), 'ADD', 'CALLDATALOAD', //                    [.., argsSize]
  p(0), //                                                      [.., argsOffset]
  'DUP5', 'CALLDATALOAD', //                                    [.., contract]
  p(READ_GAS, 3), //                                            [.., gas]
  'STATICCALL', //                                              [out, off, success]
  'DUP2', p(0x60), 'ADD', 'CALLDATALOAD', 'RETURNDATASIZE', 'EQ', 'AND', // [out, off, ok = success && expected size]
  'DUP3', 'MSTORE', //                                          memory[out] = ok; [out, off]
  'SWAP1', p(0x80), 'ADD', 'SWAP1', p(0xe0), 'ADD', { to: 'loop' }, 'JUMP', // [out + 0x80, off + 0xe0]
  { label: 'end' },
  'JUMPDEST', //                                               [out, off]
  // Return memory 0x80 .. out.
  'POP', p(0x80), 'SWAP1', 'SUB', p(0x80), 'RETURN',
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

/** Words before the queries' answers. */
export const READER_HEADER_WORDS = 10;
/** Calldata words per query, and output words per query. */
export const QUERY_WORDS = 7;
export const ANSWER_WORDS = 4;

/**
 * One read-only call the reader makes, about the user (lowercase addresses):
 *   - `balance`: `token.balanceOf(user)`;
 *   - `allowance`: `token.allowance(user, spender)`;
 *   - `operator`: `collection.isApprovedForAll(user, operator)`;
 *   - `permit2`: Permit2's `allowance(user, token, spender)` (amount, expiration, nonce);
 *   - `owner` (D976 phase 4): an ERC-721 collection's `ownerOf(id)` (no user argument);
 *   - `held` (phase 4): an ERC-1155 collection's `balanceOf(user, id)`;
 *   - `item_approval` (phase 4): an ERC-721 collection's `getApproved(id)` (no user argument).
 * An item id is a whole 256-bit word, chosen by a log (it only says WHICH item to read).
 */
export type ReadQuery =
  | { readonly kind: 'balance'; readonly token: string }
  | { readonly kind: 'allowance'; readonly token: string; readonly spender: string }
  | { readonly kind: 'operator'; readonly collection: string; readonly operator: string }
  | { readonly kind: 'permit2'; readonly token: string; readonly spender: string }
  | { readonly kind: 'owner'; readonly collection: string; readonly id: bigint }
  | { readonly kind: 'held'; readonly collection: string; readonly id: bigint }
  | { readonly kind: 'item_approval'; readonly collection: string; readonly id: bigint };

const UINT256 = 1n << 256n;
const word = (a: string) => a.slice(2).toLowerCase().padStart(64, '0');
const num = (n: number) => n.toString(16).padStart(64, '0');
/** An item id as one argument word; anything outside 0 to 2^256 - 1 is refused (it could not be one word). */
const idWord = (id: bigint): string => {
  if (typeof id !== 'bigint' || id < 0n || id >= UINT256) throw new RangeError('evm-preview: an item id is one 256-bit word');
  return id.toString(16).padStart(64, '0');
};

/**
 * Each query's call: the contract, its selector, its argument words (64 hex each, in order: the user's address first
 * where the function takes it), its answer's size.
 */
function callOf(q: ReadQuery, user: string): { contract: string; selector: string; args: readonly string[]; answerBytes: number } {
  switch (q.kind) {
    case 'balance':
      return { contract: q.token, selector: '70a08231', args: [word(user)], answerBytes: 32 }; // balanceOf(address)
    case 'allowance':
      return { contract: q.token, selector: 'dd62ed3e', args: [word(user), word(q.spender)], answerBytes: 32 }; // allowance(address,address)
    case 'operator':
      return { contract: q.collection, selector: 'e985e9c5', args: [word(user), word(q.operator)], answerBytes: 32 }; // isApprovedForAll(address,address)
    case 'permit2':
      return { contract: PERMIT2_ADDRESS, selector: '927da105', args: [word(user), word(q.token), word(q.spender)], answerBytes: 32 * answerWords(q) }; // allowance(address,address,address)
    case 'owner':
      return { contract: q.collection, selector: '6352211e', args: [idWord(q.id)], answerBytes: 32 }; // ownerOf(uint256)
    case 'held':
      return { contract: q.collection, selector: '00fdd58e', args: [word(user), idWord(q.id)], answerBytes: 32 }; // balanceOf(address,uint256)
    case 'item_approval':
      return { contract: q.collection, selector: '081812fc', args: [idWord(q.id)], answerBytes: 32 }; // getApproved(uint256)
  }
}

/** How many words a query's answer is: Permit2's allowance 3, every other 1. */
const answerWords = (q: ReadQuery): number => (q.kind === 'permit2' ? 3 : 1);

/** The selectors the reader calls, by query kind (tests check each against keccak256 of its signature). */
export const READ_SELECTORS = Object.freeze({
  balance: '0x70a08231',
  allowance: '0xdd62ed3e',
  operator: '0xe985e9c5',
  permit2: '0x927da105',
  owner: '0x6352211e',
  held: '0x00fdd58e',
  item_approval: '0x081812fc',
});

/**
 * The reader's calldata: the user, then each query's 7 words (the contract, the selector, the arguments' length in
 * bytes, the answer's, then 3 argument words, unused ones zero). Addresses are `0x` + 40 hex.
 */
export function readerInput(user: string, queries: readonly ReadQuery[]): string {
  const parts = [word(user)];
  for (const q of queries) {
    const c = callOf(q, user);
    parts.push(word(c.contract), c.selector.padEnd(64, '0'), num(4 + 32 * c.args.length), num(c.answerBytes), ...[0, 1, 2].map((i) => c.args[i] ?? num(0)));
  }
  return `0x${parts.join('')}`;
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
  /**
   * One per query, in order: its answer's words (1 for a 32-byte answer, 3 for Permit2's), or null when the call failed
   * or didn't answer with exactly the expected number of bytes.
   */
  readonly answers: readonly (readonly bigint[] | null)[];
}

/** Reads the reader's return data for `queries`; null unless it is exactly the expected shape. */
export function parseReading(returnData: string, queries: readonly ReadQuery[]): Reading | null {
  const words = READER_HEADER_WORDS + ANSWER_WORDS * queries.length;
  if (!/^0x[0-9a-fA-F]*$/u.test(returnData) || returnData.length !== 2 + 64 * words) return null;
  const hex = (i: number) => returnData.slice(2 + 64 * i, 2 + 64 * (i + 1)).toLowerCase();
  const at = (i: number) => BigInt(`0x${hex(i)}`);
  const coinbase = hex(5);
  if (!coinbase.startsWith('0'.repeat(24))) return null;
  const answers: (bigint[] | null)[] = [];
  for (let k = 0; k < queries.length; k++) {
    const first = READER_HEADER_WORDS + ANSWER_WORDS * k;
    const flag = at(first);
    const got = [at(first + 1), at(first + 2), at(first + 3)];
    const n = answerWords(queries[k] as ReadQuery);
    if (flag !== 0n && flag !== 1n) return null;
    // A read that answered exactly its size wrote nothing past it: anything there is not the reader's output. (A read
    // that failed or answered another size may have left its bytes there: they are ignored.)
    if (flag === 1n && got.slice(n).some((x) => x !== 0n)) return null;
    answers.push(flag === 1n ? got.slice(0, n) : null);
  }
  return {
    chainId: at(0),
    parentHash: `0x${hex(1)}`,
    number: at(2),
    timestamp: at(3),
    baseFee: at(4),
    coinbase: `0x${coinbase.slice(24)}`,
    prevRandao: `0x${hex(6)}`,
    gasLimit: at(7),
    blobBaseFee: at(8),
    native: at(9),
    answers,
  };
}
