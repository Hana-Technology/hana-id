// The token-send check on the approval window (Solana phase 3b, D1113: "no check, no token send"). Unlike a plain SOL
// send's test run (solana-test-run.ts: silent, never holds Approve), a token send's check HOLDS Approve: it stays off
// until the build's two devnet providers agree that the send does exactly what the window says (core solana-preview
// token-check.ts), because the setup fee that opening the recipient's account locks is not in the signed bytes.
//
//   while the check runs            "Checking what this would do…"                                    Approve off
//   exact                           the "One-time setup fee" row when an account is opened; else nothing  on
//   exact, mainnet, setup fee above
//   SOLANA_TOKEN_SETUP_MAX_LAMPORTS + the red "more leaving" line (the demo's value would be short)      off
//   exact, recipient not a wallet   + amber "This isn’t a normal wallet. Check the address with {App}."   on
//   would fail                      the amber "This would fail if sent now." (as for a plain send)        on
//   not exact (point 7)             the red "more leaving" line                                        off
//   recipient a mint/token account  red "This isn’t a wallet address. Tokens sent to it would be lost."  off
//   didn't agree                    "Journear’s two checks didn’t agree." and "Check again"            off
//   couldn't check (point 5)        "Journear couldn’t check this send." and "Check again"            off
//
// With no providers in the build (no `solana.preview`) the vault refuses a token send before any window
// (`solana_token_check_off`); should one reach the window anyway, nothing runs and it reads as "couldn't check", with
// Approve off: the window never lets a token send through unchecked. Approve's re-check, once the result on show is
// older than RECHECK_AFTER_MS, runs the whole check again on both within SOLANA_TOKEN_RECHECK_TIMEOUT_MS: the press goes
// through only when the fresh result says the same (core sameTokenCheck: a recipient's account closed in between
// would add a setup fee the user wasn't shown); otherwise the fresh result is on show (Approve may now be off) and the
// guard restarts; if it can't finish, the press does not go through (unlike a plain send's).
//
// The approved words (D1113 point 10) are TOKEN_CHECK_TEXT; the rest are the window's existing strings (PREVIEW_TEXT).
// The hold itself, the re-check and "Check again" are the chain-neutral held check (held-check.ts), shared with Sui's.
import type { DecodedApproval } from '@hana-id/core/decode';
import { knownSolanaToken } from '@hana-id/core/decode';
import { type SolanaTokenCheck, type SolanaTokenCheckRequest, type SolanaTestRunSource, sameTokenCheck, solanaTokenCheckHolds, solanaTokenSetupOverMax } from '@hana-id/core/solana-preview';
import { APP_IN_LINE } from '../app-name.ts';
import { type Dom, appWords, row, rows } from '../dom.ts';
import { formatUnits } from '../format-units.ts';
import { TOKEN_CHECK_TEXT, amberLine, heldCheck, redLine } from './held-check.ts';
import { PREVIEW_TEXT } from './render-preview.ts';
import type { WindowPreview } from './window-preview.ts';

export { TOKEN_CHECK_TEXT };

/**
 * The check's limit (genesis, the accounts and the run on each provider, spaced 1.2 s apart, a refused call tried once
 * more, the agreement's one retry): after it, "couldn't check".
 */
export const SOLANA_TOKEN_CHECK_TIMEOUT_MS = 12_000;
/** Approve's re-check of a token send: the whole check again (three spaced calls a provider), within this. */
export const SOLANA_TOKEN_RECHECK_TIMEOUT_MS = 8_000;

export interface SolanaTokenCheckDeps {
  readonly d: Dom;
  readonly decoded: DecodedApproval;
  /** The message bytes the request carries (exactly what is signed). */
  readonly messageBytes: Uint8Array;
  /** The app's name as the window shows it (`''`: not shown). */
  readonly appName: string;
  /** The build's source, or null (then nothing runs, and Approve stays off). */
  readonly source: SolanaTestRunSource | null;
  readonly now: () => number;
  /** The slot changed, or Approve's hold did: the page restarts the Approve guard (and reads `holds`). */
  readonly onAdded: () => void;
}

const UNAVAILABLE: SolanaTokenCheck = { kind: 'unavailable', why: 'timeout' };

/** One token send's check. */
export function solanaTokenCheck(deps: SolanaTokenCheckDeps): WindowPreview {
  const { d } = deps;
  const decoded = deps.decoded;
  const token = decoded.kind === 'solana_tx' && decoded.send === 'token' ? decoded : null;
  const req: SolanaTokenCheckRequest | null = token ? { send: token.tokenSend, messageBytes: deps.messageBytes } : null;
  const symbol = token ? (knownSolanaToken(token.network, token.tokenSend.mint)?.symbol ?? 'token') : 'token';
  const app = () => appWords(d, deps.appName, APP_IN_LINE);
  const source = deps.source;
  // A mainnet send (only the staff mainnet demo's reaches a window) is valued with a fixed setup fee: one the providers
  // agree is higher holds Approve, since the banner's value and the vault's cap would be short.
  const overMax = (c: SolanaTokenCheck | null): boolean => token?.network === 'mainnet' && solanaTokenSetupOverMax(c);
  const otherLine = (c: { recipient: 'wallet' | 'other' }) => (c.recipient === 'other' ? amberLine(d, 'token-not-a-wallet', ...TOKEN_CHECK_TEXT.other(app())) : null);

  return heldCheck<SolanaTokenCheck>({
    d,
    applies: token !== null,
    slotClass: 'solana-token-check',
    check: req && source ? (signal) => source.tokenCheck(req, signal) : null,
    unavailable: UNAVAILABLE,
    timeoutMs: SOLANA_TOKEN_CHECK_TIMEOUT_MS,
    recheckTimeoutMs: SOLANA_TOKEN_RECHECK_TIMEOUT_MS,
    holds: (c) => solanaTokenCheckHolds(c) || overMax(c),
    same: sameTokenCheck,
    danger: (c) => c.kind === 'not_exact' || c.kind === 'lost' || overMax(c),
    now: deps.now,
    onAdded: deps.onAdded,
    show(c, checkAgain) {
      switch (c.kind) {
        case 'exact': {
          const fee =
            c.setupFee > 0n
              ? rows(d, [row(d, TOKEN_CHECK_TEXT.setupFee, d.h('span', { class: 'mono token-setup-fee-amount' }, `${formatUnits(c.setupFee, 9)} SOL`), d.h('small', { class: 'muted token-setup-fee-sub' }, TOKEN_CHECK_TEXT.setupFeeSub(symbol)))], 'jp-kv token-setup-fee')
              : null;
          if (overMax(c)) return { state: 'result', children: [fee, redLine(d, 'more-leaving token-setup-over', PREVIEW_TEXT.lines.more_leaving.lead, PREVIEW_TEXT.lines.more_leaving.rest)] };
          const other = otherLine(c);
          return fee || other ? { state: 'result', children: [fee, other] } : { state: 'none', children: [] };
        }
        case 'would_fail':
          return { state: 'result', children: [amberLine(d, 'would-fail', d.h('strong', { class: 'risk-title' }, PREVIEW_TEXT.lines.would_fail.lead), ' ', ...PREVIEW_TEXT.lines.would_fail.rest(app())), otherLine(c)] };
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
