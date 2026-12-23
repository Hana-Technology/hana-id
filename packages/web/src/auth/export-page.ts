// `GET {authOrigin}/export` (docs/batch-b-spec.md "Key export"): a top-level window the vault's launcher opens. It
// takes only public values from the vault (export-context), then, on the user's click, runs a fresh login of its own:
// its own session key (max_uses = 1), nonce and relay keys, a child login popup in export mode (Google with
// max_age=0), its own relay read, token check, /v1/login, CKD decrypt and derivation. It shows the key only if it
// imports as the vault's address, only after a typed confirmation, and only while the user has "Show key" on (or into
// the clipboard on "Copy key", D268). The vault's cached PRK is never used, and no message in either direction carries
// key material.
//
// SECURITY: the key exists only in this window's memory, as the chain's private key bytes (PRK is zeroed as soon as
// they are derived). It is zeroed and the export ends (D111) at the first of: EXPORT_KEY_LIFETIME_MS (5 min) after
// it is derived, the vault session's end (the context's `sessionExpiresAtMs`, or `hana:export-end` from the vault on
// logout, revoke, expiry or a newer login), the vault frame going away, and the window closing. Exporting again
// needs a new window and a new Google sign-in. The Google token is dropped after /v1/login. A copied key leaves this
// window's control (D268): the page only tries to blank the clipboard (60 s after the last copy, at the erase and at
// pagehide, while it has focus), and never reads it.
//
// Added for D430 (the user, 2026-11-06: "an option to let the user export their private key just in case anything goes
// wrong"): a shown key hides again EXPORT_SHOW_MS (60 s) after Show; Continue, Show key and Copy key are armed by the
// approval popup's guard (approve-guard.ts: 1 s after the screen and the window's focus, then a moving pointer or Tab,
// and a click that starts after it), so a click carried from the launcher or a coached Enter reveals nothing; the
// warnings say plainly what the key is; and the login body names the chain (`exportChain`), a label the API records
// in its `key_exported` event (never relayed, not in the nonce).
//
// A wallet a passkey opened (docs/passkey-spec.md piece 6, "Key export" and 6.2; D1041): the vault's context names the
// passkey identity (`passkeySub`, public chain data), and the fresh sign-in is that passkey, asked here (this page is
// on the passkey domain; no child window, no relay): one device prompt in the click, user verification required, whose
// challenge this window builds from its own export session (its own session key, `max_uses` 1, the scope's passkey
// audience), never from a message, a URL or a server. The answer is checked before anything is sent, by the vault's own
// check (vault/passkey.ts `checkPasskeyAnswer`): the passkey settings, the record and the identity on both NEAR
// providers, the proof built and verified from this window's claims, and the passkey's removal (in force: nothing is
// sent; waiting: said first, as the sign-in window says it). The proof must be of the very passkey the vault named.
// Then POST /v1/login with the proof, the session key signing the passkey CKD payload (it covers the proof's exact
// text), the passkey's own path `{scope}#passkey#{sub}#n` (the vault's; nothing here changes a derivation), and from
// there the same steps, checks and erasing as for Google and email. The device's answer and the proof are credentials
// while fresh: memory only, never logged, dropped once sent.
import {
  ApiError,
  type AppConfig,
  type WalletChain,
  type CkdResult,
  EMAIL_PROVIDER,
  type EmailChainKey,
  type EmailSignerPolicy,
  type TokenLoginMethod,
  isJsonFormToken,
  isRelayToken,
  parseIssuerKeysView,
  parseSelfIssuedView,
  verifyEmailIdToken,
  EXPORT_MAX_AUTH_AGE_MS,
  type Jwk,
  type LoginBody,
  RELAY_KEY_BYTES,
  type RelayReadResponse,
  SALT_BYTES,
  type WindowMessage,
  addressOfExport,
  apiTakesNear,
  apiTakesSolana,
  apiTakesSui,
  base64UrlEncode,
  chainPrivateKey,
  ckdAppId,
  decryptCkd,
  decryptRelayPayload,
  extractPrk,
  jsonBytes,
  logoUrlOn,
  newAppKey,
  newSessionKey,
  parseWindowMessage,
  type SessionKeyFailure,
  sessionKeyFailure,
  randomBytes,
  relayIdFor,
  sessionNonce,
  signDerive,
  signSessionMessage,
  verifyGoogleIdToken,
} from '@hana-id/core';
import { PASSKEY_PROOF_TTL_MS, passkeyCkdPayload, passkeySessionNonce } from '@hana-id/core/passkey';
import { removalDateText } from '@hana-id/core/removal-text';
import { BRAND } from '@hana-id/brand';
import type { HanaEnv } from '../hana-env.ts';
import { PASSKEY_REMOVAL_MARGIN_MS, type PasskeySignIn, type SettingsRead, checkPasskeyAnswer, startSettingsRead } from '../vault/passkey.ts';
import { retryAfterPause } from '../path-check.ts';
import type { AuthApi } from './api.ts';
import { ChainLoginError, loginOnChain } from './chain-login.ts';
import { ServerClock } from './clock.ts';
import { type Dom, askerBox, dom, errorView, supportCode } from './dom.ts';
import { shownAppName, windowAppName } from './app-name.ts';
import { PageError, apiErrorCode, errorMessage, safetyStop, sessionKeyText } from './errors.ts';
import { askerTile } from './logo.ts';
import type { NearReader } from './near-rpc.ts';
import { exportPath } from './export-path.ts';
import { googleKeys } from './google-keys.ts';
import { EXPORT_CLIPBOARD_NOTE, EXPORT_CONFIRMATION, EXPORT_WARNING, type ExportClipboard, type KeyReveal, browserClipboard, exportSteps, exportString, keyReveal, screenGuard } from './key-reveal.ts';
import { type PasskeyCredentials, type PasskeySession, deviceErrorCode, deviceRefusal, getOptions, promptTimeout, relayAnswer, signInChallenge, webAuthnIn } from './passkey-device.ts';
import { PASSKEY_TEXT } from './passkey-page.ts';
import { BTN, alert } from './ui.ts';
import { type GestureCheck, type PageWindow, isFramed, isUserGesture, randomName } from './page-window.ts';

/** The export session's lifetime: it is used once, within minutes. */
export const EXPORT_SESSION_TTL_MS = 15 * 60_000;
/** How long the window waits for Google's answer in the relay. */
export const EXPORT_LOGIN_LIMIT_MS = 5 * 60_000;
/** How long the derived key stays in this window (user decision 2026-10-29, D111); never past the session's end. */
export const EXPORT_KEY_LIFETIME_MS = 5 * 60_000;
// The reveal's own constants and its clipboard type live with the reveal (key-reveal.ts), which Hana Home shares.
export { EXPORT_ACK, EXPORT_CLIPBOARD_CLEAR_MS, EXPORT_CONFIRMATION, EXPORT_COPIED_MS, EXPORT_COPY_UNAVAILABLE, EXPORT_SHOW_MS, EXPORT_WARNING, type ExportClipboard } from './key-reveal.ts';
/** How often the window checks its deadlines and that the vault frame is still there. */
export const EXPORT_CHECK_MS = 1_000;
const RELAY_WAIT_S = 25;
/** How often the child popup's `closed` is checked until it connects. */
const CHILD_WATCH_MS = 500;
/** Each chain's name in the window's words (D853: "Ethereum-style", never "EVM"). */
const CHAIN_NAMES = { stellar: 'Stellar', evm: 'Ethereum-style', near: 'NEAR', solana: 'Solana', sui: 'Sui' } as const;

/**
 * The login body's `exportChain` (the API's key_exported event label, D430): 'near', 'solana' and 'sui' each only to
 * an API that lists it in walletChains (D755, D1099): an older API refuses a value it doesn't know with a 400 that
 * would fail the export, so there such an export's event is recorded with no chain, as an older NEAR export's (D724).
 */
export function exportChainField(chain: WalletChain, app: AppConfig | null): { exportChain?: 'stellar' | 'evm' | 'near' | 'solana' | 'sui' } {
  if (chain === 'near' && !(app && apiTakesNear(app))) return {};
  if (chain === 'solana' && !(app && apiTakesSolana(app))) return {};
  if (chain === 'sui' && !(app && apiTakesSui(app))) return {};
  return { exportChain: chain };
}

/** The first step's line in an app without Google: the re-sign-in is a new code. */
export const EXPORT_EMAIL_INTRO = 'To be sure it’s you, enter a new code sent to your email.';

/**
 * Every line the passkey step adds, as the Tech Lead chose them; nothing else is drawn in words for it. The step's
 * other lines are this window's existing ones ("Sign in again to continue", "Export stopped", "The export could not
 * start.", the export's own checks).
 */
export const EXPORT_PASSKEY_TEXT = Object.freeze({
  /** Before the key leaves, in place of Google's and email's line (the Tech Lead's line for Home's move, 2026-12-11, piece 6-6). */
  intro: 'Confirm with your passkey first.',
  /** "Signing in" and W2 while the device's sheet is up; the window's wait line while the answer is used. */
  signingIn: PASSKEY_TEXT.signingIn,
  useYours: PASSKEY_TEXT.useYours,
  finishing: PASSKEY_TEXT.finishing,
  /** W20: the passkey that answered has no record on the chain. */
  notReady: PASSKEY_TEXT.notReady,
  /** W22: the chain or the answer couldn't be checked. */
  unchecked: PASSKEY_TEXT.unchecked,
  /** W23: no WebAuthn in this browser. */
  noWebAuthn: PASSKEY_TEXT.noWebAuthn,
  /** D1017 lines 7 and 8 (D1023's date) and the "move your money" line: the passkey's removal is in force. */
  removedNow: PASSKEY_TEXT.removedNow,
  removedOnStart: PASSKEY_TEXT.removedOnStart,
  removedMoney: PASSKEY_TEXT.removedMoney,
  /** D1017 line 6 as changed by D1027, and W11: a removal waits. */
  waitingStart: PASSKEY_TEXT.waitingStart,
  waitingEnd: PASSKEY_TEXT.waitingEnd,
  continue: PASSKEY_TEXT.continue,
  /** Another passkey than the wallet's answered (the Tech Lead's choice, 2026-12-11, D1041). */
  wrongPasskey: 'Wrong passkey.',
  /** This window's existing line for an export its own check stopped. */
  notChecked: 'This export couldn’t be checked, so it was stopped. Start again from the app.',
  /** This window's existing line for an export that can't begin (here: the device refused the page's domain). */
  notStarted: 'The export could not start.',
});

/** Why an export ended without an error: the key deadline passed, the vault session ended, or the vault went away. */
export type ExportEndReason = 'expired' | 'session_ended' | 'vault_gone';

export const EXPORT_END_TEXT: Readonly<Record<ExportEndReason, string>> = Object.freeze({
  expired: 'Your key was erased from this window: it is kept for 5 minutes only.',
  session_ended: 'Your key was erased from this window because your session in the app ended (you signed out, or it expired).',
  vault_gone: 'Your key was erased from this window because the app closed.',
});

export interface ExportPageDeps {
  win: PageWindow;
  env: HanaEnv;
  api: AuthApi;
  near: NearReader;
  /** Google's keys by kid (default: fetched from Google's JWKS, refetched once on an unknown kid). */
  jwks?: (kid: string) => Promise<Jwk | null>;
  deviceNow?: () => number;
  sleep?: (ms: number) => Promise<void>;
  isGesture?: GestureCheck;
  /** The Clipboard API's write (default: `navigator.clipboard` when the browser has one; null: none). Never read. */
  clipboard?: ExportClipboard | null;
  /** Whether this window has focus (default: `document.hasFocus()`); a clipboard write without it is refused. */
  hasFocus?: () => boolean;
  /** The guard's clock (default: Date.now; tests inject one): Continue, Show key and Copy key wait for it (D430). */
  guardNow?: () => number;
  /**
   * The browser's WebAuthn for a passkey wallet's export (default: `navigator.credentials` when the browser has it;
   * null: none). Asked only when the vault's context names a passkey.
   */
  credentials?: PasskeyCredentials | null;
}

export type ExportPageState = 'connecting' | 'ready' | 'signing_in' | 'confirm' | 'reveal' | 'ended' | 'error' | 'closed';

export interface ExportPage {
  readonly state: ExportPageState;
  readonly errorCode: string | null;
  /** Set when the state is `ended`. */
  readonly endReason: ExportEndReason | null;
  /** The child login popup's window name, once opened. */
  readonly childName: string | null;
  /** The export session is prepared and waits for the child popup's hello. */
  readonly awaitingChild: boolean;
  /** Resolves when the page reaches `confirm` or `error` after a sign-in (tests). */
  readonly settled: Promise<ExportPageState>;
}

export function startExportPage(deps: ExportPageDeps): ExportPage {
  const { win, env, api, near } = deps;
  const clock = new ServerClock(deps.deviceNow);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const isGesture = deps.isGesture ?? isUserGesture;
  const jwks = deps.jwks ?? googleKeys();
  const clipboard = (): ExportClipboard | null => (deps.clipboard === undefined ? browserClipboard() : deps.clipboard);
  const hasFocus = deps.hasFocus ?? (() => win.document.hasFocus());
  const d: Dom = dom(win.document);
  const opener = win.opener;
  // The buttons that reveal or copy the key sit behind the approval popup's guard (D430, key-reveal.ts).
  const guard = screenGuard({ win, isGesture, hasFocus, ...(deps.guardNow ? { now: deps.guardNow } : {}) });

  let state: ExportPageState = 'connecting';
  let errorCode: string | null = null;
  let context: WindowMessage<'hana:export-context'> | null = null;
  let app: AppConfig | null = null;
  let child: Window | null = null;
  let childName: string | null = null;
  /** The pending sign-in's secrets (memory only). */
  let pending: {
    relayId: string;
    relayKey: Uint8Array;
    relayReadKey: Uint8Array;
    params: WindowMessage<'hana:auth-params'>;
    keyPair: CryptoKeyPair;
    helloAccepted: boolean;
  } | null = null;
  /** The chain's private key bytes, after a verified login. */
  let key: Uint8Array | null = null;
  /** Server-clock ms past which the key is erased (D111): derivation + EXPORT_KEY_LIFETIME_MS, capped by the session. */
  let keyDeadline = Number.POSITIVE_INFINITY;
  /** Server-clock ms at which the passkey's waiting removal takes force (D1041); none: never. */
  let removalAt = Number.POSITIVE_INFINITY;
  let keyTimer: ReturnType<typeof setTimeout> | null = null;
  let checker: ReturnType<typeof setInterval> | null = null;
  let endReason: ExportEndReason | null = null;
  /** The reveal step's box and buttons (key-reveal.ts), while they show. */
  let reveal: KeyReveal | null = null;
  /**
   * The passkey step (D1041). `attempt` counts its prompts: an answer of an earlier one is dropped. `ahead` is the
   * next prompt's session key, made before the click so the device's sheet opens inside it. `passkeyRun` is the
   * prompt's own session (memory only), from the click until its proof was used or dropped.
   */
  let attempt = 0;
  type AheadKey = { key: Awaited<ReturnType<typeof newSessionKey>> } | { failure: SessionKeyFailure };
  let ahead: { made: Promise<AheadKey>; now: AheadKey | null } | null = null;
  let passkeyRun: { salt: Uint8Array; sessionPublicKey: Uint8Array; expiresAtMs: number; proofExpiresAtMs: number; privateKey: CryptoKey } | null = null;
  let settle: (s: ExportPageState) => void = () => {};
  const settled = new Promise<ExportPageState>((r) => {
    settle = r;
  });

  /** Email is offered when the app enables it, its scope serves it and this env pins an issuer (as the vault decides). */
  const emailOffered = (a: AppConfig, scopeId: string): boolean =>
    !!(env.emailIssuerUrl && env.emailIss && a.loginMethods?.includes('email') && a.email?.aud === `email:${scopeId}`);

  /** An email token for this window's session, against the chain's email keys and policy and the scope's client. */
  async function checkEmailToken(token: string, nonce: string, scopeId: string): Promise<{ provider: 'email'; sub: string; expMs: number }> {
    let scope: unknown;
    let keys: unknown;
    let policy: unknown;
    try {
      [scope, keys, policy] = await Promise.all([
        near.view(env.signer, 'scope_for_client', { provider: EMAIL_PROVIDER, aud: `email:${scopeId}` }),
        near.view(env.signer, 'get_issuer_keys', { provider: EMAIL_PROVIDER }),
        near.view(env.signer, 'get_self_issued', { provider: EMAIL_PROVIDER }),
      ]);
    } catch {
      throw new PageError('api_unavailable', 'Journear couldn’t check your email sign-in right now. Try again.');
    }
    if (scope !== scopeId) throw new PageError('config_mismatch', errorMessage('config_mismatch'));
    // Parsed strictly, as the vault's NearView does (W-L2): a malformed answer refuses, never a key list or a policy
    // built from the entries that happened to parse.
    let chainKeys: EmailChainKey[];
    let signerPolicy: EmailSignerPolicy | null;
    try {
      chainKeys = parseIssuerKeysView(keys) ?? [];
      signerPolicy = parseSelfIssuedView(policy);
    } catch {
      throw new PageError('api_unavailable', 'Journear couldn’t check your email sign-in right now. Try again.');
    }
    const checked = await verifyEmailIdToken(token, { iss: env.emailIss as string, aud: `email:${scopeId}`, nonce, nowMs: clock.now(), keys: chainKeys, policy: signerPolicy });
    if (!checked.ok) throw new PageError(checked.code === 'key_pending' ? 'api_unavailable' : 'token_invalid', errorMessage(checked.code === 'key_pending' ? 'api_unavailable' : 'token_invalid'));
    return { provider: EMAIL_PROVIDER, sub: checked.token.sub, expMs: checked.token.exp * 1000 };
  }

  /**
   * The path the export derives (batch 7; export-path.ts, shared with Hana Home): the identity's own, or its account
   * root's once both providers confirm it (D263). (The key is shown only if it is the vault session's address, which
   * the vault resolved the same way.) D1045: in a build with passkeys on, a backup of a wallet made with a passkey
   * derives that passkey's own path; the vault starts such an export only for a session a backup opened.
   */
  const pathFor = async (scopeId: string, who: { provider: 'google' | 'email'; sub: string }, keyIndex: number): Promise<string> =>
    (await exportPath({ near, signer: env.signer, scopeId, who, keyIndex, passkeyRoot: !!env.passkey })).path;

  const stopTimers = () => {
    if (keyTimer !== null) clearTimeout(keyTimer);
    if (checker !== null) clearInterval(checker);
    keyTimer = null;
    checker = null;
  };

  const wipe = () => {
    key?.fill(0);
    key = null;
    if (pending) {
      pending.relayKey.fill(0);
      pending.relayReadKey.fill(0);
      pending.params.relayKey.fill(0);
      pending.params.salt.fill(0);
    }
    pending = null;
    passkeyRun?.salt.fill(0);
    passkeyRun = null;
    ahead = null;
  };

  const finished = () => state === 'ended' || state === 'error' || state === 'closed';

  const fail = (code: string | number, message: string) => {
    if (finished()) return;
    wipe();
    stopTimers();
    state = 'error';
    errorCode = String(code);
    d.show(errorView(d, 'Export stopped', message, String(code)));
    settle(state);
  };

  /** Erases the key and ends the export for good (D111): a new export needs a new window and a new sign-in. */
  function end(reason: ExportEndReason): void {
    if (finished()) return;
    wipe();
    // Off the screen for good, and a copied key blanked where the browser allows it (D268).
    reveal?.end();
    reveal = null;
    stopTimers();
    try {
      child?.close();
    } catch {
      // Already closed.
    }
    state = 'ended';
    endReason = reason;
    d.show(
      d.h(
        'section',
        { class: 'panel export', attrs: { role: 'status' } },
        d.h('h1', {}, 'Export ended'),
        alert(d, 'info', {}, EXPORT_END_TEXT[reason]),
        d.h('p', { class: 'muted' }, 'To export again, start again from the app; you’ll need to sign in again. You can close this window.'),
      ),
    );
    settle(state);
  }

  /** The session's end from the vault's context (server-corrected ms), when it sent one. */
  const sessionEnd = () => context?.sessionExpiresAtMs ?? Number.POSITIVE_INFINITY;

  /** Ends the export if a deadline passed or the vault frame is gone; true if it ended. */
  function check(): boolean {
    if (finished()) return true;
    const now = clock.now();
    if (key !== null && now >= removalAt) {
      failRemoved(null);
      return true;
    }
    if (key !== null && now >= keyDeadline) {
      end(now >= sessionEnd() ? 'session_ended' : 'expired');
      return true;
    }
    if (now >= sessionEnd()) {
      end('session_ended');
      return true;
    }
    let gone = false;
    try {
      gone = opener?.closed === true;
    } catch {
      gone = false;
    }
    if (gone) {
      end('vault_gone');
      return true;
    }
    return false;
  }

  function onMessage(event: Event): void {
    const e = event as MessageEvent;
    if (e.origin === env.vaultOrigin && e.source === opener && parseWindowMessage(e.data, ['hana:export-end'])) {
      end('session_ended');
      return;
    }
    if (state === 'connecting' && context === null) {
      if (e.origin !== env.vaultOrigin || e.source !== opener) return;
      const msg = parseWindowMessage(e.data, ['hana:export-context']);
      if (!msg) return;
      context = msg;
      void checkContext(msg);
      return;
    }
    if (pending && !pending.helloAccepted && child !== null && e.source === child && e.origin === env.authOrigin) {
      if (!parseWindowMessage(e.data, ['hana:auth-hello'])) return;
      pending.helloAccepted = true;
      try {
        child.postMessage(pending.params, env.authOrigin);
      } catch {
        fail('login_cancelled', 'The sign-in window closed. Try again.');
        return;
      } finally {
        // postMessage cloned it; this window keeps only pending.relayKey, for the decrypt.
        pending?.params.relayKey.fill(0);
      }
      void awaitToken();
    }
  }

  async function checkContext(msg: WindowMessage<'hana:export-context'>): Promise<void> {
    try {
      if (msg.signer !== env.signer) throw new PageError('config_mismatch', safetyStop('the app'));
      // A Solana export only in a build with the Solana switch on (the vault reports no Solana address otherwise).
      if (msg.chain === 'solana' && !env.solana) throw new PageError('config_mismatch', safetyStop('the app'));
      // A Sui export likewise only with the Sui switch on.
      if (msg.chain === 'sui' && !env.sui) throw new PageError('config_mismatch', safetyStop('the app'));
      try {
        app = await api.getApp(msg.pk, msg.parentOrigin);
      } catch (err) {
        const code = apiErrorCode(err);
        throw new PageError(code, errorMessage(code));
      }
      if (app.signer !== env.signer || app.scopeId !== msg.scopeId) throw new PageError('config_mismatch', 'This export didn’t match this app’s settings, so it was stopped. Start again from the app.');
      // An app without Google signs in again by email: with no email sign-in here either, there is nothing to offer.
      if (app.google === null && msg.passkeySub === undefined && !emailOffered(app, msg.scopeId)) throw new PageError('login_method_unavailable', errorMessage('login_method_unavailable'));
      clock.sync(app.serverTimeMs);
      if (finished()) return;
      if (msg.passkeySub !== undefined) {
        // A passkey's wallet (D1041): only in a build whose passkey domain is this origin's own host (a page elsewhere
        // would make proofs the contract refuses), and only in a browser that can ask for a passkey (W23).
        if (!passkeyHere()) throw new PageError('config_mismatch', EXPORT_PASSKEY_TEXT.notChecked);
        if (!webauthn()) return fail('passkey_unavailable', EXPORT_PASSKEY_TEXT.noWebAuthn);
        armSessionKey();
      }
      checker = setInterval(check, EXPORT_CHECK_MS);
      if (check()) return;
      showReady();
    } catch (err) {
      const e = err instanceof PageError ? err : new PageError('config_mismatch', 'This export couldn’t be checked, so it was stopped. Start again from the app.');
      fail(e.code, e.message);
    }
  }

  /**
   * The app's logo (batch C11): this window's own GET /v1/app answer when it carries the field (as for the name), else
   * the vault's context; shown and passed on only from this build's files origin.
   */
  function logoUrl(): string | null {
    const ctx = context as WindowMessage<'hana:export-context'>;
    return logoUrlOn(env.filesOrigin, app && app.logoUrl !== undefined ? app.logoUrl : ctx.logoUrl);
  }

  /** The wallet's address as the system's key/value row (mono value). */
  const account = (label: string, address: string): HTMLElement =>
    d.h('dl', { class: 'jp-kv account' }, d.h('dt', {}, label), d.h('dd', {}, d.h('code', { class: 'mono' }, address)));

  function showReady(): void {
    const ctx = context as WindowMessage<'hana:export-context'>;
    state = 'ready';
    const byPasskey = ctx.passkeySub !== undefined;
    const both = !byPasskey && app !== null && emailOffered(app, ctx.scopeId);
    const start = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button' } }, 'Sign in again to continue');
    start.addEventListener('click', (e) => {
      if (!isGesture(e) || state !== 'ready') return;
      if (byPasskey) beginPasskey();
      else begin();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel export' },
        d.h('h1', {}, `Export your ${CHAIN_NAMES[ctx.chain]} key`),
        exportSteps(d, 1),
        askerBox(d, ['For your wallet in ', d.h('strong', {}, windowAppName(app?.name ?? ctx.appName))], ctx.parentOrigin, ctx.frame, askerTile(d, env, logoUrl(), shownAppName(app?.name ?? ctx.appName))),
        account('Address', ctx.address),
        alert(d, 'danger', { class: 'warn' }, EXPORT_WARNING),
        byPasskey
          ? d.h('p', { class: 'muted', attrs: { id: 'export-passkey-intro' } }, EXPORT_PASSKEY_TEXT.intro)
          : d.h('p', { class: 'muted' }, app?.google === null ? EXPORT_EMAIL_INTRO : both ? 'To be sure it’s you, sign in again first, with Google or with a code sent to your email.' : 'To be sure it’s you, sign in with Google again first.'),
        d.h('div', { class: 'actions' }, start),
      ),
    );
  }

  /**
   * The click: opens the child login popup synchronously, before any await (a popup opened after one loses the user
   * activation in some browsers), then prepares the session while the child loads. The child repeats its hello every
   * 100 ms, so a hello that arrives before the session is ready is simply answered by a later one.
   */
  function begin(): void {
    state = 'signing_in';
    childName = randomName('hana-login-');
    child = win.open(`${env.authOrigin}/login?mode=export`, childName, 'popup,width=480,height=640');
    if (!child) {
      state = 'ready';
      d.show(errorView(d, 'Sign-in window blocked', errorMessage('popup_blocked'), 'popup_blocked'));
      showRetry();
      return;
    }
    d.show(d.h('section', { class: 'panel export' }, d.h('h1', {}, 'Signing in'), exportSteps(d, 1), d.h('p', { class: 'muted', attrs: { role: 'status' } }, 'Complete the sign-in in the other window.')));
    const opened = child;
    // A child closed before it connected (the user closed it): offer a new attempt. After the hello the handle is not
    // watched, because Google's pages may make it report `closed` (COOP).
    const watch = setInterval(() => {
      if (child !== opened || state !== 'signing_in' || pending?.helloAccepted) {
        clearInterval(watch);
        return;
      }
      let closed = false;
      try {
        closed = opened.closed === true;
      } catch {
        closed = false;
      }
      if (closed) {
        clearInterval(watch);
        wipe();
        child = null;
        state = 'ready';
        d.show(errorView(d, 'Sign-in window closed', 'The sign-in window closed before it finished. Try again.', 'login_cancelled'));
        showRetry();
      }
    }, CHILD_WATCH_MS);
    void prepare(opened);
  }

  /** This window's own session for the export login: max_uses = 1, its own nonce and relay keys. */
  async function prepare(opened: Window): Promise<void> {
    const ctx = context as WindowMessage<'hana:export-context'>;
    const a = app as AppConfig;
    // D385: a browser that can't make the session key is told so, not just "could not start".
    const keygen: { failure?: SessionKeyFailure } = {};
    try {
      const sessionKey = await newSessionKey().catch((e: unknown) => {
        keygen.failure = sessionKeyFailure(e);
        throw e;
      });
      const salt = randomBytes(SALT_BYTES);
      const relayKey = randomBytes(RELAY_KEY_BYTES);
      const relayReadKey = randomBytes(32);
      const relayId = relayIdFor(relayReadKey);
      const expiresAtMs = clock.now() + EXPORT_SESSION_TTL_MS;
      const nonceInput = { signer: env.signer, scopeId: ctx.scopeId, sessionPublicKey: sessionKey.publicKey, expiresAtMs, keyIndex: ctx.keyIndex, maxUses: 1, salt };
      const params: WindowMessage<'hana:auth-params'> = {
        v: 1,
        t: 'hana:auth-params',
        pk: ctx.pk,
        // The name as the export window got it: the sign-in window applies the same rule itself (D967, D970).
        appName: a.name ?? ctx.appName,
        ...(logoUrl() ? { logoUrl: logoUrl()! } : {}),
        parentOrigin: ctx.parentOrigin,
        // P11 (D934): the "Confirm it's you" sign-in says where the page is, as the export window does.
        ...(ctx.frame ? { frame: { ...ctx.frame } } : {}),
        scopeId: ctx.scopeId,
        signer: env.signer,
        clientId: a.google?.clientId ?? null,
        mode: a.google?.mode ?? null,
        sessionPublicKey: sessionKey.publicKey,
        expiresAtMs,
        salt,
        keyIndex: ctx.keyIndex,
        maxUses: 1,
        nonce: sessionNonce(nonceInput),
        relayId,
        relayKey: Uint8Array.from(relayKey),
        // An app with email (build plan batch 8b, D246 lifted): the child offers it, beside Google if the app has it; an email
        // re-authentication is a code over this window's own session (purpose `session`, D258).
        ...(emailOffered(a, ctx.scopeId) ? { methods: [...(a.google ? (['google'] as const) : []), 'email'] as TokenLoginMethod[] } : {}),
      };
      if (child !== opened || state !== 'signing_in') {
        relayKey.fill(0);
        relayReadKey.fill(0);
        salt.fill(0);
        return;
      }
      pending = { relayId, relayKey, relayReadKey, params, keyPair: sessionKey.keyPair, helloAccepted: false };
    } catch {
      fail('derive_failed', keygen.failure ? sessionKeyText(keygen.failure) : 'The export could not start.');
    }
  }

  function showRetry(): void {
    const again = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button' } }, 'Try again');
    again.addEventListener('click', (e) => {
      if (isGesture(e) && state === 'ready') begin();
    });
    (win.document.getElementById('app') ?? win.document.body).append(d.h('div', { class: 'actions' }, again));
  }

  /** Long-polls the relay with the read key, then checks the token and runs the login. */
  async function awaitToken(): Promise<void> {
    const p = pending;
    if (!p) return;
    const ctx = context as WindowMessage<'hana:export-context'>;
    const deadline = clock.now() + EXPORT_LOGIN_LIMIT_MS;
    const readKey = base64UrlEncode(p.relayReadKey);
    let value: RelayReadResponse | null = null;
    while (value === null) {
      if (pending !== p) return;
      if (clock.now() > deadline) return fail('login_timeout', errorMessage('login_timeout'));
      try {
        value = await api.readRelay(p.relayId, readKey, RELAY_WAIT_S);
      } catch (err) {
        // 410 relay_gone (consumed or expired) and 403 relay_forbidden never recover; anything else is retried.
        if (err instanceof ApiError && (err.status === 410 || err.status === 403)) return fail('token_invalid', errorMessage('token_invalid'));
        await sleep(1000);
      }
    }
    if (pending !== p) return;
    clock.sync(value.serverTimeMs);
    try {
      child?.close();
    } catch {
      // Already closed.
    }

    let idToken: string | null = null;
    try {
      const payload = await decryptRelayPayload(p.relayKey, p.relayId, value).catch(() => {
        throw new PageError('token_invalid', errorMessage('token_invalid'));
      });
      if ('error' in payload) {
        if (payload.error.startsWith('email_')) throw new PageError('login_cancelled', 'The sign-in was cancelled. Try again.');
        // An app without Google never asks it anything, so an odd error here isn't its answer.
        if (p.params.clientId === null) throw new PageError('token_invalid', errorMessage('token_invalid'));
        throw new PageError('google_error', `${errorMessage('google_error')} Google’s error (for support): ${payload.error}.`);
      }
      if (!isRelayToken(payload) || payload.accessToken !== undefined || payload.access !== undefined || payload.caseB !== undefined || payload.as !== undefined) {
        throw new PageError('token_invalid', errorMessage('token_invalid'));
      }
      idToken = payload.idToken;
      let who: { provider: 'google' | 'email'; sub: string; expMs: number };
      if (isJsonFormToken(idToken)) {
        // An email re-authentication (D246 lifted): the token checked against the chain's email keys, as the vault does.
        if (!emailOffered(app as AppConfig, ctx.scopeId)) throw new PageError('token_invalid', errorMessage('token_invalid'));
        who = await checkEmailToken(idToken, p.params.nonce, ctx.scopeId);
      } else {
        // No Google token is ever taken for an app without Google: refused before Google's keys are asked for.
        const clientId = p.params.clientId;
        if (clientId === null) throw new PageError('token_invalid', errorMessage('token_invalid'));
        const checked = await verifyGoogleIdToken(idToken, { clientId, nonce: p.params.nonce, nowMs: clock.now(), jwks }).catch(() => {
          throw new PageError('api_unavailable', 'Journear couldn’t check your Google sign-in right now. Try again.');
        });
        if (!checked.ok) throw new PageError(checked.code, errorMessage(checked.code));
        // Google sends no auth_time today even with max_age=0 (Q33), so its absence is accepted; when present it must
        // be fresh, which is what max_age=0 asks for.
        if (checked.token.authTime !== null && checked.token.authTime * 1000 < clock.now() - EXPORT_MAX_AUTH_AGE_MS) {
          throw new PageError('token_invalid', 'Sign in again to continue.');
        }
        who = { provider: 'google', sub: checked.token.sub, expMs: checked.token.exp * 1000 };
      }
      // The path (batch 7): the identity's own, or its account root's; a pending link exports nothing.
      const path = await pathFor(ctx.scopeId, who, ctx.keyIndex);

      const appKey = newAppKey();
      const { pk1, pk2 } = appKey.publicKey.AppPublicKeyPV;
      const signature = await signDerive(p.keyPair.privateKey, 1, pk1, pk2);
      const body: LoginBody = {
        jwt: idToken,
        sessionPublicKey: jsonBytes(p.params.sessionPublicKey),
        expiresAtMs: p.params.expiresAtMs,
        salt: jsonBytes(p.params.salt),
        keyIndex: p.params.keyIndex,
        maxUses: 1,
        signature: jsonBytes(signature),
        pk1,
        pk2,
        // The API's key_exported event names the chain (D430): a label only, never relayed or in the nonce. 'near',
        // 'solana' and 'sui' only to an API that lists each in walletChains (D755, D1099): an older one refuses it with a
        // 400 that would fail the export, so such an export sends none to it and its event is recorded with no chain.
        ...exportChainField(ctx.chain, app),
      };
      idToken = null;
      let result: CkdResult;
      try {
        result = await loginOnChain(body, {
          login: (b) => api.login(ctx.pk, ctx.parentOrigin, b),
          near,
          signer: env.signer,
          relayer: env.relayer,
          scopeId: ctx.scopeId,
          expectedPath: path,
          sessionPublicKey: p.params.sessionPublicKey,
          maxUses: 1,
          resendableUntil: who.expMs,
          now: () => clock.now(),
          sleep,
        });
      } catch (err) {
        if (err instanceof ChainLoginError) throw new PageError(err.code, errorMessage(err.code));
        throw err;
      } finally {
        body.jwt = '';
      }
      if (pending !== p) return;

      const chainKey = chainKeyFrom(result, appKey, path);
      if (finished()) {
        chainKey.fill(0);
        return;
      }
      p.relayKey.fill(0);
      p.relayReadKey.fill(0);
      holdKey(chainKey);
    } catch (err) {
      idToken = null;
      const e = err instanceof PageError ? err : new PageError('derive_failed', errorMessage('derive_failed'));
      fail(e.code, e.message);
    }
  }

  /**
   * The chain's private key from the MPC's answer for `path`: decrypted under the pairing check, derived (PRK zeroed at
   * once), and returned only when it is the vault session's address. Throws PageError; nothing is kept on a throw.
   */
  function chainKeyFrom(result: CkdResult, appKey: ReturnType<typeof newAppKey>, path: string): Uint8Array {
    const ctx = context as WindowMessage<'hana:export-context'>;
    let s: Uint8Array;
    try {
      s = decryptCkd(result, appKey.a, ckdAppId(env.signer, path), env.ckdNetworkKey);
    } catch {
      throw new PageError('pairing_failed', errorMessage('pairing_failed'));
    }
    const prk = extractPrk(s);
    let chainKey: Uint8Array;
    try {
      chainKey = chainPrivateKey(prk, ctx.chain, 0);
    } finally {
      prk.fill(0);
    }
    let address: string;
    try {
      address = addressOfExport(ctx.chain, exportString(ctx.chain, chainKey));
    } catch {
      chainKey.fill(0);
      throw new PageError('derive_failed', errorMessage('derive_failed'));
    }
    if (address !== ctx.address) {
      chainKey.fill(0);
      throw new PageError('address_mismatch', errorMessage('address_mismatch'));
    }
    return chainKey;
  }

  /**
   * Keeps the verified key until its deadline (D111) and shows the typed confirmation. `removalAtMs`: when the
   * passkey's waiting removal takes force (D1041): the key is never held past it, and the export then ends as removed.
   */
  function holdKey(chainKey: Uint8Array, removalAtMs = Number.POSITIVE_INFINITY): void {
    key = chainKey;
    removalAt = removalAtMs;
    // The key's deadline (D111): a timer, which device clock changes can't move, and the server-clock check.
    keyDeadline = Math.min(clock.now() + EXPORT_KEY_LIFETIME_MS, sessionEnd(), removalAt);
    keyTimer = setTimeout(() => {
      if (clock.now() >= removalAt) return failRemoved(null);
      end(clock.now() >= sessionEnd() ? 'session_ended' : 'expired');
    }, Math.max(0, keyDeadline - clock.now()));
    if (check()) return;
    showConfirm();
  }

  // ---- a passkey's wallet (D1041) ----

  /** This build's passkey domain is this origin's own host (the manifest pins it so). */
  function passkeyHere(): boolean {
    if (!env.passkey) return false;
    try {
      return env.passkey.rpId === new URL(env.authOrigin).hostname;
    } catch {
      return false;
    }
  }

  const webauthn = (): PasskeyCredentials | null => (deps.credentials === undefined ? webAuthnIn(win as unknown as Parameters<typeof webAuthnIn>[0]) : deps.credentials);

  /** Makes the next prompt's session key now, so the click can open the device's sheet with nothing awaited before it. */
  function armSessionKey(): void {
    const made: Promise<AheadKey> = newSessionKey().then(
      (k) => ({ key: k }),
      (e: unknown) => ({ failure: sessionKeyFailure(e) }),
    );
    const slot: NonNullable<typeof ahead> = { made, now: null };
    ahead = slot;
    void made.then((v) => {
      slot.now = v;
    });
  }

  const passkeyScreen = (text: string, id: string): void =>
    d.show(d.h('section', { class: 'panel export' }, d.h('h1', {}, EXPORT_PASSKEY_TEXT.signingIn), exportSteps(d, 1), d.h('p', { class: 'muted', attrs: { role: 'status', id } }, text)));

  /** The click: the device's sheet at once when the session key is made (it nearly always is), else as soon as it is. */
  function beginPasskey(): void {
    state = 'signing_in';
    attempt += 1;
    const mine = attempt;
    const slot = ahead;
    ahead = null;
    if (!slot) return fail('derive_failed', EXPORT_PASSKEY_TEXT.notStarted);
    // Nothing in the step is left to throw; if something does, the export stops rather than wait on a dead screen.
    const go = (made: AheadKey): void => void promptPasskey(mine, made).catch(() => fail('derive_failed', EXPORT_PASSKEY_TEXT.notStarted));
    if (slot.now) return go(slot.now);
    passkeyScreen(EXPORT_PASSKEY_TEXT.useYours, 'export-passkey-prompt');
    void slot.made.then((v) => {
      if (attempt === mine && state === 'signing_in') go(v);
    });
  }

  /**
   * One prompt and its check. The challenge is this window's own: the hash of this export session's commitment (its
   * session key, end, salt, `max_uses` 1), for the scope's passkey audience, with the proof's own end time. Any passkey
   * the device holds for the domain may answer; only the vault's named one is used (usePasskey).
   */
  async function promptPasskey(mine: number, made: AheadKey): Promise<void> {
    const ctx = context as WindowMessage<'hana:export-context'>;
    const stale = () => attempt !== mine || state !== 'signing_in' || finished();
    if ('failure' in made) return fail('derive_failed', sessionKeyText(made.failure));
    const creds = webauthn();
    const rp = env.passkey;
    if (!creds || !rp) return fail('passkey_unavailable', EXPORT_PASSKEY_TEXT.noWebAuthn);
    const salt = randomBytes(SALT_BYTES);
    const expiresAtMs = clock.now() + EXPORT_SESSION_TTL_MS;
    // The proof lasts the vault's own time for one (10 minutes), never past the session.
    const proofExpiresAtMs = Math.min(expiresAtMs, clock.now() + PASSKEY_PROOF_TTL_MS);
    const run = { salt, sessionPublicKey: made.key.publicKey, expiresAtMs, proofExpiresAtMs, privateKey: made.key.keyPair.privateKey };
    passkeyRun = run;
    const commitment = { signer: env.signer, scopeId: ctx.scopeId, sessionPublicKey: run.sessionPublicKey, expiresAtMs, keyIndex: ctx.keyIndex, maxUses: 1, salt };
    const session: PasskeySession = { ...commitment, passkeyExpiresAtMs: proofExpiresAtMs };
    const timeout = promptTimeout(proofExpiresAtMs, clock.now());
    let asked: Promise<Credential | null>;
    try {
      if (timeout === null) throw new Error('proof_expired');
      const challenge = signInChallenge(session);
      // Asked before anything is drawn or awaited, so it stays inside the click's user activation.
      asked = creds.get(getOptions({ rpId: rp.rpId, challenge, timeout }));
      challenge.fill(0);
    } catch (e) {
      asked = Promise.reject(e);
    }
    passkeyScreen(EXPORT_PASSKEY_TEXT.useYours, 'export-passkey-prompt');
    // The passkey settings, on both providers, read while the sheet is up (a failed read is made once more).
    const views = retryAfterPause(near.independent(env.signer));
    const read = (): SettingsRead => startSettingsRead(views, ctx.scopeId, () => clock.now());
    let settings = read();
    let c: Credential | null;
    try {
      c = await asked;
    } catch (e) {
      if (stale() || passkeyRun !== run) return;
      if (deviceRefusal(e, 'get') === 'security') return fail(deviceErrorCode(e), EXPORT_PASSKEY_TEXT.notStarted);
      // A closed sheet, its time run out, no passkey here, or a device fault: nothing was sent; the start again.
      run.salt.fill(0);
      passkeyRun = null;
      armSessionKey();
      showReady();
      return;
    }
    if (stale() || passkeyRun !== run) return;
    const answer = relayAnswer(c, null);
    if (!answer) return fail('answer_invalid', EXPORT_PASSKEY_TEXT.unchecked);
    passkeyScreen(EXPORT_PASSKEY_TEXT.finishing, 'export-passkey-finishing');
    const nonce = passkeySessionNonce(commitment);
    let outcome: Awaited<ReturnType<typeof checkPasskeyAnswer>>;
    try {
      outcome = await checkPasskeyAnswer(answer, {
        env,
        scopeId: ctx.scopeId,
        nonce,
        expiresAtMs: proofExpiresAtMs,
        nowMs: () => clock.now(),
        views,
        settings: (fresh) => (fresh ? (settings = read()) : settings),
      });
    } finally {
      nonce.fill(0);
    }
    if (stale() || passkeyRun !== run) return;
    switch (outcome.kind) {
      case 'ok':
        return usePasskey(mine, run, outcome.signIn);
      case 'not_ready':
        return fail('passkey_not_ready', EXPORT_PASSKEY_TEXT.notReady);
      case 'unchecked':
        return fail(outcome.code, EXPORT_PASSKEY_TEXT.unchecked);
      case 'removed':
        // Another passkey's removal says nothing about this wallet: it is the wrong passkey, and only that is said.
        if (outcome.sub !== ctx.passkeySub) return fail('passkey_mismatch', EXPORT_PASSKEY_TEXT.wrongPasskey);
        return failRemoved(outcome.recorded ? { effectiveAtMs: outcome.effectiveAtMs, waitMs: outcome.waitMs } : null);
      case 'removal_waiting':
        if (outcome.signIn.sub !== ctx.passkeySub) return fail('passkey_mismatch', EXPORT_PASSKEY_TEXT.wrongPasskey);
        return showRemovalWaiting(mine, run, outcome);
    }
  }

  /** The removal's date as every passkey line writes it (UTC; the time too when its wait is under a day, D1023). */
  function removalDate(effectiveAtMs: number, waitMs: number): string {
    try {
      return removalDateText(effectiveAtMs, waitMs);
    } catch {
      return new Date(effectiveAtMs).toISOString().slice(0, 10);
    }
  }

  /**
   * The passkey's removal is in force: nothing is sent, and the export ends with the sign-in window's own screen for it
   * (D1017 line 8 with its date once the chain recorded it, else line 7; the "move your money" line).
   */
  function failRemoved(recorded: { effectiveAtMs: number; waitMs: number } | null): void {
    if (finished()) return;
    wipe();
    // A key already held (a removal that took force while it was): off the screen and the clipboard, as at any erase.
    reveal?.end();
    reveal = null;
    stopTimers();
    state = 'error';
    errorCode = 'passkey_removed';
    const heading = recorded ? `${EXPORT_PASSKEY_TEXT.removedOnStart}${removalDate(recorded.effectiveAtMs, recorded.waitMs)}` : EXPORT_PASSKEY_TEXT.removedNow;
    d.show(
      d.h(
        'section',
        { class: 'panel error', attrs: { role: 'alert' } },
        d.h('h1', {}, heading),
        alert(d, 'warning', { class: 'note', attrs: { id: 'export-passkey-removed' } }, EXPORT_PASSKEY_TEXT.removedMoney),
        d.h('p', { class: 'code' }, supportCode('passkey_removed')),
      ),
    );
    settle(state);
  }

  /**
   * A removal waits: said before the key is fetched, as the sign-in window says it before the wallet opens (D1017 line
   * 6), with Continue (W11). The removal is left as it is. If it took force while the notice was read (or is within
   * the contract clock's margin), nothing is sent.
   */
  function showRemovalWaiting(mine: number, run: NonNullable<typeof passkeyRun>, o: { effectiveAtMs: number; waitMs: number; signIn: PasskeySignIn }): void {
    const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button', id: 'export-passkey-continue' } }, EXPORT_PASSKEY_TEXT.continue);
    let used = false;
    go.addEventListener('click', (e) => {
      if (used || !isGesture(e) || attempt !== mine || state !== 'signing_in' || passkeyRun !== run || check()) return;
      used = true;
      go.setAttribute('disabled', '');
      if (o.effectiveAtMs <= clock.now() + PASSKEY_REMOVAL_MARGIN_MS) return failRemoved(null);
      passkeyScreen(EXPORT_PASSKEY_TEXT.finishing, 'export-passkey-finishing');
      void usePasskey(mine, run, o.signIn, o.effectiveAtMs);
    });
    d.show(
      d.h(
        'section',
        { class: 'panel export' },
        d.h('h1', {}, EXPORT_PASSKEY_TEXT.signingIn),
        exportSteps(d, 1),
        alert(d, 'warning', { class: 'note', attrs: { role: 'alert', id: 'export-passkey-removal-waiting' } }, `${EXPORT_PASSKEY_TEXT.waitingStart}${removalDate(o.effectiveAtMs, o.waitMs)}${EXPORT_PASSKEY_TEXT.waitingEnd}`),
        d.h('div', { class: 'actions' }, go),
      ),
    );
  }

  /**
   * The checked proof, used once: it must be of the very passkey whose wallet the vault's session has open (a proof of
   * any other passkey sends nothing); then the login for the passkey's own path, the session key signing the passkey CKD
   * payload, and the same key checks as every export.
   */
  async function usePasskey(mine: number, run: NonNullable<typeof passkeyRun>, signIn: PasskeySignIn, removalAtMs = Number.POSITIVE_INFINITY): Promise<void> {
    const ctx = context as WindowMessage<'hana:export-context'>;
    const stale = () => attempt !== mine || passkeyRun !== run || finished();
    if (signIn.sub !== ctx.passkeySub || signIn.form !== 'ordinary') return fail('passkey_mismatch', EXPORT_PASSKEY_TEXT.wrongPasskey);
    let proof: string | null = signIn.proof;
    try {
      const path = `${ctx.scopeId}#passkey#${signIn.sub}#${ctx.keyIndex}`;
      const appKey = newAppKey();
      const { pk1, pk2 } = appKey.publicKey.AppPublicKeyPV;
      const signature = await signSessionMessage(run.privateKey, 1, passkeyCkdPayload(proof, pk1, pk2));
      const body: LoginBody = {
        jwt: proof,
        sessionPublicKey: jsonBytes(run.sessionPublicKey),
        expiresAtMs: run.expiresAtMs,
        salt: jsonBytes(run.salt),
        keyIndex: ctx.keyIndex,
        maxUses: 1,
        signature: jsonBytes(signature),
        pk1,
        pk2,
        ...exportChainField(ctx.chain, app),
      };
      proof = null;
      let result: CkdResult;
      try {
        result = await loginOnChain(body, {
          login: (b) => api.login(ctx.pk, ctx.parentOrigin, b),
          near,
          signer: env.signer,
          relayer: env.relayer,
          scopeId: ctx.scopeId,
          expectedPath: path,
          sessionPublicKey: run.sessionPublicKey,
          maxUses: 1,
          resendableUntil: signIn.expiresAtMs,
          now: () => clock.now(),
          sleep,
        });
      } catch (err) {
        // The API's refusal of the proof reads as the passkey's own line (W22), never as a Google sign-in's.
        if (err instanceof ChainLoginError) throw new PageError(err.code, err.code === 'token_invalid' ? EXPORT_PASSKEY_TEXT.unchecked : errorMessage(err.code));
        throw err;
      } finally {
        body.jwt = '';
      }
      if (stale()) return;
      const chainKey = chainKeyFrom(result, appKey, path);
      if (stale()) {
        chainKey.fill(0);
        return;
      }
      run.salt.fill(0);
      passkeyRun = null;
      holdKey(chainKey, removalAtMs);
    } catch (err) {
      proof = null;
      const e = err instanceof PageError ? err : new PageError('derive_failed', errorMessage('derive_failed'));
      fail(e.code, e.message);
    }
  }

  function showConfirm(): void {
    state = 'confirm';
    const input = d.h('input', { class: 'jp-input confirm-word', attrs: { id: 'export-confirm', type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': `Type ${EXPORT_CONFIRMATION}` } });
    const go = d.h('button', { class: `primary ${BTN.primary} jp-btn-lg`, attrs: { type: 'button' } }, 'Continue');
    guard.newScreen();
    guard.button(go, () => input.value === EXPORT_CONFIRMATION);
    input.addEventListener('input', guard.sync);
    go.addEventListener('click', (e) => {
      if (input.value === EXPORT_CONFIRMATION && key && guard.click(e) && !check()) showReveal();
    });
    d.show(
      d.h(
        'section',
        { class: 'panel export' },
        d.h('h1', {}, 'Signed in'),
        exportSteps(d, 2),
        d.h('p', {}, 'Your key is ready. Make sure nobody can see your screen.'),
        alert(d, 'danger', { class: 'warn' }, EXPORT_WARNING),
        d.h('div', { class: 'jp-field' }, d.h('label', { class: 'jp-label', attrs: { for: 'export-confirm' } }, `Type ${EXPORT_CONFIRMATION} to continue`), input),
        d.h('div', { class: 'actions' }, go),
        guard.hint(),
      ),
    );
    guard.rendered();
    settle(state);
  }

  function showReveal(): void {
    const ctx = context as WindowMessage<'hana:export-context'>;
    state = 'reveal';
    guard.newScreen();
    // The box, Show key / Hide key and Copy key (key-reveal.ts): the string is made from the key at each Show or Copy.
    const r = keyReveal({ d, win, guard, isGesture, clipboard, hasFocus, ready: () => key !== null && !check(), secret: () => (key ? exportString(ctx.chain, key) : null) });
    reveal = r;
    d.show(
      d.h(
        'section',
        { class: 'panel export' },
        d.h('h1', {}, `Your ${CHAIN_NAMES[ctx.chain]} key`),
        exportSteps(d, 3),
        account('For', ctx.address),
        r.out,
        r.ack,
        r.actions,
        r.hint,
        r.status,
        d.h('p', { class: 'muted' }, 'A shown key hides again after 60 seconds. Close this window when you are done: the key is erased when it closes, 5 minutes after you signed in, or when your session in the app ends.'),
        d.h('p', { class: 'muted' }, EXPORT_CLIPBOARD_NOTE),
      ),
    );
    guard.rendered();
  }

  // A tab coming back from the background checks at once (its interval may have been throttled while hidden).
  win.document.addEventListener('visibilitychange', () => {
    if (win.document.visibilityState === 'visible') check();
  });

  win.addEventListener('pagehide', () => {
    stopTimers();
    // Best effort: a closing page may not get to finish the clipboard write.
    reveal?.end();
    reveal = null;
    wipe();
    try {
      child?.close();
    } catch {
      // Already closed.
    }
    state = 'closed';
  });

  if (isFramed(win)) {
    fail('config_mismatch', `The ${BRAND.product} export window can’t run inside another page.`);
  } else if (!opener) {
    fail('config_mismatch', `Open the export from the ${BRAND.product} button in the app.`);
  } else {
    win.addEventListener('message', onMessage);
    d.show(d.h('section', { class: 'panel' }, d.h('h1', {}, 'Export your key'), d.h('p', { class: 'muted' }, 'Connecting to your wallet…')));
    try {
      opener.postMessage({ v: 1, t: 'hana:export-hello' }, env.vaultOrigin);
    } catch {
      fail('vault_unavailable', 'The app’s page has closed. Close this window and start again from the app.');
    }
  }

  return {
    get state() {
      return state;
    },
    get errorCode() {
      return errorCode;
    },
    get endReason() {
      return endReason;
    },
    get childName() {
      return childName;
    },
    get awaitingChild() {
      return pending !== null && !pending.helloAccepted;
    },
    settled,
  };
}
