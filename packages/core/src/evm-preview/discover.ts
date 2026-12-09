// Discovery: which tokens the user's call may have moved, from the logs of the simulated call. Logs only NOMINATE a
// token to read; an amount is never taken from a log (a token can log anything: a fee-on-transfer token logs less than
// it takes, a hostile one logs transfers that never happened). The amounts come from reading balances before and after
// the call (reader.ts).
import { isDisplaySafeLine } from '../display-safe.ts';
import { MAX_REASON_CHARS, PERMIT2_ADDRESS } from './limits.ts';
import type { SimLog } from './parse.ts';
import type { ReadQuery } from './reader.ts';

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
/** keccak256("Approval(address,address,uint256)"): ERC-20's (3 topics) and ERC-721's (4 topics) Approval event. */
export const APPROVAL_TOPIC = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
/** keccak256("ApprovalForAll(address,address,bool)") (ERC-721, ERC-1155). */
export const APPROVAL_FOR_ALL_TOPIC = '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
/** Permit2's Approval(owner, token, spender, amount, expiration) and Permit(owner, token, spender, amount, expiration, nonce). */
export const PERMIT2_APPROVAL_TOPIC = '0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b';
export const PERMIT2_PERMIT_TOPIC = '0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec';

const STANDARD_SHAPES: readonly { readonly topic: string; readonly topics: readonly number[] }[] = [
  // ERC-20 Approval(owner, spender, value) has 3 topics, ERC-721 Approval(owner, approved, tokenId) 4.
  { topic: APPROVAL_TOPIC, topics: [3, 4] },
  // ApprovalForAll(owner, operator, approved) (ERC-721, ERC-1155).
  { topic: APPROVAL_FOR_ALL_TOPIC, topics: [3] },
  // Transfer(from, to, …): ERC-20's (3 topics, measured) and ERC-721's (4).
  { topic: TRANSFER_TOPIC, topics: [3, 4] },
  // ERC-1155 TransferSingle(operator, from, to, id, value) and TransferBatch(operator, from, to, ids, values).
  { topic: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', topics: [4] },
  { topic: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb', topics: [4] },
  // Permit2's Approval(owner, token, spender, amount, expiration) and Permit(owner, token, spender, amount,
  // expiration, nonce).
  { topic: PERMIT2_APPROVAL_TOPIC, topics: [4] },
  { topic: PERMIT2_PERMIT_TOPIC, topics: [4] },
];

/** A log the measured balances fully account for: an ERC-20 Transfer (3 topics; nominateTokens reads its token). */
const isErc20Transfer = (log: SimLog): boolean => log.topics.length === 3 && log.topics[0] === TRANSFER_TOPIC;

/** Whether the log names the user's address in any topic (the event's own topic 0 included: anonymous events). */
const namesUser = (log: SimLog, me: string): boolean => log.topics.some((t) => t === me);

/** A permission query (reader.ts): the ones a log can name. */
export type PermissionQuery = Exclude<ReadQuery, { readonly kind: 'balance' }>;

/** A topic word that holds an address (its first 12 bytes zero): the address, lowercase; else null. */
const topicAddress = (t: string | undefined): string | null => (t !== undefined && /^0x0{24}[0-9a-f]{40}$/u.test(t) ? `0x${t.slice(26)}` : null);

/** A stable key for a permission query (lowercase addresses). */
export const permissionKey = (q: PermissionQuery): string =>
  q.kind === 'operator' ? `operator:${q.collection}:${q.operator}` : `${q.kind}:${q.token}:${q.spender}`;

/**
 * The permission a log says the user gave or changed, to be read from state (D976 phase 3), or null:
 *   - an ERC-20 `Approval(user, spender, …)` (3 topics): the emitter's `allowance(user, spender)`;
 *   - `ApprovalForAll(user, operator, …)` (3 topics): the emitter's `isApprovedForAll(user, operator)`;
 *   - Permit2's own `Approval(user, token, spender, …)` or `Permit(user, token, spender, …)` (4 topics, emitted by
 *     PERMIT2_ADDRESS only): Permit2's `allowance(user, token, spender)`.
 * Only where the user is the owner (topic 1) and every named address is a clean address word. The log says WHICH
 * permission to read, never how much: the amount comes from the contract's own state, before and after.
 */
export function permissionOf(log: SimLog, user: string): PermissionQuery | null {
  if (log.topics[1] !== word(user)) return null;
  const t0 = log.topics[0];
  if (log.topics.length === 3 && (t0 === APPROVAL_TOPIC || t0 === APPROVAL_FOR_ALL_TOPIC)) {
    const who = topicAddress(log.topics[2]);
    if (who === null) return null;
    return t0 === APPROVAL_TOPIC ? { kind: 'allowance', token: log.address, spender: who } : { kind: 'operator', collection: log.address, operator: who };
  }
  if (log.topics.length === 4 && (t0 === PERMIT2_APPROVAL_TOPIC || t0 === PERMIT2_PERMIT_TOPIC) && log.address === PERMIT2_ADDRESS) {
    const token = topicAddress(log.topics[2]);
    const spender = topicAddress(log.topics[3]);
    return token === null || spender === null ? null : { kind: 'permit2', token, spender };
  }
  return null;
}

/** The permissions the user's call's logs name (permissionOf), first-seen order, no repeats. */
export function nominatePermissions(logs: readonly SimLog[], user: string): PermissionQuery[] {
  const out: PermissionQuery[] = [];
  const seen = new Set<string>();
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS) continue;
    const q = permissionOf(log, user);
    if (q === null || seen.has(permissionKey(q))) continue;
    seen.add(permissionKey(q));
    out.push(q);
  }
  return out;
}

/** What a permission reads after the user's call (measure.ts): an allowance, an operator flag, Permit2's amount and expiry. */
export type PermissionAfter = bigint | boolean | { readonly amount: bigint; readonly expiration: bigint };

const UINT160 = 1n << 160n;
const UINT48 = 1n << 48n;

/** A log's data as exactly `n` 32-byte words, or null. */
function dataWords(log: SimLog, n: number): bigint[] | null {
  if (!new RegExp(`^0x[0-9a-f]{${64 * n}}$`, 'iu').test(log.data)) return null;
  return Array.from({ length: n }, (_, i) => BigInt(`0x${log.data.slice(2 + 64 * i, 66 + 64 * i)}`));
}

/**
 * What a permission log says the permission now is, or null when its data isn't exactly the event's: an ERC-20
 * `Approval`'s value (one word); `ApprovalForAll`'s flag (one word, 0 or 1); Permit2's `Approval` (amount, expiry) or
 * `Permit` (amount, expiry, nonce), the expiry 0 standing for the block's own time, as Permit2 stores it.
 */
function loggedValue(log: SimLog, q: PermissionQuery, blockTime: bigint): PermissionAfter | null {
  if (q.kind === 'allowance') return dataWords(log, 1)?.[0] ?? null;
  if (q.kind === 'operator') {
    const v = dataWords(log, 1)?.[0];
    return v === 0n ? false : v === 1n ? true : null;
  }
  const w = dataWords(log, log.topics[0] === PERMIT2_PERMIT_TOPIC ? 3 : 2);
  if (w === null) return null;
  const [amount = 0n, expiration = 0n] = w;
  if (amount >= UINT160 || expiration >= UINT48 || (w[2] ?? 0n) >= UINT48) return null;
  return { amount, expiration: expiration === 0n ? blockTime : expiration };
}

/**
 * Whether what the contract reads after the call agrees with what its last log for that permission says it set (M1 of
 * PR 270's review): the log is used only to distrust the read, never as an amount. An ERC-20 allowance and an operator:
 * equal. Permit2 (its own logs only, its known code): the same expiry, and an amount no larger than logged, since its
 * `transferFrom` spends from an allowance with no log of its own (a router's permit, then the pull).
 */
function agrees(logged: PermissionAfter, read: PermissionAfter): boolean {
  if (typeof logged === 'bigint' || typeof logged === 'boolean') return logged === read;
  if (typeof read !== 'object') return false;
  return read.expiration === logged.expiration && read.amount <= logged.amount;
}

/**
 * The permissions whose logs the reads account for: read (in `read`, by key), with the last log naming each agreeing
 * with what was read after the call (`agrees`). A contract that logs a grant its own view doesn't show (or a log whose
 * data isn't the event's shape) is not covered: the run stays partial.
 */
function coveredPermissions(logs: readonly SimLog[], user: string, read: ReadonlyMap<string, PermissionAfter>, blockTime: bigint): Set<string> {
  const last = new Map<string, { log: SimLog; q: PermissionQuery }>();
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS) continue;
    const q = permissionOf(log, user);
    if (q !== null) last.set(permissionKey(q), { log, q });
  }
  const out = new Set<string>();
  for (const [key, { log, q }] of last) {
    const now = read.get(key);
    const said = loggedValue(log, q, blockTime);
    if (now !== undefined && said !== null && agrees(said, now)) out.add(key);
  }
  return out;
}

/**
 * Whether the user's call logged a change the engine may not have measured: any log that names the user's address in
 * any topic, other than an ERC-20 Transfer (its token is read), the coin's synthetic logs (the coin is always read) and
 * a permission log (permissionOf) whose permission was read and agrees with the last such log (`read`: what each
 * permission read after the call, by key; `blockTime`: the simulated block's timestamp; phase 3). That covers
 * permissions it couldn't read or whose contract's view disagrees with its own log, operators of ERC-777 and ERC-6909,
 * collectibles, ERC-6909 transfers, ownership and roles, and a wrapped coin's Deposit and Withdrawal, without a list of
 * events to keep current. Also a log of a standard event (STANDARD_SHAPES) with another number of topics, whoever it
 * names: it can't be attributed. A change made with no log at all can't be seen here (D976: the known gaps).
 */
export function unmeasuredChange(logs: readonly SimLog[], user: string, read: ReadonlyMap<string, PermissionAfter> = new Map(), blockTime = 0n): boolean {
  const me = word(user);
  const covered = coveredPermissions(logs, user, read, blockTime);
  for (const log of logs) {
    if (log.address === NATIVE_LOG_ADDRESS) continue;
    const shape = STANDARD_SHAPES.find((e) => e.topic === log.topics[0]);
    if (shape && !shape.topics.includes(log.topics.length)) return true;
    if (isErc20Transfer(log) || !namesUser(log, me)) continue;
    const q = permissionOf(log, user);
    if (q !== null && covered.has(permissionKey(q))) continue;
    return true;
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
