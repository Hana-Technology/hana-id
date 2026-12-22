// What an exact "What changes" card promises, in smallest units, and whether a test run did more (D976 phase 5: the
// test run double-checks windows whose card already says exactly what moves). The card's own amounts are display text
// ("about 0.1"), so they can't be compared: the promise is read again here from the same decoded transaction the card
// was read from (its value, its call's arguments), and only kept when it pairs one to one with the card's rows
// (direction, what, and who to). A card of any other shape has no promise, so no double-check: never a guess.
//
// The shapes, all of an ordinary EVM transaction (decode/summary.ts `exactMovement` and `evmCallMovements`):
//   - coin sent to an address with no data: at most that much coin leaves (beyond the network fee);
//   - a token's `transfer`, or its `transferFrom` from the user's own account: at most that much of it leaves;
//   - a token's `approve` or `increaseAllowance`: that spender may take at most the amount (`increaseAllowance`: at
//     most what it could before plus the amount), or anything when the card says "No limit";
//   - `setApprovalForAll(…, true)`: that operator may take every item of that collection;
//   - a collectible's `safeTransferFrom` (ERC-721 or ERC-1155) or `safeBatchTransferFrom`: at most that many of each
//     item leave.
// Anything else the test run shows leaving (any other coin, token or item, or more of one) is "more leaving"; any other
// permission given or enlarged (any other token, spender or operator, any Permit2 allowance, a single item's approval,
// or a larger amount) is "more allowed". Fewer outflows, more inflows and permissions made smaller add nothing. Amounts
// are compared exactly (no tolerance): a listed token whose balance moves by itself (a rebasing token) would misfire,
// and none is listed (known-tokens.ts).
import type { DecodedApproval } from '../decode/request.ts';
import type { AbiValue } from '../decode/abi.ts';
import type { ApprovalSummary, SummaryMovement } from '../decode/summary.ts';
import type { PreviewRun } from './types.ts';

/** One row of an exact card, as raw values. Addresses lowercase. */
export type CardPromise =
  | { readonly kind: 'coin_out'; readonly units: bigint; readonly to: string }
  | { readonly kind: 'token_out'; readonly token: string; readonly units: bigint; readonly to: string }
  | { readonly kind: 'item_out'; readonly collection: string; readonly id: bigint; readonly units: bigint; readonly to: string; readonly standard: 'erc721' | 'erc1155' }
  /** `further`: `increaseAllowance` (adds to what the spender may already take). `noLimit`: the card says "No limit". */
  | { readonly kind: 'allowance'; readonly token: string; readonly spender: string; readonly units: bigint; readonly further: boolean; readonly noLimit: boolean }
  | { readonly kind: 'operator'; readonly collection: string; readonly operator: string };

/** What a test run showed beyond the card's promise: more leaving, more allowed (each a red line on the window). */
export interface CardMismatch {
  readonly moreLeaving: boolean;
  readonly moreAllowed: boolean;
}

const lower = (a: string): string => a.toLowerCase();
const addr = (v: AbiValue | undefined): string | null => (v?.kind === 'address' ? lower(v.value) : null);
const uint = (v: AbiValue | undefined): bigint | null => (v?.kind === 'uint' ? v.value : null);
const bool = (v: AbiValue | undefined): boolean | null => (v?.kind === 'bool' ? v.value : null);

/**
 * The card's rows as raw promises, read from the decoded transaction alone, in the order the card lists them; null for
 * a transaction whose card isn't one of the shapes above (or that would have none). The card itself decides whether
 * the shape applies (which contracts it reads, whose account): `cardPromise` pairs the two.
 */
export function cardPromises(decoded: DecodedApproval): CardPromise[] | null {
  if (decoded.kind !== 'evm_tx') return null;
  const tx = decoded.tx;
  if (tx.to === null) return null;
  const to = lower(tx.to);
  if (tx.data === '0x') return tx.value > 0n ? [{ kind: 'coin_out', units: tx.value, to }] : null;
  // Coin sent with a call: an "and maybe more" card or none (the estimate's windows), never an exact one.
  if (tx.value !== 0n || tx.call === null) return null;
  const a = tx.call.args;
  switch (tx.call.signature) {
    case 'transfer(address,uint256)': {
      const recipient = addr(a[0]);
      const amount = uint(a[1]);
      return recipient === null || amount === null || amount === 0n ? null : [{ kind: 'token_out', token: to, units: amount, to: recipient }];
    }
    case 'transferFrom(address,address,uint256)': {
      const recipient = addr(a[1]);
      const amount = uint(a[2]);
      return addr(a[0]) === null || recipient === null || amount === null || amount === 0n ? null : [{ kind: 'token_out', token: to, units: amount, to: recipient }];
    }
    case 'approve(address,uint256)':
    case 'increaseAllowance(address,uint256)': {
      const spender = addr(a[0]);
      const amount = uint(a[1]);
      return spender === null || amount === null || amount === 0n ? null : [{ kind: 'allowance', token: to, spender, units: amount, further: tx.call.signature.startsWith('increase'), noLimit: false }];
    }
    case 'setApprovalForAll(address,bool)': {
      const operator = addr(a[0]);
      return operator === null || bool(a[1]) !== true ? null : [{ kind: 'operator', collection: to, operator }];
    }
    case 'safeTransferFrom(address,address,uint256)':
    case 'safeTransferFrom(address,address,uint256,bytes)':
    case 'safeTransferFrom(address,address,uint256,uint256,bytes)': {
      const recipient = addr(a[1]);
      const id = uint(a[2]);
      // The 3- and 4-argument forms are ERC-721's (one item); the 5-argument form is ERC-1155's (a count).
      const erc1155 = tx.call.signature.includes('uint256,uint256');
      const n = erc1155 ? uint(a[3]) : 1n;
      return addr(a[0]) === null || recipient === null || id === null || n === null || n === 0n ? null : [{ kind: 'item_out', collection: to, id, units: n, to: recipient, standard: erc1155 ? 'erc1155' : 'erc721' }];
    }
    case 'safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)': {
      const recipient = addr(a[1]);
      const ids = a[2]?.kind === 'array' ? a[2].items.map(uint) : [];
      const amounts = a[3]?.kind === 'array' ? a[3].items.map(uint) : [];
      if (addr(a[0]) === null || recipient === null || ids.length === 0 || ids.length !== amounts.length) return null;
      const out: CardPromise[] = [];
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const n = amounts[i];
        if (id === null || id === undefined || n === null || n === undefined || n === 0n) return null;
        out.push({ kind: 'item_out', collection: to, id, units: n, to: recipient, standard: 'erc1155' });
      }
      return out;
    }
    default:
      return null;
  }
}

/** Whether a card row is exactly the promise (direction, what, who), with nothing on it the promise doesn't model. */
function pairs(m: SummaryMovement, p: CardPromise): boolean {
  if (m.chain !== 'evm' || m.basis !== 'exact' || m.maybeMore || m.bound || m.once || m.network !== undefined || m.counterpartyName !== undefined) return false;
  const who = lower(m.counterparty);
  const t = m.token;
  switch (p.kind) {
    case 'coin_out':
      return m.direction === 'out' && t.kind === 'native' && !m.program && !m.noLimit && !m.further && who === p.to;
    case 'token_out':
      return m.direction === 'out' && (t.kind === 'listed' || t.kind === 'unlisted') && lower(t.id) === p.token && !m.program && !m.noLimit && !m.further && who === p.to;
    case 'item_out':
      return m.direction === 'out' && t.kind === 'collectible' && lower(t.id) === p.collection && t.item === p.id.toString() && !m.program && !m.noLimit && !m.further && who === p.to;
    case 'allowance':
      return m.direction === 'allow' && (t.kind === 'listed' || t.kind === 'unlisted') && lower(t.id) === p.token && !m.program && (m.further === true) === p.further && who === p.spender;
    case 'operator':
      return m.direction === 'allow' && t.kind === 'collectible' && lower(t.id) === p.collection && t.item === null && m.noLimit === true && !m.program && !m.further && who === p.operator;
  }
}

/**
 * The promise of the window's exact card: the card's rows as raw values, when every row pairs one to one, in order,
 * with what the transaction says (`cardPromises`); an allowance takes the card's "No limit". Null otherwise (no card,
 * an "and maybe more" card, a reviewed program's card, any shape not modelled): no double-check.
 */
export function cardPromise(summary: ApprovalSummary, decoded: DecodedApproval): readonly CardPromise[] | null {
  // A Sodax call in the mainnet demo: its card says exactly what leaves.
  if (summary.takes !== undefined && decoded.kind === 'evm_tx' && decoded.tx.to !== null) {
    const to = lower(decoded.tx.to);
    return summary.takes.map((t) => (t.token === null ? { kind: 'coin_out', units: t.units, to } : { kind: 'token_out', token: lower(t.token), units: t.units, to }));
  }
  const rows = summary.movements;
  if (rows === undefined || rows.length === 0 || summary.reviewed === true) return null;
  const promised = cardPromises(decoded);
  if (promised === null || promised.length !== rows.length) return null;
  const out: CardPromise[] = [];
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i] as SummaryMovement;
    const p = promised[i] as CardPromise;
    if (!pairs(m, p)) return null;
    out.push(p.kind === 'allowance' ? { ...p, noLimit: m.noLimit === true } : p);
  }
  return out;
}

const itemKey = (collection: string, id: bigint): string => `${lower(collection)}:${id}`;
const allowKey = (token: string, spender: string): string => `${lower(token)}:${lower(spender)}`;
const add = (m: Map<string, bigint>, k: string, n: bigint) => m.set(k, (m.get(k) ?? 0n) + n);

/**
 * Whether a successful run (both providers agreeing) did more than the card promises, from its raw readings (never
 * the view's rows): what left the user's account (the coin apart from the fee the run charged, each token, each
 * collectible item) against what the card lets leave, and every permission the run read that it gives or enlarges
 * against the card's. Fewer outflows, more inflows and smaller permissions add nothing.
 */
export function cardMismatch(promise: readonly CardPromise[], run: Extract<PreviewRun, { kind: 'ok' | 'partial' }>): CardMismatch {
  let coin = 0n;
  const tokens = new Map<string, bigint>();
  const items = new Map<string, bigint>();
  // An ERC-721 collection's own count (`balanceOf(user)`, read when its log named it) may fall by 1 for each item the
  // card sends whose owner the run couldn't read (a partial run, the item absent from its items), the count then left
  // a delta: no false red for the honest send (the security review of PR 455 and its re-review). Never for an item the
  // run read (it speaks for itself), never for ERC-1155 (its "count" is no item count), never by more.
  const byCollection = new Map<string, bigint>();
  const readItems = new Set(run.items.map((i) => itemKey(i.collection, i.id)));
  const allowances = new Map<string, Extract<CardPromise, { kind: 'allowance' }>>();
  const operators = new Set<string>();
  for (const p of promise) {
    if (p.kind === 'coin_out') coin += p.units;
    else if (p.kind === 'token_out') add(tokens, lower(p.token), p.units);
    else if (p.kind === 'item_out') {
      add(items, itemKey(p.collection, p.id), p.units);
      if (run.kind === 'partial' && p.standard === 'erc721' && !readItems.has(itemKey(p.collection, p.id))) add(byCollection, lower(p.collection), 1n);
    }
    else if (p.kind === 'allowance') allowances.set(allowKey(p.token, p.spender), p);
    else operators.add(allowKey(p.collection, p.operator));
  }

  let moreLeaving = false;
  for (const d of run.deltas) {
    // The coin's reading includes the fee the run charged: only what left beyond it counts.
    const left = d.asset.kind === 'native' ? d.before - d.after - run.feePaidWei : d.before - d.after;
    const may = d.asset.kind === 'native' ? coin : (tokens.get(lower(d.asset.token)) ?? 0n) + (byCollection.get(lower(d.asset.token)) ?? 0n);
    if (left > may) moreLeaving = true;
  }
  for (const i of run.items) {
    const left = i.kind === 'erc1155' ? i.before - i.after : i.mineBefore && !i.mineAfter ? 1n : 0n;
    if (left > (items.get(itemKey(i.collection, i.id)) ?? 0n)) moreLeaving = true;
  }

  let moreAllowed = false;
  for (const p of run.permissions) {
    switch (p.kind) {
      case 'erc20_allowance': {
        if (p.after <= p.before) break;
        const card = allowances.get(allowKey(p.token, p.spender));
        if (!card) moreAllowed = true;
        else if (!card.noLimit && p.after > (card.further ? p.before + card.units : card.units)) moreAllowed = true;
        break;
      }
      case 'operator':
        if (!p.before && p.after && !operators.has(allowKey(p.collection, p.operator))) moreAllowed = true;
        break;
      case 'permit2_allowance':
        // The card names no Permit2 allowance: one given, larger or lasting longer is more.
        if (p.after.amount > 0n && (p.after.amount > p.before.amount || p.after.expiration > p.before.expiration)) moreAllowed = true;
        break;
      case 'item_approval':
        // Nor a single item's approval: one given to someone new is more.
        if (p.after !== null && lower(p.after) !== (p.before === null ? null : lower(p.before))) moreAllowed = true;
        break;
    }
  }
  return { moreLeaving, moreAllowed };
}
