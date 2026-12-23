// `GET {authOrigin}/login` (docs/batch-b-spec.md "Login" steps 3–5): the login popup. It finds whoever prepared the
// login (the vault, or the export window), authenticates its reply by origin and window, checks it against the pinned
// SIGNER, recomputes the nonce, stores the relayKey under the state in its own sessionStorage and navigates to Google.
// It never sees a token: /login/callback relays Google's answer. When the vault offers email too (build plan batch 8a;
// `methods` in auth-params, sent only when the app's `loginMethods` include email), it shows a method chooser instead:
// "Continue with Google" goes to Google as above, "Continue with email" stores the email context (email-storage.ts)
// and navigates this window to /login/email, which runs the code step and relays the email token through the same
// slot. A preselected `method` (`hana.login({method})`) skips the chooser. An app without Google (`clientId` null, and
// `methods` without it) goes straight to the email step, and no Google address is ever made for it. It makes no API call (D77): the app's facts it shows
// and uses (name, parent origin, scope, Google client) are the authenticated preparer's, which read them from the API
// itself, and the API checks them again on POST /v1/login before anything is relayed (docs/security.md "The login
// popup trusts the vault's app facts"). The one exception is the passkey step (piece 6-2, passkey-page.ts): when the
// vault offered a passkey and this build has a passkey domain, two more buttons (sign in, create: D1083) run it here,
// without a navigation, and it writes the device's answer to the login relay and reads the vault's notices itself (the
// login relay only; the page's CSP opens `connect-src` to the API only in such a build).
//
// Opener modes:
//   partner  /login?v=<vault frame name>  opened by the partner page; the vault is window.opener.frames[v]
//   vault    /login?from=vault            opened by the vault's launcher; the vault is window.opener
//   export   /login?mode=export           opened by the export window (authOrigin); it is window.opener
//   home     /login?mode=home             opened by Hana Home (authOrigin, `/home`); it is window.opener. It prepares no
//                                         session: its message is `hana:home-params`, whose nonce commits to the Home
//                                         key (core home.ts `homeNonce`), and only Google is offered. This mode takes
//                                         no `hana:auth-params`, and no other mode takes `hana:home-params`: only a
//                                         same-origin opener at `/home` can supply a Home nonce. To open one app's
//                                         wallet Hana Home sends `hana:home-derive-params` instead: a session of one
//                                         use and key index 0 in one scope, whose nonce this window recomputes, and
//                                         Google is asked to sign the user in again (`max_age=0`). Either message
//                                         may name Hana Home's exit client (`exit`): Google then answers to
//                                         `/home/callback` (D491), the only page that takes an exit token. To cancel
//                                         one waiting link (D902) Hana Home sends `hana:home-cancel-params`: the
//                                         contract's `link_change` "cancel" nonce for one root, member and epoch,
//                                         which this window recomputes, for the shared Google client only, with the
//                                         account chooser and `max_age=0`. For a backup to ask to remove a
//                                         wallet's passkey (D1042) Hana Home sends `hana:home-retire-params`: the
//                                         `link_change` "retire-root" nonce for one root, actor and epoch, recomputed
//                                         here with the action fixed, on the same terms.
//
// SECURITY: auth-params carries relayKey, the one session secret that crosses postMessage. It is accepted only from
// the authenticated sender, kept only in sessionStorage, and the in-memory copy is zeroed.
import { type LoginMethod, RETIRE_ROOT_ACTION, type WindowMessage, base64UrlEncode, fromHex, homeNonce, identityKeyHex, isTestPublishableKey, linkChangeNonce, parseWindowMessage, passkeySwitchLeg, sessionNonce } from '@hana-id/core';
import { passkeySub } from '@hana-id/core/passkey';
import { type AuthApi, authApi } from './api.ts';
import { type MadePasskey, type PasskeyCredentials, type PasskeySession, webAuthnIn } from './passkey-device.ts';
import { PASSKEY_TEXT, type PasskeyStep, startPasskeyStep } from './passkey-page.ts';
import type { HanaEnv } from '../hana-env.ts';
import { BRAND } from '@hana-id/brand';
import { type Dom, SIGN_IN_WINDOW, askerBox, dom, errorView } from './dom.ts';
import { shownAppName, windowAppName } from './app-name.ts';
import { PageError, STORAGE_BLOCKED, safetyStop, uncheckedStop } from './errors.ts';

/** Where a partner sign-in starts again (D853's stop sentences). */
const FROM_APP = 'the app';
import { type EmailContext, storeEmailContext } from './email-storage.ts';
import { GOOGLE_EMAIL_FLOW, type GoogleEmailFlow, googleAuthUrl, googleTokenFirstUrl, loginGoogleRequest } from './google.ts';
import { type FollowEntry, addLoginTimings, storeLoginEntry, takeLogin } from './login-storage.ts';
import { SIGNIN_FIRST_FOR_RETURNING, isReturning, markerStorage } from './signin-first.ts';
import { askerTile } from './logo.ts';
import { type PageWindow, VAULT_FRAME_NAME, childFrame, fromPartnerVault, isFramed, ownPage } from './page-window.ts';
import { markEmailShare } from './share-handoff.ts';
import { sharedWalletLine } from './shared-wallet.ts';
import { BTN, alert, icon } from './ui.ts';
import { BACKUP_TEXT } from './backup-text.ts';
import { vaultSignals } from './vault-signal.ts';

export type OpenerMode = 'partner' | 'vault' | 'export' | 'home';

export { VAULT_FRAME_NAME };
export const HELLO_INTERVAL_MS = 100;
export const HELLO_TIMEOUT_MS = 15_000;
export const EXPORT_PATH = '/export';
/** Hana Home's page: the only opener whose `hana:home-params` the `home` mode takes. */
export const HOME_PATH = '/home';
/** The email step (auth/email-page.ts), reached by navigating this window; the fragment names the login (`#<relayId>`). */
export const EMAIL_PATH = '/login/email';
/** The heading of Hana Home's sign-in to cancel a waiting link (D898's words for option B, D902). */
export const HOME_CANCEL_SIGN_IN_TITLE = 'Sign in with Google to confirm it’s you';

export interface LoginPageDeps {
  win: PageWindow;
  env: HanaEnv;
  /** Device clock (only for sessionStorage entry ages). */
  now?: () => number;
  /** Monotonic ms for a pk_test_ app's `authCheck` timing; defaults to performance.now. */
  perfNow?: () => number;
  /** How a login asks Google for the email scope (auth/google.ts GOOGLE_EMAIL_FLOW; tests run every flow). */
  googleEmailFlow?: GoogleEmailFlow;
  /** D1057: sign-in first on a returning browser (auth/signin-first.ts SIGNIN_FIRST_FOR_RETURNING; tests set both). */
  signinFirst?: boolean;
  /** D1057: where the returning-browser marker is read (default: the auth origin's `localStorage`; null: none). */
  markers?: Storage | null;
  /**
   * Passkey sign-in (piece 6-2): the API's login relay (default: the env's), the browser's WebAuthn calls (default:
   * `navigator.credentials` when the browser has WebAuthn; null: it has none) and the auth origin's `localStorage` for
   * the passkeys made here (default: `window.localStorage`). None of them is touched unless the vault offered a passkey
   * and this build has one (`HanaEnv.passkey`).
   */
  api?: AuthApi;
  credentials?: PasskeyCredentials | null;
  saved?: Storage | null;
  setTimeout?: (fn: () => void, ms: number) => unknown;
}

export type LoginPageState =
  | { readonly stage: 'connecting'; readonly mode: OpenerMode }
  | { readonly stage: 'checking'; readonly mode: OpenerMode }
  /** The method chooser is shown (an app with email, or a passkey offered); a click moves on to `redirecting`. */
  | { readonly stage: 'choosing'; readonly mode: OpenerMode }
  /** Piece 6-2: the passkey step runs in this page (passkey-page.ts); its own stages are the step's. */
  | { readonly stage: 'passkey'; readonly mode: OpenerMode; readonly step: PasskeyStep }
  | { readonly stage: 'redirecting'; readonly mode: OpenerMode; readonly url: string }
  | { readonly stage: 'error'; readonly code: string };

export interface LoginPage {
  readonly state: LoginPageState;
  /** Resolves when the page reached `choosing`, `redirecting` or `error`. */
  readonly done: Promise<LoginPageState>;
  stop(): void;
}

/** The opener mode from the query, or null when the link is not one of the four forms exactly. */
export function openerMode(search: string): { mode: OpenerMode; vaultFrame?: string } | null {
  const q = new URLSearchParams(search);
  const keys = [...q.keys()];
  if (keys.length !== 1) return null;
  const values = q.getAll(keys[0] as string);
  if (values.length !== 1) return null;
  const value = values[0] as string;
  if (keys[0] === 'v' && VAULT_FRAME_NAME.test(value)) return { mode: 'partner', vaultFrame: value };
  if (keys[0] === 'from' && value === 'vault') return { mode: 'vault' };
  if (keys[0] === 'mode' && value === 'export') return { mode: 'export' };
  if (keys[0] === 'mode' && value === 'home') return { mode: 'home' };
  return null;
}

/** `window.opener.location.pathname` when the opener is same-origin, else null (a cross-origin read throws). */
function openerPath(opener: Window): string | null {
  try {
    return opener.location.pathname;
  } catch {
    return null;
  }
}

/**
 * The login entry's parts for Hana Home's exit client (D491): Google answers to `/home/callback`, which relays only an ID
 * token of this client with this nonce, and only for an entry marked so. None for the shared client.
 */
const exitEntry = (msg: { exit?: true; clientId: string }, nonce: string): FollowEntry => (msg.exit ? { exit: true, clientId: msg.clientId, nonce } : {});

/** Whether this build has a passkey domain, and it is exactly the auth origin's host (the window's own lock, 6.4). */
export function passkeyBuild(env: Pick<HanaEnv, 'passkey' | 'authOrigin'>): boolean {
  if (!env.passkey) return false;
  try {
    return env.passkey.rpId === new URL(env.authOrigin).hostname;
  } catch {
    return false;
  }
}

/** The auth origin's `localStorage`, or null where the browser refuses it. */
function localStore(win: PageWindow): Storage | null {
  try {
    return (win as unknown as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function startLoginPage(deps: LoginPageDeps): LoginPage {
  const { win, env } = deps;
  const now = deps.now ?? (() => Date.now());
  const perfNow = deps.perfNow ?? (() => performance.now());
  const d: Dom = dom(win.document, SIGN_IN_WINDOW);
  let state: LoginPageState = { stage: 'error', code: 'config_mismatch' };
  let finish: (s: LoginPageState) => void = () => {};
  const done = new Promise<LoginPageState>((resolve) => {
    finish = resolve;
  });
  let helloTimer: ReturnType<typeof setInterval> | undefined;
  let helloDeadline: ReturnType<typeof setTimeout> | undefined;
  let accepted = false;

  const stop = () => {
    clearInterval(helloTimer);
    clearTimeout(helloDeadline);
    win.removeEventListener('message', onMessage);
  };
  const fail = (code: string | number, title: string, message: string) => {
    stop();
    state = { stage: 'error', code: String(code) };
    d.show(errorView(d, title, message, String(code)));
    finish(state);
  };

  const parsed = openerMode(win.location.search);
  const opener = win.opener;
  // D347's signals: to the vault frame (partner mode) or the vault's window (vault mode). The export window's child
  // has no vault to tell (its opener is the export window, on authOrigin).
  const signals = vaultSignals(win, () => (!parsed || !opener || parsed.mode === 'export' || parsed.mode === 'home' ? [] : [parsed.mode === 'partner' ? childFrame(opener, parsed.vaultFrame as string) : opener]), env.vaultOrigin);

  function onMessage(event: Event): void {
    if (accepted || !parsed || !opener) return;
    const e = event as MessageEvent;
    if (parsed.mode === 'home') {
      // Hana Home's sign-in: its own message, from the same-origin opener at /home, and nothing else.
      const home = parseWindowMessage(e.data, ['hana:home-params']);
      const derive = home ? null : parseWindowMessage(e.data, ['hana:home-derive-params']);
      const cancel = home || derive ? null : parseWindowMessage(e.data, ['hana:home-cancel-params']);
      const retire = home || derive || cancel ? null : parseWindowMessage(e.data, ['hana:home-retire-params']);
      if ((!home && !derive && !cancel && !retire) || !fromPreparer(e, 'home')) return;
      accepted = true;
      stop();
      if (home) checkHome(home);
      else if (derive) checkHomeDerive(derive);
      else if (cancel) checkHomeChange(cancel, 'cancel', cancel.memberKey);
      else if (retire) checkHomeChange(retire, RETIRE_ROOT_ACTION, retire.actorKey);
      return;
    }
    const msg = parseWindowMessage(e.data, ['hana:auth-params']);
    if (!msg) return;
    if (!fromPreparer(e, parsed.mode, parsed.vaultFrame)) return;
    accepted = true;
    stop();
    void check(msg, parsed.mode);
  }

  /** Step 4's sender check for the opener mode. */
  function fromPreparer(e: MessageEvent, mode: OpenerMode, vaultFrame?: string): boolean {
    if (!opener) return false;
    if (mode === 'export') return e.origin === env.authOrigin && e.source === opener && openerPath(opener) === EXPORT_PATH;
    if (mode === 'home') return e.origin === env.authOrigin && e.source === opener && openerPath(opener) === HOME_PATH;
    if (mode === 'vault') return e.origin === env.vaultOrigin && e.source === opener;
    return fromPartnerVault(e, opener, vaultFrame as string, env.vaultOrigin);
  }

  /**
   * Hana Home's sign-in (`home` mode): the nonce must be the Home nonce of the message's own key, end and salt for the
   * pinned SIGNER, so this window never sends Google a nonce it can't account for (a session nonce least of all). Google
   * only, with the account chooser and no `max_age`; the relay key is stored as for any login and the callback relays
   * Google's answer. No app is named: the sign-in is to Hana Home itself.
   */
  function checkHome(msg: WindowMessage<'hana:home-params'>): void {
    state = { stage: 'checking', mode: 'home' };
    try {
      if (msg.signer !== env.signer) throw new PageError('config_mismatch', safetyStop(BRAND.home));
      const nonce = homeNonce({ signer: env.signer, homePublicKey: msg.homePublicKey, expiresAtMs: msg.expiresAtMs, salt: msg.salt });
      if (nonce !== msg.nonce) throw new PageError('config_mismatch', safetyStop(BRAND.home));
      try {
        storeLoginEntry(win.sessionStorage, msg.relayId, msg.relayKey, now(), undefined, exitEntry(msg, nonce));
      } catch {
        throw new PageError('storage_unavailable', STORAGE_BLOCKED);
      }
      const url = googleAuthUrl({ clientId: msg.clientId, authOrigin: env.authOrigin, nonce, state: msg.relayId, forceReauth: false, exit: msg.exit === true });
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, `Signing in to ${BRAND.home}`), d.h('p', { class: 'muted' }, 'Continuing to Google…')));
      state = { stage: 'redirecting', mode: 'home', url };
      finish(state);
      win.location.assign(url);
    } catch (err) {
      const e = err instanceof PageError ? err : new PageError('config_mismatch', uncheckedStop(BRAND.home));
      fail(e.code, 'Sign-in stopped', e.message);
    } finally {
      msg.relayKey.fill(0);
    }
  }

  /**
   * Hana Home opening one app's wallet (`home` mode, `hana:home-derive-params`): the nonce must be the session nonce of
   * the message's own scope, session key, end and salt, for exactly one use and key index 0 on the pinned SIGNER. Those
   * two are fixed here, not read from the message, so Hana Home can't be made to ask for any other session. Google
   * only, with `max_age=0`: Google is asked for a fresh sign-in, though it may show only its account chooser. No app is named and nothing of a
   * partner's is on this screen.
   */
  function checkHomeDerive(msg: WindowMessage<'hana:home-derive-params'>): void {
    state = { stage: 'checking', mode: 'home' };
    try {
      if (msg.signer !== env.signer) throw new PageError('config_mismatch', safetyStop(BRAND.home));
      const nonce = sessionNonce({ signer: env.signer, scopeId: msg.scopeId, sessionPublicKey: msg.sessionPublicKey, expiresAtMs: msg.expiresAtMs, keyIndex: 0, maxUses: 1, salt: msg.salt });
      if (nonce !== msg.nonce) throw new PageError('config_mismatch', safetyStop(BRAND.home));
      try {
        storeLoginEntry(win.sessionStorage, msg.relayId, msg.relayKey, now(), undefined, exitEntry(msg, nonce));
      } catch {
        throw new PageError('storage_unavailable', STORAGE_BLOCKED);
      }
      const url = googleAuthUrl({ clientId: msg.clientId, authOrigin: env.authOrigin, nonce, state: msg.relayId, forceReauth: true, exit: msg.exit === true });
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Choose your Google account again'), d.h('p', { class: 'muted' }, 'Continuing to Google…')));
      state = { stage: 'redirecting', mode: 'home', url };
      finish(state);
      win.location.assign(url);
    } catch (err) {
      const e = err instanceof PageError ? err : new PageError('config_mismatch', uncheckedStop(BRAND.home));
      fail(e.code, 'Sign-in stopped', e.message);
    } finally {
      msg.relayKey.fill(0);
    }
  }

  /**
   * Hana Home cancelling one waiting link (`home` mode, `hana:home-cancel-params`, D902): the nonce must be the
   * contract's `link_change` "cancel" nonce of the message's own scope, root, member, epoch and salt on the pinned
   * SIGNER, so this window never sends Google a nonce for any other change (the action is fixed here, never read from the
   * message). Google only, the shared client (no exit), with the account chooser and `max_age=0`. No app is named.
   *
   * The same for a backup asking to remove a wallet's passkey (`hana:home-retire-params`, D1042): the "retire-root"
   * nonce of the message's own scope, root, actor, epoch and salt. `action` is fixed by which message came (the
   * caller's two lines above), never by a field of it: a cancel's message can't ask for a removal's nonce, nor the
   * reverse. `memberKey` is the nonce's member field: the waiting member for a cancel, the asking backup itself for a
   * removal.
   */
  function checkHomeChange(msg: WindowMessage<'hana:home-cancel-params'> | WindowMessage<'hana:home-retire-params'>, action: 'cancel' | typeof RETIRE_ROOT_ACTION, memberKey: string): void {
    state = { stage: 'checking', mode: 'home' };
    try {
      if (msg.signer !== env.signer) throw new PageError('config_mismatch', safetyStop(BRAND.home));
      const nonce = linkChangeNonce(env.signer, msg.scopeId, action, fromHex(msg.rootKey), fromHex(memberKey), msg.epoch, msg.salt);
      if (nonce !== msg.nonce) throw new PageError('config_mismatch', safetyStop(BRAND.home));
      try {
        storeLoginEntry(win.sessionStorage, msg.relayId, msg.relayKey, now());
      } catch {
        throw new PageError('storage_unavailable', STORAGE_BLOCKED);
      }
      const url = googleAuthUrl({ clientId: msg.clientId, authOrigin: env.authOrigin, nonce, state: msg.relayId, forceReauth: true, exit: false });
      d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, HOME_CANCEL_SIGN_IN_TITLE), d.h('p', { class: 'muted' }, 'Continuing to Google…')));
      state = { stage: 'redirecting', mode: 'home', url };
      finish(state);
      win.location.assign(url);
    } catch (err) {
      const e = err instanceof PageError ? err : new PageError('config_mismatch', uncheckedStop(BRAND.home));
      fail(e.code, 'Sign-in stopped', e.message);
    } finally {
      msg.relayKey.fill(0);
    }
  }

  async function check(msg: WindowMessage<'hana:auth-params'>, mode: OpenerMode): Promise<void> {
    const checkStarted = perfNow();
    state = { stage: 'checking', mode };
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signing in'), d.h('p', { class: 'muted' }, 'Checking the sign-in…')));
    try {
      // The preparer is Hana code on vaultOrigin (or this origin's /export), authenticated by event.origin and
      // event.source above; it read the app's scope and Google client from GET /v1/app and the registry. Only the
      // pinned SIGNER and the nonce's commitment are checked here: no second GET /v1/app (D77).
      if (msg.signer !== env.signer) throw new PageError('config_mismatch', safetyStop(FROM_APP));
      const nonce = sessionNonce({
        signer: env.signer,
        scopeId: msg.scopeId,
        sessionPublicKey: msg.sessionPublicKey,
        expiresAtMs: msg.expiresAtMs,
        keyIndex: msg.keyIndex,
        maxUses: msg.maxUses,
        salt: msg.salt,
      });
      if (nonce !== msg.nonce) throw new PageError('config_mismatch', safetyStop(FROM_APP));
      // A link task (`hana.linkAccount`, batch 8b) signs in the new method with the vault's proof nonce instead.
      const task = mode !== 'export' && msg.task && msg.followKey ? msg.task : null;
      // The follow-up mode is for email, a record or a task only: a key sent only for a passkey (piece 6, a login with
      // `methods` that offer no email) leaves this window's Google sign-in exactly as it was.
      const follow = mode !== 'export' && msg.followKey && (msg.task || msg.emailRecord === true || msg.methods?.includes('email')) ? msg.followKey : null;
      /** token_first's record-only login (D270): an app without email login, so no follow-up mode after Google. */
      const record = !!follow && !task && msg.emailRecord === true;
      // Piece 6-2 (D1028): a passkey, only behind both locks: the vault offered one (its own gate: the env, the app,
      // the page's SDK) and this build has a passkey domain that is exactly this origin's host. Not in export mode (the
      // export window has its own step) nor in a link task. The follow-up key is copied for the passkey step before the
      // message's own copy is zeroed below; the Google and email paths never see it unless they had it before.
      const passkeyOn = mode !== 'export' && !task && passkeyBuild(env) && !!msg.methods?.includes('passkey') && msg.passkeyExpiresAtMs !== undefined && !!msg.followKey;
      const passkeyFollow = passkeyOn ? Uint8Array.from(msg.followKey as Uint8Array) : null;
      /** The values every passkey challenge of this sign-in commits to, copied from the checked message. */
      const passkeySession: PasskeySession | null = passkeyOn
        ? {
            signer: env.signer,
            scopeId: msg.scopeId,
            sessionPublicKey: Uint8Array.from(msg.sessionPublicKey),
            expiresAtMs: msg.expiresAtMs,
            keyIndex: msg.keyIndex,
            maxUses: msg.maxUses,
            salt: Uint8Array.from(msg.salt),
            passkeyExpiresAtMs: msg.passkeyExpiresAtMs as number,
          }
        : null;
      /** The browser's WebAuthn (none: many in-app and old browsers), asked only when a passkey is offered. */
      const webauthn = passkeyOn ? (deps.credentials === undefined ? webAuthnIn(win as unknown as Parameters<typeof webAuthnIn>[0]) : deps.credentials) : null;
      const googleNonce = task?.prove.method === 'google' ? task.prove.nonce : msg.nonce;
      // D1057: a browser that has signed in here before, for this Google client, signs in first (the marker is read
      // only with the switch on, and never for the export window or a task).
      const clientId = msg.clientId;
      const returning = clientId !== null && (deps.signinFirst ?? SIGNIN_FIRST_FOR_RETURNING) && mode !== 'export' && !task && isReturning(deps.markers === undefined ? markerStorage(win) : deps.markers, clientId, now());
      // The login's own Google request (auth/google.ts): token_first asks for the email access token first; on a
      // returning browser (D1057) the openid ID token comes first and the email permission second. None for an app
      // without Google (`clientId` null): this window then has no Google address to go to at all.
      // A Google sign-in being added while each address may have one wallet only: Google's address first, then the ID token
      // of the task's nonce from that same account (the callback asks for it).
      const addressFirst = task?.prove.method === 'google' && task.prove.address === true;
      const googleRequest =
        clientId === null
          ? null
          : addressFirst
            ? { url: googleTokenFirstUrl({ clientId, authOrigin: env.authOrigin, state: msg.relayId }), tokenFirst: false, signinFirst: false }
            : loginGoogleRequest({
              flow: deps.googleEmailFlow ?? GOOGLE_EMAIL_FLOW,
              clientId,
              authOrigin: env.authOrigin,
              nonce: googleNonce,
              state: msg.relayId,
              follow: !!follow,
              task: !!task,
              forceReauth: mode === 'export',
              returning,
            });
      // A record-only login under another flow (a popup built before the vault's switch) is batch B's openid login:
      // the callback then relays no access token, and the vault records nothing.
      /** The login entry's time: the passkey step's follow-up limit counts from it, as the email step's does. */
      const enteredAt = now();
      try {
        // pk_test_ apps: this page's part of the vault's hello → token (its checks, the nonce, the entry), forwarded
        // by the callback inside the encrypted relay slot. A duration on this page's clock, nothing else.
        const timings = isTestPublishableKey(msg.pk) ? { authCheck: Math.max(0, perfNow() - checkStarted) } : undefined;
        storeLoginEntry(
          win.sessionStorage,
          msg.relayId,
          msg.relayKey,
          enteredAt,
          timings,
          follow
            ? {
                followKey: follow,
                ...(clientId !== null ? { clientId } : {}),
                ...(task ? { task: true } : {}),
                ...(addressFirst ? { seen: 'access' as const, nonce: googleNonce } : {}),
                // token_first: the callback makes the ID token request after the access token, with this nonce.
                ...(googleRequest?.tokenFirst ? { tokenFirst: true, nonce: googleNonce } : {}),
                // D1057: the callback asks for the email permission after the ID token (and a cancel goes back to the
                // login's choices with this nonce, D341).
                ...(googleRequest?.signinFirst ? { signinFirst: true, nonce: googleNonce } : {}),
                ...(record ? { record: true } : {}),
              }
            : {},
        );
      } catch {
        throw new PageError('storage_unavailable', STORAGE_BLOCKED);
      } finally {
        msg.relayKey.fill(0);
        msg.followKey?.fill(0);
      }
      // D411: an `at_login` app's sign-in ends on the email sharing sheet instead of closing (share-handoff.ts).
      if (mode !== 'export' && !task && msg.emailShare === true) markEmailShare(win.sessionStorage, msg.relayId, now());
      /**
       * The slot this window's Google or email sign-in answers, and Google's URL for it: the login's own, or (D1035)
       * after "Use another way" on a passkey check, the switch leg's (`other` below).
       */
      let rid = msg.relayId;
      let url = googleRequest?.url ?? null;
      /** D1035: the chooser came back after a passkey check: Google and email only. */
      let switched = false;
      // The app's logo (batch C11), when the preparer sent one on this build's files origin.
      const intro = () =>
        // P11 (D934): a framed page's box says where the person is (dom.ts askerBox).
        askerBox(d, [task ? 'Adding a sign-in method in ' : 'Signing in to ', d.h('strong', {}, windowAppName(msg.appName))], msg.parentOrigin, msg.frame, askerTile(d, env, msg.logoUrl, shownAppName(msg.appName)));
      // D912: the other apps that use this wallet, as the vault sent them (none: nothing drawn, the screen as before).
      // Not in export mode: that sign-in only confirms it's you for the key window, which has its own words.
      const shared = () => (mode === 'export' ? null : sharedWalletLine(d, msg.otherApps, msg.otherAppsUnknown));
      // Email is offered only by the vault or the export window, only for an env with an email issuer. A passkey is not
      // among these: it has its own two locks (`passkeyOn` above) and its own button. Google is here exactly when the
      // message has its client: an app without Google never falls back to it.
      const offered = msg.methods?.filter((m) => m !== 'passkey');
      const methods: readonly LoginMethod[] = offered && offered.includes('email') && env.emailIssuerUrl ? offered : clientId !== null ? ['google'] : [];
      if (methods.length === 0) throw new PageError('config_mismatch', safetyStop(FROM_APP));
      /**
       * Passkey linking piece 4: `hana.linkAccount()` on a passkey wallet: the new method is its backup, and the 6-4
       * screens show its outcome (the vault's first notice is at slot 2: `backup.at` 0).
       */
      const backup: EmailContext['backup'] = task?.backup === true ? { provider: task.provider, at: 0 } : null;
      /** The email context: the email step's facts, and (batch 8b) the follow-up mode's, which a Google login needs too. */
      const storeContext = (proof: EmailContext['proof'] = null, signup: EmailContext['signup'] = null): boolean => {
        try {
          storeEmailContext(
            win.sessionStorage,
            rid,
            {
              pk: msg.pk,
              // D967, D970: the email step's screens word the name as this window does (`''` when not shown).
              appName: shownAppName(msg.appName),
              ...(msg.logoUrl ? { logoUrl: msg.logoUrl } : {}),
              // D912: for the email step's screens, which show the same line (not in export mode).
              ...(msg.otherApps && mode !== 'export' ? { otherApps: { count: msg.otherApps.count, names: [...msg.otherApps.names] } } : {}),
              ...(msg.otherAppsUnknown && mode !== 'export' ? { otherAppsUnknown: true as const } : {}),
              parentOrigin: msg.parentOrigin,
              // P11 (D934): the email step's screens say where the page is too.
              ...(msg.frame ? { frame: { ...msg.frame } } : {}),
              scopeId: msg.scopeId,
              sessionPublicKey: Uint8Array.from(msg.sessionPublicKey),
              expiresAtMs: msg.expiresAtMs,
              salt: Uint8Array.from(msg.salt),
              keyIndex: msg.keyIndex,
              maxUses: msg.maxUses,
              nonce: msg.nonce,
              clientId: methods.includes('google') ? clientId : null,
              methods: [...methods],
              // D348: a login the partner restricted to one method comes back to that method only after a cancel.
              ...(msg.method && methods.includes(msg.method) ? { method: msg.method } : {}),
              emailHint: msg.emailHint ?? null,
              opener: mode === 'vault' ? 'vault' : 'partner',
              vaultFrame: parsed?.vaultFrame ?? null,
              challengeId: null,
              proof,
              ...(signup ? { signup } : {}),
              ...(backup ? { backup: { ...backup } } : {}),
              exportMode: mode === 'export',
            },
            now(),
          );
          return true;
        } catch {
          fail('storage_unavailable', 'Sign-in stopped', STORAGE_BLOCKED);
          return false;
        }
      };
      const toGoogle = (tell: boolean) => {
        const target = url;
        // No client: no Google address was made, and none of the ways here is offered.
        if (target === null) return fail('config_mismatch', 'Sign-in stopped', safetyStop(FROM_APP));
        // The follow-up mode's context, and (D341) the screen a cancel on token_first's Google screen goes back to: a
        // record-only login has no follow-up mode, but its cancel returns to a chooser with Google only.
        if (follow && !storeContext()) return;
        // In a login that offered email, the vault reports `google` only when the popup says so (hana:auth-progress).
        // D347: the popup says so before every navigation to Google, so the vault's close watch never takes it (or an
        // IdP's COOP switch on arrival) for a close; the export window's child has no vault to tell.
        // D400: it navigates once the vault acked (or after SIGNAL_ACK_WAIT_MS): Chromium drops the signal's source
        // when the navigation starts in the same task.
        if (tell || mode !== 'export') signals.post('google');
        d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, mode === 'export' ? 'Confirm it’s you' : backup ? BACKUP_TEXT.heading : 'Signing in'), intro(), shared(), d.h('p', { class: 'muted' }, 'Continuing to Google…')));
        state = { stage: 'redirecting', mode, url: target };
        void signals.leave(() => {
          finish(state);
          win.location.assign(target);
        });
      };
      const toEmail = (proof: EmailContext['proof'] = null) => {
        if (!storeContext(proof)) return;
        const target = ownPage(win, `${EMAIL_PATH}#${rid}`);
        state = { stage: 'redirecting', mode, url: target };
        finish(state);
        win.location.assign(target);
      };
      if (task) {
        // `hana.linkAccount`: the new method's own sign-in, straight away (the SDK named it).
        const go = (): void => {
          if (task.prove.method === 'email') toEmail({ purpose: 'link_new', commitment: task.prove.commitment });
          else toGoogle(false);
        };
        if (!backup) return go();
        // Passkey linking piece 4 (D1065): a passkey wallet's backup says first that it is one, not a sign-in: "Add a
        // backup?" (W12 as a question, D1084), W13, the one method the app asked for in D1084's words ("Add Google as
        // backup" or "Add email as backup"), and Cancel (the window closes: the vault ends the link, cancelled). No
        // device-bound line (W14): no passkey answered in this window to read it from.
        const method = d.h('button', { class: 'jp-provider primary', attrs: { type: 'button', id: `backup-${task.provider}` } }, icon(d, task.provider === 'google' ? 'google' : 'mail'), task.provider === 'google' ? BACKUP_TEXT.offerGoogle : BACKUP_TEXT.offerEmail);
        const cancel = d.h('button', { class: `${BTN.secondary} jp-btn-lg`, attrs: { type: 'button', id: 'backup-cancel' } }, 'Cancel');
        method.addEventListener('click', () => {
          method.setAttribute('disabled', '');
          cancel.setAttribute('disabled', '');
          go();
        });
        cancel.addEventListener('click', () => {
          method.setAttribute('disabled', '');
          cancel.setAttribute('disabled', '');
          win.close();
        });
        d.show(
          d.h(
            'section',
            { class: 'panel', attrs: { id: 'backup-offer', 'data-device-bound': 'false' } },
            d.h('h1', {}, BACKUP_TEXT.offerHeading),
            intro(),
            shared(),
            alert(d, 'warning', { class: 'note', attrs: { id: 'backup-why' } }, BACKUP_TEXT.body),
            d.h('div', { class: 'actions stack' }, method, cancel),
          ),
        );
        state = { stage: 'choosing', mode };
        finish(state);
        return;
      }
      if ((!methods.includes('email') && !passkeyOn) || msg.method === 'google') {
        // A preselected Google (`method: 'google'`): the vault reported `google` itself.
        passkeyFollow?.fill(0);
        toGoogle(false);
        return;
      }
      if (msg.method === 'email' || !methods.includes('google')) {
        passkeyFollow?.fill(0);
        toEmail();
        return;
      }
      // The chooser: two or three buttons, nothing fetched. The relay key entry is already stored for every path. A
      // pk_test_ app's entry gets `choose` (chooser shown → click) added on the click.
      let chooserAt = perfNow();
      const chosen = () => addLoginTimings(win.sessionStorage, rid, { choose: Math.max(0, perfNow() - chooserAt) });
      /** Piece 6-2: the passkey step, made on the first click of its button and kept (its sheet's answers come back to it). */
      let passkey: PasskeyStep | null = null;
      const startPasskey = (): PasskeyStep => {
        const relayId = msg.relayId;
        const step = startPasskeyStep({
          d,
          win,
          api: deps.api ?? authApi(env.apiUrl),
          credentials: webauthn as PasskeyCredentials,
          saved: deps.saved === undefined ? localStore(win) : deps.saved,
          rpId: (env.passkey as { rpId: string }).rpId,
          session: passkeySession as PasskeySession,
          relayId,
          followKey: passkeyFollow as Uint8Array,
          takeEntry: () => takeLogin(win.sessionStorage, relayId, now()),
          header: () => [intro(), shared()],
          appName: shownAppName(msg.appName),
          signals,
          back: () => showChooser(),
          // Piece 6-4 (D1038): the backup at sign-up, email only, where the vault offered it (it read the contract's
          // `signup_link` mark) and this window has the email step.
          signupBackup: msg.signupBackup === true && methods.includes('email'),
          toBackup: (made: MadePasskey, deviceBound: boolean) => {
            // The email step for the backup's code: its purpose and commitment (the issuer computes the nonce from it),
            // and the passkey just made (public values) for the sign-up's Continue there. The login's entry stays.
            const s = passkeySession as PasskeySession;
            const commitment = {
              scopeId: s.scopeId,
              sessionPublicKey: Array.from(s.sessionPublicKey),
              expiresAtMs: s.expiresAtMs,
              keyIndex: s.keyIndex,
              maxUses: s.maxUses,
              salt: Array.from(s.salt),
              passkeyIk: identityKeyHex(s.scopeId, 'passkey', passkeySub(made.alg, made.key)),
            };
            if (!storeContext({ purpose: 'signup_backup', commitment }, { id: base64UrlEncode(made.id), alg: made.alg, key: base64UrlEncode(made.key), deviceBound, passkeyExpiresAtMs: s.passkeyExpiresAtMs })) return false;
            passkeyFollow?.fill(0);
            void signals.leave(() => win.location.assign(ownPage(win, `${EMAIL_PATH}#${relayId}`)));
            return true;
          },
          handOff: ({ relayKey, followKey, next, ahead }) => {
            // The email step's follow-up mode reads on from `next`, starting with the notice read here.
            if (!storeContext()) return false;
            try {
              storeLoginEntry(win.sessionStorage, relayId, relayKey, now(), undefined, { followKey, ...(clientId !== null ? { clientId } : {}), home: relayId, next, ahead });
            } catch {
              fail('storage_unavailable', 'Sign-in stopped', STORAGE_BLOCKED);
              return false;
            }
            void signals.leave(() => win.location.assign(ownPage(win, `${EMAIL_PATH}#${relayId}`)));
            return true;
          },
          other: ({ relayKey, followKey, atSlot }) => {
            // D1035 (the Tech Lead, 2026-12-11): the vault was told `{choice: 'other'}`; it now reads a token from
            // the switch leg's first slot, with the leg's own follow-up key, and checks it as a first answer. The leg's
            // entry is the login's own entry made again for those two (a Google or email sign-in of this app as it
            // would have been from the chooser), under the same relay key and the login's own nonce; nothing of the
            // passkey attempt is in it. Its time stays the login entry's, so no limit grows.
            let leg: ReturnType<typeof passkeySwitchLeg>;
            try {
              leg = passkeySwitchLeg(followKey, atSlot);
            } catch {
              fail('config_mismatch', 'Sign-in stopped', uncheckedStop(FROM_APP));
              return false;
            }
            try {
              const legFollow = follow ? leg.followKey : null;
              const request = clientId === null ? null : loginGoogleRequest({ flow: deps.googleEmailFlow ?? GOOGLE_EMAIL_FLOW, clientId, authOrigin: env.authOrigin, nonce: msg.nonce, state: leg.id, follow: !!legFollow, task: false, forceReauth: false });
              storeLoginEntry(
                win.sessionStorage,
                leg.id,
                relayKey,
                now(),
                isTestPublishableKey(msg.pk) ? {} : undefined,
                legFollow
                  ? { followKey: legFollow, ...(clientId !== null ? { clientId } : {}), ...(request?.tokenFirst ? { tokenFirst: true, nonce: msg.nonce } : {}), ...(record ? { record: true } : {}) }
                  : {},
                enteredAt,
              );
              if (msg.emailShare === true) markEmailShare(win.sessionStorage, leg.id, now());
              rid = leg.id;
              url = request?.url ?? null;
            } catch {
              fail('storage_unavailable', 'Sign-in stopped', STORAGE_BLOCKED);
              return false;
            } finally {
              leg.readKey.fill(0);
              leg.followKey.fill(0);
            }
            switched = true;
            passkeyFollow?.fill(0);
            chooserAt = perfNow();
            showChooser();
            return true;
          },
          now,
          perfNow,
          setTimeout: deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
          startedAt: enteredAt,
        });
        state = { stage: 'passkey', mode, step };
        return step;
      };
      /**
       * D1083: the two passkey buttons, from the start: "Sign in with a passkey" (W1, the key icon) and "Create a
       * passkey" (W6, the plus icon), and W7 to go under them, so the new-wallet warning costs no click. `primary`: the
       * sign-in button is the screen's primary (the page asked for a passkey by name). Create names W7 as its
       * description (`aria-describedby`), so a screen reader that reaches the button says the warning too.
       */
      const passkeyButtons = (primary: boolean): { signIn: HTMLButtonElement; create: HTMLButtonElement; note: HTMLElement } => ({
        signIn: d.h('button', { class: primary ? 'jp-provider primary' : 'jp-provider', attrs: { type: 'button', id: 'continue-passkey' } }, icon(d, 'key'), PASSKEY_TEXT.button, icon(d, 'chev-r', 'chev')) as HTMLButtonElement,
        create: d.h('button', { class: 'jp-provider', attrs: { type: 'button', id: 'create-passkey', 'aria-describedby': 'create-passkey-note' } }, icon(d, 'plus'), PASSKEY_TEXT.create, icon(d, 'chev-r', 'chev')) as HTMLButtonElement,
        note: d.h('p', { class: 'muted', attrs: { id: 'create-passkey-note' } }, PASSKEY_TEXT.createNote),
      });
      const showChooser = (): void => {
        // The login modal pattern (D765): one primary provider (Google), email second, then the two passkey buttons
        // from the start (D1083): "Sign in with a passkey" (W1) and "Create a passkey" (W6), with W7 under them.
        const buttons: HTMLElement[] = [];
        const google = d.h('button', { class: 'jp-provider primary', attrs: { type: 'button', id: 'continue-google' } }, icon(d, 'google'), 'Continue with Google', icon(d, 'chev-r', 'chev'));
        buttons.push(google);
        const email = methods.includes('email') ? d.h('button', { class: 'jp-provider', attrs: { type: 'button', id: 'continue-email' } }, icon(d, 'mail'), 'Continue with email', icon(d, 'chev-r', 'chev')) : null;
        if (email) buttons.push(email);
        const keys = passkeyOn && webauthn && !switched ? passkeyButtons(false) : null;
        const key = keys?.signIn ?? null;
        const make = keys?.create ?? null;
        if (key && make) buttons.push(key, make);
        const off = () => {
          for (const b of buttons) b.setAttribute('disabled', '');
        };
        google.addEventListener('click', () => {
          off();
          chosen();
          passkeyFollow?.fill(0);
          toGoogle(true);
        });
        email?.addEventListener('click', () => {
          off();
          chosen();
          passkeyFollow?.fill(0);
          toEmail();
        });
        // The device's sheet opens in the click (the step calls WebAuthn before it draws anything).
        key?.addEventListener('click', () => {
          off();
          chosen();
          (passkey ??= startPasskey()).signIn();
        });
        make?.addEventListener('click', () => {
          off();
          chosen();
          (passkey ??= startPasskey()).create();
        });
        // W23: a browser without WebAuthn gets no passkey button, and one muted line under the others.
        const noPasskeys = passkeyOn && !webauthn && !switched ? d.h('p', { class: 'muted', attrs: { id: 'no-passkeys' } }, PASSKEY_TEXT.noWebAuthn) : null;
        d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Sign in'), intro(), shared(), d.h('div', { class: 'providers' }, ...buttons), keys?.note ?? null, noPasskeys));
        state = { stage: 'choosing', mode };
      };
      /**
       * Piece 6-3: the page asked for a passkey by name (`login({method: 'passkey'})`): the passkey step's first screen,
       * "Sign in" with the chooser's two passkey buttons (D1083: W1 first, W6 with W7 under it) and no other method,
       * since the device's sheet still waits for a click in this window (6.12 Q8). W5 goes to the chooser. Nothing is
       * asked of the device or relayed until a click.
       */
      const showPasskeyFirst = (): void => {
        const { signIn: key, create: make, note } = passkeyButtons(true);
        const other = d.h('button', { class: `${BTN.ghost} jp-btn-lg`, attrs: { type: 'button', id: 'passkey-other' } }, PASSKEY_TEXT.anotherWay);
        const off = () => {
          for (const b of [key, make, other]) b.setAttribute('disabled', '');
        };
        key.addEventListener('click', () => {
          off();
          chosen();
          (passkey ??= startPasskey()).signIn();
        });
        make.addEventListener('click', () => {
          off();
          chosen();
          (passkey ??= startPasskey()).create();
        });
        other.addEventListener('click', () => showChooser());
        d.show(d.h('section', { class: 'panel', attrs: { id: 'passkey-first' } }, d.h('h1', {}, 'Sign in'), intro(), shared(), d.h('div', { class: 'providers' }, key, make), note, d.h('div', { class: 'actions stack' }, other)));
        state = { stage: 'choosing', mode };
      };
      // A passkey by name, in a browser with WebAuthn; without it (W23), the chooser, which says so.
      if (msg.method === 'passkey' && passkeyOn && webauthn) showPasskeyFirst();
      else showChooser();
      finish(state);
    } catch (err) {
      msg.relayKey.fill(0);
      const e = err instanceof PageError ? err : new PageError('config_mismatch', uncheckedStop(FROM_APP));
      fail(e.code, 'Sign-in stopped', e.message);
    }
  }

  if (isFramed(win)) {
    fail('config_mismatch', 'Sign-in stopped', `The ${BRAND.product} sign-in window can’t run inside another page.`);
  } else if (!parsed) {
    fail('config_mismatch', 'Sign-in stopped', 'This sign-in link is not valid. Start again from the app.');
  } else if (opener === null) {
    // No opener: the app's tab was closed or reloaded (or, for a vault window, its frame went) before this page
    // started, or the app's page cut the window off (COOP). The code keeps the technical hint; the page says what to do.
    fail('coop_blocks_popup', 'This window lost its link to the app', 'Close this window and start again from the app.');
  } else {
    state = { stage: 'connecting', mode: parsed.mode };
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Signing in'), d.h('p', { class: 'muted' }, 'Connecting…')));
    win.addEventListener('message', onMessage);
    const targetOrigin = parsed.mode === 'export' || parsed.mode === 'home' ? env.authOrigin : env.vaultOrigin;
    const hello = () => {
      const target = parsed.mode === 'partner' ? childFrame(opener, parsed.vaultFrame as string) : opener;
      try {
        (target as Window | null)?.postMessage({ v: 1, t: 'hana:auth-hello' }, targetOrigin);
      } catch {
        // The opener navigated away or the frame is gone; keep trying until the deadline.
      }
    };
    hello();
    helloTimer = setInterval(hello, HELLO_INTERVAL_MS);
    helloDeadline = setTimeout(() => {
      if (accepted) return;
      if (parsed.mode === 'home') fail('login_timeout', 'Sign-in stopped', `${BRAND.home} didn’t answer. Close this window and sign in again from ${BRAND.home}.`);
      else fail('login_timeout', 'Sign-in stopped', 'The app didn’t answer. Close this window and start again from the app.');
    }, HELLO_TIMEOUT_MS);
  }

  return {
    get state() {
      return state;
    },
    done,
    stop,
  };
}
