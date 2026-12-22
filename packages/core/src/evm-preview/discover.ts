// Discovery: which tokens the user's call may have moved, from the logs of the simulated call. Logs only NOMINATE a
// token to read; an amount is never taken from a log (a token can log anything: a fee-on-transfer token logs less than
// it takes, a hostile one logs transfers that never happened). The amounts come from reading balances before and after
// the call (reader.ts).
import { isDisplaySafeLine } from '../display-safe.ts';
import { MAX_ITEMS, MAX_REASON_CHARS, PERMIT2_ADDRESS } from './limits.ts';
import type { SimLog } from './parse.ts';
import type { ReadQuery } from './reader.ts';

/** keccak256("Transfer(address,address,uint256)"): ERC-20's (3 topics) and ERC-721's (4 topics) Transfer event. */
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/**
 * The address `eth_simulateV1` gives the synthetic Transfer logs it adds for coin moves when asked to
 * (`traceTransfers`; ERC-7528's address for the native coin). Not a token: the coin is always read anyway.
 */
export const NATIVE_LOG_ADDRESS = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

/**
 * The address a chain with EIP-7708 ("ETH transfers emit a log": Ethereum's Glamsterdam upgrade, live on Sepolia since
 * 2026-10-06) gives the real log of every coin move of more than 0 between two accounts, by a transaction, a call, a
 * creation or a selfdestruct (never for fees): the system address of EIP-4788. The chain writes it, `traceTransfers` or
 * not; no contract can: nobody has a key or a deployment that gives this address, and it had no code on any chain the
 * preview knows (read 2026-12-22). Not a token either: `balanceOf` there answers nothing.
 */
export const SYSTEM_LOG_ADDRESS = '0xfffffffffffffffffffffffffffffffffffffffe';

const word = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

/**
 * Whether a log only says the coin moved, so it nominates nothing and hides nothing (the coin is read before and after
 * every call, so its amounts never come from here, and a chain or a node that writes both forms counts nothing twice):
 *   - a simulator's synthetic log, from exactly NATIVE_LOG_ADDRESS;
 *   - the chain's own, from exactly SYSTEM_LOG_ADDRESS and in EIP-7708's one shape: Transfer(from, to, amount), 3
 *     topics, two addresses, one data word. Anything else from there is read as any contract's log: the run is then
 *     partial or has no result, never complete.
 */
export function isCoinLog(log: SimLog): boolean {
  if (log.address === NATIVE_LOG_ADDRESS) return true;
  return log.address === SYSTEM_LOG_ADDRESS && isErc20Transfer(log) && topicAddress(log.topics[1]) !== null && topicAddress(log.topics[2]) !== null && /^0x[0-9a-f]{64}$/iu.test(log.data);
}

/**
 * The tokens (lowercase addresses, first-seen order, no repeats) whose ERC-20 Transfer logs name `user` as sender or
 * receiver. ERC-721 Transfers (4 topics) are not tokens here, and the coin's own logs (isCoinLog) are left out.
 */
export function nominateTokens(logs: readonly SimLog[], user: string): string[] {
  const me = word(user);
  const out: string[] = [];
  for (const log of logs) {
    if (isCoinLog(log)) continue;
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
/** keccak256("TransferSingle(address,address,address,uint256,uint256)") (ERC-1155). */
export const TRANSFER_SINGLE_TOPIC = '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62';
/** keccak256("TransferBatch(address,address,address,uint256[],uint256[])") (ERC-1155). */
export const TRANSFER_BATCH_TOPIC = '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb';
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
  { topic: TRANSFER_SINGLE_TOPIC, topics: [4] },
  { topic: TRANSFER_BATCH_TOPIC, topics: [4] },
  // Permit2's Approval(owner, token, spender, amount, expiration) and Permit(owner, token, spender, amount,
  // expiration, nonce).
  { topic: PERMIT2_APPROVAL_TOPIC, topics: [4] },
  { topic: PERMIT2_PERMIT_TOPIC, topics: [4] },
];

/** A log the measured balances fully account for: an ERC-20 Transfer (3 topics; nominateTokens reads its token). */
const isErc20Transfer = (log: SimLog): boolean => log.topics.length === 3 && log.topics[0] === TRANSFER_TOPIC;

/** Whether the log names the user's address in any topic (the event's own topic 0 included: anonymous events). */
const namesUser = (log: SimLog, me: string): boolean => log.topics.some((t) => t === me);

/** A permission query (reader.ts): the ones a log can name (a single item's approval since phase 4). */
export type PermissionQuery = Extract<ReadQuery, { readonly kind: 'allowance' | 'operator' | 'permit2' | 'item_approval' }>;

/** A collectible item's query (reader.ts, D976 phase 4): an ERC-721 item's owner, or the user's count of an ERC-1155 one. */
export type ItemQuery = Extract<ReadQuery, { readonly kind: 'owner' | 'held' }>;

/** A topic word that holds an address (its first 12 bytes zero): the address, lowercase; else null. */
const topicAddress = (t: string | undefined): string | null => (t !== undefined && /^0x0{24}[0-9a-f]{40}$/u.test(t) ? `0x${t.slice(26)}` : null);

/** The zero address as a topic word: the `from` of a mint, the `to` of a burn. */
const ZERO_WORD = `0x${'0'.repeat(64)}`;

/** A stable key for a permission query (lowercase addresses, a decimal id). */
export const permissionKey = (q: PermissionQuery): string =>
  q.kind === 'operator' ? `operator:${q.collection}:${q.operator}` : q.kind === 'item_approval' ? `item_approval:${q.collection}:${q.id}` : `${q.kind}:${q.token}:${q.spender}`;

/** A stable key for an item query (lowercase collection, a decimal id). */
export const itemKey = (q: ItemQuery): string => `${q.kind}:${q.collection}:${q.id}`;

/**
 * What a collectible log moves (D976 phase 4), or null when it isn't one: an ERC-721 `Transfer(from, to, id)` (4
 * topics: one item), an ERC-1155 `TransferSingle(operator, from, to, id, value)` (data exactly 2 words) or
 * `TransferBatch(operator, from, to, ids, values)` (data exactly the canonical encoding of two arrays of equal length,
 * at most MAX_ITEMS: offsets 0x40 and 0x60 + 32n, nothing after). 'over': a TransferBatch of more than MAX_ITEMS ids
 * (its declared length, or data longer than MAX_ITEMS can fill, counted before anything else: zero values too).
 * 'bad': any other ERC-1155 log whose data is not that (it can't be attributed). `from` and `to` are the topic words
 * as logged. The ids only choose which item to read; the
 * values are compared with what is read, never shown.
 */
export function itemMoves(log: SimLog): { readonly standard: 'erc721' | 'erc1155'; readonly from: string; readonly to: string; readonly moves: readonly { readonly id: bigint; readonly value: bigint }[] } | 'over' | 'bad' | null {
  const [t0, t1, t2, t3] = log.topics;
  if (log.topics.length !== 4 || t1 === undefined || t2 === undefined || t3 === undefined) return null;
  if (t0 === TRANSFER_TOPIC) return { standard: 'erc721', from: t1, to: t2, moves: [{ id: BigInt(t3), value: 1n }] };
  if (t0 === TRANSFER_SINGLE_TOPIC) {
    const w = dataWords(log, 2);
    return w === null ? 'bad' : { standard: 'erc1155', from: t2, to: t3, moves: [{ id: w[0] as bigint, value: w[1] as bigint }] };
  }
  if (t0 === TRANSFER_BATCH_TOPIC) {
    const b = batchOf(log.data);
    return b === null ? 'bad' : b === 'over' ? 'over' : { standard: 'erc1155', from: t2, to: t3, moves: b };
  }
  return null;
}

/**
 * A TransferBatch's (id, value) pairs, or null unless its data is exactly `abi.encode(uint256[] ids, uint256[] values)`
 * with equal lengths of at most MAX_ITEMS; 'over' when it says it holds more (its declared length, or more data than
 * MAX_ITEMS pairs fill: the security review of PR 419, a drain padded with zero-value ids must not lose its row while
 * other rows show). Bounded: its length is checked before anything else is read.
 */
export function batchOf(data: string): { readonly id: bigint; readonly value: bigint }[] | 'over' | null {
  const hex = data.length - 2;
  if (!data.startsWith('0x') || hex % 64 !== 0 || hex < 4 * 64) return null;
  if (hex > (4 + 2 * MAX_ITEMS) * 64) return 'over';
  if (!/^0x[0-9a-f]*$/u.test(data)) return null;
  const at = (i: number): bigint => BigInt(`0x${data.slice(2 + 64 * i, 66 + 64 * i)}`);
  const n = at(2);
  if (n > BigInt(MAX_ITEMS)) return 'over';
  const k = Number(n);
  if (at(0) !== 0x40n || at(1) !== BigInt(0x60 + 32 * k) || hex / 64 !== 4 + 2 * k || at(3 + k) !== n) return null;
  return Array.from({ length: k }, (_, i) => ({ id: at(3 + i), value: at(4 + k + i) }));
}

/**
 * Whether the user's call's ERC-1155 logs move the user's items in a way that can't be read item by item (the security
 * review of PR 419): 'too_many' when a TransferBatch from or to the user holds more than MAX_ITEMS ids (the whole
 * preview is "too many", as for any cap: no row shows beside a send it couldn't read); 'malformed' when a
 * TransferSingle or TransferBatch from or to the user isn't in its canonical encoding, or one with the wrong number of
 * topics names the user anywhere (nothing is shown: the run is unavailable). Null otherwise: a log naming the user
 * only as the operator moves no item of theirs and only keeps the run partial.
 */
export function unreadableItems(logs: readonly SimLog[], user: string): 'too_many' | 'malformed' | null {
  const me = word(user);
  let over = false;
  for (const log of logs) {
    if (isCoinLog(log)) continue;
    if (log.topics[0] !== TRANSFER_SINGLE_TOPIC && log.topics[0] !== TRANSFER_BATCH_TOPIC) continue;
    if (log.topics.length !== 4) {
      if (namesUser(log, me)) return 'malformed';
      continue;
    }
    const m = itemMoves(log);
    const mine = log.topics[2] === me || log.topics[3] === me;
    if (m === 'bad' && mine) return 'malformed';
    if (m === 'over' && mine) over = true;
  }
  return over ? 'too_many' : null;
}

/**
 * The items (first-seen order, no repeats) that the user's call's collectible logs move from or to `user`: an ERC-721
 * item's `ownerOf(id)`, an ERC-1155 item's `balanceOf(user, id)`. A log naming the user only as an ERC-1155 operator
 * nominates nothing (it is not a change to the user's own items; the log keeps the run partial).
 */
export function nominateItems(logs: readonly SimLog[], user: string): ItemQuery[] {
  const me = word(user);
  const out: ItemQuery[] = [];
  const seen = new Set<string>();
  for (const log of logs) {
    if (isCoinLog(log)) continue;
    const m = itemMoves(log);
    if (m === null || typeof m === 'string' || (m.from !== me && m.to !== me)) continue;
    for (const { id } of m.moves) {
      const q: ItemQuery = m.standard === 'erc721' ? { kind: 'owner', collection: log.address, id } : { kind: 'held', collection: log.address, id };
      if (seen.has(itemKey(q))) continue;
      seen.add(itemKey(q));
      out.push(q);
    }
  }
  return out;
}

/**
 * The collections (lowercase, first-seen order) whose ERC-721 `Transfer` logs (4 topics) move an item from or to the
 * user: their own count (`balanceOf(user)`, read as an emitter's) can be accounted for by the items read (measure.ts).
 */
export function erc721Collections(logs: readonly SimLog[], user: string): string[] {
  const me = word(user);
  const out: string[] = [];
  for (const log of logs) {
    const m = itemMoves(log);
    if (m !== null && typeof m !== 'string' && m.standard === 'erc721' && (m.from === me || m.to === me) && !out.includes(log.address)) out.push(log.address);
  }
  return out;
}

/**
 * Each ERC-721 item's first and last `Transfer` in the user's call's logs, whoever they name, by its owner key: whether
 * the first is a mint (from the zero address) and whether the last is a burn (to the zero address), and the last one's
 * `to` (a topic word). A read that fails counts as "no owner" only on the side one of these explains (measure.ts).
 */
export function itemHistory(logs: readonly SimLog[]): Map<string, { readonly mint: boolean; readonly burn: boolean; readonly lastTo: string }> {
  const out = new Map<string, { mint: boolean; burn: boolean; lastTo: string }>();
  for (const log of logs) {
    if (isCoinLog(log)) continue;
    const m = itemMoves(log);
    if (m === null || typeof m === 'string' || m.standard !== 'erc721') continue;
    const k = itemKey({ kind: 'owner', collection: log.address, id: (m.moves[0] as { id: bigint }).id });
    const was = out.get(k);
    out.set(k, { mint: was ? was.mint : m.from === ZERO_WORD, burn: m.to === ZERO_WORD, lastTo: m.to });
  }
  return out;
}

/**
 * What an item read after the call (measure.ts), for the rule below: an ERC-721 item's owner (lowercase; null: no owner),
 * an ERC-1155 item's change in the user's count (after minus before).
 */
export type ItemAfter = { readonly kind: 'owner'; readonly owner: string | null } | { readonly kind: 'held'; readonly change: bigint };

/**
 * The items whose logs the reads account for (D976 phase 4, the design's 1.4), by item key: read (in `read`), and
 *   - ERC-721: the owner read after the call is the last `Transfer`'s `to` (a burn: no owner);
 *   - ERC-1155: the user's count changed by exactly what the logs naming the user as `from` or `to` say (in minus out;
 *     ERC-1155 has no fee-on-transfer convention, so anything else is a collection whose log and view disagree).
 * A collection whose view disagrees with its own log, or whose read failed, is not covered: the run stays partial.
 */
function coveredItems(logs: readonly SimLog[], user: string, read: ReadonlyMap<string, ItemAfter>): Set<string> {
  const me = word(user);
  const sums = new Map<string, bigint>();
  for (const log of logs) {
    if (isCoinLog(log)) continue;
    const m = itemMoves(log);
    if (m === null || typeof m === 'string' || m.standard !== 'erc1155' || (m.from !== me && m.to !== me)) continue;
    for (const { id, value } of m.moves) {
      const k = itemKey({ kind: 'held', collection: log.address, id });
      sums.set(k, (sums.get(k) ?? 0n) + (m.to === me ? value : 0n) - (m.from === me ? value : 0n));
    }
  }
  const out = new Set<string>();
  for (const [k, h] of itemHistory(logs)) {
    const r = read.get(k);
    const want = h.burn ? null : topicAddress(h.lastTo);
    if (r?.kind === 'owner' && (h.burn || want !== null) && r.owner === want) out.add(k);
  }
  for (const [k, sum] of sums) {
    const r = read.get(k);
    if (r?.kind === 'held' && r.change === sum) out.add(k);
  }
  return out;
}

/** Whether a collectible log naming the user is wholly accounted for: every item it moves of theirs is covered. */
function itemLogCovered(log: SimLog, me: string, covered: ReadonlySet<string>): boolean {
  const m = itemMoves(log);
  if (m === null || typeof m === 'string' || (m.from !== me && m.to !== me)) return false;
  return m.moves.every(({ id }) => covered.has(itemKey(m.standard === 'erc721' ? { kind: 'owner', collection: log.address, id } : { kind: 'held', collection: log.address, id })));
}

/**
 * The permission a log says the user gave or changed, to be read from state (D976 phase 3), or null:
 *   - an ERC-20 `Approval(user, spender, …)` (3 topics): the emitter's `allowance(user, spender)`;
 *   - `ApprovalForAll(user, operator, …)` (3 topics): the emitter's `isApprovedForAll(user, operator)`;
 *   - Permit2's own `Approval(user, token, spender, …)` or `Permit(user, token, spender, …)` (4 topics, emitted by
 *     PERMIT2_ADDRESS only): Permit2's `allowance(user, token, spender)`;
 *   - since phase 4, an ERC-721 `Approval(user, approved, id)` (4 topics): the emitter's `getApproved(id)`.
 * Only where the user is the owner (topic 1) and every named address is a clean address word. The log says WHICH
 * permission to read, never how much or to whom: that comes from the contract's own state, before and after.
 */
export function permissionOf(log: SimLog, user: string): PermissionQuery | null {
  if (log.topics[1] !== word(user)) return null;
  const t0 = log.topics[0];
  if (log.topics.length === 4 && t0 === APPROVAL_TOPIC) return { kind: 'item_approval', collection: log.address, id: BigInt(log.topics[3] as string) };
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
    if (isCoinLog(log)) continue;
    const q = permissionOf(log, user);
    if (q === null || seen.has(permissionKey(q))) continue;
    seen.add(permissionKey(q));
    out.push(q);
  }
  return out;
}

/**
 * What a permission reads after the user's call (measure.ts): an allowance, an operator flag, Permit2's amount and
 * expiry, an item's approved address (lowercase; null: nobody).
 */
export type PermissionAfter = bigint | boolean | { readonly amount: bigint; readonly expiration: bigint } | { readonly approved: string | null };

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
  if (q.kind === 'item_approval') {
    // ERC-721's Approval has every field indexed: no data. The approved address is topic 2 (zero: nobody).
    if (log.data !== '0x') return null;
    if (log.topics[2] === ZERO_WORD) return { approved: null };
    const who = topicAddress(log.topics[2]);
    return who === null ? null : { approved: who };
  }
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
  // An item's approval (phase 4): the same address, or nobody both times.
  if ('approved' in logged) return 'approved' in read && read.approved === logged.approved;
  if ('approved' in read) return false;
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
    if (isCoinLog(log)) continue;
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
 * any topic, other than an ERC-20 Transfer (its token is read), the coin's own logs (isCoinLog: the coin is always read), a
 * permission log (permissionOf) whose permission was read and agrees with the last such log (`read`: what each
 * permission read after the call, by key; `blockTime`: the simulated block's timestamp; phase 3) and, since phase 4, a
 * collectible log (itemMoves) moving the user's items whose every item was read and agrees with the logs (`items`:
 * what each item read after the call, by key; coveredItems). That covers permissions and items it couldn't read or
 * whose contract's view disagrees with its own log, an ERC-1155 log naming the user only as operator, operators of
 * ERC-777 and ERC-6909, ERC-6909 transfers, ownership and roles, and a wrapped coin's Deposit and Withdrawal, without a
 * list of events to keep current. Also a log of a standard event (STANDARD_SHAPES) with another number of topics,
 * whoever it names: it can't be attributed. A change made with no log at all can't be seen here (D976: the known gaps).
 */
export function unmeasuredChange(
  logs: readonly SimLog[],
  user: string,
  read: ReadonlyMap<string, PermissionAfter> = new Map(),
  blockTime = 0n,
  items: ReadonlyMap<string, ItemAfter> = new Map(),
  harmless: ReadonlySet<SimLog> = new Set(),
): boolean {
  const me = word(user);
  const covered = coveredPermissions(logs, user, read, blockTime);
  const itemsCovered = coveredItems(logs, user, items);
  for (const log of logs) {
    if (isCoinLog(log)) continue;
    const shape = STANDARD_SHAPES.find((e) => e.topic === log.topics[0]);
    if (shape && !shape.topics.includes(log.topics.length)) return true;
    if (isErc20Transfer(log) || !namesUser(log, me)) continue;
    const q = permissionOf(log, user);
    if (q !== null && covered.has(permissionKey(q))) continue;
    if (itemLogCovered(log, me, itemsCovered)) continue;
    // D1101: a pinned contract's exact note that its own balance read agrees with (measure.ts harmlessLogs).
    if (harmless.has(log)) continue;
    return true;
  }
  return false;
}

/**
 * The contracts (lowercase, first-seen order, no repeats) that emitted a log naming the user's address in any topic,
 * other than an ERC-20 Transfer (nominateTokens has those) and the coin's own logs (isCoinLog). Their balances are read too,
 * where they can be: a wrapped coin's Withdrawal(user) has no Transfer log, and its balance is the token that left.
 * A contract that isn't a token (no readable balanceOf) is dropped from the reading, never fails the run; the log
 * itself already made the run partial (unmeasuredChange).
 */
export function nominateEmitters(logs: readonly SimLog[], user: string): string[] {
  const me = word(user);
  const out: string[] = [];
  for (const log of logs) {
    if (isCoinLog(log) || isErc20Transfer(log) || !namesUser(log, me)) continue;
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
