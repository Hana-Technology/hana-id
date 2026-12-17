// The approval window's held check: a preview that HOLDS Approve until a chain's two providers agree a token send
// does exactly what the window says ("no check, no token send": Solana's token send, Sui's token send). Chain-neutral:
// each chain gives its check, what holds, what counts as "the same" at Approve's re-check, what is red, and how a
// result reads; this runs it the same way for both.
//
//   while the check runs                 "Checking what this would do…"                          Approve off
//   a result the chain lets through       the chain's lines (or nothing)                          on
//   any other result                      the chain's lines; "Check again" where the chain shows it  off
//
// With no check to run (no providers in the build, which the vault refuses first) nothing runs and the result is the
// chain's "couldn't check", with Approve off and no "Check again". Approve's re-check, once the result on show is older
// than RECHECK_AFTER_MS, runs the whole check again within its own limit: the press goes through only when the fresh
// result says the same as the one the user saw and lets Approve through; otherwise the fresh result is on show (Approve
// may now be off) and the guard restarts; if it can't finish, the press does not go through.
//
// The hold fails closed: stopped, never placed or started, running, re-checking, or a result that keeps it off.
import { BRAND } from '@hana-id/brand';
import type { ApprovalSummary } from '@hana-id/core/decode';
import type { Child, Dom } from '../dom.ts';
import { BTN, alert } from '../ui.ts';
import { PREVIEW_TEXT } from './render-preview.ts';
import { RECHECK_AFTER_MS, type WindowPreview } from './window-preview.ts';

/** `f(signal)` within `ms`: the signal aborts at the limit, and an answer that ignores it can't hold the window. Never rejects. */
export async function within<T>(f: (signal: AbortSignal) => Promise<T>, ms: number, late: T, outer: AbortSignal): Promise<T> {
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

/** The red line (role alert): a bold lead, then the rest. */
export const redLine = (d: Dom, cls: string, lead: string, ...rest: Child[]): HTMLElement => alert(d, 'danger', { class: `preview-line ${cls}`, attrs: { role: 'alert' } }, d.h('strong', { class: 'risk-title' }, lead), ' ', ...rest);
/** The amber line. */
export const amberLine = (d: Dom, cls: string, ...children: Child[]): HTMLElement => alert(d, 'warning', { class: `preview-line ${cls}` }, ...children);

/** What a result shows: the slot's state and its children (null children are left out). */
export interface HeldCheckShown {
  readonly state: string;
  readonly children: readonly (HTMLElement | null)[];
}

export interface HeldCheckDeps<C> {
  readonly d: Dom;
  /** Whether this request is one the check is for (else no slot, and nothing runs). */
  readonly applies: boolean;
  /** The slot's own class. */
  readonly slotClass: string;
  /** Runs the check once; null when nothing can run (no providers): then the result is `unavailable`, with no button. */
  readonly check: ((signal: AbortSignal) => Promise<C>) | null;
  /** The result when the check can't run, can't finish in time, or throws. */
  readonly unavailable: C;
  readonly timeoutMs: number;
  readonly recheckTimeoutMs: number;
  /** Whether Approve stays off for this result (null: no result yet). */
  readonly holds: (c: C | null) => boolean;
  /** Whether two results say the same to the user (Approve's re-check goes through only then). */
  readonly same: (a: C, b: C) => boolean;
  /** Whether the result has a red line (D1049's red buttons). */
  readonly danger: (c: C) => boolean;
  /** How a result reads. `checkAgain()` is the "Check again" button, or null in a build with nothing to run. */
  readonly show: (c: C, checkAgain: () => HTMLElement | null) => HeldCheckShown;
  readonly now: () => number;
  /** The slot changed, or Approve's hold did: the page restarts the Approve guard (and reads `holds`). */
  readonly onAdded: () => void;
}

/**
 * The Tech Lead's approved words for a token send's check (Solana phase 3b's "Every new string", reused as approved by
 * Sui phase 3's); the rest are the window's existing strings (PREVIEW_TEXT).
 */
export const TOKEN_CHECK_TEXT = Object.freeze({
  /** Solana's fee row, only when a new account is opened. */
  setupFee: 'One-time setup fee',
  /** Its small line: the token's symbol from Journear's list; "token" for an unlisted one. */
  setupFeeSub: (symbol: string) => `Opens the recipient’s ${symbol} account`,
  couldntCheck: `${BRAND.company} couldn’t check this send.`,
  disagree: `${BRAND.company}’s two checks didn’t agree.`,
  checkAgain: 'Check again',
  lost: { lead: 'This isn’t a wallet address.', rest: 'Tokens sent to it would be lost.' },
  other: (app: Child): Child[] => ['This isn’t a normal wallet. Check the address with ', app, '.'],
});

/** One request's held check. */
export function heldCheck<C>(deps: HeldCheckDeps<C>): WindowPreview {
  const { d } = deps;
  let slot: HTMLElement | null = null;
  const fold = d.h('div', { class: 'preview-fold' });
  let started = false;
  let stopped = false;
  /** The check (not Approve's re-check) is out. */
  let running = false;
  /** Approve's re-check is out. */
  let busy = false;
  /** The result on show, and when it landed (null: none yet). */
  let check: C | null = null;
  let at = 0;
  const ctrl = new AbortController();

  const set = (state: string, children: readonly (HTMLElement | null)[]) => {
    if (!slot) return;
    slot.dataset.state = state;
    slot.replaceChildren(...children.filter((c): c is HTMLElement => c !== null));
  };
  const status = (cls: string, text: string) => d.h('p', { class: `preview-status muted ${cls}`, attrs: { role: 'status' } }, text);
  const checkAgain = (): HTMLElement | null => {
    if (!deps.check) return null;
    const b = d.h('button', { class: `${BTN.secondary} jp-btn-sm token-check-again`, attrs: { type: 'button' } }, TOKEN_CHECK_TEXT.checkAgain);
    b.addEventListener('click', () => {
      if (!running && !busy && !stopped) run();
    });
    return b;
  };
  const show = (c: C) => {
    const s = deps.show(c, checkAgain);
    set(s.state, s.children);
  };

  /** The check, from the start: Approve off and the loading line until its result is on show. */
  function run(): void {
    if (!slot || stopped) return;
    running = true;
    check = null;
    set('loading', [status('preview-loading', PREVIEW_TEXT.loading)]);
    // The hold is on again ("Check again"): the guard restarts, so Approve is off at once.
    if (started) deps.onAdded();
    started = true;
    const f = deps.check;
    if (!f) {
      land(deps.unavailable);
      return;
    }
    void within(f, deps.timeoutMs, deps.unavailable, ctrl.signal).then(land);
  }

  function land(c: C): void {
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
      if (slot || !deps.applies) return null;
      try {
        slot = d.h('div', { class: `preview-slot ${deps.slotClass}`, attrs: { 'data-state': 'loading' } }, status('preview-loading', PREVIEW_TEXT.loading));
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
      return stopped || !slot || !started || running || busy || deps.holds(check);
    },
    beforeApprove() {
      const f = deps.check;
      if (stopped || !slot || running || busy || check === null || deps.holds(check) || !f) return Promise.resolve('ask');
      if (deps.now() - at <= RECHECK_AFTER_MS) return null;
      const was = check;
      busy = true;
      set('rechecking', [status('preview-rechecking', PREVIEW_TEXT.rechecking)]);
      return within(f, deps.recheckTimeoutMs, deps.unavailable, ctrl.signal).then((fresh): 'go' | 'ask' => {
        busy = false;
        if (stopped) return 'ask';
        check = fresh;
        at = deps.now();
        show(fresh);
        if (deps.same(was, fresh) && !deps.holds(fresh)) return 'go';
        deps.onAdded();
        return 'ask';
      });
    },
    danger() {
      return check !== null && deps.danger(check);
    },
    stop() {
      stopped = true;
      ctrl.abort();
    },
  };
}
