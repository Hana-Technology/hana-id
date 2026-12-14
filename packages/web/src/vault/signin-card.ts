// Journear's card in the partner's page after the sign-in window has left (D990), as quiet sign-in piece 3 left it
// (D1009; docs/quiet-signin-spec.md section 5). The card is the vault frame's launcher (launcher.ts, the fixed
// 320×72 px frame every released SDK shows on `ui {launcher: 'show'}`): Journear's origin, so the partner's code can't
// read what is drawn in it.
//
// A page on a NEW SDK (`quiet`: its hello names QUIET_SIGNIN_SDK_MIN or later, so it joins a repeat sign-in call and
// makes a signing call wait) sees NOTHING in a normal sign-in. The card comes only when there is something to say:
//
//   asked again    → the page asked to sign in again, or a signing call is waiting with no window (`nudge`, the SDK's
//                     `hana_signinNudge`), while the wallet loads: "Almost ready…", until the sign-in ends or the slow
//                     words replace it (a card that came and went would look like a failure)
//   slow           → CARD_SLOW_MS after the window left, still loading: "Taking a bit longer…"
//   failure        → "Sign-in didn’t finish." with the button "Try again" (the page is told "Try signing in again"):
//                     a tap (a trusted click in the frame) opens a fresh sign-in window from the vault, as "Continue
//                     signing in" does; it goes after 30 s on show, at a sign-out or when a session starts
//                     (`login()`'s rejection is the page's lasting signal). Shown from the moment the vault wrote
//                     `leave`, even before the window says it left
//   safety stop    → `wallet_check_failed`: "Sign-in stopped." with the button "Sign in again" (the page is told
//                     "Sign-in stopped"; the line "We stopped it to keep your wallet safe. No money was moved." is in
//                     `login()`'s error); a tap as above
//   a sign-in removed → the contract cut this sign-in's session off because a sign-in of the wallet was removed
//                     (login.ts `cutOffError`, `data.reason: 'session_cut_off'`; passkey piece 6-5b): "A sign-in was
//                     removed." with the button "Sign in again" (the page is told "Sign in again"); a tap as above
//                     (a fresh sign-in, with a new session key). No "Nothing was moved." (D1027's P; the Tech Lead,
//                     2026-12-11): the vault can't know whether another sign-in moved money
//   success        → nothing: a card on show simply hides
//   cancelled      → nothing (the user's or the app's own act: a cancel, a newer sign-in, a sign-out);
//                     `session_consumed` keeps its own "Continue signing in"
//
// A page on an OLD SDK (anything else: it still restarts the sign-in on a second click) keeps one line from the
// moment the window left, "Loading your wallet…", the same for a first and a returning wallet; the slow words, the
// failure and the stop are the same as above.
//
// The card draws words and at most one button: no address, shortened or whole, no chain name, no "Still loading"
// line, no copy control and no "ready" flash (all removed by piece 3; D997's copy before the key went with them).
//
// A failure card keeps its CARD_FAILED_MS, counted only while the document is on show: in steps of
// CARD_FAILED_TICK_MS, a step counting only if the document was on show at its start and at its end, and never more
// than one step per timer (a hidden tab's timers are slowed; a frozen page's fire late, all at once).
//
// SECURITY: the label the page is told (`ui`, `launcher`) is always one of the fixed words below. Nothing here opens
// a window except in the frame's own trusted click (launcher.ts). `quiet` comes from the version the page's own SDK
// named: a page that lies about it changes only whether this card, on its own site, shows the one line while the
// wallet loads. Nothing else reads it.
import type { Launcher, LauncherHandle } from './launcher.ts';
import type { Timers } from './runtime.ts';

/** The card's words (approved by the Tech Lead on 2026-12-10, D1009; `loading` and the two labels are D990's, unchanged). */
export const CARD_TEXT = Object.freeze({
  /** An old SDK's one line while the wallet loads (never drawn for a new SDK). */
  loading: 'Loading your wallet…',
  /** The person asked again, or a signing call waits with no window, while the wallet loads. */
  almostReady: 'Almost ready…',
  /** Still loading CARD_SLOW_MS after the window left. */
  slow: 'Taking a bit longer…',
  failed: 'Sign-in didn’t finish.',
  failedButton: 'Try again',
  /** The failure card's label, the words the page is told (partner pages mirror it; the frame draws `failed`). */
  failedLabel: 'Try signing in again',
  stopped: 'Sign-in stopped.',
  /** The stop card's label, the words the page is told. */
  stoppedLabel: 'Sign-in stopped',
  /** Not drawn in the card (it does not fit): the sentence `login()`'s error carries for a stop. */
  stoppedLine: 'We stopped it to keep your wallet safe. No money was moved.',
  stoppedButton: 'Sign in again',
  /** D1017 line 9 (passkey-spec.md 6.3 H): a session cut off because a sign-in of the wallet was removed. */
  removed: 'A sign-in was removed.',
  /** D1017 line 9's button; also that card's label, the words the page is told. */
  removedButton: 'Sign in again',
});

/**
 * `data.reason` of a sign-in's error when the contract cut its session off (login.ts `cutOffError`). Named after the
 * API's code for that refusal; not `sign_in_removed`, which is the API's code for a removed passkey's own refusal.
 */
export const SESSION_CUT_OFF_REASON = 'session_cut_off';

/** The only error codes a cut-off sign-in ends with (`cutOffError`): the card reads the reason under no other code. */
const CUT_OFF_CODES: readonly string[] = Object.freeze(['api_unavailable', 'derive_failed']);


/**
 * After the window left, how long before the card says it is taking longer (D1009 decision 6: 12 s, then set from
 * measured sign-ins to their 95th percentile, between 8 and 20 s; the one constant: changing it is a vault deploy).
 */
export const CARD_SLOW_MS = 12_000;
/**
 * How long a failure or stop card stays on show when nobody taps it (`login()`'s rejection is the page's lasting
 * signal): time the document was hidden does not count.
 */
export const CARD_FAILED_MS = 30_000;
/** The step a failure card's time is counted in (see the top of this file). */
export const CARD_FAILED_TICK_MS = 1_000;
/**
 * D1009 decision 6: the two User Timing marks the slow threshold is measured from, in the vault frame beside the
 * `hana-early:*` marks: the window left, and the wallet arrived after it (the sign-in succeeded). Fixed names only.
 */
export const CARD_MARKS = Object.freeze({ windowLeft: 'hana-early:window-left', walletReady: 'hana-early:wallet-ready' });

export interface SigninCardDeps {
  /** In the frame's trusted click: a fresh sign-in window from the vault. */
  retry(): void;
  /** Quiet sign-in (D1009): the slow threshold just passed (a waiting approval window is told). */
  slowed?(): void;
  /**
   * D1009: whether the page's SDK joins and waits (its hello named QUIET_SIGNIN_SDK_MIN or later): nothing is drawn
   * while the wallet loads. Absent or false: the one-line card.
   */
  quiet?: boolean;
  mark?(name: string): void;
  /** Whether the vault's document is on show (`document.visibilityState`; a frame's follows its tab). Absent: shown. */
  visible?(): boolean;
}

/** One sign-in's card. The vault makes one per sign-in and disposes of the previous one when a new sign-in starts. */
export class SigninCard {
  private phase: 'waiting' | 'loading' | 'ended' = 'waiting';
  /** The vault wrote `leave`: the window may be closing; a failure from here is the card's to show. */
  private windowReleased = false;
  /** D1009: the page asked to sign in again (or a signing call waits) while this card's wallet was loading. */
  private nudged = false;
  private slow = false;
  private slowTimer: unknown = null;
  private statusSet = false;
  private failure: LauncherHandle | null = null;
  private failureTimer: unknown = null;
  /** What is left of a failure card's CARD_FAILED_MS on show. */
  private failureLeft = 0;

  constructor(
    private readonly launcher: Launcher,
    private readonly timers: Timers,
    private readonly deps: SigninCardDeps,
  ) {}

  /** Whether the window has left and the sign-in is still going (the wallet is loading). */
  get loading(): boolean {
    return this.phase === 'loading';
  }

  /** Quiet sign-in (D1009): the slow threshold has passed while this sign-in loads. */
  get isSlow(): boolean {
    return this.slow && this.phase === 'loading';
  }

  /**
   * D1009: whether this card's sign-in is past its sign-in window and still going: the vault let the window go
   * (`released`) or the window has left. What `hana_signinNudge` answers as `loading`.
   */
  get pastWindow(): boolean {
    return this.phase === 'loading' || (this.phase === 'waiting' && this.windowReleased);
  }

  /**
   * D1009: the page asked to sign in again (the SDK joined the running sign-in), or a signing call waits with no
   * window. While the wallet loads the card says "Almost ready…" from now; at any other moment (the window still open,
   * an ended sign-in) nothing changes, and the nudge is not remembered.
   */
  nudge(): void {
    if (this.phase !== 'loading' || this.nudged) return;
    this.nudged = true;
    this.render();
  }

  /** The vault wrote the `leave` notice: the window may close itself at any moment from now. */
  released(): void {
    if (this.phase === 'waiting') this.windowReleased = true;
  }

  /**
   * The window left (after the vault's `leave` notice) while the sign-in goes on. `nudged`: the vault learned it from
   * a nudge (a window that closed itself where there is no `leave`): the first words are "Almost ready…", in one drawing.
   */
  left(nudged = false): void {
    if (this.phase !== 'waiting') return;
    this.phase = 'loading';
    this.windowReleased = true;
    if (nudged) this.nudged = true;
    this.mark(CARD_MARKS.windowLeft);
    this.slowTimer = this.timers.setTimeout(() => {
      this.slowTimer = null;
      this.slow = true;
      this.deps.slowed?.();
      this.render();
    }, CARD_SLOW_MS);
    this.render();
  }

  /** The sign-in succeeded (just after `loginProgress: done`): whatever the card shows goes. */
  succeeded(): void {
    if (this.phase === 'loading') this.mark(CARD_MARKS.walletReady);
    this.end();
  }

  /**
   * The sign-in failed with `code` (its error has been answered or is being answered). `reason`: the error's
   * `data.reason`; only SESSION_CUT_OFF_REASON is read, and only under the codes a cut-off ends with (`api_unavailable`,
   * `derive_failed`): any other value, code, or none, changes nothing.
   */
  failed(code: string, reason?: unknown): void {
    const shown = this.pastWindow;
    if (!shown || code === 'login_cancelled' || code === 'session_consumed') return void this.end();
    const tap = () => {
      this.clearFailure();
      this.deps.retry();
    };
    this.failure =
      code === 'wallet_check_failed'
        ? this.launcher.push(CARD_TEXT.stoppedLabel, tap, { state: 'stopped', heading: CARD_TEXT.stopped, button: CARD_TEXT.stoppedButton })
        : reason === SESSION_CUT_OFF_REASON && CUT_OFF_CODES.includes(code)
          ? this.launcher.push(CARD_TEXT.removedButton, tap, { state: 'removed', heading: CARD_TEXT.removed, button: CARD_TEXT.removedButton })
          : this.launcher.push(CARD_TEXT.failedLabel, tap, { state: 'failed', heading: CARD_TEXT.failed, button: CARD_TEXT.failedButton });
    this.failureLeft = CARD_FAILED_MS;
    this.countFailure();
    // After the push: the page hears one change of label, never a hide between the loading words and these.
    this.end();
  }

  /** One step of a failure card's time: it counts only if the document was on show at its start and at its end. */
  private countFailure(): void {
    const shownAtStart = this.visible();
    this.failureTimer = this.timers.setTimeout(() => {
      this.failureTimer = null;
      if (shownAtStart && this.visible()) this.failureLeft -= CARD_FAILED_TICK_MS;
      if (this.failureLeft <= 0) this.clearFailure();
      else this.countFailure();
    }, CARD_FAILED_TICK_MS);
  }

  /** Fails towards "not on show" (the time then does not count, and the card stays). */
  private visible(): boolean {
    try {
      return this.deps.visible?.() ?? true;
    } catch {
      return false;
    }
  }

  /** A sign-out, a session started (another tab, a retry), a tap or its time: the failure card goes. Idempotent. */
  clearFailure(): void {
    if (this.failureTimer !== null) this.timers.clearTimeout(this.failureTimer);
    this.failureTimer = null;
    this.failure?.remove();
    this.failure = null;
  }

  /** A newer sign-in started, or a sign-out: everything this card shows goes. Idempotent. */
  dispose(): void {
    this.end();
    this.clearFailure();
  }

  private mark(name: string): void {
    try {
      this.deps.mark?.(name);
    } catch {
      // A page without the User Timing API: no mark.
    }
  }

  private end(): void {
    this.phase = 'ended';
    if (this.slowTimer !== null) this.timers.clearTimeout(this.slowTimer);
    this.slowTimer = null;
    if (!this.statusSet) return;
    this.statusSet = false;
    this.launcher.status(null);
  }

  /** What shows while the wallet loads. The frame and the page get the same fixed words. */
  private render(): void {
    if (this.phase !== 'loading') return;
    const show = (state: string, words: string): void => {
      this.statusSet = true;
      this.launcher.status(words, { state, heading: words });
    };
    if (this.slow) show('slow', CARD_TEXT.slow);
    else if (this.nudged) show('almost-ready', CARD_TEXT.almostReady);
    // An old SDK's one line. A new SDK's page: nothing at all.
    else if (this.deps.quiet !== true) show('loading', CARD_TEXT.loading);
  }
}
