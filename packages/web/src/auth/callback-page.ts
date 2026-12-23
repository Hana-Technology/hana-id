// `GET {authOrigin}/login/callback` (docs/batch-b-spec.md "Login" step 6): Google's redirect target. It reads the
// fragment and clears it at once, takes the relayKey that /login stored for this `state` (single use), encrypts
// Google's answer under it and writes it to the relay, then closes. The vault (or the export window) reads the slot
// with its read key; the API stores only ciphertext.
//
// Linking (build plan batch 8b), in a login that carries the follow-up key (auth/google.ts GOOGLE_EMAIL_FLOW):
// - second_request: after relaying the login's token (`access: 'follow'`), it makes the second, silent Google request
//   for the `email` scope, and that answer (`#access_token`) comes back here to follow-up slot 1 (asked once more
//   without `prompt=none` when Google needs the user, after Hana's explainer, D264);
// - token_first (D270; the entry says `tokenFirst`): the login's first answer is an access token for `openid email`.
//   This page reads its client and `sub` from Google's tokeninfo (`accessTokenSub`; another client's token, or no
//   answer, ends the login: never a request without the hint) and, beside that call (D994), relays it to slot 1 (so
//   it is never stored across Google's page), then asks Google silently for the openid-only ID token of that `sub` with the login's nonce
//   (`leg: 'id'`, under the login's own slot). A silent failure gets one interactive openid-only retry for the same
//   account (D273); an ID token of another account ends the login (`google_account_mismatch`). Only that ID token is
//   relayed for the chain, with `access: 'follow'`; an ID token answered to the access token request never is;
// - sign-in first on a returning browser (D1057, auth/signin-first.ts; the entry says `signinFirst`): the second_request
//   order chosen per sign-in. The login's openid ID token is relayed with `access: 'follow'` (an app without email
//   login's too), then the silent email request; its access token goes to slot 1 and refreshes the browser's marker.
//   Google needing the user for that request (SILENT_ERRORS, or Google's own `access_denied`) clears the marker for
//   30 days and shows nothing: slot 1 says "not given" (`access_denied`) and the window goes on to the follow-up mode,
//   so a user with a wallet signs in as usual and only an identity with no wallet sees the vault's D264 screen. Any
//   other answer to it is relayed as it is and puts the browser back on today's order for a day (PAUSE_MS). A cancel
//   on its first Google screen goes back to the login's choices (D341); a first-leg token stopped by the claim
//   allow-list clears the marker for 30 days. token_first's silent ID request answering sets the marker too; with
//   SIGNIN_FIRST_FOR_RETURNING off nothing reads or writes it;
// - case B's "Link and continue" (the email step stored it): the token carries `caseB {linkTicket, emailSub}` (D139);
// - a proof the vault asked for (a link method's, `leg: 'proof'`) goes to its own follow-up slot;
// then, instead of closing, the window goes to /login/email's follow-up mode, which reads the vault's next notice
// (google-match's screens, link banners, the vault's last word). A record-only login (token_first in an app without
// email login, `record`: the access token is for the issuer's directory only, D269) has the follow-up mode too since
// D865 (an active member's own notice, the link banners, the vault's last word).
// It doesn't depend on tokeninfo either: when tokeninfo can't answer or refuses the token, the access token is
// dropped (the encrypted copy written to slot 1 beside tokeninfo, D994, is never read and expires with the slot), and
// the login is batch B's openid login with the account chooser (the vault then records nothing); only another
// client's token still ends it.
//
// A cancel on token_first's Google screen (D341: `access_denied` answered to its first request, or to D273's
// interactive retry) is not relayed: the vault keeps waiting, and this window goes back to the screen the Google step
// started from, the email page's method chooser (`back: 'chooser'`) or case B's choices (`'case_b'`), with the login's
// keys parked under its slot (`cancelled`). Google again from there is a fresh attempt under a new OAuth `state` whose
// entry names the slot (`slot`); after D273's retry it is that retry again (slot 1 already holds the account's access
// token). With no email context to go back to, the cancel is relayed as before (`google_error`).
//
// Every ID token is checked against the claim allow-list before it is relayed (D270): one with any other claim (an
// `email`, an `hd`) is never relayed; the slot says `token_has_pii` and the login ends.
//
// A relay write that gets no HTTP answer (D1118 Part B): writeRelay sends it once more after 1 s; when that one gets
// none either, the window shows "Couldn’t load." with "Try again", which sends the same ciphertext again (writeLeg). A
// 409 or any other HTTP answer shows the screens it always did.
//
// Measuring (D994): each run sets User Timing marks (CALLBACK_MARKS, `hana-signin:*`: fixed names, nothing else), and a
// pk_test_ app's first leg under token_first carries two durations to the next leg's entry (`firstLoad`, `firstPrep`,
// core timings.ts), which then ride to the vault beside the callback's own stages.
//
// SECURITY: the fragment holds a Google ID token or access token. It is cleared from the URL before anything else,
// never logged, stored or shown, and dropped once encrypted (an access token is sent only to Google's tokeninfo, in a
// POST body); relayKey and followKey are zeroed after use, or stored again (sessionStorage, 10 min) only for the next
// leg. While a leg's write waits on "Try again" they stay in memory, and are zeroed if the window goes away first.
import { ApiError, type FrameSite, RELAY_CLAIM_NAME, type RelayCiphertext, type RelayPayload, disallowedClaim, encryptRelayPayload } from '@hana-id/core';
import type { AuthApi } from './api.ts';
import { BRAND } from '@hana-id/brand';
import { type Dom, SIGN_IN_WINDOW, appWords, askerBox, dom, errorView, supportCode } from './dom.ts';
import { APP_IN_LINE, appTitle, shownAppName } from './app-name.ts';
import { type BannerAction, dropEmailContext, readEmailContext } from './email-storage.ts';
import {
  type AccessTokenSub,
  type CallbackFragment,
  GOOGLE_CANCEL,
  SILENT_ERRORS,
  GOOGLE_UNVERIFIED_RELAY_ERROR,
  accessTokenSub,
  googleAccessUrl,
  googleAuthUrl,
  parseCallbackFragment,
  unverifiedClaims,
  unverifiedSub,
} from './google.ts';
import { type TakenLogin, ZeroedKeyError, fitRelayTimings, liveFollowSlot, refuseZeroedKey, storeLoginEntry, takeLogin, withoutFirstLeg, zeroTaken } from './login-storage.ts';
import { SIGNIN_FIRST_FOR_RETURNING, clearReturning, markReturning, markerStorage, pauseReturning } from './signin-first.ts';
import { BTN, alert } from './ui.ts';
import { LOAD_FAILED_TEXT } from './load-watch.ts';
import { type PageWindow, isFramed, ownPage } from './page-window.ts';
import { closeOrShare } from './share-handoff.ts';
import { type SignalTimers, type VaultSignals, vaultSignals } from './vault-signal.ts';

export interface CallbackPageDeps {
  win: PageWindow;
  api: AuthApi;
  /** This page's origin (env.authOrigin): the redirect URI of a second Google request. */
  authOrigin?: string;
  now?: () => number;
  /** Monotonic ms on this page's clock (performance.now), for a pk_test_ app's timings. */
  perfNow?: () => number;
  /** This page's navigation timing (ms on its clock), for a pk_test_ app's timings; null when the browser has none. */
  navigation?: () => CallbackNavigation | null;
  /** token_first's tokeninfo call (auth/google.ts accessTokenSub); tests stub it. */
  tokenInfo?: (accessToken: string, clientId: string) => Promise<AccessTokenSub>;
  /** The head start (auth/google-seen.ts), in an env with an email issuer; none: nothing is sent. Never waited for. */
  googleSeen?: (accessToken: string) => void;
  /** env.vaultOrigin: where the D347 signals (`google`, `relayed`) go; none, no signal. */
  vaultOrigin?: string;
  /** D400: the timers of the wait for the vault's ack (auth/vault-signal.ts); tests fake them. */
  signalTimers?: SignalTimers;
  /** D994: sets a User Timing mark (default `performance.mark`); only ever given one of CALLBACK_MARKS. Tests record them. */
  mark?: (name: CallbackMark) => void;
  /** D1057: the returning-browser marker is kept (auth/signin-first.ts SIGNIN_FIRST_FOR_RETURNING; tests set both). */
  signinFirst?: boolean;
  /** D1057: where the marker is kept (default: the auth origin's `localStorage`; null: nowhere). */
  markers?: Storage | null;
}

/**
 * D994: this page's User Timing marks, beside the vault's (`hana-signin:*`, vault/login.ts SIGNIN_MARKS; `hana-early:*`),
 * for measuring a sign-in with the browser's tools in any app: `start` (this page's script runs), `seen` (the head
 * start sent to the email issuer; nothing waits for its answer), `tokeninfo` and
 * `tokeninfoDone` (Google's tokeninfo asked, answered), `slot1` and `slot1Done` (the access token's write to follow-up
 * slot 1 sent, answered), `toGoogle` (leaving for Google's next request), `relay` and `relayed` (this leg's answer sent
 * to the relay, taken). Fixed names only: never a token, a key, a `sub`, a slot's id or an address.
 */
export const CALLBACK_MARKS = Object.freeze({
  start: 'hana-signin:callback',
  seen: 'hana-signin:google-seen',
  tokeninfo: 'hana-signin:tokeninfo',
  tokeninfoDone: 'hana-signin:tokeninfo-done',
  slot1: 'hana-signin:slot1',
  slot1Done: 'hana-signin:slot1-done',
  toGoogle: 'hana-signin:to-google',
  relay: 'hana-signin:relay',
  relayed: 'hana-signin:relayed',
});
export type CallbackMark = (typeof CALLBACK_MARKS)[keyof typeof CALLBACK_MARKS];

/** Sets `name`; a browser without User Timing, or a mark that throws, changes nothing about the sign-in. */
function setMark(deps: Pick<CallbackPageDeps, 'mark'>, name: CallbackMark): void {
  try {
    if (deps.mark) deps.mark(name);
    else globalThis.performance?.mark?.(name);
  } catch {
    // A mark never touches the sign-in.
  }
}

/**
 * D347: the windows that may be the vault, for its signals (`back` on arrival, `google` before a navigation to Google,
 * `relayed` before closing itself): this page doesn't know the vault frame's name, so the opener and each of its
 * frames (at most 32). The signals go with vaultOrigin as the target origin, so only Hana's vault frames receive them,
 * and each takes them only from the popup it answered; none without an opener. D400: the page leaves only once the
 * vault acked (auth/vault-signal.ts).
 */
export function vaultTargets(win: PageWindow): unknown[] {
  const opener = win.opener;
  if (!opener) return [];
  const targets: unknown[] = [opener];
  try {
    for (let i = 0; i < Math.min(opener.length, 32); i++) targets.push(opener[i]);
  } catch {
    // The opener's frames can't be listed: the opener alone (vault mode).
  }
  return targets;
}

/** One run of the page: its deps and its signals to the vault. */
type CallbackRun = CallbackPageDeps & { readonly signals: VaultSignals };

/** The parts of this page's PerformanceNavigationTiming the timings use. */
export interface CallbackNavigation {
  fetchStart: number;
  responseEnd: number;
}

function browserNavigation(): CallbackNavigation | null {
  const nav = typeof performance === 'undefined' ? undefined : (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined);
  return nav ? { fetchStart: nav.fetchStart, responseEnd: nav.responseEnd } : null;
}

/**
 * A pk_test_ app's popup timings (timings.ts LOGIN_TIMING_STAGES), each a duration on this page's clock, whose origin
 * is the navigation that brought Google's answer here: `callbackRedirect` (Google's redirect hops before this page was
 * fetched), `callbackFetch` (the auth page Worker's answer: DNS, TLS, the Worker, the HTML), `callbackBoot` (parsing
 * and loading this page's script), `callbackPrep` (taking the relay key and encrypting, up to the relay POST).
 */
export function callbackTimings(nav: CallbackNavigation | null, scriptStart: number, postAt: number): Record<string, number> {
  const out: Record<string, number> = { callbackPrep: Math.max(0, postAt - scriptStart) };
  if (nav && nav.responseEnd > 0 && nav.responseEnd >= nav.fetchStart) {
    out.callbackRedirect = Math.max(0, nav.fetchStart);
    out.callbackFetch = nav.responseEnd - nav.fetchStart;
    out.callbackBoot = Math.max(0, scriptStart - nav.responseEnd);
  }
  return out;
}

/**
 * D994: a pk_test_ app's first leg under token_first (the load that brought the access token), on that load's clock:
 * `firstLoad` from the navigation's start to this page's script (Google's redirect hops, the page's fetch, the script's
 * load; left out when the browser gives no navigation timing) and `firstPrep` from there to `storedAt`, just before the
 * next leg's entry is stored (tokeninfo and the write to slot 1). Two names only: with /login's and the callback's own
 * six they fill the relay's limit (RELAY_TIMINGS_MAX_KEYS), which a vault loaded before this build enforces as it is
 * (login-storage.ts `fitRelayTimings` keeps every relay value inside it).
 */
export function firstLegTimings(nav: CallbackNavigation | null, scriptStart: number, storedAt: number): Record<string, number> {
  const measured = nav !== null && nav.responseEnd > 0 && nav.responseEnd >= nav.fetchStart;
  return { ...(measured ? { firstLoad: Math.max(0, scriptStart) } : {}), firstPrep: Math.max(0, storedAt - scriptStart) };
}

export type CallbackOutcome =
  /** Relayed and closed. */
  | 'relayed'
  /** No state, an unknown or reused state, or a framed page: nothing was posted. */
  | 'refused'
  /** The relay refused the write (409 `relay_used`, …) or the network failed; the window stays open. */
  | 'relay_failed'
  /** Google needs the user for its email permission: this window explains it and waits for a click (D264). */
  | 'confirm'
  /** The login ended here (token_first's checks, an ID token with a claim outside the allow-list): the slot says why. */
  | 'stopped'
  /** The user cancelled token_first's Google screen: nothing relayed, the window goes back to the login's choices (D341). */
  | 'cancelled';

/** Where a login of an app with email goes once a leg is relayed (batch 8b): the email step's follow-up mode. */
export const FOLLOW_PATH = '/login/email';

export async function runCallbackPage(pageDeps: CallbackPageDeps): Promise<CallbackOutcome> {
  const { win } = pageDeps;
  const deps: CallbackRun = { ...pageDeps, signals: vaultSignals(win, () => vaultTargets(win), pageDeps.vaultOrigin, pageDeps.signalTimers ? { timers: pageDeps.signalTimers } : {}) };
  const now = deps.now ?? (() => Date.now());
  const perfNow = deps.perfNow ?? (() => performance.now());
  /** Google's redirect URI for a second request: this page's own origin (the env's authOrigin). */
  const authOrigin = deps.authOrigin ?? (typeof location === 'undefined' ? '' : location.origin);
  const scriptStart = perfNow();
  setMark(deps, CALLBACK_MARKS.start);
  const d = dom(win.document, SIGN_IN_WINDOW);
  // First: read the fragment and drop it from the URL and history entry.
  const fragment = parseCallbackFragment(win.location.hash);
  try {
    win.history.replaceState(null, '', win.location.pathname);
  } catch {
    // Nothing else to do; the page continues and never shows the URL.
  }

  if (isFramed(win)) {
    d.show(errorView(d, 'Sign-in stopped', `The ${BRAND.product} sign-in window can’t run inside another page.`));
    return 'refused';
  }
  // D347: back from Google with the opener (no COOP switch on the way): the vault's close watch may trust its handle.
  deps.signals.post('back');
  if (fragment.kind === 'no_state') {
    d.show(errorView(d, 'Sign-in stopped', 'Google’s answer didn’t belong to a sign-in started here. Start again from the app.'));
    return 'refused';
  }
  const taken = takeLogin(win.sessionStorage, fragment.state, now());
  // A parked entry (D341) is the email page's, for the screen after a cancel: no Google answer may use it. An exit
  // client's entry is `/home/callback`'s alone (D491): an answer that reaches this page for it is never relayed.
  if (!taken || taken.cancelled || taken.exit) {
    if (taken) zeroTaken(taken);
    d.show(errorView(d, 'Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.'));
    return 'refused';
  }

  d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signing in'), d.h('p', { class: 'muted' }, 'Finishing sign-in…')));
  // Batch 8b: a login of an app with email (its entry has the follow-up key) has more legs than one.
  const followKey = taken.followKey ?? null;
  // The head start, before anything else is asked: whichever request brought Google's access token, in both orders.
  if (followKey && fragment.kind === 'access' && deps.googleSeen) {
    deps.googleSeen(fragment.accessToken);
    setMark(deps, CALLBACK_MARKS.seen);
  }
  const home = taken.home ?? fragment.state;
  // D1057: a returning browser's silent email request: no explainer, whatever Google answered.
  if (followKey && taken.signinFirst && taken.leg === 'access') return signinFirstAccess(deps, fragment, taken, scriptStart);
  // D1057: a cancel on a returning browser's first Google screen goes back to the login's choices, as token_first's
  // does (D341); with no email context to go back to, it is relayed.
  if (followKey && taken.signinFirst && !taken.leg && !taken.task && fragment.kind === 'error' && fragment.error === GOOGLE_CANCEL) {
    const back = goBack(deps, taken, toSlot(fragment, taken).state, null, scriptStart);
    if (back) return back;
  }
  // The second request's silent attempt needed the user: ask once more, interactively (auth/google.ts), after a
  // screen that says what Google is about to ask and why (D264, G-M2).
  if (followKey && taken.leg === 'access' && fragment.kind === 'error' && SILENT_ERRORS.has(fragment.error) && !taken.interactive && taken.clientId && taken.loginHint) {
    const state = fragment.state;
    try {
      storeLoginEntry(win.sessionStorage, state, taken.relayKey, now(), undefined, { followKey, home, next: taken.next ?? 2, leg: 'access', clientId: taken.clientId, loginHint: taken.loginHint, interactive: true });
    } catch {
      // No storage for the next leg: the vault hears why (G-L2), and this window says so.
      return relayLeg(deps, { kind: 'error', state, error: 'storage_unavailable' }, taken, scriptStart);
    }
    const url = googleAccessUrl({ clientId: taken.clientId, authOrigin, state, loginHint: taken.loginHint, silent: false });
    zeroTaken(taken);
    explainEmailPrompt(d, {
      // A click, so Google's page loads as the user's own navigation.
      onContinue: () => void deps.signals.postThenLeave('google', () => win.location.assign(url)),
      // "Not now": the same as declining on Google's screen, for the vault's consent screen (D264).
      onSkip: () => {
        const again = takeLogin(win.sessionStorage, state, now());
        if (!again) {
          d.show(errorView(d, 'Sign-in stopped', 'This sign-in has expired or was already used. Start again from the app.'));
          return;
        }
        void relayLeg(deps, { kind: 'error', state, error: 'access_denied' }, again, perfNow());
      },
    });
    return 'confirm';
  }
  if (followKey && taken.seen === 'again') return addressAgain(deps, fragment, taken, scriptStart);
  if (followKey && taken.seen) return addedGoogle(deps, fragment, taken, scriptStart);
  // token_first (D270): the login's first answer (an access token), then its ID token request's.
  if (followKey && taken.tokenFirst && !taken.leg && !taken.task) return tokenFirstAccess(deps, fragment, taken, scriptStart);
  if (followKey && taken.leg === 'id') return tokenFirstId(deps, fragment, taken, scriptStart);
  return relayLeg(deps, toSlot(fragment, taken), taken, scriptStart);
}

/** D881: the banner change the email page started, if its outcome is the vault's word in `next`, with the app's name. */
function bannerChangeAt(storage: Storage, home: string, next: number | undefined, now: number): { action: BannerAction; appName: string; parentOrigin: string; frame?: FrameSite } | null {
  const ctx = readEmailContext(storage, home, now)?.context;
  const action = ctx?.bannerAction ?? null;
  return ctx && action && action.slot === next ? { action, appName: shownAppName(ctx.appName), parentOrigin: ctx.parentOrigin, ...(ctx.frame ? { frame: ctx.frame } : {}) } : null;
}

/** D881: a banner's Remove or Cancel whose Google check didn't finish: nothing changed (email-page.ts CHANGE_TEXT's words). */
function showChangeNotProved(d: Dom, win: PageWindow, home: string, now: () => number, at: { action: BannerAction; appName: string; parentOrigin: string; frame?: FrameSite }, error: string): void {
  const change = at.action;
  const appName = at.appName;
  const kind = change.provider === 'google' ? 'Google account' : 'email address';
  const removing = change.kind === 'unlink';
  const close = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'link-change-close' } }, 'Close');
  // As the email page's result: a finished sign-in goes on as Done does (the sharing sheet, D411); a stopped one closes.
  close.addEventListener('click', () => (change.signedIn ? closeOrShare(win, home, now()) : win.close()));
  d.show(
    d.h(
      'section',
      { class: 'panel', attrs: { id: 'link-change-result', 'data-kind': change.kind, 'data-outcome': 'not_proved' } },
      d.h('h1', {}, removing ? `The ${kind} wasn’t removed` : 'The link wasn’t cancelled'),
      // Which app, at which site, as the sign-in window's other screens say (email-page.ts `header`; no logo here).
      askerBox(d, ['Signing in to ', d.h('strong', {}, appTitle(appName))], at.parentOrigin, at.frame),
      alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'link-change-what' } }, removing ? `Nothing changed. The ${kind} still opens this wallet.` : 'Nothing changed. The link is still waiting.', ' ', 'Google didn’t finish checking it’s you.'),
      d.h('p', { attrs: { id: 'link-change-advice' } }, 'Close this window, then sign in to ', appWords(d, appName, APP_IN_LINE), ' again to try again.'),
      d.h('p', { class: 'code' }, supportCode(error)),
      d.h('div', { class: 'actions' }, close),
    ),
  );
}

/** The fragment as its relay slot's: an attempt under a fresh OAuth `state` (D341) answers the slot its entry names. */
function toSlot<F extends { state: string }>(fragment: F, taken: TakenLogin): F {
  return taken.slot ? { ...fragment, state: taken.slot } : fragment;
}

/**
 * D341: the user cancelled token_first's Google screen. Nothing is relayed (the vault keeps waiting, under its own
 * limit); the login's keys are parked under its slot (`cancelled`) for the email page, which shows the screen the
 * Google step started from: the method chooser, or case B's choices. `loginHint`: D273's retry was cancelled, so slot 1
 * already holds that account's access token. Null when there is no email context to go back to (the cancel is then
 * relayed as before).
 */
function goBack(deps: CallbackRun, taken: TakenLogin, slot: string, loginHint: string | null, scriptStart: number): Promise<CallbackOutcome> | CallbackOutcome | null {
  const { win } = deps;
  const now = deps.now ?? (() => Date.now());
  const { followKey, clientId, nonce } = taken;
  if (!followKey || !clientId || !nonce || taken.task) return null;
  if (!readEmailContext(win.sessionStorage, slot, now())) return null;
  try {
    // D994: the abandoned Google leg's two timings are not parked: the email step (or the next Google attempt, which
    // measures its own) starts from /login's alone.
    storeLoginEntry(win.sessionStorage, slot, taken.relayKey, now(), withoutFirstLeg(taken.timings), {
      followKey,
      clientId,
      nonce,
      tokenFirst: true,
      back: taken.back ?? 'chooser',
      cancelled: true,
      ...(taken.offer ? { offer: taken.offer } : {}),
      ...(taken.passkeyRoot ? { passkeyRoot: true } : {}),
      ...(taken.record ? { record: true } : {}),
      ...(loginHint ? { loginHint } : {}),
    });
  } catch {
    // The vault waits on the slot: it hears why (G-L2).
    return relayLeg(deps, { kind: 'error', state: slot, error: 'storage_unavailable' }, taken, scriptStart);
  }
  zeroTaken(taken);
  const d = dom(win.document, SIGN_IN_WINDOW);
  d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Sign in'), d.h('p', { class: 'muted' }, 'Google sign-in was cancelled.')));
  // `back` may not be acked yet (nothing awaited since it went out).
  return deps.signals.leave(() => win.location.assign(ownPage(win, `${FOLLOW_PATH}#${slot}`))).then(() => 'cancelled' as const);
}

/** Why token_first's checks, or the claim allow-list, ended a login here: the relayed code and what this window says. */
const STOPS = {
  tokeninfo_unavailable: `${BRAND.company} couldn’t check your Google sign-in with Google. Close this window and try again from the app.`,
  tokeninfo_client_mismatch: 'Google’s answer was for another app, so the sign-in was stopped. Close this window and try again from the app.',
  tokeninfo_invalid: 'Google’s answer couldn’t be used. Close this window and try again from the app.',
  google_account_mismatch: 'Google signed in a different account from the one you picked. Close this window and try again from the app.',
  token_has_pii: `Google sent more account details than ${BRAND.company} accepts, so the sign-in was stopped.`,
} as const;
export type CallbackStopCode = keyof typeof STOPS;

/**
 * Relays `{error: code}` to `slot` (with `claim`, the first claim outside the allow-list, for `token_has_pii`; best
 * effort), shows why, zeroes the entry's keys: the login ends here.
 */
async function stopLogin(deps: CallbackRun, taken: TakenLogin, slot: string, code: CallbackStopCode, claim?: string): Promise<CallbackOutcome> {
  const d = dom(deps.win.document, SIGN_IN_WINDOW);
  try {
    const named = claim !== undefined && RELAY_CLAIM_NAME.test(claim) ? { claim } : {};
    await deps.api.writeRelay(slot, await encryptRelayPayload(taken.relayKey, slot, { error: code, ...named }));
  } catch {
    // The vault ends the login at its limit instead; this window says why either way.
  }
  zeroTaken(taken);
  d.show(errorView(d, 'Sign-in stopped', STOPS[code], code));
  return 'stopped';
}

/**
 * token_first's first leg: Google's access token for `openid email`. tokeninfo names its client and `sub`; the token
 * goes to follow-up slot 1 beside that call (D994); then the silent openid-only ID token request for that `sub`, answered to the login's
 * own slot (`leg: 'id'`). The user cancelling Google's screen goes back to the login's choices (D341); any other
 * error of Google's is relayed: the login ends.
 */
async function tokenFirstAccess(deps: CallbackRun, fragment: Exclude<CallbackFragment, { kind: 'no_state' }>, taken: TakenLogin, scriptStart: number): Promise<CallbackOutcome> {
  const { win, api } = deps;
  const now = deps.now ?? (() => Date.now());
  const perfNow = deps.perfNow ?? (() => performance.now());
  const authOrigin = deps.authOrigin ?? (typeof location === 'undefined' ? '' : location.origin);
  const d = dom(win.document, SIGN_IN_WINDOW);
  /** D994: a pk_test_ app's timings for the next leg's entry: /login's, with this leg's two (firstLegTimings). */
  const carried = (): Record<string, number> | undefined =>
    taken.timings ? { ...taken.timings, ...firstLegTimings((deps.navigation ?? browserNavigation)(), scriptStart, perfNow()) } : undefined;
  /** This attempt's OAuth `state` (its next leg's too), and the relay slot it answers (D341: they differ after a cancel). */
  const state = fragment.state;
  const slot = taken.slot ?? state;
  // An ID token was never asked for here (it would carry the email, D270): never relayed, whatever it holds.
  if (fragment.kind === 'token') return relayLeg(deps, { kind: 'error', state: slot, error: 'invalid_response' }, taken, scriptStart);
  // The user cancelled Google's sign-in screen: back to the login's choices, nothing relayed (D341).
  if (fragment.kind === 'error' && fragment.error === GOOGLE_CANCEL) {
    const back = goBack(deps, taken, slot, null, scriptStart);
    if (back) return back;
  }
  if (fragment.kind !== 'access') return relayLeg(deps, { ...fragment, state: slot }, taken, scriptStart);
  const { clientId, nonce } = taken;
  const followKey = taken.followKey as Uint8Array;
  if (!clientId || !nonce) return relayLeg(deps, { kind: 'error', state: slot, error: 'invalid_response' }, taken, scriptStart);
  // The login hint: the access token's own `sub`, from Google (D270). Never a request without it.
  // D994 (cut 10): tokeninfo and the write to follow-up slot 1 leave side by side (the write doesn't need tokeninfo's
  // answer), both are waited for, and only then is anything judged, in the order it was before: tokeninfo's answer
  // first, then the write's. So the access token is still never kept across Google's next page, and the login's keys
  // are never zeroed under a write still on its way. The one call the code before didn't make: slot 1 is written for
  // an access token tokeninfo then refuses or can't check. That value is encrypted under the login's relay key (the
  // API holds only ciphertext), written once, and never read: the vault reads slot 1 only after an ID token relayed
  // with `access: 'follow'`, and none is (a stopped login relays an error and drops its keys; the record-only fallback
  // relays without it). It is gone when the slot expires (120 s). The issuer checks an access token's client itself.
  setMark(deps, CALLBACK_MARKS.tokeninfo);
  const asked = (deps.tokenInfo ?? accessTokenSub)(fragment.accessToken, clientId).then((answer) => {
    setMark(deps, CALLBACK_MARKS.tokeninfoDone);
    return answer;
  });
  const slot1 = liveFollowSlot(followKey, 1).id;
  setMark(deps, CALLBACK_MARKS.slot1);
  // Never rejects: a failed write is judged below, after tokeninfo's answer.
  const written: Promise<{ ok: true } | { ok: false; err: unknown }> = (async () => api.writeRelay(slot1, await encryptRelayPayload(taken.relayKey, slot1, { accessToken: fragment.accessToken })))().then(
    () => {
      setMark(deps, CALLBACK_MARKS.slot1Done);
      return { ok: true as const };
    },
    (err: unknown) => ({ ok: false as const, err }),
  );
  const [info, wrote] = await Promise.all([asked, written]);
  // A record-only login (no email login, so no match: D269's directory is best effort) doesn't need tokeninfo: when
  // it can't answer or refuses the token, the access token is dropped (slot 1's copy is never read, above) and the
  // login is batch B's openid login, with the account chooser and the login's nonce. Another client's token still ends it (that
  // isn't an outage). An app with email login stops on every failure: its match needs the account (D255).
  if (!info.ok && taken.record && info.reason !== 'wrong_client') return recordOnlyFallback(deps, taken, clientId, nonce, state, slot, scriptStart, carried());
  if (!info.ok) return stopLogin(deps, taken, slot, info.reason === 'wrong_client' ? 'tokeninfo_client_mismatch' : info.reason === 'unavailable' ? 'tokeninfo_unavailable' : 'tokeninfo_invalid');
  // Slot 1 holds the access token by now, or the login can't go on: it is never kept across Google's next page.
  if (!wrote.ok) {
    const { err } = wrote;
    const used = err instanceof ApiError && err.code === 'relay_used';
    try {
      // The vault waits on the login's slot: it hears that this login can't go on.
      await api.writeRelay(slot, await encryptRelayPayload(taken.relayKey, slot, { error: 'relay_failed' }));
    } catch {
      // The vault ends the login at its limit instead.
    }
    zeroTaken(taken);
    d.show(
      errorView(
        d,
        'Sign-in couldn’t finish',
        used ? 'This sign-in was already completed. Close this window.' : `${BRAND.company} couldn’t be reached to finish the sign-in. Close this window and try again from the app.`,
        err instanceof ApiError ? err.code : 'api_unavailable',
      ),
    );
    return 'relay_failed';
  }
  try {
    storeLoginEntry(win.sessionStorage, state, taken.relayKey, now(), carried(), idLegEntry(taken, info.sub, false));
  } catch {
    // The vault waits on this slot: it hears why (G-L2).
    return relayLeg(deps, { kind: 'error', state: slot, error: 'storage_unavailable' }, taken, scriptStart);
  }
  zeroTaken(taken);
  setMark(deps, CALLBACK_MARKS.toGoogle);
  await deps.signals.postThenLeave('google', () => win.location.assign(googleAuthUrl({ clientId, authOrigin, nonce, state, forceReauth: false, loginHint: info.sub, silent: true })));
  return 'relayed';
}

/**
 * A record-only login whose access token tokeninfo couldn't check: Google's openid-only ID token request with the
 * account chooser and the login's nonce, answered to the login's own slot. Its entry is a plain login's (no follow-up
 * key, no `leg`), so the callback relays that ID token with no `access: 'follow'` and closes: the vault reads no slot
 * 1 and records nothing (D269 best effort). The access token is never stored, and its encrypted copy in slot 1 (D994:
 * written beside tokeninfo) is never read: nothing but an ID token relayed with `access: 'follow'` makes the vault
 * read that slot.
 */
function recordOnlyFallback(
  deps: CallbackRun,
  taken: TakenLogin,
  clientId: string,
  nonce: string,
  state: string,
  slot: string,
  scriptStart: number,
  /** D994: the next leg's timings (a pk_test_ app's: /login's and this leg's), or none. */
  timings: Record<string, number> | undefined,
): CallbackOutcome | Promise<CallbackOutcome> {
  const now = deps.now ?? (() => Date.now());
  const authOrigin = deps.authOrigin ?? (typeof location === 'undefined' ? '' : location.origin);
  try {
    storeLoginEntry(deps.win.sessionStorage, state, taken.relayKey, now(), timings, slot !== state ? { slot } : {});
  } catch {
    // The vault waits on this slot: it hears why (G-L2).
    return relayLeg(deps, { kind: 'error', state: slot, error: 'storage_unavailable' }, taken, scriptStart);
  }
  zeroTaken(taken);
  setMark(deps, CALLBACK_MARKS.toGoogle);
  return deps.signals.postThenLeave('google', () => deps.win.location.assign(googleAuthUrl({ clientId, authOrigin, nonce, state, forceReauth: false }))).then(() => 'relayed' as const);
}

/** token_first's ID leg entry: the login's own slot again, for the openid-only ID token of `sub`. */
function idLegEntry(taken: TakenLogin, sub: string, interactive: boolean): Parameters<typeof storeLoginEntry>[5] {
  return {
    followKey: taken.followKey as Uint8Array,
    leg: 'id',
    tokenFirst: true,
    clientId: taken.clientId as string,
    nonce: taken.nonce as string,
    loginHint: sub,
    ...(interactive ? { interactive: true } : {}),
    ...(taken.caseB ? { caseB: taken.caseB } : {}),
    ...(taken.record ? { record: true } : {}),
    ...(taken.slot ? { slot: taken.slot } : {}),
    ...(taken.back ? { back: taken.back } : {}),
    ...(taken.offer ? { offer: taken.offer } : {}),
    ...(taken.passkeyRoot ? { passkeyRoot: true } : {}),
  };
}

/**
 * token_first's ID leg: the openid-only ID token of the account tokeninfo named. A silent failure Google needs the
 * user for is asked once more interactively, still openid only and for that account (D273); the user cancelling that
 * retry goes back to the login's choices (D341); a second failure, or any other error, is relayed. An ID token of
 * another account ends the login (`google_account_mismatch`).
 */
async function tokenFirstId(deps: CallbackRun, fragment: Exclude<CallbackFragment, { kind: 'no_state' }>, taken: TakenLogin, scriptStart: number): Promise<CallbackOutcome> {
  const { win } = deps;
  const now = deps.now ?? (() => Date.now());
  const authOrigin = deps.authOrigin ?? (typeof location === 'undefined' ? '' : location.origin);
  const state = fragment.state;
  const slot = taken.slot ?? state;
  const { clientId, nonce, loginHint } = taken;
  if (!clientId || !nonce || !loginHint) return relayLeg(deps, { kind: 'error', state: slot, error: 'invalid_response' }, taken, scriptStart);
  if (fragment.kind === 'error' && SILENT_ERRORS.has(fragment.error) && !taken.interactive) {
    try {
      storeLoginEntry(win.sessionStorage, state, taken.relayKey, now(), taken.timings ?? undefined, idLegEntry(taken, loginHint, true));
    } catch {
      return relayLeg(deps, { kind: 'error', state: slot, error: 'storage_unavailable' }, taken, scriptStart);
    }
    zeroTaken(taken);
    // Google's own page for the same account (it may ask the user to confirm or sign in again); no email is asked.
    await deps.signals.postThenLeave('google', () => win.location.assign(googleAuthUrl({ clientId, authOrigin, nonce, state, forceReauth: false, loginHint, silent: false })));
    return 'relayed';
  }
  // The user cancelled D273's interactive retry (Google's own page): back to the login's choices (D341).
  if (fragment.kind === 'error' && fragment.error === GOOGLE_CANCEL && taken.interactive) {
    const back = goBack(deps, taken, slot, loginHint, scriptStart);
    if (back) return back;
  }
  if (fragment.kind === 'access') return relayLeg(deps, { kind: 'error', state: slot, error: 'invalid_response' }, taken, scriptStart);
  if (fragment.kind === 'token' && unverifiedSub(fragment.idToken) !== loginHint) return stopLogin(deps, taken, slot, 'google_account_mismatch');
  // D1057: Google answered the silent request (not D273's retry) with a token the allow-list takes: this browser has
  // signed in here, for this client, and its email permission was given on Google's first screen.
  if (fragment.kind === 'token' && !taken.interactive) {
    const claims = unverifiedClaims(fragment.idToken);
    if (claims && disallowedClaim(claims) === null) keepMarker(deps, clientId, 'set');
  }
  return relayLeg(deps, { ...fragment, state: slot }, taken, scriptStart);
}

/**
 * A Google sign-in being added to a wallet, while each address may have one wallet only (`FollowProve` `address`): the
 * access token told the email service the account's address as it came (`googleSeen`); here it only names the account, and
 * goes nowhere else. Then the openid-only ID token of the vault's nonce for that account, silently, and once more with
 * Google's page when Google needs the person: that token alone is relayed. When tokeninfo can't name the account, the ID
 * token is asked for with the account chooser, as without the check. Another account's token, or another client's, ends it.
 */
async function addedGoogle(deps: CallbackRun, fragment: Exclude<CallbackFragment, { kind: 'no_state' }>, taken: TakenLogin, scriptStart: number): Promise<CallbackOutcome> {
  const { win } = deps;
  const now = deps.now ?? (() => Date.now());
  const authOrigin = deps.authOrigin ?? (typeof location === 'undefined' ? '' : location.origin);
  const { state } = fragment;
  const { clientId, nonce } = taken;
  const unusable = () => relayLeg(deps, { kind: 'error', state, error: 'invalid_response' }, taken, scriptStart);
  if (!clientId || !nonce) return unusable();
  /** Google once more for the ID token: of `sub`, or (null) of the account the person picks. */
  const askId = async (sub: string | null, silent: boolean): Promise<CallbackOutcome> => {
    const { seen: _seen, loginHint: _hint, interactive: _asked, relayKey, timings, ...kept } = taken;
    try {
      storeLoginEntry(win.sessionStorage, state, relayKey, now(), timings ?? undefined, sub === null ? kept : { ...kept, seen: 'id', loginHint: sub, ...(silent ? {} : { interactive: true }) });
    } catch {
      return relayLeg(deps, { kind: 'error', state, error: 'storage_unavailable' }, taken, scriptStart);
    }
    zeroTaken(taken);
    await deps.signals.postThenLeave('google', () => win.location.assign(googleAuthUrl({ clientId, authOrigin, nonce, state, forceReauth: false, ...(sub === null ? {} : { loginHint: sub, silent }) })));
    return 'relayed';
  };
  if (taken.seen === 'access') {
    // An ID token was never asked for here: never relayed.
    if (fragment.kind === 'token') return unusable();
    if (fragment.kind !== 'access') return relayLeg(deps, fragment, taken, scriptStart);
    const info = await (deps.tokenInfo ?? accessTokenSub)(fragment.accessToken, clientId);
    if (info.ok) return askId(info.sub, true);
    return info.reason === 'wrong_client' ? stopLogin(deps, taken, state, 'tokeninfo_client_mismatch') : askId(null, false);
  }
  const { loginHint } = taken;
  if (!loginHint) return unusable();
  if (fragment.kind === 'error' && SILENT_ERRORS.has(fragment.error) && !taken.interactive) return askId(loginHint, false);
  if (fragment.kind === 'token' && unverifiedSub(fragment.idToken) !== loginHint) return stopLogin(deps, taken, state, 'google_account_mismatch');
  return relayLeg(deps, fragment, taken, scriptStart);
}

/**
 * The address of a Google sign-in being added, asked for once more (`email_consent` with `link`): the access token told
 * the email service (`googleSeen`), and goes to the vault as the answer. Where Google itself says that this very account's
 * address isn't confirmed, that is the answer instead: the email service will never have it. Any other account, or no
 * word of Google's, changes nothing.
 */
async function addressAgain(deps: CallbackRun, fragment: Exclude<CallbackFragment, { kind: 'no_state' }>, taken: TakenLogin, scriptStart: number): Promise<CallbackOutcome> {
  if (fragment.kind === 'access' && taken.clientId) {
    const info = await (deps.tokenInfo ?? accessTokenSub)(fragment.accessToken, taken.clientId);
    if (info.ok && info.unverified && info.sub === taken.loginHint) return relayLeg(deps, { kind: 'error', state: fragment.state, error: GOOGLE_UNVERIFIED_RELAY_ERROR }, taken, scriptStart);
  }
  return relayLeg(deps, fragment, taken, scriptStart);
}

/**
 * D1057: sets the returning-browser marker for `clientId`, clears it (NOT_BEFORE_MS) or pauses it (PAUSE_MS), only
 * with the switch on. Never throws.
 */
function keepMarker(deps: CallbackRun, clientId: string | undefined, how: 'set' | 'clear' | 'pause'): void {
  if (!(deps.signinFirst ?? SIGNIN_FIRST_FOR_RETURNING) || !clientId) return;
  const now = deps.now ?? (() => Date.now());
  const markers = deps.markers === undefined ? markerStorage(deps.win) : deps.markers;
  if (how === 'set') markReturning(markers, clientId, now());
  else if (how === 'clear') clearReturning(markers, clientId, now());
  else pauseReturning(markers, clientId, now());
}

/**
 * D1057: a returning browser's silent email request (the login's ID token is already relayed). Its access token goes
 * to slot 1 and refreshes the marker. Google needing the user (SILENT_ERRORS: no grant for this account, a Google
 * session that refuses silent requests) or refusing (its own `access_denied`) clears the marker (today's order until
 * NOT_BEFORE_MS) and is told to the vault as "not given" (`access_denied`) with no screen here; any other answer (a
 * transient `server_error`, an `invalid_request`, a malformed one) is relayed as it is and pauses the marker (today's
 * order until PAUSE_MS): one bad answer from Google doesn't cost a month, and a lasting one isn't met on every
 * sign-in (an identity with no wallet would otherwise get `email_match_unavailable` on each retry). The
 * vault signs in a user with a wallet or an account as usual (D255) and shows only an identity with no wallet its
 * "Your Google email address is needed" screen (D264), in the follow-up mode this window goes on to. Never Hana's
 * explainer: the wallet may already be loading, and the window must not wait for an answer the sign-in doesn't need.
 */
function signinFirstAccess(deps: CallbackRun, fragment: Exclude<CallbackFragment, { kind: 'no_state' }>, taken: TakenLogin, scriptStart: number): Promise<CallbackOutcome> {
  if (fragment.kind === 'access') {
    keepMarker(deps, taken.clientId, 'set');
    return relayLeg(deps, fragment, taken, scriptStart);
  }
  if (fragment.kind === 'error' && (SILENT_ERRORS.has(fragment.error) || fragment.error === GOOGLE_CANCEL)) {
    keepMarker(deps, taken.clientId, 'clear');
    return relayLeg(deps, { kind: 'error', state: fragment.state, error: GOOGLE_CANCEL }, taken, scriptStart);
  }
  keepMarker(deps, taken.clientId, 'pause');
  return relayLeg(deps, fragment, taken, scriptStart);
}

/** What the explainer before Google's email prompt says (D264, G-M2). */
export const EMAIL_PROMPT_TEXT =
  `Google will now ask to share your email address with ${BRAND.company}. ${BRAND.company} uses it to find a wallet you may already have with that address and keeps it with your account. It doesn’t share it with the app you’re signing in to.`;

function explainEmailPrompt(d: ReturnType<typeof dom>, on: { onContinue: () => void; onSkip: () => void }): void {
  const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'email-prompt-continue' } }, 'Continue');
  const skip = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'email-prompt-skip' } }, 'Not now');
  go.addEventListener('click', () => {
    go.setAttribute('disabled', '');
    skip.setAttribute('disabled', '');
    on.onContinue();
  });
  skip.addEventListener('click', () => {
    go.setAttribute('disabled', '');
    skip.setAttribute('disabled', '');
    on.onSkip();
  });
  d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'One more step with Google'), d.h('p', { attrs: { id: 'email-prompt-text' } }, EMAIL_PROMPT_TEXT), d.h('div', { class: 'actions' }, skip, go)));
}

/** Relays one leg's answer to its slot (`fragment.state`), then goes on: the next leg, the follow-up mode, or closes. */
async function relayLeg(deps: CallbackRun, fragment: Exclude<CallbackFragment, { kind: 'no_state' }>, taken: TakenLogin, scriptStart: number): Promise<CallbackOutcome> {
  const { win, api } = deps;
  const now = deps.now ?? (() => Date.now());
  const perfNow = deps.perfNow ?? (() => performance.now());
  const authOrigin = deps.authOrigin ?? (typeof location === 'undefined' ? '' : location.origin);
  const d = dom(win.document, SIGN_IN_WINDOW);
  const { relayKey } = taken;
  const followKey = taken.followKey ?? null;
  const home = taken.home ?? fragment.state;
  // D270: an ID token with a claim outside the allow-list (an `email`, an `hd`) is never relayed, whichever leg.
  if (fragment.kind === 'token') {
    const claims = unverifiedClaims(fragment.idToken);
    const claim = claims ? disallowedClaim(claims) : null;
    if (claim !== null) {
      // A returning browser's first leg (sign-in first): its next sign-ins are today's order, for 30 days.
      if (taken.signinFirst && !taken.leg && !taken.task) keepMarker(deps, taken.clientId, 'clear');
      return stopLogin(deps, taken, fragment.state, 'token_has_pii', claim);
    }
  }
  let payload: RelayPayload | null = payloadFor(fragment, taken);
  // second_request: the login's own token says an access token follows, in slot 1 (never with a link task's proof, a
  // token_first login's or a record-only one's; a returning browser's record-only login's does, D1057: its access
  // token is for the issuer's directory, as token_first's).
  const accessLeg =
    !!followKey && !taken.leg && !taken.task && !taken.tokenFirst && (!taken.record || !!taken.signinFirst) && fragment.kind === 'token' && taken.clientId ? unverifiedSub(fragment.idToken) : null;
  if (accessLeg && payload && 'idToken' in payload) payload = { ...payload, access: 'follow' };
  // A pk_test_ app's login (/login stored its timings): this page's stages ride in the encrypted slot to the vault.
  // `callbackPrep` ends just before the POST; encrypting takes well under a millisecond.
  const timings = (): Record<string, number> | undefined =>
    taken.timings ? fitRelayTimings({ ...taken.timings, ...callbackTimings((deps.navigation ?? browserNavigation)(), scriptStart, perfNow()) }) : undefined;
  try {
    let value;
    try {
      const t = timings();
      value = await encryptRelayPayload(relayKey, fragment.state, t ? { ...payload, timings: t } : payload);
    } catch {
      // A token the relay format can't carry: tell the vault Google's answer was unusable.
      value = await encryptRelayPayload(relayKey, fragment.state, { error: 'invalid_response' });
    }
    payload = null;
    setMark(deps, CALLBACK_MARKS.relay);
    await writeLeg(deps, d, fragment.state, value, taken);
    // Belt: the keys the next steps use are live, never zeroed ones (a zeroed key's slot is anyone's to compute).
    refuseZeroedKey(relayKey);
    refuseZeroedKey(followKey);
    setMark(deps, CALLBACK_MARKS.relayed);
  } catch (err) {
    d.show(relayFailedView(d, err));
    zeroTaken(taken);
    return 'relay_failed';
  } finally {
    payload = null;
  }
  if (fragment.kind === 'error' && fragment.error === 'storage_unavailable') {
    zeroTaken(taken);
    d.show(errorView(d, 'Sign-in stopped', STORAGE_TEXT, 'storage_unavailable'));
    return 'relay_failed';
  }
  // D881: Google didn't give the proof of a banner's Remove or Cancel (cancelled on Google's screen, or an error). The
  // vault does nothing with an answer that isn't a proof and sends no further notice, so this window says what became
  // of it here instead of waiting in the follow-up mode for a word that won't come.
  if (followKey && taken.leg === 'proof' && fragment.kind === 'error') {
    const change = bannerChangeAt(win.sessionStorage, home, taken.next, now());
    if (change) {
      zeroTaken(taken);
      dropEmailContext(win.sessionStorage, home);
      showChangeNotProved(d, win, home, now, change, fragment.error);
      return 'relayed';
    }
  }
  // Every login with the follow-up key reads the vault's last word, a record-only one too (D865: a member is asked
  // before its wallet opens, whatever app it signs in through).
  if (followKey) {
    try {
      if (accessLeg) {
        // The second, silent request for the email scope: its answer goes to follow-up slot 1.
        const slot = liveFollowSlot(followKey, 1).id;
        try {
          storeLoginEntry(win.sessionStorage, slot, relayKey, now(), undefined, {
            followKey,
            home,
            next: 2,
            leg: 'access',
            clientId: taken.clientId as string,
            loginHint: accessLeg,
            ...(taken.signinFirst ? { signinFirst: true } : {}),
          });
        } catch (err) {
          // A zeroed key: nothing is written under it (refuseZeroedKey above makes this unreachable).
          if (err instanceof ZeroedKeyError) return deadEndZeroed(d, err);
          // The vault waits on slot 1: it hears why instead of waiting for the login's limit (G-L2).
          await tellStorageFailed(api, relayKey, slot);
          d.show(errorView(d, 'Sign-in stopped', STORAGE_TEXT, 'storage_unavailable'));
          return 'relay_failed';
        }
        await deps.signals.postThenLeave('google', () => win.location.assign(googleAccessUrl({ clientId: taken.clientId as string, authOrigin, state: slot, loginHint: accessLeg, silent: true })));
        return 'relayed';
      }
      // The vault's next notice, read by the email step's follow-up mode (it shows google-match's screens and banners).
      const next = taken.next ?? 2;
      try {
        storeLoginEntry(win.sessionStorage, home, relayKey, now(), undefined, { followKey, home, next });
      } catch (err) {
        if (err instanceof ZeroedKeyError) return deadEndZeroed(d, err);
        // The follow-up mode can't start: a screen the vault may show next would wait for nobody, so its answer slot
        // says why now (the vault ends the login with storage_unavailable if it asks).
        await tellStorageFailed(api, relayKey, liveFollowSlot(followKey, next + 1).id);
        d.show(errorView(d, 'Sign-in stopped', STORAGE_TEXT, 'storage_unavailable'));
        return 'relay_failed';
      }
    } finally {
      zeroTaken(taken);
    }
    await deps.signals.leave(() => win.location.assign(ownPage(win, `${FOLLOW_PATH}#${home}`)));
    return 'relayed';
  }
  zeroTaken(taken);
  d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signed in'), d.h('p', { class: 'muted' }, 'You can close this window.')));
  // D411: an `at_login` app's popup goes on to the email sharing sheet instead of closing (share-handoff.ts).
  await deps.signals.postThenLeave('relayed', () => closeOrShare(win, home, now()));
  return 'relayed';
}

/** The screen of a leg whose write failed: an HTTP answer's (409 `relay_used`, …), or no answer and a window that left. */
function relayFailedView(d: ReturnType<typeof dom>, err: unknown): HTMLElement {
  const used = err instanceof ApiError && err.code === 'relay_used';
  return errorView(
    d,
    'Sign-in couldn’t finish',
    used ? 'This sign-in was already completed. Close this window.' : `${BRAND.company} couldn’t be reached to finish the sign-in. Close this window and try again from the app.`,
    err instanceof ApiError ? err.code : 'api_unavailable',
  );
}

/** A zeroed key met after a write: the dead end, nothing written under it. */
function deadEndZeroed(d: ReturnType<typeof dom>, err: ZeroedKeyError): CallbackOutcome {
  d.show(relayFailedView(d, err));
  return 'relay_failed';
}

/** D1118 (Part B): the window went away while its leg waited on "Try again"; the leg is over, its keys zeroed. */
class LeftWindow extends Error {
  constructor() {
    super('The window left before this step finished');
    this.name = 'LeftWindow';
  }
}

/**
 * D1118 (Part B): the leg's write. writeRelay already sends a write that got no HTTP answer once more; when that one
 * gets none either, this window shows the same line and button as a window whose files didn't load ("Couldn’t load.",
 * "Try again"), and the button sends the same ciphertext again, as often as it is pressed. Meanwhile the login's keys
 * stay in memory (the next step needs them, so they aren't zeroed at the first failure); they are zeroed by the caller
 * once the write succeeds.
 *
 * Leaving ends the leg (PR review): on `pagehide` while it waits, the keys are zeroed, the button is gone (the
 * dead-end screen replaces it at once) and the leg throws LeftWindow, even if a write in flight then succeeds; a page
 * brought back from the back/forward cache (`pageshow`, `persisted`) shows the dead end and never resumes. An HTTP
 * answer (409 relay_used, 429, …) is thrown, for the caller's screens as before. The caller also refuses keys that are
 * all zero after the write (refuseZeroedKey), and every later entry and follow-up slot does (login-storage.ts).
 */
async function writeLeg(deps: CallbackRun, d: ReturnType<typeof dom>, slot: string, value: RelayCiphertext, taken: TakenLogin): Promise<void> {
  const { win, api } = deps;
  let left = false;
  let waiting = false;
  let stopWaiting: (() => void) | null = null;
  const deadEnd = (): void => d.show(relayFailedView(d, new LeftWindow()));
  const onLeave = (): void => {
    left = true;
    zeroTaken(taken);
    deadEnd();
    stopWaiting?.();
  };
  const onShow = (event: Event): void => {
    if (left && (event as PageTransitionEvent).persisted) deadEnd();
  };
  try {
    for (;;) {
      try {
        await api.writeRelay(slot, value);
      } catch (err) {
        if (left) throw new LeftWindow();
        if (err instanceof ApiError) throw err;
        if (!waiting) {
          win.addEventListener('pagehide', onLeave);
          win.addEventListener('pageshow', onShow);
          waiting = true;
        }
        await new Promise<void>((resolve) => {
          stopWaiting = resolve;
          pressTryAgain(d, resolve);
        });
        stopWaiting = null;
        if (left) throw new LeftWindow();
        continue;
      }
      if (left) throw new LeftWindow();
      return;
    }
  } finally {
    // The pageshow watch stays once the window has left: a restored page shows the dead end, never this leg.
    if (waiting) {
      win.removeEventListener('pagehide', onLeave);
      if (!left) win.removeEventListener('pageshow', onShow);
    }
  }
}

/** D1118: shows the line and button of a window that couldn't reach Journear; `onPress` when the button is pressed. */
function pressTryAgain(d: ReturnType<typeof dom>, onPress: () => void): void {
  const again = d.h('button', { class: BTN.primary, attrs: { type: 'button', id: 'relay-try-again' } }, LOAD_FAILED_TEXT.button);
  again.addEventListener('click', () => {
    again.setAttribute('disabled', '');
    onPress();
  });
  d.show(d.h('div', { class: 'load-failed', attrs: { role: 'alert', id: 'relay-failed' } }, d.h('p', {}, LOAD_FAILED_TEXT.line), again));
}

const STORAGE_TEXT = 'Your browser didn’t let this sign-in save what it needs. Allow this site to store data, then close this window and try again from the app.';

/** `{error: 'storage_unavailable'}` to a follow-up slot, best effort (the vault then stops instead of waiting). */
async function tellStorageFailed(api: AuthApi, relayKey: Uint8Array, slotId: string): Promise<void> {
  try {
    await api.writeRelay(slotId, await encryptRelayPayload(relayKey, slotId, { error: 'storage_unavailable' }));
  } catch {
    // The vault ends the login at its limit instead.
  }
}

/**
 * What this leg relays: the token (with case B's proof; token_first's says its access token is in slot 1), the access
 * token, a proof, or Google's error. An access token beside an ID token is never relayed (nothing asks for one).
 */
function payloadFor(fragment: CallbackFragment, taken: TakenLogin): RelayPayload {
  if (fragment.kind === 'error') return { error: fragment.error };
  if (fragment.kind === 'access') return taken.leg === 'access' ? { accessToken: fragment.accessToken } : { error: 'invalid_response' };
  if (fragment.kind !== 'token' || taken.leg === 'access') return { error: 'invalid_response' };
  if (taken.leg === 'proof') return { idToken: fragment.idToken, as: 'proof' };
  const follows = taken.leg === 'id' ? { access: 'follow' as const } : {};
  return { idToken: fragment.idToken, ...follows, ...(taken.caseB ? { caseB: taken.caseB } : {}) };
}
