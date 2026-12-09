// Two providers must agree (decision 3 of D976). Each provider's run is reduced to a PreviewRun on its own; this pure
// function combines the two:
//
//   - either one unavailable (or both)      unavailable: one answer alone is never shown
//   - either one "disagree"                  disagree
//   - different kinds (fails vs succeeds)    disagree
//   - different base blocks                  disagree (the engine gives both the same one; a provider that ran
//                                            another can't be compared)
//   - both fail                              would fail (the reason kept only when both give the same)
//   - both too many                          too many
//   - both succeed (both complete, or both   the run, only if gas, fee, every balance and every permission before
//     partial)                               and after are exactly equal for exactly the same assets and
//                                            permissions; otherwise disagree. One complete and one partial:
//                                            disagree (their logs differ)
import type { AssetDelta, PermissionChange, PreviewRun } from './types.ts';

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
  p.kind === 'operator' ? `operator:${p.collection.toLowerCase()}:${p.operator.toLowerCase()}` : `${p.kind}:${p.token.toLowerCase()}:${p.spender.toLowerCase()}`;

/** A permission's two readings as one comparable string. */
const permissionValues = (p: PermissionChange): string =>
  p.kind === 'permit2_allowance' ? `${p.before.amount}/${p.before.expiration}>${p.after.amount}/${p.after.expiration}` : `${String(p.before)}>${String(p.after)}`;

/** Whether two lists hold exactly the same permissions with exactly the same readings (order aside, no repeats). */
export function samePermissions(a: readonly PermissionChange[], b: readonly PermissionChange[]): boolean {
  if (a.length !== b.length) return false;
  const left = new Map(a.map((p) => [permissionKey(p), permissionValues(p)]));
  if (left.size !== a.length) return false;
  const seen = new Set<string>();
  for (const p of b) {
    const k = permissionKey(p);
    if (seen.has(k) || left.get(k) !== permissionValues(p)) return false;
    seen.add(k);
  }
  return true;
}

/** The two providers' runs, combined. Pure; never throws. */
export function agreeRuns(a: PreviewRun, b: PreviewRun): PreviewRun {
  if (a.kind === 'unavailable') return a;
  if (b.kind === 'unavailable') return b;
  if (a.kind === 'disagree' || b.kind === 'disagree') return { kind: 'disagree' };
  if (a.kind !== b.kind || a.baseBlock !== b.baseBlock) return { kind: 'disagree' };
  if (a.kind === 'reverted' && b.kind === 'reverted') {
    const why = a.why === b.why ? a.why : 'revert';
    const reason = a.reason !== undefined && a.reason === b.reason ? a.reason : undefined;
    return { kind: 'reverted', baseBlock: a.baseBlock, why, ...(reason === undefined ? {} : { reason }) };
  }
  if (a.kind === 'too_many') return a;
  if ((a.kind === 'ok' && b.kind === 'ok') || (a.kind === 'partial' && b.kind === 'partial')) {
    return a.gasUsed === b.gasUsed && a.feePaidWei === b.feePaidWei && sameDeltas(a.deltas, b.deltas) && samePermissions(a.permissions, b.permissions) ? a : { kind: 'disagree' };
  }
  return { kind: 'disagree' };
}
