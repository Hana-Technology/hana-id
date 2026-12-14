// The partner side of login step 1 (docs/batch-b-spec.md "Login"):
//
// - openLoginPopup runs synchronously in the partner's click handler, before any await:
//   window.open('{authOrigin}/login?v=<vault frame name>', 'hana-login-<32 hex>', 'popup,width=480,height=640'),
//   without noopener (the popup finds the vault through window.opener.frames[v]). Only in the user's click (D959): when
//   the browser says the page has no user activation now (`navigator.userActivation.isActive` not true), it doesn't
//   call window.open at all and counts the window as blocked, even where the site allows popups, so a call no click
//   started (a page load's silent reconnect asking for an address) never opens a sign-in window; the launcher (below)
//   asks for the click. A browser without `navigator.userActivation` decides itself, as before. (The approval window's
//   rule, approval-window.ts, D99.)
// - LoginAttempt then sends `hana_login` on the port, or `hana_login {popupBlocked: true}` when window.open returned
//   null (the vault shows its "Sign in with Hana" launcher and keeps the login pending). With a popup it polls
//   `popup.closed` every 100 ms until the vault reports `loginProgress: popup_connected`:
//   - closed first → `coop_blocks_popup` (partner COOP same-origin, or the user closed it before it loaded);
//   - 15 s from opening without `popup_connected` → `hana_cancelLogin`, close the popup, `login_timeout`
//     (`data.stage: 'connect'`).
//   After `popup_connected` it stops looking at `popup.closed`: from then on the vault watches its own handle on the
//   popup and ends the login with `login_cancelled` (`popup_closed`) when the user closes it (D347; vault/login.ts).
// - A login that REPLACES this one supersedes it (`login_cancelled`); the partner's cancelLogin() ends it with
//   `login_cancelled`, or `popup_blocked` when it was waiting on the launcher. Either way the vault is told
//   (`hana_cancelLogin`) when it has the request, so it drops its pending state.
// - Quiet sign-in piece 1 (D1009, docs/quiet-signin-spec.md section 3): a repeat login() while this one runs JOINS it
//   instead (HanaClient.login decides, from what this attempt knows): `asksOther` (another method: replace),
//   `waitingOnBlockedWindow` (replace: the new call has a click), `loading` (join: `chain` seen at least once),
//   `windowOpen` (join, and `focusWindow()`); with none of those the client asks the vault before it replaces.
import { type LoginMethod, type LoginResult, type PortMethod, type PortParamsMap, type PortResultMap, isEmailHint, isLoginMethod } from '@hana-id/core';
import { type HanaError, RpcCode, asHanaError, hanaError } from './errors.ts';
import { hasUserActivation } from './approval-window.ts';
import { randomHex } from './random.ts';

export const POPUP_POLL_MS = 100;
/** `popup_connected` must arrive this long after window.open. */
export const POPUP_CONNECT_TIMEOUT_MS = 15_000;
export const LOGIN_POPUP_FEATURES = 'popup,width=480,height=640';

/**
 * `hana.login(options)`: `method` opens that sign-in method directly instead of the popup's
 * chooser (an app with only Google never shows one); `emailHint` prefills the email field (no method, or
 * `'email'`). `'passkey'` opens the window on its passkey step: the user still clicks there before the device asks.
 * A method the app doesn't offer here rejects with `login_method_unavailable`.
 */
export interface LoginOptions {
  method?: LoginMethod;
  emailHint?: string;
}

/** A login's method and email hint, as the hana_login params carry them. */
export type LoginRequest = { method?: LoginMethod; emailHint?: string };

/** The options as hana_login params, or a HanaError (-32602) for bad ones. Synchronous: it runs before window.open. */
export function loginRequest(options: unknown): LoginRequest | HanaError {
  if (options === undefined) return {};
  const bad = (m: string) => hanaError(RpcCode.invalidParams, m);
  if (typeof options !== 'object' || options === null || Array.isArray(options)) return bad('login options must be an object');
  const o = options as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'method' && k !== 'emailHint') return bad(`Unknown login option: ${k.slice(0, 32)}`);
  if (o.method !== undefined && !isLoginMethod(o.method)) return bad("method must be 'google', 'email' or 'passkey'");
  if (o.emailHint !== undefined && (!isEmailHint(o.emailHint) || (o.method !== undefined && o.method !== 'email'))) return bad("emailHint must be an email address (and method 'email' or none)");
  return { ...(o.method !== undefined ? { method: o.method as LoginMethod } : {}), ...(o.emailHint !== undefined ? { emailHint: o.emailHint as string } : {}) };
}

/**
 * Opens the login popup. Returns null when the browser blocked it (or window.open threw), and, without calling
 * window.open, when the call isn't in the user's click. Synchronous.
 */
export function openLoginPopup(win: Window, authOrigin: string, vaultFrameName: string): Window | null {
  if (!hasUserActivation(win)) return null;
  try {
    return win.open(`${authOrigin}/login?v=${encodeURIComponent(vaultFrameName)}`, `hana-login-${randomHex(16)}`, LOGIN_POPUP_FEATURES) ?? null;
  } catch {
    return null;
  }
}

export interface LoginPort {
  /** Resolves once the vault is ready (rejects with vault_unavailable). */
  ready(): Promise<unknown>;
  send<M extends PortMethod>(method: M, params?: PortParamsMap[M]): Promise<PortResultMap[M]>;
}

/** What a login attempt ends with: a fresh login, or the vault turned out already logged in (no hana_login sent). */
export type LoginOutcome = { kind: 'login'; result: LoginResult } | { kind: 'already' };

export class LoginAttempt {
  readonly promise: Promise<LoginOutcome>;
  readonly popupBlocked: boolean;
  /** When hana_login was sent and answered (the `now` passed in; 0 until then): the `wait` and `port` timings. */
  sentAt = 0;
  repliedAt = 0;

  readonly #port: LoginPort;
  readonly #popup: Window | null;
  readonly #isLoggedIn: () => boolean;
  #settled = false;
  #sent = false;
  #connected = false;
  #cancelSent = false;
  #loading = false;
  #poll: ReturnType<typeof setInterval> | undefined;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #resolve!: (o: LoginOutcome) => void;
  #reject!: (e: HanaError) => void;

  /**
   * `popup` is what openLoginPopup returned, just before this. `isLoggedIn` is read once the vault is ready: a page
   * that called login() before the handshake finished may turn out to be unlocked already.
   */
  constructor(
    port: LoginPort,
    popup: Window | null,
    isLoggedIn: () => boolean,
    private readonly now: () => number = () => performance.now(),
    /** hana_login's method and email hint (`hana.login(options)`). */
    private readonly request: LoginRequest = {},
  ) {
    this.#port = port;
    this.#popup = popup;
    this.#isLoggedIn = isLoggedIn;
    this.popupBlocked = popup === null;
    this.promise = new Promise<LoginOutcome>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    if (popup) {
      this.#poll = setInterval(() => {
        if (!this.#connected && this.#popupClosed()) this.#fail(hanaError('coop_blocks_popup'), true);
      }, POPUP_POLL_MS);
      this.#deadline = setTimeout(() => {
        if (!this.#connected) this.#fail(hanaError('login_timeout', undefined, { stage: 'connect' }), true);
      }, POPUP_CONNECT_TIMEOUT_MS);
    }
    void this.#run();
  }

  get settled(): boolean {
    return this.#settled;
  }

  async #run(): Promise<void> {
    try {
      await this.#port.ready();
    } catch (e) {
      this.#fail(asHanaError(e), false);
      return;
    }
    if (this.#settled) return;
    if (this.#isLoggedIn()) {
      this.#stopWatching();
      this.#closePopup();
      this.#settle();
      this.#resolve({ kind: 'already' });
      return;
    }
    this.#sent = true;
    let result: LoginResult;
    try {
      this.sentAt = this.now();
      const params = { ...(this.popupBlocked ? { popupBlocked: true } : {}), ...this.request };
      result = await this.#port.send('hana_login', Object.keys(params).length > 0 ? params : undefined);
      this.repliedAt = this.now();
    } catch (e) {
      this.#fail(asHanaError(e), false);
      return;
    }
    if (this.#settled) return;
    this.#settle();
    this.#resolve({ kind: 'login', result });
  }

  /** The vault reported `loginProgress: popup_connected`. */
  connected(): void {
    if (this.#settled || !this.#sent) return;
    this.#connected = true;
    this.#stopWatching();
  }

  /**
   * The vault reported `loginProgress: chain`: from now this attempt is LOADING (the sign-in window may close itself;
   * the wallet's key is on its way), and stays so until it ends. Sticky on purpose: the vault can send `chain`,
   * `key_pending`, `chain` (Google's new key settling), and the last stage seen says nothing. Counted only after this
   * attempt's own `popup_connected`, so a replaced sign-in's late `chain` is never taken for this one's.
   */
  sawChain(): void {
    if (this.#settled || !this.#sent || !this.#connected) return;
    this.#loading = true;
  }

  /** Whether `chain` was seen at least once for this attempt and it has not ended. */
  get loading(): boolean {
    return this.#loading && !this.#settled;
  }

  /** Whether `request` (a repeat login()'s method and email hint) asks for something this attempt isn't doing. */
  asksOther(request: LoginRequest): boolean {
    if (request.method === undefined && request.emailHint === undefined) return false;
    return request.method !== this.request.method || request.emailHint !== this.request.emailHint;
  }

  /** Whether this attempt still waits for a click on the vault's "Sign in with Journear Passport" (no window yet). */
  get waitingOnBlockedWindow(): boolean {
    return this.popupBlocked && !this.#connected && !this.#settled;
  }

  /** Whether the window this page opened for the attempt is still open. */
  get windowOpen(): boolean {
    return this.#popup !== null && !this.#popupClosed();
  }

  /** Brings the attempt's window to the front (a repeat click on Sign in while it is open). */
  focusWindow(): void {
    try {
      this.#popup?.focus();
    } catch {
      // A cross-origin or COOP-severed handle may throw: the window stays where it is.
    }
  }

  /** A newer login replaced this one (the vault cancels its own pending login when it gets the new hana_login). */
  supersede(): void {
    this.#fail(hanaError('login_cancelled', 'A newer sign-in replaced this one'), false);
  }

  /** The partner called cancelLogin(). */
  cancel(): void {
    this.#fail(this.popupBlocked ? hanaError('popup_blocked') : hanaError('login_cancelled'), true);
  }

  /** The client is being destroyed: end with 4900 without touching the (closing) port. */
  abort(e: HanaError): void {
    this.#fail(e, false);
  }

  #fail(e: HanaError, tellVault: boolean): void {
    if (this.#settled) return;
    this.#settle();
    if (!this.#connected) this.#closePopup();
    if (tellVault && this.#sent && !this.#cancelSent) {
      this.#cancelSent = true;
      // The vault answers the old hana_login with login_cancelled, which this attempt no longer waits for.
      this.#port.send('hana_cancelLogin').catch(() => {});
    }
    this.#reject(e);
  }

  #settle(): void {
    this.#settled = true;
    this.#stopWatching();
  }

  #stopWatching(): void {
    clearInterval(this.#poll);
    clearTimeout(this.#deadline);
    this.#poll = undefined;
    this.#deadline = undefined;
  }

  #popupClosed(): boolean {
    try {
      return this.#popup?.closed === true;
    } catch {
      return false;
    }
  }

  #closePopup(): void {
    try {
      this.#popup?.close();
    } catch {
      // A COOP-severed or cross-origin handle may throw; nothing else to do.
    }
  }
}
