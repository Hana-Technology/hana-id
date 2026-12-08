// Discovery: which tokens the user's call may have moved, from the logs of the simulated call. Logs only NOMINATE a
// token to read; an amount is never taken from a log (a token can log anything: a fee-on-transfer token logs less than
// it takes, a hostile one logs transfers that never happened). The amounts come from reading balances before and after
// the call (reader.ts).
import { isDisplaySafeLine } from '../display-safe.ts';
import { MAX_REASON_CHARS } from './limits.ts';
import type { SimLog } from './parse.ts';

/** keccak256("Transfer(address,address,uint256)"): ERC-20's (3 topics) and ERC-721's (4 topics) Transfer event. */
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/**
 * The address `eth_simulateV1` gives the synthetic Transfer logs it adds for coin moves when asked to
 * (`traceTransfers`; ERC-7528's address for the native coin). Not a token: the coin is always read anyway.
 */
export const NATIVE_LOG_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

const word = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

/**
 * The tokens (lowercase addresses, first-seen order, no repeats) whose ERC-20 Transfer logs name `user` as sender or
 * receiver. ERC-721 Transfers (4 topics) are not tokens here, and the coin's synthetic logs are left out.
 */
export function nominateTokens(logs: readonly SimLog[], user: string): string[] {
  const me = word(user);
  const out: string[] = [];
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS) continue;
    if (!isErc20Transfer(log)) continue;
    if (log.topics[1] !== me && log.topics[2] !== me) continue;
    if (!out.includes(log.address)) out.push(log.address);
  }
  return out;
}

/**
 * Standard events with the topic counts of their standard shapes: a log of one of these with another count can't be
 * attributed (it may be the user's), so it makes the run partial whoever it names. The topics are keccak256 of the
 * signatures (test/evm-preview/review-230.test.ts checks them).
 */
const STANDARD_SHAPES: readonly { readonly topic: string; readonly topics: readonly number[] }[] = [
  // ERC-20 Approval(owner, spender, value) has 3 topics, ERC-721 Approval(owner, approved, tokenId) 4.
  { topic: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', topics: [3, 4] },
  // ApprovalForAll(owner, operator, approved) (ERC-721, ERC-1155).
  { topic: '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31', topics: [3] },
  // Transfer(from, to, …): ERC-20's (3 topics, measured) and ERC-721's (4).
  { topic: TRANSFER_TOPIC, topics: [3, 4] },
  // ERC-1155 TransferSingle(operator, from, to, id, value) and TransferBatch(operator, from, to, ids, values).
  { topic: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', topics: [4] },
  { topic: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb', topics: [4] },
  // Permit2's Approval(owner, token, spender, amount, expiration) and Permit(owner, token, spender, amount,
  // expiration, nonce).
  { topic: '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b', topics: [4] },
  { topic: '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec', topics: [4] },
];

/** A log the measured balances fully account for: an ERC-20 Transfer (3 topics; nominateTokens reads its token). */
const isErc20Transfer = (log: SimLog): boolean => log.topics.length === 3 && log.topics[0] === TRANSFER_TOPIC;

/** Whether the log names the user's address in any topic (the event's own topic 0 included: anonymous events). */
const namesUser = (log: SimLog, me: string): boolean => log.topics.some((t) => t === me);

/**
 * Whether the user's call logged a change the engine may not have measured: any log that names the user's address in
 * any topic, other than an ERC-20 Transfer (its token is read) and the coin's synthetic logs (the coin is always read).
 * That covers allowances, operators (ERC-721, ERC-1155, ERC-777, ERC-6909), Permit2, collectibles, ERC-6909 transfers,
 * ownership and roles, and a wrapped coin's Deposit and Withdrawal, without a list of events to keep current. Also a
 * log of a standard event (STANDARD_SHAPES) with another number of topics, whoever it names: it can't be attributed.
 * A change made with no log at all can't be seen here (D976: the known gaps).
 */
export function unmeasuredChange(logs: readonly SimLog[], user: string): boolean {
  const me = word(user);
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS) continue;
    const shape = STANDARD_SHAPES.find((e) => e.topic === log.topics[0]);
    if (shape && !shape.topics.includes(log.topics.length)) return true;
    if (!isErc20Transfer(log) && namesUser(log, me)) return true;
  }
  return false;
}

/**
 * The contracts (lowercase, first-seen order, no repeats) that emitted a log naming the user's address in any topic,
 * other than an ERC-20 Transfer (nominateTokens has those) and the coin's synthetic logs. Their balances are read too,
 * where they can be: a wrapped coin's Withdrawal(user) has no Transfer log, and its balance is the token that left.
 * A contract that isn't a token (no readable balanceOf) is dropped from the reading, never fails the run; the log
 * itself already made the run partial (unmeasuredChange).
 */
export function nominateEmitters(logs: readonly SimLog[], user: string): string[] {
  const me = word(user);
  const out: string[] = [];
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS || isErc20Transfer(log) || !namesUser(log, me)) continue;
    if (!out.includes(log.address)) out.push(log.address);
  }
  return out;
}

/** Error(string)'s selector. */
const ERROR_SELECTOR = '08c379a0';

/**
 * A revert's reason when the return data is exactly a Solidity `Error(string)` whose text is valid UTF-8 and safe to
 * show on one line; cut to MAX_REASON_CHARS characters. Anything else: undefined. The contract's own words, never
 * Journear's.
 */
export function revertReason(returnData: string): string | undefined {
  const hex = returnData.slice(2).toLowerCase();
  if (!hex.startsWith(ERROR_SELECTOR) || (hex.length - 8) % 64 !== 0 || hex.length < 8 + 128) return undefined;
  const body = hex.slice(8);
  if (BigInt(`0x${body.slice(0, 64)}`) !== 32n) return undefined;
  const length = BigInt(`0x${body.slice(64, 128)}`);
  if (length > 4096n) return undefined;
  const n = Number(length);
  const padded = Math.ceil(n / 32) * 64;
  if (body.length !== 128 + padded) return undefined;
  const bytes = Uint8Array.from({ length: n }, (_, i) => Number.parseInt(body.slice(128 + 2 * i, 130 + 2 * i), 16));
  if (!/^0*$/u.test(body.slice(128 + 2 * n))) return undefined;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  text = text.trim();
  if (text === '' || !isDisplaySafeLine(text)) return undefined;
  const chars = [...text];
  return chars.length > MAX_REASON_CHARS ? `${chars.slice(0, MAX_REASON_CHARS).join('')}…` : text;
}
