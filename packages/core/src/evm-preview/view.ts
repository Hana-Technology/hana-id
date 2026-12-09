// What a run lets the window show, as data: estimated rows and line CODES. No wording here: the sentences are the
// window's (phase 2, packages/web src/auth/preview/render-preview.ts PREVIEW_TEXT), shown to the Tech Lead before
// they ship. The rules (each one a test):
//
//   - Rows only from a successful run that two providers agreed on, and every coin and ERC-20 balance it read and
//     changed (apart from the network fee) is a row: never a silent drop. The engine reads only those balances and
//     the permissions the run's logs named (phase 3), so:
//   - Every permission the run read that it gives or enlarges (an allowance or a Permit2 allowance now above what it
//     was, or lasting longer; a collection operator switched on) is a "You allow" row naming who may take it; one
//     made smaller, ended or unchanged is none (it gives nothing new).
//   - A call whose effect may not be only a balance (an allowance, an operator, a permit, Permit2, a transfer of a
//     collectible or of a token Journear can't tell from one: by its selector) is previewed like any other, and its
//     view is always partial: "nothing found" there could be false. Skipping it instead would let any contract opt out
//     of the preview by naming its entry point `transferFrom` (the re-review of PR 230).
//   - A run whose logs show a change the engine may not have measured (`partial`): its rows, and a warning that not
//     every change was measured; never "nothing found".
//   - A view says whether it is complete (`complete`), and its rows carry the same flag, so a renderer that shows the
//     rows and drops the lines can't present a partial run's rows as all there is (the types keep them apart).
//   - Every row is an estimate (`basis: 'estimate'`), a type of its own that can't be put among the exact rows
//     (`SummaryMovement`, `basis: 'exact'`), and the summary is never changed (it is only read).
//   - A failure is never "nothing found": "nothing found" only for a complete successful run with no change.
//   - Would fail: a warning and no rows. Disagree: a warning and no rows. Too many: a warning and no rows.
//     Unavailable: a quiet line and no rows.
//   - More leaving than the exact card says (a "maybe more" card: coin sent with a call Journear can't read): a
//     danger line, first. A permission given beside such a card, which names none: a danger line too (phase 3; the
//     design's rule R7). Fewer outflows or more inflows add nothing.
//   - Lines in order: danger, warning, quiet.
//
// Token names: only from Journear's list for that chain and contract; any other token is "unlisted" by its contract.
import type { DecodedApproval } from '../decode/request.ts';
import { PINNED_UNLIMITED_WHOLE, PRACTICALLY_UNLIMITED, type ApprovalSummary } from '../decode/summary.ts';
import { KNOWN_TOKENS, type KnownTokenList, knownToken } from '../known-tokens.ts';
import { evmChainInfo } from '../networks.ts';
import { isPreviewChain } from './limits.ts';
import type { AssetDelta, PermissionChange, PreviewFailWhy, PreviewRun } from './types.ts';

/** The coin's decimals on every EVM chain. */
const NATIVE_DECIMALS = 18;

/** One estimated change to the user's balances. Never an exact row: it has no counterparty and no display text. */
export interface EstimatedMovement {
  /** Whether the run it came from measured every change it could see (its view's `complete`). */
  readonly complete: boolean;
  readonly basis: 'estimate';
  readonly direction: 'out' | 'in';
  readonly chain: 'evm';
  readonly token:
    | { readonly kind: 'native'; readonly symbol: string; readonly decimals: number }
    | { readonly kind: 'listed'; readonly symbol: string; readonly id: string; readonly decimals: number }
    | { readonly kind: 'unlisted'; readonly id: string };
  /** How much, in the token's smallest units: always above zero. */
  readonly units: bigint;
}

/**
 * One estimated permission the run gives or enlarges (D976 phase 3): "You allow". Never an exact row. `spender` is who
 * may take (the spender, or the collection's operator): the address the log named, whose permission was then read from
 * the contract's own state.
 */
export interface EstimatedPermission {
  readonly complete: boolean;
  readonly basis: 'estimate';
  readonly direction: 'allow';
  readonly chain: 'evm';
  /** The token's own allowance, an allowance through Permit2, or every item of a collection. */
  readonly via: 'token' | 'permit2' | 'collection';
  readonly token:
    | { readonly kind: 'listed'; readonly symbol: string; readonly id: string; readonly decimals: number }
    | { readonly kind: 'unlisted'; readonly id: string }
    | { readonly kind: 'collection'; readonly id: string };
  /** EIP-55. */
  readonly spender: string;
  /** Up to how much, in the token's smallest units (above zero); null: no practical limit, and always for a collection. */
  readonly units: bigint | null;
  /**
   * Permit2's: until when it can be used, seconds since 1970 (not shown; Approve's re-check compares it: review L2 of
   * PR 270). null for the others.
   */
  readonly expiration: bigint | null;
  /**
   * A token's own allowance on a token the user held none of, before or after (its balance read and 0 both times): the
   * kind an attacker can spray on worthless tokens, which the window may fold away past a few (review L3 of PR 270).
   * False when the balance wasn't read, and for Permit2 and collections.
   */
  readonly emptyBalance: boolean;
}

/** A permission of a complete run. */
export interface CompleteEstimatedPermission extends EstimatedPermission {
  readonly complete: true;
}

/** A permission of anything else. */
export interface PartialEstimatedPermission extends EstimatedPermission {
  readonly complete: false;
}

/** A line the window words (render-preview.ts PREVIEW_TEXT). */
export type PreviewLineCode =
  | 'loading'
  | 'unavailable'
  | 'nothing_found'
  | 'would_fail'
  | 'would_fail_funds'
  | 'disagree'
  | 'too_many'
  | 'not_measured'
  | 'more_leaving'
  | 'more_allowed';

export interface PreviewLine {
  readonly level: 'danger' | 'warning' | 'muted';
  readonly code: PreviewLineCode;
}

/** A row of a complete run: only these may be shown as all that changes. */
export interface CompleteEstimatedMovement extends EstimatedMovement {
  readonly complete: true;
}

/** A row of anything else (a partial run). */
export interface PartialEstimatedMovement extends EstimatedMovement {
  readonly complete: false;
}

interface ViewBase {
  readonly basis: 'estimate';
  readonly lines: readonly PreviewLine[];
  /** A failing contract's own words, for the folded details only. */
  readonly reason?: string;
}

/** The view of a complete successful run: every coin and token balance change found is a row, every permission given too. */
export interface CompletePreviewView extends ViewBase {
  readonly complete: true;
  readonly rows: readonly CompleteEstimatedMovement[];
  readonly permissions: readonly CompleteEstimatedPermission[];
}

/** Any other view: a partial run (rows, and not every change measured), a failure, a wait, or no preview. */
export interface PartialPreviewView extends ViewBase {
  readonly complete: false;
  readonly rows: readonly PartialEstimatedMovement[];
  readonly permissions: readonly PartialEstimatedPermission[];
}

export type PreviewView = CompletePreviewView | PartialPreviewView;

/** Nothing to show: the preview doesn't apply to this request. */
export const NO_PREVIEW: PreviewView = Object.freeze({ basis: 'estimate', complete: false, rows: Object.freeze([]), permissions: Object.freeze([]), lines: Object.freeze([]) });

const LEVEL_ORDER = { danger: 0, warning: 1, muted: 2 } as const;

/**
 * Selectors of calls whose effect may not be only a coin or ERC-20 balance the engine reads (their views are always
 * partial; the call is still previewed, since anything can be behind a name): ERC-20 and ERC-721
 * `approve`, `increaseAllowance`, `decreaseAllowance`, `setApprovalForAll`, ERC-2612 and DAI-style `permit`, Permit2's
 * `approve` and both `permit`s, `transferFrom` (ERC-20 or ERC-721: the calldata can't tell), ERC-721's two
 * `safeTransferFrom`s and ERC-1155's `safeTransferFrom` and `safeBatchTransferFrom`. keccak256 of the signatures
 * (test/evm-preview/review-230.test.ts encodes each call).
 */
const NOT_ONLY_A_BALANCE = new Set([
  '0x095ea7b3', // approve(address,uint256)
  '0x39509351', // increaseAllowance(address,uint256)
  '0xa457c2d7', // decreaseAllowance(address,uint256)
  '0xa22cb465', // setApprovalForAll(address,bool)
  '0xd505accf', // permit(address,address,uint256,uint256,uint8,bytes32,bytes32)
  '0x8fcbaf0c', // permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)
  '0x87517c45', // approve(address,address,uint160,uint48) (Permit2)
  '0x2b67b570', // permit(address,((address,uint160,uint48,uint48),address,uint256),bytes) (Permit2)
  '0x2a2d80d1', // permit(address,((address,uint160,uint48,uint48)[],address,uint256),bytes) (Permit2)
  '0x23b872dd', // transferFrom(address,address,uint256)
  '0x42842e0e', // safeTransferFrom(address,address,uint256)
  '0xb88d4fde', // safeTransferFrom(address,address,uint256,bytes)
  '0xf242432a', // safeTransferFrom(address,address,uint256,uint256,bytes)
  '0x2eb2c2d6', // safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)
]);

/** The call's selector, lowercase, from its data (the decoder's own field may be null for short data). */
const selectorOf = (data: string): string | null => (/^0x[0-9a-fA-F]{8}/u.test(data) ? data.slice(0, 10).toLowerCase() : null);

/** The exact card's shape the preview runs beside in phase 1: absent, or one coin row marked "and maybe more". */
function phaseOneCard(summary: ApprovalSummary): 'none' | 'maybe_more' | null {
  const m = summary.movements;
  if (m === undefined || m.length === 0) return 'none';
  const [only] = m;
  return m.length === 1 && only && only.maybeMore === true && only.direction === 'out' && only.token.kind === 'native' ? 'maybe_more' : null;
}

/**
 * Whether the window should try this request out (phase 1's rule): an ordinary EVM transaction to an existing
 * address, on a chain the engine covers and `chains` (the switch's list) names, whose exact card is absent or says
 * "and maybe more".
 */
export function previewWanted(summary: ApprovalSummary, decoded: DecodedApproval, chains: readonly number[]): boolean {
  if (!applies(decoded)) return false;
  if (!chains.includes(decoded.chainId)) return false;
  return phaseOneCard(summary) !== null;
}

/** An ordinary EVM transaction to an existing address on a chain the engine covers. */
function applies(decoded: DecodedApproval): decoded is Extract<DecodedApproval, { kind: 'evm_tx' }> {
  return decoded.kind === 'evm_tx' && decoded.tx.to !== null && isPreviewChain(decoded.chainId);
}

/** Whether the call's selector is one whose effect may not be only a balance (NOT_ONLY_A_BALANCE). */
function notOnlyABalance(decoded: Extract<DecodedApproval, { kind: 'evm_tx' }>): boolean {
  const selector = selectorOf(decoded.tx.data);
  return selector !== null && NOT_ONLY_A_BALANCE.has(selector);
}

const one = (level: PreviewLine['level'], code: PreviewLineCode): PreviewView => ({ basis: 'estimate', complete: false, rows: [], permissions: [], lines: [{ level, code }] });

/** Whether an allowance of `units` has no practical limit, as the exact card judges it (summary.ts `unlimited`). */
const noLimit = (units: bigint, decimals: number | null): boolean => units >= PRACTICALLY_UNLIMITED || (decimals !== null && units > PINNED_UNLIMITED_WHOLE * 10n ** BigInt(decimals));

/**
 * The permission as a "You allow" row when the run gives or enlarges it, else null: an allowance now above what it
 * was; a Permit2 allowance now above what it was or lasting longer (and above zero); a collection operator switched
 * on. One made smaller, ended or unchanged gives nothing new.
 */
function permissionRow(p: PermissionChange, chainId: number, complete: boolean, list: KnownTokenList, deltas: readonly AssetDelta[]): EstimatedPermission | null {
  const base = { basis: 'estimate', complete, direction: 'allow', chain: 'evm', expiration: null, emptyBalance: false } as const;
  if (p.kind === 'operator') {
    return !p.before && p.after ? { ...base, via: 'collection', token: { kind: 'collection', id: p.collection }, spender: p.operator, units: null } : null;
  }
  const entry = knownToken({ kind: 'evm', chainId }, p.token, list);
  const token: EstimatedPermission['token'] = entry && entry.kind === 'token' ? { kind: 'listed', symbol: entry.symbol, id: p.token, decimals: entry.decimals } : { kind: 'unlisted', id: p.token };
  const decimals = token.kind === 'listed' ? token.decimals : null;
  if (p.kind === 'erc20_allowance') {
    const held = deltas.find((d) => d.asset.kind === 'erc20' && d.asset.token.toLowerCase() === p.token.toLowerCase());
    const emptyBalance = held !== undefined && held.before === 0n && held.after === 0n;
    return p.after > p.before ? { ...base, emptyBalance, via: 'token', token, spender: p.spender, units: noLimit(p.after, decimals) ? null : p.after } : null;
  }
  const more = p.after.amount > p.before.amount || p.after.expiration > p.before.expiration;
  return p.after.amount > 0n && more ? { ...base, expiration: p.after.expiration, via: 'permit2', token, spender: p.spender, units: noLimit(p.after.amount, decimals) ? null : p.after.amount } : null;
}

const failCode = (why: PreviewFailWhy): PreviewLineCode => (why === 'insufficient_funds' ? 'would_fail_funds' : 'would_fail');

/**
 * The view of a run (or of the wait for one) for this request. Reads `summary` and `decoded` only. A request the
 * preview doesn't apply to (previewWanted's rule, chains aside) gives NO_PREVIEW.
 */
export function previewView(summary: ApprovalSummary, decoded: DecodedApproval, run: PreviewRun | 'loading', list: KnownTokenList = KNOWN_TOKENS): PreviewView {
  if (!applies(decoded)) return NO_PREVIEW;
  const card = phaseOneCard(summary);
  if (card === null) return NO_PREVIEW;
  if (run === 'loading') return one('muted', 'loading');
  switch (run.kind) {
    case 'unavailable':
      return one('muted', 'unavailable');
    case 'disagree':
      return one('warning', 'disagree');
    case 'too_many':
      return one('warning', 'too_many');
    case 'reverted':
      return { ...one('warning', failCode(run.why)), ...(run.reason === undefined ? {} : { reason: run.reason }) };
    case 'ok':
    case 'partial':
      break;
    default:
      return one('muted', 'unavailable');
  }

  // Partial: the run said so, or the call's selector is one whose effect may not be only a balance.
  const complete = run.kind === 'ok' && !notOnlyABalance(decoded);
  const chainId = decoded.chainId;
  const symbol = evmChainInfo(chainId)?.nativeSymbol ?? 'ETH';
  const rows: EstimatedMovement[] = [];
  const row = (change: bigint, token: EstimatedMovement['token']) => {
    if (change !== 0n) rows.push({ basis: 'estimate', complete, direction: change < 0n ? 'out' : 'in', chain: 'evm', token, units: change < 0n ? -change : change });
  };
  const permissions = run.permissions.map((p) => permissionRow(p, chainId, complete, list, run.deltas)).filter((p): p is EstimatedPermission => p !== null);
  // Tokens (listed, then unlisted), then collections; by contract, then by who may take it.
  const pRank = (p: EstimatedPermission) => (p.token.kind === 'listed' ? 0 : p.token.kind === 'unlisted' ? 1 : 2);
  const pKey = (p: EstimatedPermission) => `${p.token.id.toLowerCase()}:${p.via}:${p.spender.toLowerCase()}`;
  permissions.sort((a, b) => pRank(a) - pRank(b) || (pKey(a) < pKey(b) ? -1 : pKey(a) > pKey(b) ? 1 : 0));
  for (const d of run.deltas) {
    if (d.asset.kind === 'native') {
      // The fee isn't a row (the window's fee row is the decoder's): what else left or arrived.
      row(d.after - d.before + run.feePaidWei, { kind: 'native', symbol, decimals: NATIVE_DECIMALS });
    } else {
      const entry = knownToken({ kind: 'evm', chainId }, d.asset.token, list);
      row(d.after - d.before, entry && entry.kind === 'token' ? { kind: 'listed', symbol: entry.symbol, id: d.asset.token, decimals: entry.decimals } : { kind: 'unlisted', id: d.asset.token });
    }
  }
  // Out before in; the coin, then listed, then unlisted tokens; by contract.
  const rank = (m: EstimatedMovement) => (m.direction === 'out' ? 0 : 3) + (m.token.kind === 'native' ? 0 : m.token.kind === 'listed' ? 1 : 2);
  const id = (m: EstimatedMovement) => (m.token.kind === 'native' ? '' : m.token.id.toLowerCase());
  rows.sort((a, b) => rank(a) - rank(b) || (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));

  const lines: PreviewLine[] = [];
  if (card === 'maybe_more') {
    // The card names only the coin sent with the call: any token leaving, or more coin than that, is more than it says.
    const value = decoded.tx.value;
    const more = rows.some((r) => r.direction === 'out' && (r.token.kind !== 'native' || r.units > value));
    if (more) lines.push({ level: 'danger', code: 'more_leaving' });
    // The card names no permission at all: any the run gives is more than it says (the design's R7).
    if (permissions.length > 0) lines.push({ level: 'danger', code: 'more_allowed' });
  }
  if (!complete) lines.push({ level: 'warning', code: 'not_measured' });
  else if (rows.length === 0 && permissions.length === 0) lines.push({ level: 'muted', code: 'nothing_found' });
  lines.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  // Every row was made with `complete`, so the casts only restate it for the types.
  return complete
    ? { basis: 'estimate', complete: true, rows: rows as CompleteEstimatedMovement[], permissions: permissions as CompleteEstimatedPermission[], lines }
    : { basis: 'estimate', complete: false, rows: rows as PartialEstimatedMovement[], permissions: permissions as PartialEstimatedPermission[], lines };
}
