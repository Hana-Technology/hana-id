// The token-send check on the approval window (Solana phase 3b, D1113: "no check, no token send"). Unlike a plain SOL
// send's test run (solana-test-run.ts: silent, never holds Approve), a token send's check HOLDS Approve: it stays off
// until the build's two devnet providers agree that the send does exactly what the window says (core solana-preview
// token-check.ts), because the setup fee that opening the recipient's account locks is not in the signed bytes.
//
//   while the check runs            "Checking what this would do…"                                    Approve off
//   exact                           the "One-time setup fee" row when an account is opened; else nothing  on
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
import type { ApprovalSummary, DecodedApproval } from '@hana-id/core/decode';
import { knownSolanaToken } from '@hana-id/core/decode';
import { type SolanaTokenCheck, type SolanaTokenCheckRequest, type SolanaTestRunSource, sameTokenCheck, solanaTokenCheckHolds } from '@hana-id/core/solana-preview';
import { BRAND } from '@hana-id/brand';
import { APP_IN_LINE } from '../app-name.ts';
import { type Child, type Dom, appWords, row, rows } from '../dom.ts';
import { formatUnits } from '../format-units.ts';
import { BTN, alert } from '../ui.ts';
import { PREVIEW_TEXT } from './render-preview.ts';
import { RECHECK_AFTER_MS, type WindowPreview } from './window-preview.ts';

/**
 * The check's limit (genesis, the accounts and the run on each provider, spaced 1.2 s apart, a refused call tried once
 * more, the agreement's one retry): after it, "couldn't check".
 */
export const SOLANA_TOKEN_CHECK_TIMEOUT_MS = 12_000;
/** Approve's re-check of a token send: the whole check again (three spaced calls a provider), within this. */
export const SOLANA_TOKEN_RECHECK_TIMEOUT_MS = 8_000;

/** The Tech Lead's approved words (D1113 point 10, the plan's "Every new string"). */
export const TOKEN_CHECK_TEXT = Object.freeze({
  /** The fee row, only when a new account is opened. */
  setupFee: 'One-time setup fee',
  /** Its small line: the token's symbol from Journear's list; "token" for an unlisted one. */
  setupFeeSub: (symbol: string) => `Opens the recipient’s ${symbol} account`,
  couldntCheck: `${BRAND.company} couldn’t check this send.`,
  disagree: `${BRAND.company}’s two checks didn’t agree.`,
  checkAgain: 'Check again',
  lost: { lead: 'This isn’t a wallet address.', rest: 'Tokens sent to it would be lost.' },
  other: (app: Child): Child[] => ['This isn’t a normal wallet. Check the address with ', app, '.'],
});

/** `f(signal)` within `ms`: the signal aborts at the limit, and an answer that ignores it can't hold the window. Never rejects. */
async function within<T>(f: (signal: AbortSignal) => Promise<T>, ms: number, late: T, outer: AbortSignal): Promise<T> {
  const ctrl = new AbortController();
  const onOuter = () => ctrl.abort();
  outer.addEventListener('abort', onOuter, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      resolve(late);
    }, ms);
  });
  try {
    // A source that throws before it returns a promise counts as no answer too, so this never rejects: the slot never
    // sticks on "Checking…" and Approve's re-check always answers.
    const answer = new Promise<T>((resolve) => resolve(f(ctrl.signal))).catch(() => late);
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', onOuter);
  }
}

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
  let slot: HTMLElement | null = null;
  const fold = d.h('div', { class: 'preview-fold' });
  let started = false;
  let stopped = false;
  /** The check (or Approve's re-check) is out. */
  let running = false;
  let busy = false;
  /** The result on show, and when it landed (null: none yet). */
  let check: SolanaTokenCheck | null = null;
  let at = 0;
  const ctrl = new AbortController();

  const set = (state: string, ...children: (HTMLElement | null)[]) => {
    if (!slot) return;
    slot.dataset.state = state;
    slot.replaceChildren(...children.filter((c): c is HTMLElement => c !== null));
  };
  const status = (cls: string, text: string) => d.h('p', { class: `preview-status muted ${cls}`, attrs: { role: 'status' } }, text);
  const checkAgain = (): HTMLElement | null => {
    if (!deps.source) return null;
    const b = d.h('button', { class: `${BTN.secondary} jp-btn-sm token-check-again`, attrs: { type: 'button' } }, TOKEN_CHECK_TEXT.checkAgain);
    b.addEventListener('click', () => {
      if (!running && !busy && !stopped) run();
    });
    return b;
  };
  const red = (cls: string, lead: string, ...rest: Child[]) => alert(d, 'danger', { class: `preview-line ${cls}`, attrs: { role: 'alert' } }, d.h('strong', { class: 'risk-title' }, lead), ' ', ...rest);
  const amber = (cls: string, ...children: Child[]) => alert(d, 'warning', { class: `preview-line ${cls}` }, ...children);
  const otherLine = (c: { recipient: 'wallet' | 'other' }) => (c.recipient === 'other' ? amber('token-not-a-wallet', ...TOKEN_CHECK_TEXT.other(app())) : null);

  function show(c: SolanaTokenCheck): void {
    switch (c.kind) {
      case 'exact': {
        const fee =
          c.setupFee > 0n
            ? rows(d, [row(d, TOKEN_CHECK_TEXT.setupFee, d.h('span', { class: 'mono token-setup-fee-amount' }, `${formatUnits(c.setupFee, 9)} SOL`), d.h('small', { class: 'muted token-setup-fee-sub' }, TOKEN_CHECK_TEXT.setupFeeSub(symbol)))], 'jp-kv token-setup-fee')
            : null;
        const other = otherLine(c);
        return fee || other ? set('result', fee, other) : set('none');
      }
      case 'would_fail':
        return set('result', amber('would-fail', d.h('strong', { class: 'risk-title' }, PREVIEW_TEXT.lines.would_fail.lead), ' ', ...PREVIEW_TEXT.lines.would_fail.rest(app())), otherLine(c));
      case 'not_exact':
        return set('result', red('more-leaving', PREVIEW_TEXT.lines.more_leaving.lead, PREVIEW_TEXT.lines.more_leaving.rest));
      case 'lost':
        return set('result', red('token-lost', TOKEN_CHECK_TEXT.lost.lead, TOKEN_CHECK_TEXT.lost.rest));
      case 'disagree':
        return set('disagree', amber('token-disagree', TOKEN_CHECK_TEXT.disagree), checkAgain());
      default:
        return set('unavailable', amber('token-couldnt-check', TOKEN_CHECK_TEXT.couldntCheck), checkAgain());
    }
  }

  /** The check, from the start: Approve off and the loading line until its result is on show. */
  function run(): void {
    if (!slot || stopped) return;
    running = true;
    check = null;
    set('loading', status('preview-loading', PREVIEW_TEXT.loading));
    // The hold is on again ("Check again"): the guard restarts, so Approve is off at once.
    if (started) deps.onAdded();
    started = true;
    const source = deps.source;
    if (!req || !source) {
      land(UNAVAILABLE);
      return;
    }
    void within((signal) => source.tokenCheck(req, signal), SOLANA_TOKEN_CHECK_TIMEOUT_MS, UNAVAILABLE, ctrl.signal).then(land);
  }

  function land(c: SolanaTokenCheck): void {
    if (stopped) return;
    running = false;
    check = c;
    at = deps.now();
    show(c);
    deps.onAdded();
  }

  return {
    get busy() {
      return busy || running;
    },
    place(_summary: ApprovalSummary) {
      if (slot || !token) return null;
      try {
        slot = d.h('div', { class: 'preview-slot solana-token-check', attrs: { 'data-state': 'loading' } }, status('preview-loading', PREVIEW_TEXT.loading));
        return { slot, fold };
      } catch {
        slot = null;
        return null;
      }
    },
    start() {
      if (started || !slot || stopped) return;
      run();
    },
    holds() {
      // Fail closed: stopped, never placed or started, running, re-checking, or a result that keeps it off.
      return stopped || !slot || !started || running || busy || solanaTokenCheckHolds(check);
    },
    beforeApprove() {
      if (stopped || !slot || running || busy || check === null || solanaTokenCheckHolds(check) || !req || !deps.source) return Promise.resolve('ask');
      if (deps.now() - at <= RECHECK_AFTER_MS) return null;
      const was = check;
      const source = deps.source;
      busy = true;
      set('rechecking', status('preview-rechecking', PREVIEW_TEXT.rechecking));
      return within((signal) => source.tokenCheck(req, signal), SOLANA_TOKEN_RECHECK_TIMEOUT_MS, UNAVAILABLE, ctrl.signal).then((fresh): 'go' | 'ask' => {
        busy = false;
        if (stopped) return 'ask';
        check = fresh;
        at = deps.now();
        show(fresh);
        if (sameTokenCheck(was, fresh) && !solanaTokenCheckHolds(fresh)) return 'go';
        deps.onAdded();
        return 'ask';
      });
    },
    danger() {
      return check !== null && (check.kind === 'not_exact' || check.kind === 'lost');
    },
    stop() {
      stopped = true;
      ctrl.abort();
    },
  };
}
