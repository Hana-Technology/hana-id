// What a run lets the window show, as data: estimated rows and line CODES. No wording here: the sentences are written
// in phase 2 with the window, and go to the Tech Lead before they ship. The rules (each one a test):
//
//   - Rows only from a successful run that two providers agreed on, and every balance it changed (apart from the
//     network fee) is a row: never a silent drop.
//   - Every row is an estimate (`basis: 'estimate'`), a type of its own that can't be put among the exact rows
//     (`SummaryMovement`, `basis: 'exact'`), and the summary is never changed (it is only read).
//   - A failure is never "nothing found": "nothing found" only for a successful run with no change.
//   - Would fail: a warning and no rows. Disagree: a warning and no rows. Too many: a warning and no rows.
//     Unavailable: a quiet line and no rows.
//   - More leaving than the exact card says (a "maybe more" card: coin sent with a call Journear can't read): a
//     danger line, first. Fewer outflows or more inflows add nothing.
//   - Lines in order: danger, warning, quiet.
//
// Token names: only from Journear's list for that chain and contract; any other token is "unlisted" by its contract.
import type { DecodedApproval } from '../decode/request.ts';
import type { ApprovalSummary } from '../decode/summary.ts';
import { KNOWN_TOKENS, type KnownTokenList, knownToken } from '../known-tokens.ts';
import { evmChainInfo } from '../networks.ts';
import { isPreviewChain } from './limits.ts';
import type { PreviewFailWhy, PreviewRun } from './types.ts';

/** The coin's decimals on every EVM chain. */
const NATIVE_DECIMALS = 18;

/** One estimated change to the user's balances. Never an exact row: it has no counterparty and no display text. */
export interface EstimatedMovement {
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

/** A line the window will word in phase 2. */
export type PreviewLineCode =
  | 'loading'
  | 'unavailable'
  | 'nothing_found'
  | 'would_fail'
  | 'would_fail_funds'
  | 'disagree'
  | 'too_many'
  | 'more_leaving';

export interface PreviewLine {
  readonly level: 'danger' | 'warning' | 'muted';
  readonly code: PreviewLineCode;
}

export interface PreviewView {
  readonly basis: 'estimate';
  readonly rows: readonly EstimatedMovement[];
  readonly lines: readonly PreviewLine[];
  /** A failing contract's own words, for the folded details only. */
  readonly reason?: string;
}

/** Nothing to show: the preview doesn't apply to this request. */
export const NO_PREVIEW: PreviewView = Object.freeze({ basis: 'estimate', rows: Object.freeze([]), lines: Object.freeze([]) });

const LEVEL_ORDER = { danger: 0, warning: 1, muted: 2 } as const;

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
  if (decoded.kind !== 'evm_tx' || decoded.tx.to === null) return false;
  if (!isPreviewChain(decoded.chainId) || !chains.includes(decoded.chainId)) return false;
  return phaseOneCard(summary) !== null;
}

const one = (level: PreviewLine['level'], code: PreviewLineCode): PreviewView => ({ basis: 'estimate', rows: [], lines: [{ level, code }] });

const failCode = (why: PreviewFailWhy): PreviewLineCode => (why === 'insufficient_funds' ? 'would_fail_funds' : 'would_fail');

/**
 * The view of a run (or of the wait for one) for this request. Reads `summary` and `decoded` only. A request the
 * preview doesn't apply to (previewWanted's rule, chains aside) gives NO_PREVIEW.
 */
export function previewView(summary: ApprovalSummary, decoded: DecodedApproval, run: PreviewRun | 'loading', list: KnownTokenList = KNOWN_TOKENS): PreviewView {
  if (decoded.kind !== 'evm_tx' || decoded.tx.to === null || !isPreviewChain(decoded.chainId)) return NO_PREVIEW;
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
      break;
    default:
      return one('muted', 'unavailable');
  }

  const chainId = decoded.chainId;
  const symbol = evmChainInfo(chainId)?.nativeSymbol ?? 'ETH';
  const rows: EstimatedMovement[] = [];
  const row = (change: bigint, token: EstimatedMovement['token']) => {
    if (change !== 0n) rows.push({ basis: 'estimate', direction: change < 0n ? 'out' : 'in', chain: 'evm', token, units: change < 0n ? -change : change });
  };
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
  }
  if (rows.length === 0) lines.push({ level: 'muted', code: 'nothing_found' });
  lines.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return { basis: 'estimate', rows, lines };
}
