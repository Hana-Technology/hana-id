// The token-send check on the approval window (Sui phase 3b: "no check, no token send", as Solana's). Unlike a plain
// SUI send's test run (sui-test-run.ts: silent, never holds Approve), a token send's check HOLDS Approve: it stays off
// until the build's two testnet providers agree that the send does exactly what the window says (core sui-preview
// token-check.ts). Every fact the window shows comes from the signed bytes; the check is the net under the reader of
// this shape, and the one place that finds a recipient's address to be an object's.
//
//   while the check runs            "Checking what this would do…"                                    Approve off
//   exact                           nothing                                                           on
//   would fail                      the amber "This would fail if sent now." (as for a plain send)    on
//   not exact                       the red "more leaving" line                                       off
//   the recipient is an object      red "This isn’t a wallet address. Tokens sent to it would be lost."  off
//   didn't agree                    "Journear’s two checks didn’t agree." and "Check again"           off
//   couldn't check                  "Journear couldn’t check this send." and "Check again"            off
//
// With no providers in the build (no `sui.preview`) the vault refuses a token send before any window
// (`sui_token_check_off`); should one reach the window anyway, nothing runs and it reads as "couldn't check", with
// Approve off. Approve's re-check, once the result on show is older than RECHECK_AFTER_MS, runs the whole check again
// within SUI_TOKEN_RECHECK_TIMEOUT_MS: the press goes through only when it is exact again (a coin spent in another tab
// meanwhile is the real case); if it can't finish, the press does not go through.
//
// Every line is an approved one (held-check.ts TOKEN_CHECK_TEXT, Solana's) or the window's existing strings
// (PREVIEW_TEXT): no new string. The hold, the re-check and "Check again" are the chain-neutral held check.
import type { DecodedApproval } from '@hana-id/core/decode';
import { type SuiTestRunSource, type SuiTokenCheck, type SuiTokenCheckRequest, sameSuiTokenCheck, suiTokenCheckHolds } from '@hana-id/core/sui-preview';
import { APP_IN_LINE } from '../app-name.ts';
import { type Dom, appWords } from '../dom.ts';
import { TOKEN_CHECK_TEXT, amberLine, heldCheck, redLine } from './held-check.ts';
import { PREVIEW_TEXT } from './render-preview.ts';
import type { WindowPreview } from './window-preview.ts';

/**
 * The check's limit (three calls a provider, the two side by side, the agreement's one retry a second later with two
 * more): after it, "couldn't check".
 */
export const SUI_TOKEN_CHECK_TIMEOUT_MS = 8_000;
/** Approve's re-check of a token send: the whole check again (its one retry included), within this. */
export const SUI_TOKEN_RECHECK_TIMEOUT_MS = 8_000;

export interface SuiTokenCheckDeps {
  readonly d: Dom;
  readonly decoded: DecodedApproval;
  /** The transaction bytes the request carries (exactly what is signed). */
  readonly txBytes: Uint8Array;
  /** The app's name as the window shows it (`''`: not shown). */
  readonly appName: string;
  /** The build's source, or null (then nothing runs, and Approve stays off). */
  readonly source: SuiTestRunSource | null;
  readonly now: () => number;
  /** The slot changed, or Approve's hold did: the page restarts the Approve guard (and reads `holds`). */
  readonly onAdded: () => void;
}

const UNAVAILABLE: SuiTokenCheck = { kind: 'unavailable', why: 'timeout' };

/** One Sui token send's check. */
export function suiTokenCheck(deps: SuiTokenCheckDeps): WindowPreview {
  const { d } = deps;
  const decoded = deps.decoded;
  const token = decoded.kind === 'sui_tx' && decoded.send === 'token' ? decoded : null;
  const req: SuiTokenCheckRequest | null = token ? { send: token.tokenSend, txBytes: deps.txBytes } : null;
  const app = () => appWords(d, deps.appName, APP_IN_LINE);
  const source = deps.source;

  return heldCheck<SuiTokenCheck>({
    d,
    applies: token !== null,
    slotClass: 'sui-token-check',
    check: req && source ? (signal) => source.tokenCheck(req, signal) : null,
    unavailable: UNAVAILABLE,
    timeoutMs: SUI_TOKEN_CHECK_TIMEOUT_MS,
    recheckTimeoutMs: SUI_TOKEN_RECHECK_TIMEOUT_MS,
    holds: suiTokenCheckHolds,
    same: sameSuiTokenCheck,
    danger: (c) => c.kind === 'not_exact' || c.kind === 'lost',
    now: deps.now,
    onAdded: deps.onAdded,
    show(c, checkAgain) {
      switch (c.kind) {
        case 'exact':
          return { state: 'none', children: [] };
        case 'would_fail':
          return { state: 'result', children: [amberLine(d, 'would-fail', d.h('strong', { class: 'risk-title' }, PREVIEW_TEXT.lines.would_fail.lead), ' ', ...PREVIEW_TEXT.lines.would_fail.rest(app()))] };
        case 'not_exact':
          return { state: 'result', children: [redLine(d, 'more-leaving', PREVIEW_TEXT.lines.more_leaving.lead, PREVIEW_TEXT.lines.more_leaving.rest)] };
        case 'lost':
          return { state: 'result', children: [redLine(d, 'token-lost', TOKEN_CHECK_TEXT.lost.lead, TOKEN_CHECK_TEXT.lost.rest)] };
        case 'disagree':
          return { state: 'disagree', children: [amberLine(d, 'token-disagree', TOKEN_CHECK_TEXT.disagree), checkAgain()] };
        default:
          return { state: 'unavailable', children: [amberLine(d, 'token-couldnt-check', TOKEN_CHECK_TEXT.couldntCheck), checkAgain()] };
      }
    },
  });
}
