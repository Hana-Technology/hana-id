// A Sodax deposit's check on the approval window (gate 2 of the Solana Sodax deposit). Like a token send's check, and
// unlike a plain SOL send's test run, it HOLDS Approve: the signed bytes can't bound what Sodax's program then does
// with the user's signature, so Approve stays off until the window's mainnet providers' test run of the unsigned
// deposit shows exactly the deposit the window reads (core solana-preview deposit-check.ts: what leaves the signer and
// its token account, what reaches the vault, the two inner calls, the fee at most the reading's `maxFee`).
//
//   while the check runs     "Checking what this would do…"                                          Approve off
//   exact                    nothing                                                                  on
//   would fail               "This would fail if sent now. Check your balance, then check again."     off
//                            and "Check again"
//   not exact                the red "more leaving" line                                              off
//   didn't agree             "Journear’s two checks didn’t agree." and "Check again"                  off
//   couldn't check           "Journear couldn’t check this send." and "Check again"                   off
//
// Only `exact` lets Approve on (solanaDepositCheckHolds): unlike a token send, a deposit whose run would fail keeps it
// off, since a failed run shows none of the changes the rule must see. With no providers in the build nothing runs and
// it reads as "couldn't check", with Approve off. Approve's re-check, once the result on show is older than
// RECHECK_AFTER_MS, runs the whole check again: the press goes through only when the fresh result is exact at the same
// fee (core sameDepositCheck); otherwise the fresh result is on show and the guard restarts.
//
// The words are the token check's (TOKEN_CHECK_TEXT), the window's existing strings (PREVIEW_TEXT), and the one line
// the Tech Lead signed off for a deposit that would fail.
import type { DecodedApproval } from '@hana-id/core/decode';
import { type SolanaDepositCheck, type SolanaDepositCheckRequest, type SolanaDepositCheckSource, type SolanaTestRunSource, sameDepositCheck, solanaDepositCheckHolds } from '@hana-id/core/solana-preview';
import type { Dom } from '../dom.ts';
import { TOKEN_CHECK_TEXT, amberLine, heldCheck, redLine } from './held-check.ts';
import { PREVIEW_TEXT } from './render-preview.ts';
import { SOLANA_TOKEN_CHECK_TIMEOUT_MS, SOLANA_TOKEN_RECHECK_TIMEOUT_MS } from './solana-token-check.ts';
import type { WindowPreview } from './window-preview.ts';

/** The rest of the line for a deposit that would fail, after PREVIEW_TEXT's "This would fail if sent now." (signed off 2026-12-18). */
export const DEPOSIT_WOULD_FAIL_REST = 'Check your balance, then check again.';

export interface SolanaDepositCheckDeps {
  readonly d: Dom;
  readonly decoded: DecodedApproval;
  /** The message bytes the request carries (exactly what is signed). */
  readonly messageBytes: Uint8Array;
  /** The app's name as the window shows it (`''`: not shown). */
  readonly appName: string;
  /**
   * The build's source for the request's network, or null. One without the deposit check (none of the build's is) is
   * taken as none: nothing runs, and Approve stays off.
   */
  readonly source: (SolanaTestRunSource & Partial<SolanaDepositCheckSource>) | null;
  readonly now: () => number;
  /** The slot changed, or Approve's hold did: the page restarts the Approve guard (and reads `holds`). */
  readonly onAdded: () => void;
}

const UNAVAILABLE: SolanaDepositCheck = { kind: 'unavailable', why: 'timeout' };

/** The check's request: the reading's own facts (never re-derived here) and the bytes as they would be signed. */
function requestOf(decoded: DecodedApproval, messageBytes: Uint8Array): SolanaDepositCheckRequest | null {
  if (decoded.kind !== 'solana_tx' || decoded.send !== 'sodax' || decoded.network !== 'mainnet') return null;
  const r = decoded.deposit;
  return { expected: r.solana, amount: r.amount, maxFee: r.maxFee, messageBytes };
}

/** One deposit's check. */
export function solanaDepositCheck(deps: SolanaDepositCheckDeps): WindowPreview {
  const { d } = deps;
  const req = requestOf(deps.decoded, deps.messageBytes);
  const source = typeof deps.source?.depositCheck === 'function' ? (deps.source as SolanaDepositCheckSource) : null;
  return heldCheck<SolanaDepositCheck>({
    d,
    applies: req !== null,
    slotClass: 'solana-deposit-check',
    check: req && source ? (signal) => source.depositCheck(req, signal) : null,
    unavailable: UNAVAILABLE,
    timeoutMs: SOLANA_TOKEN_CHECK_TIMEOUT_MS,
    recheckTimeoutMs: SOLANA_TOKEN_RECHECK_TIMEOUT_MS,
    holds: solanaDepositCheckHolds,
    same: sameDepositCheck,
    danger: (c) => c.kind === 'not_exact',
    now: deps.now,
    onAdded: deps.onAdded,
    show(c, checkAgain) {
      switch (c.kind) {
        case 'exact':
          return { state: 'none', children: [] };
        case 'would_fail':
          return { state: 'result', children: [amberLine(d, 'would-fail deposit-would-fail', d.h('strong', { class: 'risk-title' }, PREVIEW_TEXT.lines.would_fail.lead), ' ', DEPOSIT_WOULD_FAIL_REST), checkAgain()] };
        case 'not_exact':
          return { state: 'result', children: [redLine(d, 'more-leaving', PREVIEW_TEXT.lines.more_leaving.lead, PREVIEW_TEXT.lines.more_leaving.rest)] };
        case 'disagree':
          return { state: 'disagree', children: [amberLine(d, 'token-disagree', TOKEN_CHECK_TEXT.disagree), checkAgain()] };
        default:
          return { state: 'unavailable', children: [amberLine(d, 'token-couldnt-check', TOKEN_CHECK_TEXT.couldntCheck), checkAgain()] };
      }
    },
  });
}
