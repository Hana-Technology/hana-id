// One provider's answer to one round, checked and turned into balances. Every value the simulated block must have is
// checked twice: in the block the provider returns, and from inside the EVM by the reader (before and after the
// user's call). A provider that didn't apply an override, simulated another chain or another base block is refused.
import { checksumAddress, parseHex0x } from '../decode/hex.ts';
import {
  type ItemAfter,
  type ItemQuery,
  type PermissionAfter,
  type PermissionQuery,
  erc721Collections,
  itemHistory,
  itemKey,
  nominateEmitters,
  nominateItems,
  nominatePermissions,
  nominateTokens,
  permissionKey,
  revertReason,
  unmeasuredChange,
  unreadableItems,
} from './discover.ts';
import { chargedGas } from './limits.ts';
import { Malformed, type RpcError, type SimBlock, type SimLog } from './parse.ts';
import { type ReadQuery, type Reading, parseReading } from './reader.ts';
import { effectiveGasPrice, type RoundPlan, simulatedBlock } from './request.ts';
import type { AssetDelta, CountChange, ItemChange, PermissionChange, Permit2Allowance, PreviewFailWhy, PreviewUnavailableCause, PreviewUnavailableWhy } from './types.ts';

/** One provider's reading of one round. */
export type RoundOutcome =
  | {
      readonly kind: 'ok';
      readonly gasUsed: bigint;
      readonly feePaidWei: bigint;
      /** Tokens (lowercase) the user's call's ERC-20 Transfer logs nominate, in first-seen order. */
      readonly nominated: readonly string[];
      /**
       * Contracts (lowercase) whose other logs name the user (discover.ts `nominateEmitters`): read too, dropped if
       * their balance can't be read.
       */
      readonly emitters: readonly string[];
      /** The permissions the user's call's logs name (discover.ts `nominatePermissions`; phase 3): read in round 2. */
      readonly named: readonly PermissionQuery[];
      /** The collectible items the user's call's logs move from or to the user (discover.ts `nominateItems`; phase 4): read in round 2. */
      readonly namedItems: readonly ItemQuery[];
      /** An ERC-1155 batch from or to the user holds more than MAX_ITEMS ids (discover.ts `unreadableItems`): too many. */
      readonly itemsOver: boolean;
      /**
       * Whether any log names the user other than an ERC-20 Transfer (or can't be attributed), whatever was read: the
       * same call on the same state must give the same in both rounds.
       */
      readonly logsOther: boolean;
      /**
       * The logs show a change the engine didn't measure (discover.ts `unmeasuredChange`, given the permissions this
       * round read): the run is partial.
       */
      readonly unmeasured: boolean;
      /** The coin, then each token asked, in the order asked. */
      readonly deltas: readonly AssetDelta[];
      /** Each permission asked that could be read before and after, in the order asked. */
      readonly permissions: readonly PermissionChange[];
      /** Each item asked that could be read before and after (or whose failed read its logs explain), in the order asked. */
      readonly items: readonly ItemChange[];
      /** The ERC-721 collections' counts the items account for exactly (taken out of `deltas`; never shown). */
      readonly counts: readonly CountChange[];
    }
  | { readonly kind: 'failed'; readonly why: PreviewFailWhy; readonly reason?: string }
  /**
   * The provider said "insufficient funds" without naming whose (the spec's and anvil's texts): the user's own coin is
   * then read at the base block (source.ts) to tell whether it is the user's transaction that is short.
   */
  | { readonly kind: 'maybe_short' }
  /** `cause`: the user's call itself made the round unreadable (PreviewRun's `unavailable`), as this provider saw it. */
  | { readonly kind: 'unavailable'; readonly why: PreviewUnavailableWhy; readonly cause?: PreviewUnavailableCause };

const malformed = (what: string): never => {
  throw new Malformed(what);
};

/**
 * Throws Malformed unless the reading is of exactly the block the engine asked for; `'chain'` for another chain. On an
 * Arbitrum chain (limits.ts `ChainFamily`) three checks read otherwise, each as strict: the base block's hash is
 * ArbSys's `arbBlockHash(arbBlockNumber() - 1)`; the simulated block's number is ArbSys's `arbBlockNumber()`, and
 * NUMBER must be the base block's `l1BlockNumber` (both providers reported it); PREVRANDAO must be the constant 1. No
 * BLOBBASEFEE check: it can't be read there (a contract can't read it either). On a Sonic chain every check is
 * Ethereum's; the time it requires is the base block's plus SONIC_SIMULATED_BLOCK_SECONDS (request.ts
 * `simulatedBlock`), the only time Sonic gives a simulated block.
 */
function checkReading(r: Reading, plan: RoundPlan): 'chain' | null {
  const b = simulatedBlock(plan);
  if (r.chainId !== BigInt(plan.chainId)) return 'chain';
  if (r.parentHash !== plan.base.hash) malformed('reader: base block');
  if (plan.family === 'arbitrum') {
    if (plan.base.l1BlockNumber === undefined) malformed('reader: no L1 block number');
    if (r.arbBlockNumber !== b.number || r.number !== plan.base.l1BlockNumber) malformed('reader: block');
  } else if (r.number !== b.number) malformed('reader: block');
  if (r.timestamp !== b.timestamp || r.gasLimit !== b.gasLimit) malformed('reader: block');
  if (r.baseFee !== b.baseFee) malformed('reader: base fee');
  if (r.coinbase !== b.feeRecipient) malformed('reader: fee recipient');
  if (r.prevRandao !== b.prevRandao) malformed('reader: prevRandao');
  // BLOBBASEFEE isn't overridden (anvil's eth_simulateV1 takes no override for it): at least it can't read zero, the
  // value a simulator that leaves it unset would give (and that a "red pill" could test for).
  if (plan.family !== 'arbitrum' && (r.blobBaseFee === null || r.blobBaseFee === 0n)) malformed('reader: blob base fee');
  return null;
}

const UINT160 = 1n << 160n;
const UINT48 = 1n << 48n;

/** An address word's address (lowercase), null for the zero address, undefined when the word isn't an address. */
function addressWord(w: bigint): string | null | undefined {
  if (w >= UINT160) return undefined;
  return w === 0n ? null : `0x${w.toString(16).padStart(40, '0')}`;
}

/**
 * A permission's value from a read's answer words, or null when it isn't one (a bool that isn't 0 or 1, a value too
 * wide, an approved "address" that isn't a clean address word).
 */
function permissionValue(q: PermissionQuery, words: readonly bigint[] | null): PermissionAfter | null {
  if (words === null) return null;
  const [a = 0n, b = 0n, c = 0n] = words;
  if (q.kind === 'allowance') return a;
  if (q.kind === 'operator') return a === 0n ? false : a === 1n ? true : null;
  if (q.kind === 'item_approval') {
    const who = addressWord(a);
    return who === undefined ? null : { approved: who };
  }
  // Permit2's (uint160 amount, uint48 expiration, uint48 nonce): the nonce is checked for shape and not kept.
  return a < UINT160 && b < UINT48 && c < UINT48 ? { amount: a, expiration: b } : null;
}

const checksum = (a: string): string => checksumAddress(parseHex0x(a, 20));
const checksumOrNull = (a: string | null): string | null => (a === null ? null : checksum(a));

/** The permission as the run reports it, from its two readings. */
function permissionChange(q: PermissionQuery, before: PermissionAfter, after: PermissionAfter): PermissionChange {
  if (q.kind === 'allowance') return { kind: 'erc20_allowance', token: checksum(q.token), spender: checksum(q.spender), before: before as bigint, after: after as bigint };
  if (q.kind === 'operator') return { kind: 'operator', collection: checksum(q.collection), operator: checksum(q.operator), before: before as boolean, after: after as boolean };
  if (q.kind === 'item_approval') {
    const who = (v: PermissionAfter) => checksumOrNull((v as { approved: string | null }).approved);
    return { kind: 'item_approval', collection: checksum(q.collection), id: q.id, before: who(before), after: who(after) };
  }
  return { kind: 'permit2_allowance', token: checksum(q.token), spender: checksum(q.spender), before: before as Permit2Allowance, after: after as Permit2Allowance };
}

/**
 * The reader's queries for a round: each token's balance, then each permission, then each item (phase 4), and last the
 * slot number, where the plan has a contract to read it (request.ts `RoundPlan.slotReader`).
 */
export const roundQueries = (tokens: readonly string[], permissions: readonly PermissionQuery[] = [], items: readonly ItemQuery[] = [], slotReader?: string): ReadQuery[] => [
  ...tokens.map((token): ReadQuery => ({ kind: 'balance', token })),
  ...permissions,
  ...items,
  ...(slotReader === undefined ? [] : [{ kind: 'slot' as const, reader: slotReader }]),
];

/**
 * Checks a provider's simulated block for a round that read `tokens`, `permissions` and `items` and reads it. Throws
 * Malformed when the answer breaks a rule. `soft`: tokens only an emitter's log nominated (not listed, no Transfer log):
 * one whose balance can't be read is left out (it may not be a token at all) instead of making the run unavailable. A
 * permission or an item that can't be read, before or after, is left out the same way: the log that named it then still
 * makes the run partial. Phase 4: an ERC-721 item's (or its approval's) failed read counts as "no owner" ("nobody")
 * only where the item's own logs explain it: before, when its first `Transfer` is a mint; after, when its last is a
 * burn. And an ERC-721 collection's own count (a soft emitter's balance) that the items read account for exactly is
 * moved from `deltas` to `counts`; one they don't stays in `deltas` (shown) and makes the run partial.
 *
 * D976 phase 5: an unavailable outcome says when the user's call caused it (`cause: 'transaction'`): an ERC-1155 log
 * naming the user out of its standard shape; a token whose balance can't be read that this provider's own logs of the
 * call nominated (in `tokens`, not in `unnominated`, not `soft`), or that the call left unreadable (read before it,
 * not after). `unnominated` (default: every token) is Journear's listed tokens and those only the other provider's logs
 * nominated: one that can't be read even before the call is the chain's or a provider's doing, not this call's.
 */
export function readRound(
  sim: SimBlock,
  plan: RoundPlan,
  tokens: readonly string[],
  soft: ReadonlySet<string> = new Set(),
  permissions: readonly PermissionQuery[] = [],
  items: readonly ItemQuery[] = [],
  unnominated: ReadonlySet<string> = new Set(tokens),
): RoundOutcome {
  const b = simulatedBlock(plan);
  if (sim.number !== b.number || sim.timestamp !== b.timestamp || sim.gasLimit !== b.gasLimit || sim.baseFee !== b.baseFee || sim.miner !== b.feeRecipient) {
    malformed('simulated block');
  }
  // SLOTNUM (EIP-7843) can't be overridden. On a chain marked as having slot numbers (limits.ts), where the base block
  // has one (either provider's word: source.ts), the simulated block must have the next slot's: a node that left it out,
  // at zero or at the base block's is refused, here in the block the provider returned and below in what a contract
  // read. A base block without one (the last block before the upgrade, or both providers leaving it out): nothing to
  // compare with.
  const slot = plan.slotNumbers === true && plan.base.slotNumber !== undefined ? plan.base.slotNumber + 1n : null;
  if (slot !== null && sim.slotNumber !== slot) malformed('simulated slot number');
  const [first, user, last] = sim.calls;
  if (!first || !user || !last) return malformed('calls');
  // The reads can't fail, log or be refused: they are ours.
  if (!first.ok || !last.ok || first.logs.length > 0 || last.logs.length > 0) malformed('reader call');
  const queries = roundQueries(tokens, permissions, items, plan.slotReader);
  const before = parseReading(first.returnData, queries, plan.family);
  const after = parseReading(last.returnData, queries, plan.family);
  if (!before || !after) return malformed('reader output');
  if (checkReading(before, plan) === 'chain' || checkReading(after, plan) === 'chain') return { kind: 'unavailable', why: 'chain' };
  if (before.blobBaseFee !== after.blobBaseFee) malformed('reader: blob base fee changed');
  // The last query, before and after the user's call. A failed one (the opcode missing) or none asked is refused too.
  if (slot !== null) {
    const slotAt = tokens.length + permissions.length + items.length;
    if (before.answers[slotAt]?.[0] !== slot || after.answers[slotAt]?.[0] !== slot) malformed('reader: slot number');
  }

  if (!user.ok) {
    const outOfGas = /out of gas/iu.test(user.errorMessage ?? '') || (user.gasUsed === plan.tx.gasLimit && user.returnData === '0x');
    const reason = outOfGas ? undefined : revertReason(user.returnData);
    return { kind: 'failed', why: outOfGas ? 'out_of_gas' : 'revert', ...(reason === undefined ? {} : { reason }) };
  }
  // On Sonic a call that ran is charged at least the intrinsic 21,000 plus a tenth of the rest of its limit. Less: the
  // provider didn't apply the chain's unused-gas charge, and the fee would be too low; if both providers dropped it they
  // would agree on that low fee, so one answer alone is malformed.
  if (plan.family === 'sonic' && (plan.tx.gasLimit < 21_000n || user.gasUsed < chargedGas('sonic', 21_000n, plan.tx.gasLimit))) malformed('gas used under the unused-gas charge');
  // An ERC-1155 log moving the user's items that can't be read item by item: nothing is shown beside it (the security
  // review of PR 419). Malformed: unavailable; more ids than the cap: too many (source.ts, each provider's own).
  const blocked = unreadableItems(user.logs, plan.user);
  if (blocked === 'malformed') return { kind: 'unavailable', why: 'malformed', cause: 'transaction' };
  // A listed or Transfer-nominated token we can't read is a movement we can't measure: nothing is shown rather than a
  // partial list. An emitter we can't read is left out: the log that nominated it already makes the run partial.
  const balance = (r: Reading, i: number) => r.answers[i]?.[0] ?? null;
  const unread = (i: number) => balance(before, i) === null || balance(after, i) === null;
  const firmUnread = tokens.flatMap((t, i) => (unread(i) && !soft.has(t) ? [i] : []));
  if (firmUnread.length > 0) {
    // The user's call's doing only when every such token is one its logs nominated here, or one it left unreadable.
    const byCall = firmUnread.every((i) => !unnominated.has(tokens[i] as string) || (balance(before, i) !== null && balance(after, i) === null));
    return { kind: 'unavailable', why: 'unsupported', ...(byCall ? { cause: 'transaction' as const } : {}) };
  }
  // Each ERC-721 item's first and last Transfer: a failed read is "no owner" only on the side they explain.
  const history = itemHistory(user.logs);
  const historyOf = (collection: string, id: bigint) => history.get(itemKey({ kind: 'owner', collection, id }));
  const changes: PermissionChange[] = [];
  const read = new Map<string, PermissionAfter>();
  permissions.forEach((q, j) => {
    const i = tokens.length + j;
    let was = permissionValue(q, before.answers[i] ?? null);
    let now = permissionValue(q, after.answers[i] ?? null);
    if (q.kind === 'item_approval') {
      const h = historyOf(q.collection, q.id);
      if (was === null && h?.mint === true) was = { approved: null };
      if (now === null && h?.burn === true) now = { approved: null };
    }
    if (was === null || now === null) return;
    read.set(permissionKey(q), now);
    changes.push(permissionChange(q, was, now));
  });
  const itemChanges: ItemChange[] = [];
  const itemRead = new Map<string, ItemAfter>();
  items.forEach((q, j) => {
    const i = tokens.length + permissions.length + j;
    const a = before.answers[i]?.[0];
    const z = after.answers[i]?.[0];
    if (q.kind === 'held') {
      if (a === undefined || z === undefined) return;
      itemRead.set(itemKey(q), { kind: 'held', change: z - a });
      itemChanges.push({ kind: 'erc1155', collection: checksum(q.collection), id: q.id, before: a, after: z });
      return;
    }
    const h = historyOf(q.collection, q.id);
    // undefined: failed (or not an address); null: no owner.
    let was = a === undefined ? undefined : addressWord(a);
    let now = z === undefined ? undefined : addressWord(z);
    if (was === undefined && h?.mint === true) was = null;
    if (now === undefined && h?.burn === true) now = null;
    if (was === undefined || now === undefined) return;
    itemRead.set(itemKey(q), { kind: 'owner', owner: now });
    itemChanges.push({ kind: 'erc721', collection: checksum(q.collection), id: q.id, before: checksumOrNull(was), after: checksumOrNull(now), mineBefore: was === plan.user, mineAfter: now === plan.user });
  });
  // The coin and each token read; an ERC-721 collection's own count (an emitter's balance, never a Transfer-nominated
  // or listed token's) that its items account for exactly is a count, not a row (the design's 1.5).
  const own721 = new Set(erc721Collections(user.logs, plan.user));
  const transferred = new Set(nominateTokens(user.logs, plan.user));
  const deltas: AssetDelta[] = [{ asset: { kind: 'native' }, before: before.native, after: after.native }];
  const counts: CountChange[] = [];
  let countUnaccounted = false;
  tokens.forEach((t, i) => {
    if (unread(i)) return;
    const was = balance(before, i) as bigint;
    const now = balance(after, i) as bigint;
    if (soft.has(t) && own721.has(t) && !transferred.has(t)) {
      const net = itemChanges.reduce((n, c) => (c.kind === 'erc721' && c.collection.toLowerCase() === t ? n + (c.mineAfter ? 1n : 0n) - (c.mineBefore ? 1n : 0n) : n), 0n);
      if (now - was === net) {
        counts.push({ collection: checksum(t), before: was, after: now });
        return;
      }
      countUnaccounted = true;
    }
    deltas.push({ asset: { kind: 'erc20', token: checksum(t) }, before: was, after: now });
  });
  return {
    kind: 'ok',
    gasUsed: user.gasUsed,
    feePaidWei: user.gasUsed * effectiveGasPrice(plan.tx, b.baseFee),
    nominated: nominateTokens(user.logs, plan.user),
    emitters: nominateEmitters(user.logs, plan.user),
    named: nominatePermissions(user.logs, plan.user),
    namedItems: nominateItems(user.logs, plan.user),
    itemsOver: blocked === 'too_many',
    logsOther: unmeasuredChange(user.logs, plan.user),
    unmeasured: countUnaccounted || unmeasuredChange(user.logs, plan.user, read, b.timestamp, itemRead, harmlessLogs(user.logs, plan, tokens, (i) => (unread(i) ? null : [balance(before, i) as bigint, balance(after, i) as bigint]))),
    deltas,
    permissions: changes,
    items: itemChanges,
    counts,
  };
}

/**
 * D1101: the logs of the chain's pinned harmless notes (harmless-notes.ts) that count as measured: for each pinned
 * contract, every log it wrote naming the user must be its exact note (the pinned topic, two topics, the user as the
 * second, one data word), and the user's balance of that contract, read before and after the call, must have risen by
 * exactly the notes' amounts (more than 0). Otherwise none of its logs count, and the run stays partial.
 */
export function harmlessLogs(logs: readonly SimLog[], plan: Pick<RoundPlan, 'user' | 'notes'>, tokens: readonly string[], read: (i: number) => readonly [bigint, bigint] | null): Set<SimLog> {
  const out = new Set<SimLog>();
  const me = `0x${plan.user.slice(2).toLowerCase().padStart(64, '0')}`;
  for (const n of plan.notes ?? []) {
    const i = tokens.indexOf(n.address);
    const r = i < 0 ? null : read(i);
    if (r === null) continue;
    const mine = logs.filter((l) => l.address === n.address && l.topics.slice(1).includes(me));
    if (mine.length === 0) continue;
    if (!mine.every((l) => l.topics.length === 2 && l.topics[0] === n.topic && l.topics[1] === me && /^0x[0-9a-f]{64}$/u.test(l.data))) continue;
    const sum = mine.reduce((t, l) => t + BigInt(l.data), 0n);
    if (sum > 0n && r[1] - r[0] === sum) for (const l of mine) out.add(l);
  }
  return out;
}

/**
 * A JSON-RPC error to a round, for `user` (lowercase). "Short of funds" when the provider's message names the user's
 * address (geth does: "... address 0x… have … want …"); without it (the spec's and anvil's texts) the error doesn't say
 * which call failed (a read could be short too if a provider charged something the engine doesn't model, an L1 data
 * fee), so it is only `maybe_short`: source.ts then reads the user's coin to decide (D976 phase 3). Intrinsic gas can
 * only be the user's call (the reads' gas is ample). Everything else means nothing can be said.
 */
export function classifyError(e: RpcError, user: string): RoundOutcome {
  const m = e.message;
  const isFunds = e.code === -38014 || ((e.code === -32000 || e.code === -32003) && /insufficient funds/iu.test(m));
  if (isFunds) return namesAddress(m, user) ? { kind: 'failed', why: 'insufficient_funds' } : { kind: 'maybe_short' };
  if (e.code === -38013 || ((e.code === -32000 || e.code === -32003) && /intrinsic gas/iu.test(m))) return { kind: 'failed', why: 'out_of_gas' };
  if (e.code === -32601 || e.code === -32602) return { kind: 'unavailable', why: 'unsupported' };
  return { kind: 'unavailable', why: 'refused' };
}

/** Whether `message` names `address` as a whole `0x` + 40 hex token, case aside. */
function namesAddress(message: string, address: string): boolean {
  const want = address.toLowerCase();
  return (message.match(/0x[0-9a-fA-F]+/gu) ?? []).some((h) => h.length === 42 && h.toLowerCase() === want);
}
