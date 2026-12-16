// Two providers must agree (decision 3 of D976). Each provider's run is reduced to a PreviewRun on its own; this pure
// function combines the two:
//
//   - either one unavailable (or both)      unavailable: one answer alone is never shown; the transaction's doing
//                                            (`cause`, phase 5) only when both say so
//   - either one "disagree"                  disagree
//   - different kinds (fails vs succeeds)    disagree
//   - different base blocks                  disagree (the engine gives both the same one; a provider that ran
//                                            another can't be compared)
//   - both fail                              would fail (the reason kept only when both give the same)
//   - both too many                          too many
//   - both succeed (both complete, or both   the run, only if gas, fee, every balance, every permission, every
//     partial)                               collectible item and every collection count (phase 4) before and after
//                                            are exactly equal for exactly the same assets, permissions, items and
//                                            counts; otherwise disagree. One complete and one partial: disagree
//                                            (their logs differ)
import type { AssetDelta, CountChange, ItemChange, PermissionChange, PreviewRun } from './types.ts';

const assetKey = (d: AssetDelta): string => (d.asset.kind === 'native' ? 'native' : `erc20:${d.asset.token.toLowerCase()}`);

/** Whether two lists hold exactly the same assets with exactly the same balances (order aside, no repeats). */
export function sameDeltas(a: readonly AssetDelta[], b: readonly AssetDelta[]): boolean {
  if (a.length !== b.length) return false;
  const left = new Map(a.map((d) => [assetKey(d), d]));
  if (left.size !== a.length) return false;
  const seen = new Set<string>();
  for (const d of b) {
    const k = assetKey(d);
    const other = left.get(k);
    if (!other || seen.has(k) || other.before !== d.before || other.after !== d.after) return false;
    seen.add(k);
  }
  return true;
}

const permissionKey = (p: PermissionChange): string =>
  p.kind === 'operator'
    ? `operator:${p.collection.toLowerCase()}:${p.operator.toLowerCase()}`
    : p.kind === 'item_approval'
      ? `item_approval:${p.collection.toLowerCase()}:${p.id}`
      : `${p.kind}:${p.token.toLowerCase()}:${p.spender.toLowerCase()}`;

const lower = (a: string | null): string => (a === null ? 'null' : a.toLowerCase());

/** A permission's two readings as one comparable string. */
const permissionValues = (p: PermissionChange): string =>
  p.kind === 'permit2_allowance'
    ? `${p.before.amount}/${p.before.expiration}>${p.after.amount}/${p.after.expiration}`
    : p.kind === 'item_approval'
      ? `${lower(p.before)}>${lower(p.after)}`
      : `${String(p.before)}>${String(p.after)}`;

/** Whether two lists hold exactly the same entries (by `key`) with exactly the same readings (`values`), order aside, no repeats. */
function sameBy<T>(a: readonly T[], b: readonly T[], key: (x: T) => string, values: (x: T) => string): boolean {
  if (a.length !== b.length) return false;
  const left = new Map(a.map((x) => [key(x), values(x)]));
  if (left.size !== a.length) return false;
  const seen = new Set<string>();
  for (const x of b) {
    const k = key(x);
    if (seen.has(k) || left.get(k) !== values(x)) return false;
    seen.add(k);
  }
  return true;
}

/** Whether two lists hold exactly the same permissions with exactly the same readings (order aside, no repeats). */
export const samePermissions = (a: readonly PermissionChange[], b: readonly PermissionChange[]): boolean => sameBy(a, b, permissionKey, permissionValues);

/**
 * Whether two lists hold exactly the same collectible items (collection, standard, id) with exactly the same readings
 * (owners, whether they are the user's, counts), order aside, no repeats (phase 4).
 */
export const sameItems = (a: readonly ItemChange[], b: readonly ItemChange[]): boolean =>
  sameBy(
    a,
    b,
    (i) => `${i.kind}:${i.collection.toLowerCase()}:${i.id}`,
    (i) => (i.kind === 'erc721' ? `${lower(i.before)}/${String(i.mineBefore)}>${lower(i.after)}/${String(i.mineAfter)}` : `${i.before}>${i.after}`),
  );

/** Whether two lists hold exactly the same collections' counts, order aside, no repeats (phase 4). */
export const sameCounts = (a: readonly CountChange[], b: readonly CountChange[]): boolean =>
  sameBy(
    a,
    b,
    (c) => c.collection.toLowerCase(),
    (c) => `${c.before}>${c.after}`,
  );

/** The two providers' runs, combined. Pure; never throws. */
export function agreeRuns(a: PreviewRun, b: PreviewRun): PreviewRun {
  if (a.kind === 'unavailable' || b.kind === 'unavailable') {
    const first = (a.kind === 'unavailable' ? a : b) as Extract<PreviewRun, { kind: 'unavailable' }>;
    if (first.cause === undefined) return first;
    const bothSay = a.kind === 'unavailable' && b.kind === 'unavailable' && a.cause === first.cause && b.cause === first.cause;
    return bothSay ? first : { kind: 'unavailable', why: first.why };
  }
  if (a.kind === 'disagree' || b.kind === 'disagree') return { kind: 'disagree' };
  if (a.kind !== b.kind || a.baseBlock !== b.baseBlock) return { kind: 'disagree' };
  if (a.kind === 'reverted' && b.kind === 'reverted') {
    const why = a.why === b.why ? a.why : 'revert';
    const reason = a.reason !== undefined && a.reason === b.reason ? a.reason : undefined;
    return { kind: 'reverted', baseBlock: a.baseBlock, why, ...(reason === undefined ? {} : { reason }) };
  }
  if (a.kind === 'too_many') return a;
  if ((a.kind === 'ok' && b.kind === 'ok') || (a.kind === 'partial' && b.kind === 'partial')) {
    return a.gasUsed === b.gasUsed &&
      a.feePaidWei === b.feePaidWei &&
      sameDeltas(a.deltas, b.deltas) &&
      samePermissions(a.permissions, b.permissions) &&
      sameItems(a.items, b.items) &&
      sameCounts(a.counts, b.counts)
      ? a
      : { kind: 'disagree' };
  }
  return { kind: 'disagree' };
}
